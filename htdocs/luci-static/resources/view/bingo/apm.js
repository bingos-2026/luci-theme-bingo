'use strict';
'require view';
'require ui';
'require rpc';
'require poll';
'require bingo.common as td';

/* AP 管理页 —— Wi-Fi 组首个子页（WAC 线专属，55f/WiFi 组改造）。
 * AC 集中管理所有被管 AP 的 Wi-Fi：台账（wacd.aps）+ 单机 Wi-Fi 下发（wacd.adopt，
 * payload 与 adopt 契约同构 radio+wlan）+ 漂移检查（wacd.check）+ 一键自愈（wacd.selfheal）。
 * 页面读 wacd ubus 对象走 rpcd，授权靠 package/wacd/files/usr/share/rpcd/acl.d/wacd.json（57f）。
 * adopt/check/selfheal 均为异步：ubus 立即回执，落地结果看台账刷新与 logread（config 慢命令 150s 窗）。
 * 心得：改 Wi-Fi 后等 ≥15s 再刷新台账；mtwifi 下发生效链见 wr3000k-v2-wifi-debug。 */

const T = td.T, esc = td.esc;

const callStatus = rpc.declare({ object: 'wacd', method: 'status', expect: { '': {} } });
const callAps    = rpc.declare({ object: 'wacd', method: 'aps', expect: { '': {} } });
const callCheck  = rpc.declare({ object: 'wacd', method: 'check', expect: { '': {} } });
const callHeal   = rpc.declare({ object: 'wacd', method: 'selfheal', expect: { '': {} } });
const callAdopt  = rpc.declare({ object: 'wacd', method: 'adopt', params: ['sn', 'payload'], expect: { '': {} } });

