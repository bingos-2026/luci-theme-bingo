'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require fs';
'require bingo.common as td';

/* 网络模式页 —— 网络 → 模式（网络分组第一项）。
 * r150 定版：只保留 路由 / AP 两种模式；WDS 中继与万能中继已包含在「Wi-Fi → 中继」页面（admin/bingo/relay）。
 * 每种模式只展示自己的配置项，应用时把 network/dhcp/wireless 写到位。
 * 约定：
 *  - 模式记忆存 bingo.mode.cur（uci add 建 section，缺省按现状探测）；
 *  - 旧记忆为 relay/wisp 时本页无对应卡：探测兜底并提示去中继页，切到路由/AP 时会停用遗留 STA；
 *  - 切换回路由/AP 时 LAN 静态地址取 uci 里留存的 ipaddr（relay 只改 proto，不删字段）；
 *  - 不动 firewall：AP 只需禁用 wan 接口，区域配置留在原地即可生效；
 *  - 应用走 LuCI 原生管道：uci.set/unset → save → apply(120, false)。 */

const T = td.T, esc = td.esc;

const MODES = [
	{ id: 'router', icon: 'globe',  label: T('路由', 'Router'),
	  desc: T('WAN 口接光猫/上级路由，本机 NAT 出网（默认）', 'Wired WAN uplink with NAT (default)') },
	{ id: 'ap',     icon: 'devices', label: T('AP', 'Access Point'),
	  desc: T('有线桥接入上级网络，LAN/WAN 口均为局域网口', 'Bridge into the upstream network; LAN/WAN ports all act as LAN') }
];

function asList(v) {
	if (Array.isArray(v)) return v;
	return v ? String(v).split(/\s+/) : [];
}

/* 按现状探测模式（bingo.mode.cur 缺省时兜底）：STA 存活则视为中继类（本页不管理，见中继页） */
function detectMode(network, stas) {
	const ports = asList(network['@device[0]'] ? network['@device[0]'].ports : []);
	const wan = network.wan || {};
	const sta = (stas || []).find(s => s.mode == 'sta' && s['.name'] != 'wwan' && s.disabled != '1');
	if (sta) {
		const nets = asList(sta.network);
		if (nets.indexOf('lan') > -1 || nets.indexOf('wwan') > -1) return 'relay';
		if (nets.indexOf('wan') > -1) return 'wisp';
	}
	if (wan.disabled == '1' && ports.indexOf('wan') > -1) return 'ap';
	return 'router';
}

