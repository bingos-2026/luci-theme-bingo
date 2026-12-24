'use strict';
'require view';
'require uci';
'require rpc';
'require ui';
'require bingo.common as td';

/* 频谱分析页 —— Wi-Fi 组末位（替代原生 channel_analysis 页）。
 * 数据源：iwinfo scan（周边 AP 分布）。参考 TP-Link/小米信道分析：
 * 分 2.4G/5G 页签，表格 = 信道｜AP 数｜最强信号｜干扰等级（色点）；
 * 页顶给出「推荐信道」；当前信道行高亮。轮询 5s 刷新。
 * 黑名单页同款风格；不影响其它页面。 */

const T = td.T, esc = td.esc;
const callScan = rpc.declare({ object: 'iwinfo', method: 'scan', params: ['device'], expect: { results: [] } });
const callFreq = rpc.declare({ object: 'iwinfo', method: 'freqlist', params: ['device'], expect: { results: [] } });
const callSurvey = rpc.declare({ object: 'file', method: 'exec', params: ['command', 'params'], expect: {} });
const hapStatus = {
	radio0: rpc.declare({ object: 'hostapd.phy0-ap0', method: 'get_status' }),
	radio1: rpc.declare({ object: 'hostapd.phy1-ap0', method: 'get_status' })
};
const hapSwitch = {
	radio0: rpc.declare({ object: 'hostapd.phy0-ap0', method: 'switch_chan', params: ['freq', 'bcn_count', 'center_freq1', 'bandwidth', 'ht', 'vht', 'he', 'block_tx', 'force'] }),
	radio1: rpc.declare({ object: 'hostapd.phy1-ap0', method: 'switch_chan', params: ['freq', 'bcn_count', 'center_freq1', 'bandwidth', 'ht', 'vht', 'he', 'block_tx', 'force'] })
};
const hapReload = {
	radio0: rpc.declare({ object: 'hostapd.phy0-ap0', method: 'reload' }),
	radio1: rpc.declare({ object: 'hostapd.phy1-ap0', method: 'reload' })
};
const uciGetSec = rpc.declare({ object: 'uci', method: 'get', params: ['config', 'section'] });
const uciSetSec = rpc.declare({ object: 'uci', method: 'set', params: ['config', 'section', 'values'] });
const uciAddSec = rpc.declare({ object: 'uci', method: 'add', params: ['config', 'type', 'name', 'values'] });
const uciCommitCfg = rpc.declare({ object: 'uci', method: 'commit', params: ['config'] });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const chanFreq = (c, band2g) => band2g ? 2407 + c * 5 : 5000 + c * 5;

/* 候选信道评分：对每个合法信道累计周边 AP 的重叠干扰权重（分越低越干净） */
function chanScore(c, list, band2g) {
	let score = 0;
	for (const a of list) {
		const d = Math.abs(c - a.channel);
		if (band2g) score += (d === 0) ? 1 : (d <= 4 ? 0.5 : 0);
		else score += (d === 0) ? 1 : (d <= 3 ? 0.3 : 0);
	}
	return score;
}

/* 解析 iw survey dump → { 信道: {act, busy} }（毫秒原始值） */
function surveyRaw(sv) {
	const out = (sv && sv.stdout) || '';
	const map = {};
	const re = /frequency:\s*(\d+) MHz([\s\S]*?)channel active time:\s*(\d+) ms\s+channel busy time:\s*(\d+) ms/g;
	let m;
	while ((m = re.exec(out)) !== null) {
		const mhz = +m[1];
		const ch = (mhz > 5000) ? (mhz - 5000) / 5 : (mhz - 2407) / 5;
		map[ch] = { act: +m[3], busy: +m[4] };
	}
	return map;
}

/* 占用率：采样窗口 ≥800ms 才有统计意义（当前信道为长窗口，可靠） */
function utilPct(e) {
	return (e && e.act >= 800) ? Math.min(100, Math.round(e.busy / e.act * 100)) : undefined;
}

/* 从脚本输出的 ===IWINFO=== 段解析当前信道/带宽/中心频点（还原 CSA 用） */
function parseIwInfo(sv) {
	const out = (sv && sv.stdout) || '';
	const i = out.indexOf('===IWINFO===');
	const sec = i >= 0 ? out.slice(i) : '';
	const m = sec.match(/channel\s+(\d+)\s+\((\d+)\s+MHz\),\s+width:\s+(\d+)\s+MHz(?:,\s+center1:\s+(\d+))?/);
	return m ? { chan: +m[1], freq: +m[2], width: +m[3], center: m[4] ? +m[4] : null } : null;
}