/* drift → 展示文案 */
function driftLabel(d) {
	switch (d) {
		case 'clean':      return T('正常', 'clean');
		case 'drift':      return T('已漂移', 'drift');
		case 'no_expected': return T('无基线', 'no_expected');
		case 'unknown':    return T('未知', 'unknown');
		default:           return d || T('--', '--');
	}
}
function driftClass(d) {
	return d == 'clean' ? 'td-ok' : (d == 'drift' ? 'td-warn' : 'td-mute');
}
function fmtUp(s) {
	if (!s || s < 60) return T('--', '--');
	const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
	return (d ? d + T('天', 'd') + ' ' : '') + (h ? h + T('小时', 'h') + ' ' : '') + m + T('分钟', 'min');
}
/* adopt payload（与 T6 契约同构）：radio+wlan，agent 端 config cmd 通道 */
function buildPayload(b) {
	return JSON.stringify({
		radio: [
			{ band: '2g', channel: b.chan2g || 'auto' },
			{ band: '5g', channel: b.chan5g || 'auto' }
		],
		wlan: [
			{ band: '2g', ssid: b.ssid2g || '', encryption: 'psk2', key: b.key2g || '' },
			{ band: '5g', ssid: b.ssid5g || '', encryption: 'psk2', key: b.key5g || '' }
		]
	});
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(callStatus(), {}),
			L.resolveDefault(callAps(), {})
		]).then(([st, ap]) => ({ st: st, ap: ap }));
	},

	render(data) {
		this._rows = {};
		const st = data.st || {}, list = (data.ap && data.ap.aps) || [];

		/* —— 顶部状态卡 —— */
		const badge = E('span', { 'class': 'td-badge ' + (st.mqtt == 'online' ? 'td-ok' : 'td-warn') },
			st.mqtt == 'online' ? T('已连接', 'online') : T('离线', 'offline'));
		const head = E('div', { 'class': 'card' }, [
			E('h2', {}, T('AP 管理', 'AP Manager')),
			E('p', { 'class': 'td-dim' }, T('集中管理所有被管 AP 的 Wi-Fi：下发配置、检查漂移、一键自愈。', 'Centrally manage Wi-Fi of all managed APs.')),
			E('div', { 'class': 'td-ovw' },
				E('div', { 'class': 'td-item' }, [
					E('span', { 'class': 'td-k' }, T('AC 状态', 'AC status')), badge,
					E('span', { 'class': 'td-k' }, T('AP 数量', 'APs')), E('span', {}, String(st.aps || list.length || 0))
				]))
		]);

		/* —— 工具条 —— */
		const btnCheck = E('button', { 'class': 'btn cbi-button', click: ui.createHandlerFn(this, 'doCheck') }, T('漂移检查', 'Check drift'));
		const btnHeal  = E('button', { 'class': 'btn cbi-button', click: ui.createHandlerFn(this, 'doSelfheal') }, T('一键自愈', 'Self-heal'));
		const btnRef   = E('button', { 'class': 'btn cbi-button', click: ui.createHandlerFn(this, 'refresh') }, T('刷新', 'Refresh'));
		const toolbar = E('div', { 'class': 'card td-toolbar' }, [ btnRef, btnCheck, btnHeal ]);

		/* —— AP 台账表（58b 定稿列：名称/SSID/用户数/IP/MAC/状态/型号/上线时间/运行时间/操作） —— */
		const tbody = E('tbody', { id: 'apm-tbody' });
		const table = E('table', { 'class': 'table' }, [
			E('thead', {}, E('tr', {}, [
				E('th', {}, T('名称', 'Name')),
				E('th', {}, T('SSID', 'SSID')),
				E('th', {}, T('用户数', 'Users')),
				E('th', {}, T('IP', 'IP')),
				E('th', {}, T('MAC', 'MAC')),
				E('th', {}, T('状态', 'State')),
				E('th', {}, T('型号', 'Model')),
				E('th', {}, T('上线时间', 'Since')),
				E('th', {}, T('运行时间', 'Uptime')),
				E('th', {}, T('操作', 'Action'))
			])),
			tbody
		]);
		const tableCard = E('div', { 'class': 'card' }, [ E('h2', {}, T('AP 台账', 'AP inventory')), table ]);

		for (const a of list)
			tbody.appendChild(this.row(a));

		if (!list.length)
			tbody.appendChild(E('tr', {}, E('td', { colspan: '10', 'class': 'td-mute' },
				T('暂无被管 AP：请确认 AP 已上电并接入本机 LAN。', 'No managed APs yet.'))));

		/* —— 配置弹层挂载点 —— */
		const modalHost = E('div', { id: 'apm-modal-host' });

		return E('div', { 'class': 'bingo-page' }, [ head, toolbar, tableCard, modalHost ]);
	},

	row(a) {
		const self = this;
		const tr = E('tr', { 'data-sn': a.sn });
		/* 名称（SN 作 title 提示完整序列号） */
		tr.appendChild(E('td', { title: a.sn || '' }, a.name || a.sn || '--'));
		/* SSID：主人网络/访客网络/物联网 分组小标签 */
		const sCell = E('td', {});
		const grpDef = [
			['main', T('主人', 'Main'), 'td-tag-main'],
			['guest', T('访客', 'Guest'), 'td-tag-guest'],
			['iot', T('物联网', 'IoT'), 'td-tag-iot']
		];
		if (a.ssid && typeof a.ssid === 'object') {
			for (const [g, label, cls] of grpDef) {
				for (const s of (a.ssid[g] || [])) {
					sCell.appendChild(E('span', { 'class': 'td-tag ' + cls }, label + ':' + s));
					sCell.appendChild(document.createTextNode(' '));
				}
			}
		}
		if (!sCell.childNodes.length) sCell.textContent = '--';
		tr.appendChild(sCell);
		/* 用户数（在线客户端总数） */
		tr.appendChild(E('td', {}, a.clients != null ? String(a.clients) : '--'));
		tr.appendChild(E('td', { 'class': 'td-mono' }, a.ip || '--'));
		tr.appendChild(E('td', { 'class': 'td-mono td-dim' }, a.mac || '--'));
		tr.appendChild(E('td', {}, a.online ? T('在线', 'online') : T('离线', 'offline')));
		tr.appendChild(E('td', { 'class': 'td-dim' }, a.model || '--'));
		/* 上线时间 = WAP 正常连接到 WAC 的时刻（绝对时间） */
		tr.appendChild(E('td', {}, a.online_ts ? new Date(a.online_ts * 1000).toLocaleString() : '--'));
		tr.appendChild(E('td', {}, fmtUp(a.uptime)));
		const ops = E('td', {});
		const btn = E('button', { 'class': 'btn cbi-button', click: ui.createHandlerFn(self, 'openCfg', a.sn) }, T('配置 Wi-Fi', 'Configure Wi-Fi'));
		ops.appendChild(btn);
		tr.appendChild(ops);
		this._rows[a.sn] = { tr: tr, data: a };
		return tr;
	},

	refresh(ev) {
		return window.location.reload();
	},

	/* 漂移检查：check 后逐行刷新 drift 列 */
	doCheck(ev) {
		return callCheck().then(L.bind(function(res) {
			const rows = (res && res.aps) || [];
			for (const r of rows) {
				const row = this._rows[r.sn];
				if (row) {
					const td2 = row.tr.children[3];
					td2.textContent = driftLabel(r.drift);
					td2.className = driftClass(r.drift);
				}
			}
			ui.addNotification(null, E('p', {}, T('漂移检查完成。', 'Drift check done.')), 'info');
		}, this)).catch(function(e) {
			ui.addNotification(null, E('p', {}, T('漂移检查失败：', 'Check failed: ') + (e && e.message || e)), 'error');
		});
	},

	/* 一键自愈：selfheal 异步，提示后延迟刷新 */
	doSelfheal(ev) {
		return callHeal().then(L.bind(function(res) {
			const rep = (res && res.repaired) || [];
			const n = rep.filter(r => r.action == 'accepted').length;
			ui.addNotification(null, E('p', {},
				T('已提交 %d 台漂移 AP 的后台修复（config 慢命令，约 1–3 分钟），稍后点「刷新」查看台账。', '%d drifted APs queued for background repair; refresh later.').format(n)), 'info');
		}, this)).catch(function(e) {
			ui.addNotification(null, E('p', {}, T('自愈提交失败：', 'Self-heal failed: ') + (e && e.message || e)), 'error');
		});
	},

	/* 单 AP Wi-Fi 配置弹层：表单 → adopt {sn, payload} */
	openCfg(sn, ev) {
		const row = this._rows[sn];
		if (row && !row.data.online)
			ui.addNotification(null, E('p', {}, T('该 AP 当前离线，配置将在其上线后由补推/自愈链路送达。', 'AP offline; config will arrive via queue/self-heal.')), 'warning');

		const f = {
			ssid2g: E('input', { 'class': 'cbi-input-text', value: '', placeholder: T('2.4G 名称', '2.4G SSID') }),
			key2g:  E('input', { 'class': 'cbi-input-text', type: 'password', placeholder: T('2.4G 密码', '2.4G key') }),
			chan2g: E('select', { 'class': 'cbi-input-select' },
				['auto','1','6','11'].map(c => E('option', { value: c, selected: c == 'auto' ? 'selected' : null }, c))),
			ssid5g: E('input', { 'class': 'cbi-input-text', placeholder: T('5G 名称', '5G SSID') }),
			key5g:  E('input', { 'class': 'cbi-input-text', type: 'password', placeholder: T('5G 密码', '5G key') }),
			chan5g: E('select', { 'class': 'cbi-input-select' },
				['auto','36','40','44','48','149','153','157','161'].map(c => E('option', { value: c, selected: c == 'auto' ? 'selected' : null }, c)))
		};
		const grid = (label, ...els) => E('div', { 'class': 'td-item' }, [ E('span', { 'class': 'td-k' }, label), ...els ]);
		const body = E('div', {}, [
			grid(T('2.4G SSID'), f.ssid2g), grid(T('2.4G 密码'), f.key2g), grid(T('2.4G 信道'), f.chan2g),
			grid(T('5G SSID'), f.ssid5g), grid(T('5G 密码'), f.key5g), grid(T('5G 信道'), f.chan5g),
			E('p', { 'class': 'td-dim' }, T('下发后 AP 约 15–90s 收敛（mtwifi 重载+校验），以台账指纹与空口为准。', 'Converges in 15–90s after dispatch.'))
		]);

		ui.showModal(T('配置 Wi-Fi：', 'Configure Wi-Fi: ') + sn, [
			body,
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, T('取消', 'Cancel')),
				E('button', { 'class': 'btn cbi-button-positive important', click: ui.createHandlerFn(this, 'doAdopt', [sn, f]) }, T('保存并下发', 'Dispatch'))
			])
		]);
	},

	doAdopt(sn, f, ev) {
		const b = { ssid2g: f.ssid2g.value, key2g: f.key2g.value, chan2g: f.chan2g.value,
		            ssid5g: f.ssid5g.value, key5g: f.key5g.value, chan5g: f.chan5g.value };
		if (!b.ssid2g && !b.ssid5g) {
			ui.addNotification(null, E('p', {}, T('至少填写一个频段的 Wi-Fi 名称。', 'Fill at least one SSID.')), 'error');
			return;
		}
		if ((b.ssid2g && b.key2g.length < 8) || (b.ssid5g && b.key5g.length < 8)) {
			ui.addNotification(null, E('p', {}, T('WPA2 密码至少 8 位。', 'WPA2 key needs ≥8 chars.')), 'error');
			return;
		}
		return callAdopt(sn, buildPayload(b)).then(function(res) {
			ui.hideModal();
			ui.addNotification(null, E('p', {},
				T('已下发（%s）。AP 后台执行 claim+config，稍后刷新台账核对配置指纹。', 'Dispatched (%s); verify via inventory refresh later.').format((res && res.code) || '?')), 'info');
		}).catch(function(e) {
			ui.hideModal();
			ui.addNotification(null, E('p', {}, T('下发失败：', 'Dispatch failed: ') + (e && e.message || e)), 'error');
		});
	},

	handleSaveApply: null,
	add() {}
});
