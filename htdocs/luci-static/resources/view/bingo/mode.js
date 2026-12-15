'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require fs';
'require bingo.common as td';

/* 网络模式页 —— 网络 → 模式（网络分组第一项）。
 * 四种模式：路由 / AP / WDS 中继（WDS 真桥，20261208 改名）/ 万能中继（无线 NAT，原热点放大）。
 * 每种模式只展示自己的配置项，应用时把 network/dhcp/wireless 写到位。
 * 约定：
 *  - 模式记忆存 bingo.mode.cur（uci add 建 section，缺省按现状探测）；
 *  - 中继/放大的 STA 用具名段 wireless.mode_sta，不动现有 wwan 多WAN 段；
 *  - 切换回路由/AP 时 LAN 静态地址取 uci 里留存的 ipaddr（relay 只改 proto，不删字段）；
 *  - 不动 firewall：AP/中继只需禁用 wan 接口，区域配置留在原地即可生效；
 *  - 应用走 LuCI 原生管道：uci.set/unset → save → apply(120, false)。 */

const T = td.T, esc = td.esc;

const callScan = rpc.declare({
	object: 'iwinfo', method: 'scan',
	params: [ 'device' ], expect: { '': {} }
});

const MODES = [
	{ id: 'router', icon: 'globe',  label: T('路由', 'Router'),
	  desc: T('WAN 口接光猫/上级路由，本机 NAT 出网（默认）', 'Wired WAN uplink with NAT (default)') },
	{ id: 'ap',     icon: 'devices', label: T('AP', 'Access Point'),
	  desc: T('有线桥接入上级网络，LAN/WAN 口均为局域网口', 'Bridge into the upstream network; LAN/WAN ports all act as LAN') },
	{ id: 'relay',  icon: 'wifi',   label: T('WDS 中继', 'WDS Bridge'),
	  desc: T('无线关联上级并 WDS 桥入 LAN（二层互通无 NAT，上级 AP 需支持 WDS）', 'Wireless uplink WDS-bridged into LAN (L2, no NAT; upstream must support WDS)') },
	{ id: 'wisp',   icon: 'wand',   label: T('万能中继', 'Universal Repeater'),
	  desc: T('无线当 WAN 走 NAT，路由功能照常（有线 WAN 保留兜底）', 'Wireless uplink as WAN with NAT; wired WAN kept as fallback') }
];

function opt(section, name, fallback) {
	const v = section ? section[name] : null;
	return (v == null || v === '') ? (fallback || '') : v;
}

/* 列表选项归一（wireless 的 network 可能是数组或空格串） */
function asList(v) {
	if (Array.isArray(v)) return v;
	return v ? String(v).split(/\s+/) : [];
}

