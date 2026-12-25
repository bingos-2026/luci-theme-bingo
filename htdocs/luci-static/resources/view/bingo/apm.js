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
/* 58d：check/selfheal 已撤出 UI——wacd 周期自动化接管，页面不再直调 */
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
/* 58j：协议+带宽 → mtwifi hwmode+htmode 组合（agent r9 起支持 hwmode 下发） */
function buildPayload(b) {
	const ht = (base, bw) => base + bw;   // HE/HT/VHT + 20/40/80/160
	const mk = (band, proto, bw, legacy) => {
		const r = { band: band, channel: b['chan' + band] || 'auto', txpower: b['pwr' + band] || '100' };
		if (legacy) return r;                       // 纯 legacy（11g/11a）：删 htmode，hwmode 保持基础
		r.hwmode = band == '2g' ? '11g' : '11a';
		r.htmode = ht(proto == '11ax' ? 'HE' : (proto == '11ac' ? 'VHT' : 'HT'), bw);
		return r;
	};
	const p2 = b['proto2g'], p5 = b['proto5g'];
	return JSON.stringify({ radio: [
		mk('2g', p2, b['bw2g'] || '20', p2 == '11g'),
		mk('5g', p5, b['bw5g'] || '80', p5 == '11a')
	] });   // 58j：wlan 不传 → agent 纯射频调整，受管 SSID 保持不动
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

		/* —— 顶部卡（58k 定案：去掉 AP 数量卡片，说明文案并入主卡标题下） —— */
		const head = E('div', { 'class': 'card td-card td-tablecard' }, [
			E('h2', {}, T('AP 管理', 'AP Manager')),
			E('p', { 'class': 'td-dim' }, T('这里可以看到所有路由器/AP 的在线状态。点「配置」可以直接修改它的 Wi-Fi 射频和上网参数，改完点「保存并下发」就会自动应用到设备上，无需到设备旁边操作。', 'See all APs here. Tap Configure to change Wi-Fi radio and network settings, then Dispatch to apply remotely.'))
		]);

		/* —— 工具条（58d 定案：漂移检查/自愈为 WAC↔WAP 内部自动机制，不暴露按钮；保留刷新） —— */
		/* 58q7：全站统一分页——每页条数下拉入工具条，表格右下角分页条 */
		this.pager = td.makePager({ onChange: () => this.paint() });
		const btnRef   = E('button', { 'class': 'btn cbi-button', click: ui.createHandlerFn(this, 'refresh') }, T('刷新', 'Refresh'));
		const toolbar = E('div', { 'class': 'card td-toolbar' }, [ btnRef ]);

		/* —— AP 表格（58b 定稿列 + 58g 去掉 SSID 列 + 58h 勾选列；58q8 结构对齐 DHCP 列表页：td-tablecard 卡内 td-pager 右下角 + td-empty-row 空态） —— */
		const tbody = E('tbody', { id: 'apm-tbody' });
		this._sel = {};
		const self = this;
		const selAll = E('input', { type: 'checkbox', id: 'apm-sel-all', change: function() {
			const on = this.checked;
			tbody.querySelectorAll('input[type=checkbox].apm-sel').forEach(cb => {
				cb.checked = on;
				self._sel[cb.dataset.sn] = on;
			});
		} });
		const table = E('table', { 'class': 'table apm-table' }, [
			E('thead', {}, E('tr', {}, [
				E('th', { 'class': 'apm-sel-col' }, selAll),
				E('th', {}, T('名称', 'Name')),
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
		// 58f：表格并入 AP 管理主卡（去掉独立「AP 列表」卡）
		// 58i：外层横向滚动容器+表格 width:100%——默认铺满整页，列多时容器滚动
		const tableWrap = E('div', { 'class': 'apm-wrap' }, [ table ]);
		const emptyRow = E('p', { 'class': 'td-empty-row', id: 'apm-empty', hidden: 'hidden' },
			T('暂无被管 AP：请确认 AP 已上电并接入本机 LAN。', 'No managed APs yet.'));
		const pagerEl = E('div', { 'class': 'td-pager', id: 'apm-pager' });
		head.appendChild(tableWrap);
		head.appendChild(emptyRow);
		head.appendChild(pagerEl);

		// 58o：本机条目恒置顶（ubus aps 顺序不保证，WAC 自身永远第一行）
		this._list = [...list].sort((a, b) => (b.self ? 1 : 0) - (a.self ? 1 : 0));
		this._tbody = tbody;
		this._pagerEl = pagerEl;
		this._emptyEl = emptyRow;
		this.pager.bindPager(pagerEl);
		this.paint();

		/* —— 配置弹层挂载点 —— */
		const modalHost = E('div', { id: 'apm-modal-host' });

		return E('div', { 'class': 'bingo-page' }, [ head, toolbar, modalHost ]);
	},

	/* 58q7：分页渲染——slice 当前页行，翻页/改每页条数重建 tbody（58q8 空态同 DHCP 页：td-empty-row 段 hidden 切换） */
	paint() {
		const tbody = this._tbody;
		tbody.innerHTML = '';
		const r = this.pager.slice(this._list);
		if (r.view.length)
			for (const a of r.view) tbody.appendChild(this.row(a));
		this._emptyEl.hidden = r.total > 0;
		this.pager.render(this._pagerEl, r);
	},

	row(a) {
		const self = this;
		const tr = E('tr', { 'data-sn': a.sn });
		/* 58h：勾选列（每行 AP 可勾选，供批量操作；全选表头联动） */
		const sel = E('input', { type: 'checkbox', 'class': 'apm-sel', 'data-sn': a.sn, change: function() {
			self._sel[a.sn] = this.checked;
		} });
		tr.appendChild(E('td', { 'class': 'apm-sel-col' }, sel));
		/* 名称（SN 作 title 提示完整序列号） */
		tr.appendChild(E('td', { title: a.sn || '' }, a.name || a.sn || '--'));
		/* 58g：SSID 列已去掉——SSID 详情在「配置 Wi-Fi」弹层与 Wi-Fi 配置页体现 */
		tr.appendChild(E('td', {}, a.clients != null ? String(a.clients) : '--'));
		tr.appendChild(E('td', { 'class': 'td-mono' }, a.ip || '--'));
		tr.appendChild(E('td', { 'class': 'td-mono td-dim' }, a.mac || '--'));
		tr.appendChild(E('td', {}, a.online ? T('在线', 'online') : T('离线', 'offline')));
		tr.appendChild(E('td', { 'class': 'td-dim' }, a.model || '--'));
		/* 上线时间 = WAP 正常连接到 WAC 的时刻（绝对时间） */
		tr.appendChild(E('td', {}, a.online_ts ? new Date(a.online_ts * 1000).toLocaleString() : '--'));
		tr.appendChild(E('td', {}, fmtUp(a.uptime)));
		const ops = E('td', {});
		if (!a.self) {
			const btn = E('button', { 'class': 'btn cbi-button', click: ui.createHandlerFn(self, 'openCfg', a.sn) }, T('配置', 'Configure'));
			ops.appendChild(btn);
		} else {
			/* 58o：本机 AP——配置走「主人网络/射频设置」页，不下发 adopt */
			ops.appendChild(E('span', { 'class': 'td-dim' }, T('本机', 'Local')));
		}
		tr.appendChild(ops);
		this._rows[a.sn] = { tr: tr, data: a };
		return tr;
	},

	refresh(ev) {
		return window.location.reload();
	},

	/* 58d：doCheck/doSelfheal 已删——漂移检查与自愈由 wacd 周期自动化（tick 每 300s 扫描、600s 防抖），
	 * 用户不参与；台账 drift 列保留展示（信息可见） */

	/* 单 AP 配置弹层（58j 定案：仅射频高级配置——协议/带宽/信道/功率，SSID 由 Wi-Fi 配置页管） */
	openCfg(sn, ev) {
		const row = this._rows[sn];
		if (row && !row.data.online)
			ui.addNotification(null, E('p', {}, T('该 AP 当前离线，配置将在其上线后由补推/自愈链路送达。', 'AP offline; config will arrive via queue/self-heal.')), 'warning');

		const data = (row && row.data) || {};
		const lan = data.lan || {};
		/* 58q4：射频预填——AP 上报现态（htmode 反解 proto/bw） */
		const rf = {};
		for (const r of (data.rf || [])) rf[r.band] = r;
		const unHt = (ht, band) => {
			const up = String(ht || '').toUpperCase();
			let proto = 'HE', bw = '80';
			if (up.indexOf('HE') == 0) { proto = 'HE'; bw = up.slice(2); }
			else if (up.indexOf('VHT') == 0) { proto = 'VHT'; bw = up.slice(3); }
			else if (up.indexOf('HT') == 0) { proto = 'HT'; bw = up.slice(2); }
			else { proto = 'NOHT'; bw = '20'; }
			return { proto: proto == 'HE' ? '11ax' : proto == 'VHT' ? '11ac' : proto == 'HT' ? '11n' : (band == '2g' ? '11g' : '11a'), bw: bw };
		};
		const r2g = rf['2g'] || {}, r5g = rf['5g'] || {};
		const u2g = unHt(r2g.htmode, '2g'), u5g = unHt(r5g.htmode, '5g');
		const mkSel = (opts, def) => E('select', { 'class': 'cbi-input-select' },
			opts.map(c => E('option', { value: c, selected: c == def ? 'selected' : null }, c)));
		const f = {
			proto2g: mkSel(['11ax', '11n', '11g'], u2g.proto),
			bw2g:    mkSel(['20', '40'], u2g.bw),
			chan2g:  mkSel(['auto', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13'], r2g.channel || 'auto'),
			pwr2g:   E('input', { 'class': 'cbi-input-text', type: 'number', min: '1', max: '100', value: r2g.txpower || '100', placeholder: '1-100' }),
			proto5g: mkSel(['11ax', '11ac', '11n', '11a'], u5g.proto),
			bw5g:    mkSel(['20', '40', '80', '160'], u5g.bw),
			chan5g:  mkSel(['auto', '36', '40', '44', '48', '52', '56', '60', '64', '100', '104', '108', '112', '116', '120', '124', '128', '132', '136', '140', '149', '153', '157', '161', '165'], r5g.channel || 'auto'),
			pwr5g:   E('input', { 'class': 'cbi-input-text', type: 'number', min: '1', max: '100', value: r5g.txpower || '100', placeholder: '1-100' })
		};
		const grid = (label, ...els) => E('div', { 'class': 'td-item' }, [ E('span', { 'class': 'td-k' }, label), ...els ]);
		const bandBlock = (title, proto, bw, chan, pwr, bws) => E('div', { 'class': 'td-band' }, [
			E('h3', {}, title),
			grid(T('协议', 'Protocol'), proto),
			grid(T('带宽 (MHz)', 'Bandwidth'), bw),
			grid(T('信道', 'Channel'), chan),
			grid(T('功率 (%)', 'TX power'), pwr)
		]);
		const body = E('div', {}, []);
		/* 58q2：弹层「射频 / 网络」标签页切换 */
		const paneRF = E('div', {}, [
			bandBlock(T('2.4G 射频', '2.4G radio'), f.proto2g, f.bw2g, f.chan2g, f.pwr2g),
			bandBlock(T('5G 射频', '5G radio'), f.proto5g, f.bw5g, f.chan5g, f.pwr5g),
			E('p', { 'class': 'td-dim' }, T('功率为最大发射功率的百分比（1-100）。下发后 AP 约 15–90s 收敛，SSID 与密码保持不变。', 'Power is % of max (1-100). Converges in 15-90s; SSID/key unchanged.'))
		]);

		/* 58q：网络配置区——自动获取（只读显示当前 IP/掩码/网关/DNS）或手动指定 */
		const isDhcp = (lan.proto != 'static');
		const ro = (v) => { const e = E('input', { 'class': 'cbi-input-text', readonly: 'readonly', value: v || '--' }); e.style.background = '#f2f3f5'; e.style.color = '#8a8f99'; return e; };
		const ed = (v, ph) => E('input', { 'class': 'cbi-input-text', value: v || '', placeholder: ph || '' });
		f.netMode = mkSel([T('自动获取', 'DHCP'), T('手动指定', 'Static')], isDhcp ? T('自动获取', 'DHCP') : T('手动指定', 'Static'));
		f.lanIp = isDhcp ? ro(lan.ipaddr) : ed(lan.ipaddr);
		f.lanMask = isDhcp ? ro(lan.netmask) : ed(lan.netmask, '255.255.255.0');
		f.lanGw = isDhcp ? ro(lan.gateway) : ed(lan.gateway);
		f.lanDns1 = isDhcp ? ro(lan.dns1) : ed(lan.dns1);
		f.lanDns2 = isDhcp ? ro(lan.dns2) : ed(lan.dns2);
		const netFields = [f.lanIp, f.lanMask, f.lanGw, f.lanDns1, f.lanDns2];
		const netBlock = E('div', { 'class': 'td-band' }, [
			E('h3', {}, T('网络配置', 'Network')),
			grid(T('获取方式', 'Mode'), f.netMode),
			grid(T('IP 地址', 'IP address'), ...netFields.slice(0, 1)),
			grid(T('子网掩码', 'Netmask'), ...netFields.slice(1, 2)),
			grid(T('网关', 'Gateway'), ...netFields.slice(2, 3)),
			grid(T('主 DNS', 'Primary DNS'), ...netFields.slice(3, 4)),
			grid(T('次 DNS', 'Secondary DNS'), ...netFields.slice(4, 5)),
			E('p', { 'class': 'td-dim' }, T('自动获取时显示当前 DHCP 获取到的地址（只读）。改错网关/IP 会触发 90s 自动回滚保护。', 'DHCP mode shows the current lease read-only. Bad static settings trigger 90s auto-rollback.'))
		]);
		/* 切换模式时只读/可编辑切换 */
		f.netMode.addEventListener('change', () => {
			const dhcp = f.netMode.value == T('自动获取', 'DHCP');
			netFields.forEach(el => { if (dhcp) { el.setAttribute('readonly', 'readonly'); } else { el.removeAttribute('readonly'); } });
		});
		const paneNet = E('div', {}, [netBlock]);
		/* tab 栏：射频 | 网络，切换 display */
		const tabNet = E('button', { 'class': 'btn' }, T('网络', 'Network'));
		const tabRF = E('button', { 'class': 'btn cbi-button-action important' }, T('射频', 'RF'));
		const tabs = E('div', { 'class': 'right', style: 'margin-bottom:8px' }, [tabNet, tabRF]);
		const showPane = (rf) => {
			paneRF.style.display = rf ? '' : 'none';
			paneNet.style.display = rf ? 'none' : '';
			tabRF.className = rf ? 'btn cbi-button-action important' : 'btn';
			tabNet.className = rf ? 'btn' : 'btn cbi-button-action important';
		};
		tabRF.addEventListener('click', () => showPane(true));
		tabNet.addEventListener('click', () => showPane(false));
		body.appendChild(tabs);
		body.appendChild(paneRF);
		body.appendChild(paneNet);
		showPane(false);  /* 58q4：默认显示网络页 */

		ui.showModal(T('AP 配置', 'AP Config'), [
			body,
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, T('取消', 'Cancel')),
				E('button', { 'class': 'btn cbi-button-positive important', click: ui.createHandlerFn(this, 'doAdopt', [sn, f]) }, T('保存并下发', 'Dispatch'))
			])
		]);
	},

	doAdopt(sn, f, ev) {
		const b = { proto2g: f.proto2g.value, bw2g: f.bw2g.value, chan2g: f.chan2g.value, pwr2g: f.pwr2g.value,
		            proto5g: f.proto5g.value, bw5g: f.bw5g.value, chan5g: f.chan5g.value, pwr5g: f.pwr5g.value };
		const p = (v, def) => { const n = parseInt(v, 10); return (n >= 1 && n <= 100) ? n : def; };
		b.pwr2g = p(b.pwr2g, 100); b.pwr5g = p(b.pwr5g, 100);
		/* 58q：网络配置随 payload 下发（lan=auto 只读展示不改动；static 带 5 字段） */
		const dhcpMode = f.netMode.value == T('自动获取', 'DHCP');
		const pl = buildPayload(b);
		if (!dhcpMode) {
			pl.lan = { mode: 'static', ipaddr: f.lanIp.value.trim(), netmask: f.lanMask.value.trim() || '255.255.255.0',
			           gateway: f.lanGw.value.trim(), dns1: f.lanDns1.value.trim(), dns2: f.lanDns2.value.trim() };
			if (!pl.lan.ipaddr) { ui.addNotification(null, E('p', {}, T('手动指定模式需要填写 IP 地址。', 'Static mode requires an IP address.')), 'error'); return; }
		}
		return callAdopt(sn, pl).then(function(res) {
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