function lv(apCount, sig) {
	if (apCount >= 8 || sig > -50) return { t: T('高', 'High'), c: 'lv-high' };
	if (apCount >= 3 || sig > -65) return { t: T('中', 'Med'), c: 'lv-mid' };
	return { t: T('低', 'Low'), c: 'lv-low' };
}

return view.extend({
	load() { return L.resolveDefault(uci.load('wireless'), null).then(() => ({ radios: {} })); },

	applyChan(chan) {
		return uci.load('wireless').then(() => {
			const r = this._ctx.radio;
			uci.set('wireless', r, 'channel', String(chan));
			return uci.save().then(() => uci.apply(120, false)).then(() => {
				document.getElementById('spec-result').innerHTML =
					'<div class="alert-message info"><h4>' + esc(T('已切换到信道 ', 'Switched to channel ') + chan) + '</h4></div>';
				this._ctx.refresh();
			}).catch(e => td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e)));
		});
	},

	deepScan() {
		const T = td.T, r = this._ctx.radio, band2g = this._ctx.band2g,
			legal = this._ctx.legal || [], util = this._ctx.util || {},
			by = this._ctx.by || {}, chanCur = this._ctx.chanCur,
			sampleList = this._ctx.freqAll || legal;
		const scanBtn = document.getElementById('spec-scan'), deepBtn = document.getElementById('spec-deep');
		if (!sampleList.length || !Object.keys(by).length) { td.toast(T('请先执行一次扫描', 'Run a scan first')); return; }
		scanBtn.disabled = true; deepBtn.disabled = true;
		const prog = s => { this._ctx.rec.innerHTML = '<h4>' + td.esc(s) + '</h4>'; };
		(async () => {
			try {
				const sv0 = await L.resolveDefault(callSurvey('/usr/libexec/bingo-survey.sh', [r]), {});
				const info = parseIwInfo(sv0);
				if (!info || !info.freq) throw new Error(T('无法读取当前信道', 'cannot read current channel'));
				const origFreq = info.freq;
				const raw = surveyRaw(sv0);
				const dw = info ? info.width : 20, dc = info ? (info.center || origFreq) : origFreq;
				const n = sampleList.length, done = [];
				for (let i = 0; i < n; i++) {
					const c = sampleList[i];
					prog(T('深度检测 ', 'Deep scan ') + (i + 1) + '/' + n + T('：信道 ', ': channel ') + c);
					if (c === info.chan) {
						/* 当前信道：长窗口数据已足够，直接采用 */
						const p = utilPct(raw[c]);
						if (p !== undefined) { util[c] = p; done.push([c, p]); }
						this._updateUtil(c, util[c]);
						continue;
					}
					const pre = raw[c] || { act: 0, busy: 0 };
					const f = chanFreq(c, band2g);
					await L.resolveDefault(hapSwitch[r](f, 5, f, 20, true, !band2g, true, false, false), null);
					await sleep(2200);
					const sv1 = await L.resolveDefault(callSurvey('/usr/libexec/bingo-survey.sh', [r]), {});
					const raw1 = surveyRaw(sv1);
					for (const k in raw1) raw[k] = raw1[k];
					const post = raw[c] || pre;
					const dAct = post.act - pre.act, dBusy = post.busy - pre.busy;
					if (dAct >= 800) {
						const p = Math.min(100, Math.round(dBusy / dAct * 100));
						util[c] = p; done.push([c, p]);
					}
					this._updateUtil(c, util[c]);
				}
				prog(T('恢复原信道…', 'Restoring channel…'));
				await L.resolveDefault(hapSwitch[r](origFreq, 5, dc, dw, true, !band2g, true, false, false), null);
				/* 必须恢复原无线配置：轮询 iw info 验证（get_status 在切换窗口期不可靠）；
				   CSA 切回未生效或超时未复原 → hostapd reload 强制回读 uci 配置 */
				const waitBack = async () => {
					for (let k = 0; k < 6; k++) {
						await sleep(2000);
						const svx = await L.resolveDefault(callSurvey('/usr/libexec/bingo-survey.sh', [r]), {});
						const ix = parseIwInfo(svx);
						if (ix && ix.freq === origFreq) return true;
					}
					return false;
				};
				let back = await waitBack();
				if (!back) {
					prog(T('信道未复原，强制恢复无线配置…', 'Force-restoring wireless config…'));
					await L.resolveDefault(hapReload[r](), null);
					prog(T('等待无线配置恢复…', 'Waiting for wireless config to settle…'));
					back = await waitBack();
					prog(T('等待无线配置恢复…', 'Waiting for wireless config to settle…'));
					back = await waitBack();
				}				/* 统计结果：最低占用信道 + 当前信道占用 + 组合评分推荐 */
				const sorted = done.slice().sort((a, b) => a[1] - b[1]);
				const curP = (chanCur !== undefined && util[chanCur] !== undefined) ? util[chanCur] : null;
				let best = null, bestS = Infinity;
				for (const c of legal) {
					const s = chanScore(c, this._ctx.list, band2g) + (util[c] !== undefined ? util[c] / 20 : 0);
					if (s < bestS) { best = c; bestS = s; }
				}
				let html = T('深度检测完成。', 'Deep scan done.');
				if (sorted.length) html += T(' 最低占用：信道 ', ' Lowest airtime: ch ') + sorted[0][0] + '（' + sorted[0][1] + '%）';
				if (curP !== null) html += T('；当前信道占用 ', '; current channel: ') + curP + '%';
				if (best !== null) html += T('；推荐信道：', '; recommended: ') + best + '（' + bestS.toFixed(1) + '）';
				this._ctx.rec.innerHTML = '<h4>' + td.esc(html) + '</h4>';
				const btnBox = document.getElementById('spec-rec-actions');
				btnBox.innerHTML = '';
				if (!back) {
					btnBox.appendChild(E('div', { style: 'color:#b00;font-size:12px;margin-top:4px' }, [T('警告：未能恢复到原信道，请重新应用无线配置。', 'WARN: failed to restore original channel — re-apply wireless config.')]));
				} else {
					btnBox.appendChild(E('div', { style: 'color:#585;font-size:12px;margin-top:4px' }, [T('已恢复原无线配置。', 'Original wireless config restored.')]));
				}
				if (best !== null && best != chanCur) {
					const ab = E('button', { 'class': 'btn small primary' }, [T('应用推荐信道', 'Apply recommended channel')]);
					ab.addEventListener('click', () => this.applyChan(best));
					btnBox.appendChild(ab);
				}
			} catch (e) {
				const msg = (e && e.message) ? e.message : String(e);
				td.toast(T('深度检测失败：', 'Deep scan failed: ') + msg);
				this._ctx.rec.innerHTML = '<h4>' + td.esc(T('深度检测失败：', 'Deep scan failed: ') + msg) + '</h4>';
				try {
					const st = await L.resolveDefault(hapStatus[r], null);
					if (st && st.freq) await L.resolveDefault(hapSwitch[r](st.freq, 5, st.freq, 20, true, !this._ctx.band2g, true, false, false), null);
				} catch (e2) { /* 尽力恢复 */ }
			} finally {
				scanBtn.disabled = false; deepBtn.disabled = false;
			}
		})();
	},

	_updateUtil(c, p) {
		const tr = document.querySelector('#spec-tbody tr[data-chan="' + c + '"]');
		if (tr) tr.querySelectorAll('td')[3].textContent = (p === undefined || p === null) ? '—' : p + '%';
	},

	/* 干扰列表重画（分页切片）：数据缓存 this._spec，翻页/改每页/重新扫描共用 */
	_repaintSpec() {
		const s = this._spec || {};
		const by = s.by || {}, util = s.util || {}, chan = s.chan;
		const chs = Object.keys(by).map(Number).sort((a, b) => a - b);
		const r = this.pager.slice(chs);
		const tb = this._ctx.tbody;
		tb.innerHTML = '';
		if (!chs.length) {
			tb.appendChild(E('tr', {}, [E('td', { colspan: '5', style: 'text-align:center;color:#888;padding:10px;white-space:nowrap' }, [T('未扫描到周边 AP', 'No nearby APs')])]));
		}
		for (const c of r.view) {
			const d = by[c], L2 = lv(d.n, d.sig);
			const u = util[c];
			tb.appendChild(E('tr', { 'class': (c == chan ? 'spec-cur' : ''), 'data-chan': c }, [
				E('td', {}, [String(c) + (c == chan ? T('（当前）', ' (current)') : '')]),
				E('td', {}, [String(d.n)]),
				E('td', {}, [d.sig > -200 ? d.sig + ' dBm' : '—']),
				E('td', {}, [u !== undefined ? u + '%' : '—']),
				E('td', {}, [E('span', { 'class': 'lv-dot ' + L2.c }, []), L2.t])
			]));
		}
		this.pager.render(this._ctx.pgEl, r);
	},

	_autoCard() {
		const T = td.T;
		const head = E('div', {}, [
			E('h2', { style: 'margin:6px 0 2px' }, [T('自动优化', 'Auto Optimize')]),
			E('small', { style: 'font-size:12px;color:#888' }, [T('定时执行深度检测并自动应用最佳信道。', 'Run deep scan on schedule and apply the best channel.')])
		]);
		const sw = E('input', { type: 'checkbox', id: 'auto-en' });
		const tm = E('input', { type: 'time', id: 'auto-time', value: '03:00', style: 'width:110px' });
		const st = E('div', { 'class': 'net-f', style: 'font-size:12px;color:#888;line-height:1.6' }, [T('读取中…', 'loading…')]);
		const note = E('div', { 'class': 'net-f', style: 'font-size:12px;color:#888;line-height:1.6;margin-top:4px' }, [
			T('说明：开启后每日在设定时间自动对两个频段执行深度检测（约 1~2 分钟），选择空口占用率最低的可用信道并写入无线配置，随后自动生效。检测期间客户端随信道切换短暂卡顿但不会掉线；执行时间可自行修改，默认每日 03:00。',
			  'Note: runs a deep scan on both bands daily at the configured time (~1-2 min) and applies the channel with the lowest airtime utilization. Clients may stutter briefly but will not disconnect. Default 03:00, adjustable.')
		]);
		const btn = E('button', { 'class': 'btn small primary', 'id': 'auto-save' }, [T('保存', 'Save')]);
		btn.addEventListener('click', async () => {
			const en = document.getElementById('auto-en').checked ? '1' : '0';
			const t = document.getElementById('auto-time').value || '03:00';
			try {
				const sec = await L.resolveDefault(uciGetSec('bingo', 'specauto'), null);
				if (sec) await uciSetSec('bingo', 'specauto', { enabled: en, time: t });
				else await uciAddSec('bingo', 'specauto', 'specauto', { enabled: en, time: t });
				await uciCommitCfg('bingo');
				if (td && td.refreshChangesIndicator) td.refreshChangesIndicator();
				await L.resolveDefault(callSurvey('/etc/init.d/bingo-auto', ['restart']), null);
				td.toast(T('自动优化设置已保存', 'Auto-optimize settings saved'));
				st.innerHTML = td.esc((en === '1'
					? T('已启用，每日 ', 'Enabled, daily ') + t + T(' 执行', ' run')
					: T('已关闭', 'Disabled'))
					+ ((sec && (sec.values || sec).last) ? '；' + T('上次：', 'last: ') + (sec.values || sec).last : ''));
			} catch (e) {
				td.toast(T('保存失败：', 'save failed: ') + ((e && e.message) || e));
			}
		});
		const row = E('div', { 'class': 'net-f', style: 'display:flex;gap:12px;align-items:center;margin-top:4px;flex-wrap:wrap' }, [
			E('label', { style: 'display:flex;gap:4px;align-items:center;font-size:13px' }, [sw, T('启用', 'Enable')]),
			E('label', { style: 'display:flex;gap:4px;align-items:center;font-size:13px' }, [T('每日', 'daily'), tm]),
			btn
		]);
		L.resolveDefault(uciGetSec('bingo', 'specauto'), null).then(sec => {
			const v = sec ? (sec.values || sec) : null;
			if (v) {
				document.getElementById('auto-en').checked = (v.enabled === '1');
				if (v.time) document.getElementById('auto-time').value = v.time;
				st.innerHTML = td.esc((v.enabled === '1'
					? T('已启用，每日 ', 'Enabled, daily ') + (v.time || '03:00') + T(' 执行', ' run')
					: T('已关闭', 'Disabled'))
					+ (v.last ? '；' + T('上次：', 'last: ') + v.last : ''));
			} else {
				st.textContent = T('未配置（默认关闭）', 'Not configured (disabled by default)');
			}
		});
		return [head, row, st, note, E('div', { style: 'height:6px' })];
	},

	render(data) {
		this._ctx = { radio: 'radio0', body: null };
		const bandSel = E('select', { id: 'spec-band', 'class': 'net-i' }, [
			E('option', { value: 'radio0' }, [T('2.4G 频段', '2.4 GHz')]),
			E('option', { value: 'radio1' }, [T('5G 频段', '5 GHz')])
		]);
		const tabs = E('div', { 'class': 'net-f' }, [
			E('label', {}, [T('频段', 'Band')]),
			bandSel,
			E('button', { 'class': 'btn small primary', 'id': 'spec-scan' }, [T('扫描', 'Scan')]),
			E('button', { 'class': 'btn small', 'id': 'spec-deep', title: T('逐信道切换驻留采样空口占用率，耗时约 1~2 分钟', 'Per-channel dwell sampling, ~1-2 min') }, [T('深度检测', 'Deep scan')])
		]);
		/* 扫描/深度检测影响说明：实测扫描期间本频段无线客户端会出现短暂延迟升高/丢包 */
		const scanNote = E('div', { 'class': 'net-f', style: 'font-size:12px;color:#888;line-height:1.6;margin-top:2px;display:block' }, [
			E('p', { style: 'margin:2px 0;line-height:1.6' }, [
				T('扫描：快速采集周边 AP 与干扰分布（约 10 秒）。扫描期间本频段 Wi-Fi 会出现数秒延迟升高或短暂卡顿，扫描完成后自动恢复，不会掉线；另一频段不受影响。',
				  'Scan: quick AP/interference survey (~10s). Wi-Fi on this band may stutter briefly and recovers automatically; the other band is unaffected.')
			]),
			E('p', { style: 'margin:2px 0;line-height:1.6' }, [
				T('深度检测：逐信道切换并驻留约 2 秒采样真实空口占用率（约 30~60 秒），结果更准确。检测期间客户端随信道切换，可能有短暂卡顿但不会掉线，结束后自动恢复原无线配置；建议在空闲时段使用。',
				  'Deep scan: switches through each channel and dwells ~2s to sample real airtime utilization (~30-60s). Clients follow the switch without disconnecting; the original wireless config is restored afterwards. Use during idle hours.')
			])
		]);
		const rec = E('div', { 'class': 'alert-message info', id: 'spec-rec' }, [E('h4', {}, ['—'])]);
		const recAct = E('div', { id: 'spec-rec-actions', style: 'margin-top:6px' });
		const tbl = E('table', { id: 'spec-tbl' }, [
			E('thead', {}, [E('tr', {}, [
				E('th', { style: 'width:13%' }, [T('信道', 'Channel')]),
				E('th', { style: 'width:16%' }, [T('周边 AP 数', 'APs')]),
				E('th', { style: 'width:21%' }, [T('最强信号', 'Strongest')]),
				E('th', { style: 'width:18%' }, [T('空口占用', 'Airtime')]),
				E('th', { style: 'width:32%' }, [T('干扰等级', 'Interference')])
			])]),
			E('tbody', { id: 'spec-tbody' })
		]);
		/* 分页容器（20261218 用户定案：每页默认 10，可选 10/50/100/全部，分页条右下角） */
		const specPg = E('div', { 'class': 'td-pager', id: 'spec-pager' });
		this._spec = { by: {}, util: {}, chan: null };
		this.pager = td.makePager({ onChange: () => this._repaintSpec() });
		this.pager.bindPager(specPg);
		bandSel.addEventListener('change', ev => {
			this._ctx.radio = ev.target.value;
			/* 切频段后清空旧结果与分页缓存，等用户点「扫描」 */
			this._spec = { by: {}, util: {}, chan: null };
			this._repaintSpec();
			this._ctx.rec.innerHTML = '<h4>' + esc(T('已选择频段，点击「扫描」开始。', 'Band selected — press Scan.')) + '</h4>';
			document.getElementById('spec-rec-actions').innerHTML = '';
		});
		tabs.querySelector('#spec-scan').addEventListener('click', () => this._ctx.refresh());
		tabs.querySelector('#spec-deep').addEventListener('click', () => this.deepScan());
		this._ctx.rec = rec; this._ctx.tbody = tbl.querySelector('tbody');
	this._ctx.pgEl = specPg;

		const cur = (r) => {
			for (const x of uci.sections('wireless', 'wifi-device'))
				if (x['.name'] == r) return x.channel;
			return '';
		};
		this._ctx.refresh = () => {
			const r = this._ctx.radio, chan = cur(r);
			this._ctx.rec.innerHTML = '<h4>' + esc(T('扫描中…', 'Scanning…')) + '</h4>';
			L.resolveDefault(callScan(r), []).then(list => L.resolveDefault(callSurvey('/usr/libexec/bingo-survey.sh', [r]), {}).then(sv => {
						const by = {};
						const rawSv = surveyRaw(sv);
						const util = {};
						for (const k in rawSv) { const p = utilPct(rawSv[k]); if (p !== undefined) util[k] = p; }
						this._ctx.util = util;
						this._ctx.list = list || [];
						this._ctx.by = by;
				for (const a of (list || [])) {
					const c = a.channel;
					if (!by[c]) by[c] = { n: 0, sig: -200 };
					by[c].n++;
					if (a.signal > by[c].sig) by[c].sig = a.signal;
				}
				/* 干扰列表数据入缓存，统一走分页重画（20261218 用户定案） */
				this._spec = { by: by, util: util, chan: chan };
				this._repaintSpec();
				/* 推荐信道：legal = freqlist 全部可用信道逐个评分（重叠权重累计），
				 * 不限定固定候选；并列时取最强信号更弱者，再取低信道号 */
				L.resolveDefault(callFreq(r), []).then(freqs => {
					const legal = (freqs || []).filter(x =>
						x.active && !x.restricted && !(x.flags || []).includes('no_20mhz')).map(x => x.channel);
					this._ctx.legal = legal;
					/* 深度检测采样列表：跟随国家代码，freqlist 列出的信道全部尝试采样 */
					this._ctx.freqAll = (freqs || []).map(x => x.channel);
					this._ctx.band2g = (r == 'radio0');
					this._ctx.chanCur = chan;
					let best = null, bestS = Infinity;
					for (const c of legal) {
						const s = chanScore(c, list || [], r == 'radio0') + (util[c] !== undefined ? util[c] / 20 : 0);
						if (s < bestS - 1e-9 || (Math.abs(s - bestS) < 1e-9 && best !== null)) {
							const curSig = by[best] ? by[best].sig : -200;
							const newSig = by[c] ? by[c].sig : -200;
							if (s < bestS - 1e-9 || newSig < curSig || c < best) { best = c; bestS = s; }
						}
					}
					this._ctx.rec.textContent = '';
					this._ctx.rec.innerHTML = '<h4>' + esc(
						(best === null ? T('未找到可用信道。', 'No usable channel.')
						: best == chan ? T('当前信道已是周边干扰最低的信道。', 'Current channel is already optimal.')
						: T('推荐信道：', 'Recommended: ') + best + T('（周边干扰最低，评分 ', ' (lowest interference, score ') + bestS.toFixed(1) + '）')) + '</h4>';
					const btnBox = document.getElementById('spec-rec-actions');
					if (btnBox) {
						btnBox.innerHTML = '';
						if (best !== null && best != chan) {
							const ab = E('button', { 'class': 'btn small primary' }, [T('应用推荐信道', 'Apply recommended channel')]);
							ab.addEventListener('click', () => this.applyChan(best));
							btnBox.appendChild(ab);
							}
							}
							});
							})
							);
							};

		/* 58r：被管态全站配置锁 */
		td.managedLock();

		return E('div', { 'class': 'td-spec' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('频谱分析', 'Channel Analysis')]),
				E('small', {}, [T('查看各信道占用与干扰，选择更空闲的信道可提升 Wi-Fi 速度。', 'Check channel usage; a quieter channel means faster Wi-Fi.')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('h2', { style: 'margin:2px 0' }, [T('扫描分析', 'Scan Analysis')]),
				E('small', { style: 'font-size:12px;color:#888;display:block;margin-bottom:4px' }, [T('查看各信道占用与干扰，选择更空闲的信道可提升 Wi-Fi 速度。', 'Check channel usage; a quieter channel means faster Wi-Fi.')]),
				tabs, scanNote, rec, recAct
			]),
			E('section', { 'class': 'td-card td-sect' }, [ ...this._autoCard() ]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('h2', { style: 'margin:2px 0 4px' }, [T('干扰列表', 'Interference List')]),
				tbl, specPg
			]),
			E('div', { id: 'spec-result' })
		].slice());
	}
});