/* 按现状探测模式（bingo.mode.cur 缺省时兜底） */
function detectMode(network, stas) {
	const ports = asList(network['@device[0]'] ? network['@device[0]'].ports : []);
	const wan = network.wan || {};
	/* STA 段由调用方从 ubus wireless status 提取（uci 缓存不可靠） */
	const sta = (stas || []).find(s => s.mode == 'sta' && s['.name'] != 'wwan');
	if (sta) {
		const nets = asList(sta.network);
		if (nets.indexOf('lan') > -1) return 'relay';
		if (nets.indexOf('wan') > -1) return 'wisp';
		if (nets.indexOf('wwan') > -1)
			return uci.get('network', 'relay_bridge') ? 'relay' : 'wisp';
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
					/* 4 模式配置隔离（20261211 用户定案）：停用的段也要回显——切模式卡时展示各模式自己的已保存配置 */
					if (c.mode == 'sta')
						stas.push({ '.name': i.section, device: rn, mode: 'sta', network: Array.isArray(c.network) ? c.network : String(c.network || '').split(' '), ssid: c.ssid, key: c.key, wds: c.wds, disabled: c.disabled });
				});
			});
			const br = { g2: null, g5: null };
			Object.keys(radios).forEach(rn => {
				const b = ((radios[rn] || {}).config || {}).band;
				if (b == '2g' && !br.g2) br.g2 = rn;
				if (b == '5g' && !br.g5) br.g5 = rn;
			});
			this._br = br;   /* render/apply 共用（uci 缓存不可靠，频段映射以本次 ubus 结果为准） */
			const mode = (uci.get('bingo', 'mode', 'cur') || '')
				|| detectMode({ 'wan': uci.get('network', 'wan'), '@device[0]': uci.get('network', '@device[0]') }, stas);
			const lan = uci.get('network', 'lan') || {};
			const wan = uci.get('network', 'wan') || {};
			/* STA 段按模式拆分（20261212 定案）：wds_sta=桥入 lan，wisp_sta=独占 wwan */
			const staSec = (mode == 'relay') ? 'wds_sta' : 'wisp_sta';
			const sta = uci.get('wireless', staSec) || uci.get('wireless', 'mode_sta') || {};
			/* 4 模式配置隔离（20261211 用户定案）：各模式 STA 配置独立回显，切卡联动 */
			const segCfg = (name) => {
				const ub = (stas || []).find(s => s['.name'] == name) || {};
				const u = uci.get('wireless', name) || {};
				return { exists: !!u['.name'], enabled: !!u['.name'] && u.disabled != '1',
					ssid: u.ssid || ub.ssid || '', key: u.key || '',
					band: ((u.device || ub.device) == this._br.g2) ? 'g2' : (((u.device || ub.device) == this._br.g5) ? 'g5' : (this._br.g2 ? 'g2' : 'g5')) };
			};
			const curDns = Array.isArray(wan.dns) ? wan.dns : (wan.dns ? [ wan.dns ] : []);
			return {
				mode: mode,
				lan: lan, wan: wan, sta: sta,
				wds: segCfg('wds_sta'), wisp: segCfg('wisp_sta'),
				dhcpIgnore: uci.get('dhcp', 'lan', 'ignore') == '1',
				curDns: curDns,
				staBand: (() => { const br = this._br || { g2: null, g5: null }; return (sta.device == br.g2) ? 'g2' : (sta.device == br.g5 ? 'g5' : (br.g2 ? 'g2' : 'g5')); })()
			};
			});
		});
	},

	render(data) {
		const self = this;
		const cur = data.mode;

		/* ---- 模式卡片 ---- */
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

		/* ---- 中继/放大 STA 控件（r110 改造中误删，r112 恢复；id 前缀 md-*） ---- */
		const br = this._br || { g2: null, g5: null };
		const band = E('select', { id: 'md-band', 'class': 'net-i' }, [
			E('option', { value: 'g2' }, [T('2.4G 频段', '2.4 GHz')]),
			E('option', { value: 'g5' }, [T('5G 频段', '5 GHz')])
		]);
		band.value = data.staBand;

		const ssidMode = E('select', { id: 'md-ssid-mode', 'class': 'net-i' }, [
			E('option', { value: 'scan' }, [T('扫描选择', 'Pick from scan')]),
			E('option', { value: 'manual' }, [T('手动输入', 'Enter manually')])
		]);
		const ssidSel = E('select', { id: 'md-ssid', 'class': 'net-i' });
		const ssidManual = E('input', { id: 'md-ssid-manual', 'class': 'net-i', type: 'text',
			value: data.sta.ssid || '', placeholder: T('上级 Wi-Fi 名称（手动填写）', 'Upstream SSID (manual)') });
		const pass = E('input', { id: 'md-pass', 'class': 'net-i', type: 'password', value: data.sta.key || '' });
		td.pwdEye(pass);

		const scanBtn = E('button', { 'class': 'btn', 'type': 'button' }, [T('重新扫描', 'Rescan')]);
		const scanState = E('span', { 'class': 'md-hint', id: 'md-scan-state' });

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
		const apAddr = E('div', { 'class': 'net-grp', id: 'md-ap-addr' }, [
			/* 切手动指定：输入框留空，占位提示词给推荐值（20261210 用户定稿：
			 * 本机 IP 192.168.1.2 / 掩码 255.255.255.0 / 网关 192.168.1.1）；
			 * 已有静态配置仍按值回显 */
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-ip' }, [T('本机 IP 地址', 'Device IPv4 address')]),
				E('input', { id: 'md-ap-ip', 'class': 'net-i', type: 'text', value: lan.ipaddr || '', placeholder: T('如 192.168.1.2', 'e.g. 192.168.1.2') })]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-mask' }, [T('子网掩码', 'Subnet mask')]),
				E('input', { id: 'md-ap-mask', 'class': 'net-i', type: 'text', value: lan.netmask || '', placeholder: '255.255.255.0' })]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-gw' }, [T('网关', 'Gateway')]),
				E('input', { id: 'md-ap-gw', 'class': 'net-i', type: 'text', value: lan.gateway || '', placeholder: T('如 192.168.1.1', 'e.g. 192.168.1.1') })]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-dns1' }, [T('主 DNS 服务器', 'Primary DNS')]),
				E('input', { id: 'md-ap-dns1', 'class': 'net-i', type: 'text', value: (Array.isArray(lan.dns) ? lan.dns[0] : (lan.dns || '')), placeholder: T('如 223.5.5.5', 'e.g. 223.5.5.5') })]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-dns2' }, [T('次 DNS 服务器', 'Secondary DNS')]),
				E('input', { id: 'md-ap-dns2', 'class': 'net-i', type: 'text', value: (Array.isArray(lan.dns) ? lan.dns[1] : ''), placeholder: T('如 114.114.114.114', 'e.g. 114.114.114.114') })])
		]);
		const syncApMode = () => { apAddr.style.display = (apMode.value == 'static') ? '' : 'none'; };
		apMode.addEventListener('change', syncApMode);
		syncApMode();

		const apCfg = E('div', { 'class': 'md-cfg', 'id': 'md-cfg-ap' }, [
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-mode' }, [T('本机地址', 'Device address')]), apMode]),
			apAddr
		]);

		/* 接口地址：按模式拆成两组专属控件（20261212 用户定案：四种模式配置不要混淆）——
		 *  WDS 中继=「桥接口地址」（本机 LAN 桥入上级）；
		 *  万能中继=「WAN 口地址」（STA 独占 wwan 作 WAN 上联）。 */
		const mkIf = (id, labelZh, labelEn) => {
			const mode = E('select', { id: id + '-mode', 'class': 'net-i' }, [
				E('option', { value: 'auto' }, [T('自动获取（DHCP）', 'Automatic (DHCP)')]),
				E('option', { value: 'static' }, [T('手动指定（Static）', 'Manual (Static IP)')])
			]);
			mode.value = 'auto';
			const ip = E('input', { id: id + '-ip', 'class': 'net-i', type: 'text', placeholder: T('如 192.168.10.88', 'e.g. 192.168.10.88') });
			const mask = E('input', { id: id + '-mask', 'class': 'net-i', type: 'text', value: '255.255.255.0' });
			const gw = E('input', { id: id + '-gw', 'class': 'net-i', type: 'text', placeholder: T('如 192.168.10.1', 'e.g. 192.168.10.1') });
			const dns1 = E('input', { id: id + '-dns1', 'class': 'net-i', type: 'text', placeholder: T('如 223.5.5.5', 'e.g. 223.5.5.5') });
			const dns2 = E('input', { id: id + '-dns2', 'class': 'net-i', type: 'text', placeholder: T('如 114.114.114.114', 'e.g. 114.114.114.114') });
			const fields = E('div', { 'class': 'net-grp', id: id + '-fields' }, [
				E('div', { 'class': 'net-f' }, [E('label', { 'for': id + '-ip' }, [T('IP 地址', 'IPv4 address')]), ip]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': id + '-mask' }, [T('子网掩码', 'Subnet mask')]), mask]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': id + '-gw' }, [T('网关', 'Gateway')]), gw]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': id + '-dns1' }, [T('主 DNS 服务器', 'Primary DNS')]), dns1]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': id + '-dns2' }, [T('次 DNS 服务器', 'Secondary DNS')]), dns2])
			]);
			const sync = () => { fields.style.display = (mode.value == 'static') ? '' : 'none'; };
			mode.addEventListener('change', sync);
			const row = E('div', { 'class': 'net-f' }, [E('label', { 'for': id + '-mode' }, [T(labelZh, labelEn)]), mode]);
			return { mode, ip, mask, gw, dns1, dns2, fields, row, sync };
		};
		const relayIf = mkIf('md-relay', '桥接口地址（本机加入上级网络）', 'Bridge address (device joins upstream network)');
		const wispIf  = mkIf('md-wisp',  'WAN 口地址（无线作为 WAN 上联）', 'WAN address (wireless link as WAN)');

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
		const relayNote = () => td.note(pageNote, [
			T('WDS 中继-本机桥接入上级网络：本机与上级二层互通（WDS 四地址，无 NAT），本机 Wi-Fi 名称不变，自身 DHCP 服务关闭。', 'WDS Bridge - bridges into the upstream network over WDS (4-address, no NAT): local Wi-Fi names stay unchanged and the built-in DHCP server is off.'),
			T('LAN 口与无线客户端同桥，电脑直接取上级网段地址。注意：上级 AP 需支持 WDS，不支持的上级会无法通信。', 'The LAN ports, wireless clients and the upstream link share one bridge - computers get upstream addresses directly. Note: the upstream AP must support WDS.'),
			T('接口地址选「自动」= 本机向上级 DHCP 取管理地址；选「手动」需填写上级网段的 IP 地址、网关与主 DNS。', 'Pick "Automatic" to let the device take its management address from upstream DHCP, or "Manual" to enter the upstream subnet IP, gateway and primary DNS.')
		]);
		const wispNote = () => td.note(pageNote, [
			T('万能中继-无线信号作为 WAN 上联走 NAT，路由 / DHCP / Wi-Fi 功能照常；WAN 口插线时作为备用上行。', 'Universal Repeater - the wireless link becomes the WAN uplink behind NAT; routing, DHCP and Wi-Fi keep working. A cable on the WAN port acts as a fallback uplink.'),
			T('接口地址默认由上级自动分配，选「手动」需填写上级网段的 IP 地址、网关与主 DNS。', 'Pick "Automatic" for an upstream address, or "Manual" to enter the upstream subnet IP, gateway and primary DNS.')
		]);

		/* 中继/放大共用的一组控件节点：只建一次，切换模式时在两个容器间挪位。
		 * 行节点保存引用（render 阶段未挂载，不能 getElementById） */
		const scanRow = E('div', { 'class': 'net-f', id: 'md-ssid-scan-row' }, [
			E('label', { 'for': 'md-ssid' }, [T('上级网络', 'Upstream network')]),
			ssidSel, scanBtn, scanState
		]);
		const manualRow = E('div', { 'class': 'net-f', id: 'md-ssid-manual-row' }, [
			E('label', { 'for': 'md-ssid-manual' }, [T('上级网络', 'Upstream network')]),
			ssidManual
		]);
		const sharedBits = [
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-band' }, [T('上级频段', 'Upstream band')]), band]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ssid-mode' }, [T('SSID 方式', 'SSID source')]), ssidMode]),
			scanRow,
			manualRow,
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-pass' }, [T('Wi-Fi 密码', 'Wi-Fi password')]), pass]),
		];
		const relayCfg = E('div', { 'class': 'md-cfg', 'id': 'md-cfg-relay' }, [relayIf.row, relayIf.fields]);
		const wispCfg = E('div', { 'class': 'md-cfg', 'id': 'md-cfg-wisp' }, [wispIf.row, wispIf.fields]);
		const sharedNote = null; /* 已并入页面级 pageNote（一页一注），保留变量名避免残留引用 */
		/* 按当前选中模式把控件挪进对应容器（节点复用，不重建）；
		 * 接口地址字段按模式回填：中继=LAN 接口现状，放大=WWAN/WAN 接口现状 */
		const fillIf = (ctl, sec) => {
			const s_dns = Array.isArray(sec.dns) ? sec.dns : (sec.dns ? [ sec.dns ] : []);
			ctl.mode.value = 'auto';   /* 接口地址默认恒为自动获取，手动指定需用户自行选择 */
			ctl.ip.value = sec.ipaddr || '';
			ctl.mask.value = sec.netmask || '255.255.255.0';
			ctl.gw.value = sec.gateway || '';
			ctl.dns1.value = s_dns[0] || '';
			ctl.dns2.value = s_dns[1] || '';
			ctl.sync();
		};
		const moveShared = () => {
			const dst = (self._curMode == 'wisp') ? wispCfg : relayCfg;
			sharedBits.forEach(n => dst.appendChild(n));
			if (self._curMode == 'wisp') {
				wispNote();
				fillIf(wispIf, data.wan);
			} else {
				relayNote();
				fillIf(relayIf, data.lan);
			}
		};

		/* SSID 扫描/手动切换 */
		const syncSsidMode = () => {
			const scan = ssidMode.value == 'scan';
			scanRow.style.display = scan ? '' : 'none';
			manualRow.style.display = scan ? 'none' : '';
		};
		ssidMode.addEventListener('change', syncSsidMode);

		/* 记住初始 STA 状态：应用时区分“改了 SSID”与“只是留空密码” */
		const initialSsid = data.sta.ssid || '';

		/* 扫描填充下拉 */
		const fillScan = (keepSsid) => {
			scanState.textContent = T('扫描中…', 'Scanning…');
			L.resolveDefault(callScan((this._br || { g2: 'radio0', g5: 'radio1' })[band.value] || band.value), {}).then(res => {
				const list = (res && res.results) || [];
				ssidSel.innerHTML = '';
				for (const r of list) {
					if (!r.ssid) continue;
					ssidSel.appendChild(E('option', { value: r.ssid },
						[ r.ssid + '  (' + (r.signal != null ? r.signal + ' dBm' : '?') +
						  (r.channel != null ? ', ch ' + r.channel : '') + ')' ]));
				}
				scanState.textContent = list.length
					? T('共 ' + list.length + ' 个网络', list.length + ' networks found')
					: T('未扫到网络，请重扫或改用手动输入', 'No networks found — rescan or enter manually');
				if (keepSsid) {
					for (const o of ssidSel.options) if (o.value == keepSsid) ssidSel.value = keepSsid;
				}
			});
		};
		band.addEventListener('change', () => { pass.value = ''; fillScan(null); });
		scanBtn.addEventListener('click', () => { pass.value = ''; fillScan(null); });

		/* ---- 显隐与选中态 ---- */
		const cfgs = { router: routerCfg, ap: apCfg, relay: relayCfg, wisp: wispCfg };
		this._curMode = cur;
		const paint = () => {
			for (const id in cfgs) {
				cfgs[id].style.display = (id == self._curMode) ? '' : 'none';
				self._modeEls[id].classList.toggle('md-on', id == self._curMode);
			}
			if (self._curMode == 'relay' || self._curMode == 'wisp') moveShared();
			else if (self._curMode == 'ap') apNote();
			else routerNote();
		};
		this.select = (id) => {
			if (id == self._curMode) return;
			self._curMode = id;
			paint();
			/* 4 模式配置隔离（20261211 用户定案）：切卡回显该模式自己的已保存配置，
			 * 点「保存并应用」才落盘——切卡本身不写任何 uci */
			if (id == 'relay' || id == 'wisp') self.fillStaForm(id == 'relay' ? data.wds : data.wisp);
			/* 进入中继/放大：不预扫描（用户定案 20261208），点「重新扫描」按钮才扫描 */
		};

		/* 按 segCfg 回显 STA 表单（band/SSID/密码）；无配置则清空待填 */
		this.fillStaForm = (seg) => {
			if (!seg) return;
			if (seg.band) band.value = seg.band;
			if (seg.ssid) {
				ssidMode.value = 'scan';
				ssidSel.innerHTML = '';
				ssidSel.appendChild(E('option', { value: seg.ssid },
					[ seg.ssid + T('（该模式已保存配置）', ' (saved for this mode)') ]));
				ssidSel.value = seg.ssid;
				scanState.textContent = T('已保存上级网络，点「重新扫描」可更换', 'Saved — rescan to change');
			} else {
				ssidMode.value = 'manual';
				const m = document.getElementById('md-ssid-manual');
				if (m) m.value = '';
			}
			pass.value = seg.key || '';
		};


		/* 首次进入：按当前模式回显该模式的已保存配置（4 模式隔离，与切卡联动同源） */
		if (cur == 'relay' || cur == 'wisp') {
			self.fillStaForm(cur == 'relay' ? data.wds : data.wisp);
		}
		syncSsidMode();

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' },
			[T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));
		this._ctx = { band: band, ssidMode: ssidMode, pass: pass, initialSsid: initialSsid };

		const root = E('div', { 'class': 'td-mode' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('工作模式', 'Operation Mode')]),
				E('small', {}, [T('选择整机的工作模式，点击保存并应用后生效。', 'Pick how the device works, then save and apply to take effect.')])
			]),
			E('div', { 'class': 'md-grid' }, cards),
			routerCfg, apCfg, relayCfg, wispCfg,
			pageNote,
			applyBtn,
			E('div', { id: 'md-result' })
		]);
		paint();
		return root;
	},

	/* ---- 应用：按模式把 network / dhcp / wireless / bingo 写到位 ---- */
	apply() {
		const ctx = this._ctx;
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

		/* STA 具名段写入；密码留空时：SSID 未变=保持现有 key，变了/新建=开放网。
		 * 段名按模式拆分（20261212 定案）：relay=wds_sta、wisp=wisp_sta；旧 mode_sta 迁移后弃用。 */
		const curSta = (mode == 'relay') ? 'wds_sta' : 'wisp_sta';
		/* 迁移旧 mode_sta：内容搬到目标段后删除，避免双 STA 并存 */
		const oldSta = uci.get('wireless', 'mode_sta');
		if (oldSta && !uci.get('wireless', curSta)) {
			uci.add('wireless', 'wifi-iface', curSta);
			for (const k of [ 'device', 'mode', 'network', 'ssid', 'encryption', 'key', 'disabled', 'wds' ])
				if (oldSta[k] != null && oldSta[k] !== '') uci.set('wireless', curSta, k, oldSta[k]);
		}
		if (oldSta) uci.remove('wireless', 'mode_sta');
		const sta = uci.get('wireless', curSta);
		const staWrite = (network, on) => {
			if (!sta) uci.add('wireless', 'wifi-iface', curSta);
			uci.set('wireless', curSta, 'device', (this._br || { g2: 'radio0', g5: 'radio1' })[ctx.band.value] || ctx.band.value);
			uci.set('wireless', curSta, 'mode', 'sta');
			uci.set('wireless', curSta, 'network', network);
			uci.set('wireless', curSta, 'disabled', on ? '0' : '1');
			const manual = ctx.ssidMode.value == 'manual';
			const ssidEl = document.getElementById(manual ? 'md-ssid-manual' : 'md-ssid');
			const ssid = (ssidEl && ssidEl.value || '').trim();
			if (!ssid) { td.toast(T('请选择或填写上级 Wi-Fi 名称', 'Pick or enter the upstream SSID')); return false; }
			uci.set('wireless', curSta, 'ssid', ssid);
			const key = ctx.pass.value;
			if (key) {
				uci.set('wireless', curSta, 'encryption', 'psk2');
				uci.set('wireless', curSta, 'key', key);
			} else if (ssid != ctx.initialSsid) {
				/* 切了 SSID 又留空 = 上级是开放网：必须同时清加密与 key */
				uci.set('wireless', curSta, 'encryption', 'none');
				uci.unset('wireless', curSta, 'key');
			}
			return true;
		};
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
		 * 切回中继时 proto/ipaddr/网关/DNS 原样恢复（20261211 用户重申"之前的配置也需要保存，只是不应用"） */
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
		const ensureWwan = () => {
			if (!uci.get('network', 'wwan')) uci.add('network', 'interface', 'wwan');
			uci.set('network', 'wwan', 'proto', 'dhcp');
			uci.set('network', 'wwan', 'metric', '20');
			uci.sections('firewall', 'zone').forEach(z => {
				if (z.name != 'wan') return;
				const nets = asList(uci.get('firewall', z['.name'], 'network'));
				if (nets.indexOf('wwan') < 0) uci.set('firewall', z['.name'], 'network', nets.concat(['wwan']));
			});
		};
		const dropRelayBridge = () => {
			if (uci.get('network', 'relay_bridge')) uci.remove('network', 'relay_bridge');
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
				/* 自动获取：lan 走 DHCP，地址由上级路由分配（清静态字段，切回时 router 分支会重写） */
				lanSet.proto = 'dhcp';
				lanDel.push('ipaddr', 'netmask', 'gateway', 'dns');
			} else {
				const ip = document.getElementById('md-ap-ip').value.trim();
				if (!ip) { td.toast(T('请填写本机 IP 地址', 'Please enter the device IP')); return; }
				lanSet.proto = 'static';
				lanSet.ipaddr = ip;
				lanSet.netmask = document.getElementById('md-ap-mask').value.trim() || '255.255.255.0';
				const gw = document.getElementById('md-ap-gw').value.trim();
				if (gw) lanSet.gateway = gw; else lanDel.push('gateway');
				const a1 = document.getElementById('md-ap-dns1').value.trim();
				const a2 = document.getElementById('md-ap-dns2').value.trim();
				if (a1 || a2) lanSet.dns = [a1, a2].filter(v => v); else lanDel.push('dns');
			}
			/* AP 模式 DHCP 服务恒关，客户端地址由上级路由分配 */
			dhcpSet.ignore = '1';
			dhcpSet.ra = 'server'; dhcpSet.ra_slaac = '1';
			dropAuxIfaces();
			staOff();
		}
		else if (mode == 'relay') {
			/* WDS 中继：WDS 四地址真桥（20261208 用户定案，与 relay.js 同口径）。
			 * STA 带 wds=1 桥入 br-lan（上级 AP 需支持 WDS），lan 向上级取一个地址。 */
			if (!staWrite('lan', true)) return;
			uci.set('wireless', curSta, 'wds', '1');
			dropRelayBridge();
			dropAuxIfaces();
			ports(lanN);
			wanOn('wan', false); wanOn('wan6', false);
			if (document.getElementById('md-relay-mode').value == 'static') {
				/* 手动指定：桥接口（LAN）静态地址 */
				const ip = document.getElementById('md-relay-ip').value.trim();
				if (!ip) { td.toast(T('请填写桥接口 IP 地址', 'Please enter the bridge interface IP')); return; }
				lanSet.proto = 'static';
				lanSet.ipaddr = ip;
				lanSet.netmask = document.getElementById('md-relay-mask').value.trim() || '255.255.255.0';
				const gw = document.getElementById('md-relay-gw').value.trim();
				if (gw) lanSet.gateway = gw; else lanDel.push('gateway');
				const r1 = document.getElementById('md-relay-dns1').value.trim();
				const r2 = document.getElementById('md-relay-dns2').value.trim();
				if (r1 || r2) lanSet.dns = [r1, r2].filter(v => v); else lanDel.push('dns');
			} else {
				/* 自动获取：LAN 改 DHCP（静态字段保留在 uci，切回路由/AP 即恢复） */
				lanDel.push('ipaddr', 'netmask', 'gateway', 'dns');
				lanSet.proto = 'dhcp';
			}
			dhcpSet.ignore = '1';
			dhcpSet.ra = 'disabled';
		}
		else if (mode == 'wisp') {
			/* 万能中继：STA 独占 wwan（修复：旧实现并入 wan 与有线共用 udhcpc，纯无线拿不到地址） */
			if (!staWrite('wwan', true)) return;
			ensureWwan();
			dropRelayBridge();
			ports(lanN);
			/* 有线 WAN 保留兜底（wan metric 10 优先，wwan metric 20 随后） */
			wanOn('wan', true); wanOn('wan6', true);
			if (document.getElementById('md-wisp-mode').value == 'static') {
				/* 手动指定：中继接口（wwan）静态地址 */
				const ip = document.getElementById('md-wisp-ip').value.trim();
				const gw = document.getElementById('md-wisp-gw').value.trim();
				if (!ip || !gw) { td.toast(T('请填写 IP 地址和网关', 'Please enter the IPv4 address and gateway')); return; }
				uci.set('network', 'wwan', 'proto', 'static');
				uci.set('network', 'wwan', 'ipaddr', ip);
				uci.set('network', 'wwan', 'netmask', document.getElementById('md-wisp-mask').value.trim() || '255.255.255.0');
				uci.set('network', 'wwan', 'gateway', gw);
				const w1 = document.getElementById('md-wisp-dns1').value.trim();
				const w2 = document.getElementById('md-wisp-dns2').value.trim();
				if (w1 || w2) uci.set('network', 'wwan', 'dns', [w1, w2].filter(v => v));
				else uci.unset('network', 'wwan', 'dns');
			} else {
				/* 自动获取：wwan 走 DHCP */
				uci.set('network', 'wwan', 'proto', 'dhcp');
				uci.unset('network', 'wwan', 'ipaddr');
				uci.unset('network', 'wwan', 'netmask');
				uci.unset('network', 'wwan', 'gateway');
				uci.unset('network', 'wwan', 'dns');
			}
			/* 防残留：手动指定时 wan 可能遗留静态字段 */
			uci.set('network', 'wan', 'proto', 'dhcp');
			uci.unset('network', 'wan', 'ipaddr');
			uci.unset('network', 'wan', 'netmask');
			uci.unset('network', 'wan', 'gateway');
			uci.unset('network', 'wan', 'dns');
			uci.unset('network', 'wan', 'metric');
			lanStatic();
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
				const tip = (mode == 'relay')
					? T('已切换为 WDS 中继。本机地址改由上级分配，若页面失联请用上级路由的客户端列表找到新地址。', 'Switched to WDS Bridge. This device now gets its address from upstream — if the page disconnects, find the new address in the upstream router client list.')
					: (mode == 'ap')
						? T('已切换为 AP。请按配置的本机 IP 重新登录管理页。', 'Switched to AP. Sign in again at the device IP you configured.')
						: T('已切换并应用。', 'Switched and applied.');
				box.innerHTML = '<div class="alert-message info"><h4>' + esc(tip) + '</h4></div>';
			}).catch(e => {
				td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e));
			});
		});
	}
});