return view.extend({
	load() {
		/* 物理端口自适应（20261213 用户报障修复：lan3 被 ports([lan1,lan2]) 硬编码丢桥）——
		 * 从 board.json 摸清本机实际端口集，apply 时过滤（WR3000K_V2 lan1-3+wan 端口自适应）*/
		return L.resolveDefault(fs.read('/etc/board.json'), null).then((txt) => {
			try {
				const bn = (JSON.parse(txt || '{}').network || {});
				/* board.json 结构：network.lan.ports=[lan1..] 数组 + network.wan.ports=['wan'] */
				this._physPorts = ((bn.lan || {}).ports || []).concat((bn.wan && bn.wan.ports) || ['wan']);  /* board.json 的 wan 段无 ports 字段，兜底 'wan' */
			} catch (e) { this._physPorts = null; }
			/* STA/radio 探测改走 ubus（wifiInfo→network.wireless status）：LuCI uci.load 存在并发缓存竞态，
			 * wireless 包会被标记为「已加载空态」导致 sections 读空（20261211 实锤 sta=[]）。
			 * uci.load('wireless') 保留用于写路径（apply 时 uci.set 需要），读路径一律 ubus。 */
			const wlSt = L.resolveDefault(td.wifiInfo(), null);
			return L.resolveDefault(uci.load(['network', 'wireless', 'dhcp', 'bingo', 'firewall']), null).then(() => wlSt).then(wifi => {
			const radios = (wifi || {}).radios || {};
			const stas = [];
			Object.keys(radios).forEach(rn => {
				((radios[rn] || {}).interfaces || []).forEach(i => {
					const c = (i && i.config) || {};
					/* STA 探测只服务于模式识别（中继类移交中继页），停用段不算数 */
					if (c.mode == 'sta')
						stas.push({ '.name': i.section, device: rn, mode: 'sta', network: Array.isArray(c.network) ? c.network : String(c.network || '').split(' '), disabled: c.disabled });
				});
			});
			/* 模式记忆：旧 relay/wisp 记忆保留原值（本页无对应卡，页面会提示去中继页）；
			 * 缺省时按现状探测 */
			const saved = (uci.get('bingo', 'mode', 'cur') || '');
			const mode = saved || detectMode({ 'wan': uci.get('network', 'wan'), '@device[0]': uci.get('network', '@device[0]') }, stas);
			const lan = uci.get('network', 'lan') || {};
			const wan = uci.get('network', 'wan') || {};
			const curDns = Array.isArray(wan.dns) ? wan.dns : (wan.dns ? [ wan.dns ] : []);
			return {
				mode: mode,
				legacy: (mode != 'router' && mode != 'ap'),
				lan: lan, wan: wan,
				dhcpIgnore: uci.get('dhcp', 'lan', 'ignore') == '1',
				curDns: curDns
			};
			});
		});
	},

	render(data) {
		const self = this;
		const cur = data.mode;

		/* ---- 模式卡片（路由 / AP） ---- */
		const cards = [];
		this._modeEls = {};
		for (const m of MODES) {
			const card = E('div', { 'class': 'md-card', 'data-mode': m.id, 'tabindex': '0' }, [
				E('div', { 'class': 'md-card-head' }, [
					E('span', { 'class': 'md-dot' }),
					E('strong', {}, [m.label]),
					E('span', { 'class': 'md-cur' }, [cur == m.id ? T('当前', 'Current') : ''])
				]),
				E('p', {}, [m.desc])
			]);
			card.addEventListener('click', () => self.select(m.id));
			card.addEventListener('keydown', ev => { if (ev.key == 'Enter') self.select(m.id); });
			cards.push(card);
			this._modeEls[m.id] = card;
		}

		/* ---- 路由模式：WAN 联网方式（口径与互联网页一致） ---- */
		const wan = data.wan;
		const proto = E('select', { id: 'md-proto', 'class': 'net-i' }, [
			E('option', { value: 'dhcp' }, [T('自动获取（DHCP）', 'Automatic (DHCP)')]),
			E('option', { value: 'pppoe' }, [T('宽带拨号（PPPoE）', 'PPPoE dial-up')]),
			E('option', { value: 'static' }, [T('手动指定（Static）', 'Manual (Static IP)')])
		]);
		proto.value = wan.proto || 'dhcp';

		const fld = (id, label, value, type) =>
			E('div', { 'class': 'net-f' }, [
				E('label', { 'for': id }, [label]),
				E('input', { id: id, 'class': 'net-i', type: type || 'text', value: value || '' })
			]);

		const pp = E('div', { 'class': 'net-grp' }, [
			fld('md-pppoe-user', T('宽带账号', 'ISP username'), wan.username),
			fld('md-pppoe-pass', T('宽带密码', 'ISP password'), wan.password, 'password')
		]);
		const st = E('div', { 'class': 'net-grp' }, [
			fld('md-st-ip', T('IP 地址', 'IPv4 address'), wan.ipaddr),
			fld('md-st-mask', T('子网掩码', 'Subnet mask'), wan.netmask || '255.255.255.0'),
			fld('md-st-gw', T('网关', 'Gateway'), wan.gateway)
		]);

		const dnsMode = E('select', { id: 'md-dns-mode', 'class': 'net-i' }, [
			E('option', { value: 'auto' }, [T('自动获取 DNS 服务器', 'Automatic (from ISP)')]),
			E('option', { value: 'manual' }, [T('手动指定 DNS 服务器', 'Manual')])
		]);
		dnsMode.value = data.curDns.length ? 'manual' : 'auto';
		const dns1 = E('input', { id: 'md-dns1', 'class': 'net-i', type: 'text', value: data.curDns[0] || '', placeholder: T('如 223.5.5.5', 'e.g. 223.5.5.5') });
		const dns2 = E('input', { id: 'md-dns2', 'class': 'net-i', type: 'text', value: data.curDns[1] || '', placeholder: T('如 114.114.114.114', 'e.g. 114.114.114.114') });
		const dnsManual = E('div', { 'class': 'net-grp' }, [
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-dns1' }, [T('主 DNS 服务器', 'Primary DNS')]), dns1]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-dns2' }, [T('次 DNS 服务器', 'Secondary DNS')]), dns2])
		]);
		const dnsRow = E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-dns-mode' }, [T('DNS 服务器', 'DNS servers')]), dnsMode]);

		const syncRouter = () => {
			const p = proto.value;
			pp.style.display = (p == 'pppoe') ? '' : 'none';
			st.style.display = (p == 'static') ? '' : 'none';
			dnsRow.style.display = (p == 'static') ? 'none' : '';
			dnsManual.style.display = (p == 'static' || dnsMode.value == 'manual') ? '' : 'none';
		};
		proto.addEventListener('change', syncRouter);
		dnsMode.addEventListener('change', syncRouter);
		syncRouter();

		const routerCfg = E('div', { 'class': 'md-cfg', 'id': 'md-cfg-router' }, [
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-proto' }, [T('联网方式', 'Connection method')]), proto]),
			pp, st, dnsRow, dnsManual
		]);

		/* ---- AP 模式：本机地址自动获取/手动指定（20261212 用户定案：AP 也支持 DHCP）----
		 * 自动获取：lan 走 proto dhcp，地址由上级路由分配（DHCP 服务仍关，客户端由上级分配）；
		 * 手动指定：lan 保持静态 IP/掩码/网关/DNS。 */
		const lan = data.lan;
		const apMode = E('select', { id: 'md-ap-mode', 'class': 'net-i' }, [
			E('option', { value: 'auto' }, [T('自动获取（DHCP）', 'Automatic (DHCP)')]),
			E('option', { value: 'static' }, [T('手动指定（Static）', 'Manual (Static IP)')])
		]);
		/* 回显：lan.proto==dhcp → auto；否则 static（默认 static，保持旧口径 192.168.1.1） */
		/* 默认自动获取（20261213 用户定案）：AP 模式本机地址无条件默认 DHCP，手动指定由用户自行切换 */
		apMode.value = 'auto';
		/* DNS 服务器下拉（与路由模式同口径）：DHCP 时可选自动/手动，static 恒手动 */
		const apDnsMode = E('select', { id: 'md-ap-dns-mode', 'class': 'net-i' }, [
			E('option', { value: 'auto' }, [T('自动获取 DNS 服务器', 'Automatic (from upstream)')]),
			E('option', { value: 'manual' }, [T('手动指定 DNS 服务器', 'Manual')])
		]);
		apDnsMode.value = (Array.isArray(lan.dns) ? lan.dns.length : (lan.dns ? 1 : 0)) ? 'manual' : 'auto';
		const apDnsRow = E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-dns-mode' }, [T('DNS 服务器', 'DNS servers')]), apDnsMode]);
		const apDnsManual = E('div', { 'class': 'net-grp', id: 'md-ap-dns-manual' }, [
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-dns1' }, [T('主 DNS 服务器', 'Primary DNS')]),
				E('input', { id: 'md-ap-dns1', 'class': 'net-i', type: 'text', value: (Array.isArray(lan.dns) ? lan.dns[0] : (lan.dns || '')), placeholder: T('如 223.5.5.5', 'e.g. 223.5.5.5') })]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-dns2' }, [T('次 DNS 服务器', 'Secondary DNS')]),
				E('input', { id: 'md-ap-dns2', 'class': 'net-i', type: 'text', value: (Array.isArray(lan.dns) ? lan.dns[1] : ''), placeholder: T('如 114.114.114.114', 'e.g. 114.114.114.114') })])
		]);
		const apAddr = E('div', { 'class': 'net-grp', id: 'md-ap-addr' }, [
			/* 切手动指定：输入框留空，占位提示词给推荐值（20261210 用户定稿：
			 * 本机 IP 192.168.1.2 / 掩码 255.255.255.0 / 网关 192.168.1.1）；
			 * 已有静态配置仍按值回显 */
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-ip' }, [T('本机 IP 地址', 'Device IPv4 address')]),
				E('input', { id: 'md-ap-ip', 'class': 'net-i', type: 'text', value: lan.ipaddr || '', placeholder: T('如 192.168.1.2', 'e.g. 192.168.1.2') })]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-mask' }, [T('子网掩码', 'Subnet mask')]),
				E('input', { id: 'md-ap-mask', 'class': 'net-i', type: 'text', value: lan.netmask || '', placeholder: '255.255.255.0' })]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-gw' }, [T('网关', 'Gateway')]),
				E('input', { id: 'md-ap-gw', 'class': 'net-i', type: 'text', value: lan.gateway || '', placeholder: T('如 192.168.1.1', 'e.g. 192.168.1.1') })])
		]);
		/* 显隐同步：static 时 DNS 恒手动（下拉隐藏）；DHCP 时按 DNS 下拉显隐手动输入（20261217 补齐：与路由模式同口径） */
		const syncApMode = () => {
			apAddr.style.display = (apMode.value == 'static') ? '' : 'none';
			apDnsRow.style.display = (apMode.value == 'static') ? 'none' : '';
			apDnsManual.style.display = (apMode.value == 'static' || apDnsMode.value == 'manual') ? '' : 'none';
		};
		apMode.addEventListener('change', syncApMode);
		apDnsMode.addEventListener('change', syncApMode);
		syncApMode();

		const apCfg = E('div', { 'class': 'md-cfg', 'id': 'md-cfg-ap' }, [
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-mode' }, [T('本机地址', 'Device address')]), apMode]),
			apAddr, apDnsRow, apDnsManual
		]);

		/* 页面唯一注（一页一注）：全部参数说明合并，随工作模式切换内容 */
		const pageNote = E('p', { 'class': 'md-note', id: 'md-page-note' });
		const routerNote = () => td.note(pageNote, [
			T('路由模式-联网方式：WAN 口按所选方式联网（PPPoE 拨号 / 静态 IP / DHCP 自动获取），参数与「互联网」页一致。', 'Router - connection method: the WAN port connects with the chosen method (PPPoE / static IP / DHCP), same parameters as the Internet page.')
		]);
		const apNote = () => td.note(pageNote, [
			T('AP 模式-切换时同时恢复：LAN 静态地址（沿用上次设置）。', 'AP mode - also restores on switch: the static LAN address (as previously set).'),
			T('本机 DHCP 服务关闭，客户端地址由上级路由分配。', 'The built-in DHCP server is off; clients get addresses from the upstream router.'),
			T('上级网线可接任一网口（含 WAN 口），所有网口均为局域网口。', 'The upstream cable can plug into any port (including WAN); all ports act as LAN ports.')
		]);
		const legacyNote = () => td.note(pageNote, [
			T('设备当前处于中继模式。中继相关设置已移至「Wi-Fi → 中继」页面，本页仅提供路由 / AP 模式。', 'This device is in repeater mode. Repeater settings live on the Wi-Fi → Repeater page; only Router / AP modes are available here.')
		]);

		/* ---- 显隐与选中态 ---- */
		const cfgs = { router: routerCfg, ap: apCfg };
		this._curMode = cur;
		const paint = () => {
			for (const id in cfgs) {
				cfgs[id].style.display = (id == self._curMode) ? '' : 'none';
				self._modeEls[id].classList.toggle('md-on', id == self._curMode);
			}
			if (self._curMode == 'ap') apNote();
			else if (self._curMode == 'router') routerNote();
			else legacyNote();   /* 旧中继记忆/探测：无对应卡，提示去中继页 */
		};
		this.select = (id) => {
			if (id == self._curMode) return;
			self._curMode = id;
			paint();
		};

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' },
			[T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));

		const root = E('div', { 'class': 'td-mode' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('工作模式', 'Operation Mode')]),
				E('small', {}, [T('选择整机的工作模式，点击保存并应用后生效。无线中继请使用「Wi-Fi → 中继」页面。', 'Pick how the device works, then save and apply to take effect. For wireless repeating use the Wi-Fi → Repeater page.')])
			]),
			E('div', { 'class': 'md-grid' }, cards),
			routerCfg, apCfg,
			pageNote,
			applyBtn,
			E('div', { id: 'md-result' })
		]);
		paint();
		return root;
	},

	/* ---- 应用：按模式把 network / dhcp / wireless 写到位（路由 / AP） ---- */
	apply() {
		const mode = this._curMode;
		const prev = this._savedMode || (uci.get('bingo', 'mode', 'cur') || 'router');
		const lanSet = {}, lanDel = [];
		const dhcpSet = {}, dhcpDel = [];
		const wanOn = (name, on) => uci.set('network', name, 'disabled', on ? '0' : '1');
		const ports = (list) => {
				if (Array.isArray(this._physPorts) && this._physPorts.length)
					list = list.filter(p => this._physPorts.indexOf(p) > -1);
				uci.set('network', '@device[0]', 'ports', list);
			};
			/* 桥端口集动态构建（20261213 用户定案：所有模式 lan 全部进桥，AP 额外 wan 入桥） */
			const lanN = (this._physPorts || ['lan1','lan2']).filter(p => /^lan\d+$/.test(p));


		/* LAN 默认静态口径：relay 只改 proto，静态字段保留，切回来即恢复 */
		const lanStatic = () => {
			lanSet.proto = 'static';
			lanSet.ipaddr = uci.get('network', 'lan', 'ipaddr') || '192.168.1.1';
			lanSet.netmask = uci.get('network', 'lan', 'netmask') || '255.255.255.0';
			lanDel.push('gateway');
			dhcpSet.ignore = '0';
			dhcpSet.ra = 'server';
			dhcpSet.ra_slaac = '1';
		};

		/* 停用遗留中继 STA 段（从旧中继模式切回路由/AP 时回收；段配置保留不删，与 20261212 定案一致） */
		const staOff = () => {
			for (const n of [ 'wds_sta', 'wisp_sta', 'mode_sta' ]) {
				if (uci.get('wireless', n)) {
					uci.set('wireless', n, 'disabled', '1');
					uci.unset('wireless', n, 'wds');   /* 真桥 WDS 标志回收 */
				}
			}
		};
		/* 独立 wwan/relay_bridge 辅助（与 relay.js 同口径，20261208 定稿）
		 * 20261212 用户定案：辅助接口段配置保留只停用（disabled=1），不删除——
		 * 切回中继时 proto/ipaddr/网关/DNS 原样恢复 */
		const dropAuxIfaces = () => {
			if (uci.get('network', 'wwan')) uci.set('network', 'wwan', 'disabled', '1');
			if (uci.get('network', 'relay_bridge')) uci.set('network', 'relay_bridge', 'disabled', '1');
			uci.sections('firewall', 'zone').forEach(z => {
				if (z.name != 'wan') return;
				const nets = asList(uci.get('firewall', z['.name'], 'network'));
				if (nets.indexOf('wwan') > -1)
					uci.set('firewall', z['.name'], 'network', nets.filter(n => n != 'wwan'));
			});
		};

		let ok = true;
		if (mode == 'router') {
			/* WAN 口独占：与向导/互联网页同口径（metric=10） */
			const p = document.getElementById('md-proto').value;
			const wSet = { proto: p, metric: '10' }, wDel = [ 'disabled' ];
			if (p == 'pppoe') {
				const user = document.getElementById('md-pppoe-user').value;
				if (!user) { td.toast(T('请填写宽带账号', 'Please enter the ISP username')); return; }
				wSet.username = user;
				const pwd = document.getElementById('md-pppoe-pass').value;
				if (pwd) wSet.password = pwd; else wDel.push('password');
				wDel.push('ipaddr', 'netmask', 'gateway');
			} else if (p == 'static') {
				const ip = document.getElementById('md-st-ip').value;
				const gw = document.getElementById('md-st-gw').value;
				if (!ip || !gw) { td.toast(T('请填写 IP 地址和网关', 'Please enter the IPv4 address and gateway')); return; }
				wSet.ipaddr = ip;
				wSet.netmask = document.getElementById('md-st-mask').value;
				wSet.gateway = gw;
				wDel.push('username', 'password');
			} else {
				wDel.push('username', 'password', 'ipaddr', 'netmask', 'gateway');
			}
			/* DNS：static 恒手动；其余走自动/手动选择器 */
			const manualDns = (p == 'static') || document.getElementById('md-dns-mode').value == 'manual';
			if (manualDns) {
				const d1 = document.getElementById('md-dns1').value.trim();
				const d2 = document.getElementById('md-dns2').value.trim();
				if (d1 || d2) { wSet.dns = [d1, d2].filter(v => v); if (p != 'static') wSet.peerdns = '0'; }
				else if (p != 'static') { td.toast(T('请至少填写一条 DNS，或选回自动获取', 'Enter at least one DNS, or switch back to automatic')); return; }
				else wDel.push('dns');
			} else {
				wDel.push('dns', 'peerdns');
			}
			ports(lanN);
			wanOn('wan', true); wanOn('wan6', true);
			lanStatic();
			dropAuxIfaces();
			staOff();
			for (const k in wSet) uci.set('network', 'wan', k, wSet[k]);
			for (const o of wDel) uci.unset('network', 'wan', o);
		}
		else if (mode == 'ap') {
			ports(lanN.concat('wan'));
			wanOn('wan', false); wanOn('wan6', false);
			if (document.getElementById('md-ap-mode').value == 'auto') {
				/* 自动获取：lan 走 DHCP，地址由上级路由分配（清静态字段，切回时 router 分支会重写）；
				 * DNS 走下拉（20261217 补齐）：自动=清 dns/peerdns 由上级 DHCP 下发，手动=覆盖并 peerdns=0 */
				lanSet.proto = 'dhcp';
				lanDel.push('ipaddr', 'netmask', 'gateway');
				if (document.getElementById('md-ap-dns-mode').value == 'manual') {
					const a1 = document.getElementById('md-ap-dns1').value.trim();
					const a2 = document.getElementById('md-ap-dns2').value.trim();
					if (a1 || a2) { lanSet.dns = [a1, a2].filter(v => v); lanSet.peerdns = '0'; }
					else { td.toast(T('请至少填写一条 DNS，或选回自动获取', 'Enter at least one DNS, or switch back to automatic')); return; }
				} else {
					lanDel.push('dns', 'peerdns');
				}
			} else {
				const ip = document.getElementById('md-ap-ip').value.trim();
				if (!ip) { td.toast(T('请填写本机 IP 地址', 'Please enter the device IP')); return; }
				lanSet.proto = 'static';
				lanSet.ipaddr = ip;
				lanSet.netmask = document.getElementById('md-ap-mask').value.trim() || '255.255.255.0';
				const gw = document.getElementById('md-ap-gw').value.trim();
				if (gw) lanSet.gateway = gw; else lanDel.push('gateway');
				/* static 恒手动（下拉已隐藏，读手动输入框） */
				const a1 = document.getElementById('md-ap-dns1').value.trim();
				const a2 = document.getElementById('md-ap-dns2').value.trim();
				if (a1 || a2) lanSet.dns = [a1, a2].filter(v => v); else lanDel.push('dns');
				lanDel.push('peerdns');
			}
			/* AP 模式 DHCP 服务恒关，客户端地址由上级路由分配 */
			dhcpSet.ignore = '1';
			dhcpSet.ra = 'server'; dhcpSet.ra_slaac = '1';
			dropAuxIfaces();
			staOff();
		}
		else {
			/* 旧中继记忆下未选卡即点应用：不写任何配置 */
			td.toast(T('请先选择路由或 AP 模式', 'Pick Router or AP first'));
			return;
		}

		if (!ok) return;

		return uci.load(['network', 'dhcp', 'wireless', 'bingo', 'firewall']).then(() => {
			for (const k in lanSet) uci.set('network', 'lan', k, lanSet[k]);
			for (const o of lanDel) uci.unset('network', 'lan', o);
			for (const k in dhcpSet) uci.set('dhcp', 'lan', k, dhcpSet[k]);
			for (const o of dhcpDel) uci.unset('dhcp', 'lan', o);
			/* 模式记忆：bingo.mode 具名段 */
			if (!uci.get('bingo', 'mode')) uci.add('bingo', 'net', 'mode');
			uci.set('bingo', 'mode', 'cur', mode);

			return uci.save().then(() => uci.apply(150, false)).then(() => {
				/* 刷新「未保存的配置」徽标：以服务端 uci.changes() 为准（与其他页面同口径） */
				try { td.refreshChangesIndicator(); window.setTimeout(() => td.refreshChangesIndicator(), 1500); } catch (e) {}
				const box = document.getElementById('md-result');
				this._savedMode = mode;
				const tip = (mode == 'ap')
					? T('已切换为 AP。请按配置的本机 IP 重新登录管理页。', 'Switched to AP. Sign in again at the device IP you configured.')
					: T('已切换并应用。', 'Switched and applied.');
				box.innerHTML = '<div class="alert-message info"><h4>' + esc(tip) + '</h4></div>';
			}).catch(e => {
				td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e));
			});
		});
	}
});
