'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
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
	  desc: T('有线桥接入上级网络，WAN 口当 LAN 口用', 'Bridge into the upstream network, WAN port acts as LAN') },
	{ id: 'relay',  icon: 'wifi',   label: T('WDS 中继', 'WDS Bridge'),
	  desc: T('无线关联上级并 WDS 桥入 LAN（二层互通无 NAT，上级 AP 需支持 WDS），设备从上级取一个 IP', 'Wireless uplink WDS-bridged into LAN (L2, no NAT; upstream must support WDS); one IP from upstream') },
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
function detectMode(network, wireless) {
	const ports = asList(network['@device[0]'] ? network['@device[0]'].ports : []);
	const wan = network.wan || {};
	const sta = (uci.sections('wireless', 'wifi-iface') || []).find(s =>
		s.mode == 'sta' && s['.name'] != 'wwan' && s.disabled != '1');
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
		return L.resolveDefault(uci.load(['network', 'wireless', 'dhcp', 'bingo']), null).then(() => {
			const mode = (uci.get('bingo', 'mode', 'cur') || '')
				|| detectMode({ 'wan': uci.get('network', 'wan'), '@device[0]': uci.get('network', '@device[0]') }, null);
			const lan = uci.get('network', 'lan') || {};
			const wan = uci.get('network', 'wan') || {};
			const sta = uci.get('wireless', 'mode_sta') || {};
			const curDns = Array.isArray(wan.dns) ? wan.dns : (wan.dns ? [ wan.dns ] : []);
			return {
				mode: mode,
				lan: lan, wan: wan, sta: sta,
				dhcpIgnore: uci.get('dhcp', 'lan', 'ignore') == '1',
				curDns: curDns,
				staBand: (sta.device == 'radio0') ? 'radio0' : 'radio1'
			};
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

		/* ---- AP 模式：LAN IP / 掩码 / 网关（DHCP 服务恒关，由上级分配） ---- */
		const lan = data.lan;
		const apCfg = E('div', { 'class': 'md-cfg', 'id': 'md-cfg-ap' }, [
			fld('md-ap-ip', T('本机 IP 地址', 'Device IPv4 address'), lan.ipaddr || '192.168.1.1'),
			fld('md-ap-mask', T('子网掩码', 'Subnet mask'), lan.netmask || '255.255.255.0'),
			fld('md-ap-gw', T('网关', 'Gateway'), lan.gateway),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-dns1' }, [T('主 DNS 服务器', 'Primary DNS')]),
				E('input', { id: 'md-ap-dns1', 'class': 'net-i', type: 'text', value: (Array.isArray(lan.dns) ? lan.dns[0] : (lan.dns || '')), placeholder: T('如 223.5.5.5', 'e.g. 223.5.5.5') })]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-ap-dns2' }, [T('次 DNS 服务器', 'Secondary DNS')]),
				E('input', { id: 'md-ap-dns2', 'class': 'net-i', type: 'text', value: (Array.isArray(lan.dns) ? lan.dns[1] : ''), placeholder: T('如 114.114.114.114', 'e.g. 114.114.114.114') })])
		]);

		/* ---- 中继/放大共用：频段 + 扫描选 SSID + 密码 ---- */
		const band = E('select', { id: 'md-band', 'class': 'net-i' }, [
			E('option', { value: 'radio0' }, [T('2.4G', '2.4 GHz')]),
			E('option', { value: 'radio1' }, [T('5G', '5 GHz')])
		]);
		band.value = data.staBand;

		const ssidSel = E('select', { id: 'md-ssid', 'class': 'net-i' });
		const ssidManual = E('input', { id: 'md-ssid-manual', 'class': 'net-i', type: 'text',
			value: data.sta.ssid || '', placeholder: T('上级 Wi-Fi 名称（手动填写）', 'Upstream SSID (manual)') });
		const ssidMode = E('select', { id: 'md-ssid-mode', 'class': 'net-i' }, [
			E('option', { value: 'scan' }, [T('扫描选择', 'Pick from scan')]),
			E('option', { value: 'manual' }, [T('手动输入', 'Enter manually')])
		]);
		const pass = E('input', { id: 'md-pass', 'class': 'net-i', type: 'password', value: '', placeholder: '' });
		td.pwdEye(pass);
		const passHint = E('span', { 'class': 'md-hint', id: 'md-pass-hint' });

		const scanBtn = E('button', { 'class': 'btn', 'type': 'button' }, [T('重新扫描', 'Rescan')]);
		const scanState = E('span', { 'class': 'md-hint', id: 'md-scan-state' });

		/* 接口地址：自动获取（DHCP）/ 手动指定 —— 中继落在 LAN 接口，放大落在 WAN 接口 */
		const ifMode = E('select', { id: 'md-if-mode', 'class': 'net-i' }, [
			E('option', { value: 'auto' }, [T('自动获取（DHCP）', 'Automatic (DHCP)')]),
			E('option', { value: 'static' }, [T('手动指定（Static）', 'Manual (Static IP)')])
		]);
		ifMode.value = 'auto';
		const ifIp = E('input', { id: 'md-if-ip', 'class': 'net-i', type: 'text', placeholder: T('如 192.168.10.88', 'e.g. 192.168.10.88') });
		const ifMask = E('input', { id: 'md-if-mask', 'class': 'net-i', type: 'text', value: '255.255.255.0' });
		const ifGw = E('input', { id: 'md-if-gw', 'class': 'net-i', type: 'text', placeholder: T('如 192.168.10.1', 'e.g. 192.168.10.1') });
		const ifDns1 = E('input', { id: 'md-if-dns1', 'class': 'net-i', type: 'text', placeholder: T('如 223.5.5.5', 'e.g. 223.5.5.5') });
		const ifDns2 = E('input', { id: 'md-if-dns2', 'class': 'net-i', type: 'text', placeholder: T('如 114.114.114.114', 'e.g. 114.114.114.114') });
		const ifFields = E('div', { 'class': 'net-grp', id: 'md-if-fields' }, [
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-if-ip' }, [T('IP 地址', 'IPv4 address')]), ifIp]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-if-mask' }, [T('子网掩码', 'Subnet mask')]), ifMask]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-if-gw' }, [T('网关', 'Gateway')]), ifGw]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-if-dns1' }, [T('主 DNS 服务器', 'Primary DNS')]), ifDns1]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-if-dns2' }, [T('次 DNS 服务器', 'Secondary DNS')]), ifDns2])
		]);
		const syncIfMode = () => { ifFields.style.display = (ifMode.value == 'static') ? '' : 'none'; };
		ifMode.addEventListener('change', syncIfMode);

		/* 页面唯一注（一页一注）：全部参数说明合并，随工作模式切换内容 */
		const pageNote = E('p', { 'class': 'md-note', id: 'md-page-note' });
		const routerNote = () => td.note(pageNote, [
			T('路由模式-联网方式：WAN 口按所选方式联网（PPPoE 拨号 / 静态 IP / DHCP 自动获取），参数与「互联网」页一致。', 'Router - connection method: the WAN port connects with the chosen method (PPPoE / static IP / DHCP), same parameters as the Internet page.')
		]);
		const apNote = () => td.note(pageNote, [
			T('AP 模式-切换时同时恢复：LAN 静态地址（沿用上次设置）。', 'AP mode - also restores on switch: the static LAN address (as previously set).'),
			T('本机 DHCP 服务关闭，客户端地址由上级路由分配。', 'The built-in DHCP server is off; clients get addresses from the upstream router.'),
			T('WAN 口独占，不再作为 LAN 网口。', 'The WAN port is dedicated and no longer acts as a LAN port.')
		]);
		const relayNote = () => td.note(pageNote, [
			T('WDS 中继-本机桥接入上级网络：本机与上级二层互通（WDS 四地址，无 NAT），本机 Wi-Fi 名称不变，自身 DHCP 服务关闭。', 'WDS Bridge - bridges into the upstream network over WDS (4-address, no NAT): local Wi-Fi names stay unchanged and the built-in DHCP server is off.'),
			T('LAN 口与无线客户端同桥，电脑直接取上级网段地址；设备自身也向上级取一个地址作管理地址。注意：上级 AP 需支持 WDS，不支持的上级会无法通信。', 'The LAN ports, wireless clients and the upstream link share one bridge - computers get upstream addresses directly, and the device itself takes one upstream address as its management address. Note: the upstream AP must support WDS.'),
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
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-pass' }, [T('Wi-Fi 密码', 'Wi-Fi password')]), pass, passHint]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'md-if-mode' }, [T('接口地址', 'Interface address')]), ifMode]),
			ifFields
		];
		const relayCfg = E('div', { 'class': 'md-cfg', 'id': 'md-cfg-relay' }, []);
		const wispCfg = E('div', { 'class': 'md-cfg', 'id': 'md-cfg-wisp' }, []);
		const sharedNote = null; /* 已并入页面级 pageNote（一页一注），保留变量名避免残留引用 */
		/* 按当前选中模式把控件挪进对应容器（节点复用，不重建）；
		 * 接口地址字段按模式回填：中继=LAN 接口现状，放大=WAN 接口现状 */
		const fillIf = (sec, proto) => {
			const s_dns = Array.isArray(sec.dns) ? sec.dns : (sec.dns ? [ sec.dns ] : []);
			ifMode.value = 'auto';   /* 接口地址默认恒为自动获取，手动指定需用户自行选择 */
			ifIp.value = sec.ipaddr || '';
			ifMask.value = sec.netmask || '255.255.255.0';
			ifGw.value = sec.gateway || '';
			ifDns1.value = s_dns[0] || '';
			ifDns2.value = s_dns[1] || '';
			syncIfMode();
		};
		const moveShared = () => {
			const dst = (self._curMode == 'wisp') ? wispCfg : relayCfg;
			sharedBits.forEach(n => dst.appendChild(n));
			if (self._curMode == 'wisp') {
				wispNote();
				fillIf(data.wan, data.wan.proto || 'dhcp');
			} else {
				relayNote();
				fillIf(data.lan, data.lan.proto || 'static');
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
			L.resolveDefault(callScan(band.value), {}).then(res => {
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
			/* 进入中继/放大：不预扫描（用户定案 20261208），点「重新扫描」按钮才扫描 */
		};


		/* 首次进入：把当前模式的 STA 现状回显（与 relay.js 同口径：已配置 SSID 直显
		 * 「当前配置」，不依赖扫描结果命中；重新扫描/换频段仍可更换） */
		if (cur == 'relay' || cur == 'wisp') {
			if (data.sta.encryption && data.sta.encryption != 'none')
				passHint.textContent = T('留空保持现有密码', 'Leave empty to keep the current password');
			if (data.sta.ssid) {
				ssidSel.innerHTML = '';
				ssidSel.appendChild(E('option', { value: data.sta.ssid },
					[ data.sta.ssid + T('（当前配置）', ' (current)') ]));
				ssidSel.value = data.sta.ssid;
				scanState.textContent = T('已配置上级网络，点「重新扫描」可更换', 'Upstream configured — rescan to change');
			} else {
				ssidMode.value = 'manual';
				ssidSel.appendChild(E('option', { value: '' }, [T('请扫描后选择', 'Scan and pick')]));
			}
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
		const ports = (list) => uci.set('network', '@device[0]', 'ports', list);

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

		/* STA 具名段写入；密码留空时：SSID 未变=保持现有 key，变了/新建=开放网 */
		const sta = uci.get('wireless', 'mode_sta');
		const staWrite = (network, on) => {
			if (!sta) uci.add('wireless', 'wifi-iface', 'mode_sta');
			uci.set('wireless', 'mode_sta', 'device', ctx.band.value);
			uci.set('wireless', 'mode_sta', 'mode', 'sta');
			uci.set('wireless', 'mode_sta', 'network', network);
			uci.set('wireless', 'mode_sta', 'disabled', on ? '0' : '1');
			const manual = ctx.ssidMode.value == 'manual';
			const ssidEl = document.getElementById(manual ? 'md-ssid-manual' : 'md-ssid');
			const ssid = (ssidEl && ssidEl.value || '').trim();
			if (!ssid) { td.toast(T('请选择或填写上级 Wi-Fi 名称', 'Pick or enter the upstream SSID')); return false; }
			uci.set('wireless', 'mode_sta', 'ssid', ssid);
			const key = ctx.pass.value;
			if (key) {
				uci.set('wireless', 'mode_sta', 'encryption', 'psk2');
				uci.set('wireless', 'mode_sta', 'key', key);
			} else if (ssid != ctx.initialSsid) {
				/* 切了 SSID 又留空 = 上级是开放网：必须同时清加密与 key */
				uci.set('wireless', 'mode_sta', 'encryption', 'none');
				uci.unset('wireless', 'mode_sta', 'key');
			}
			return true;
		};
		const staOff = () => {
			if (uci.get('wireless', 'mode_sta')) {
				uci.set('wireless', 'mode_sta', 'disabled', '1');
				uci.unset('wireless', 'mode_sta', 'wds');   /* 真桥 WDS 标志回收 */
			}
		};
		/* 独立 wwan/relay_bridge 辅助（与 relay.js 同口径，20261208 定稿） */
		const dropAuxIfaces = () => {
			if (uci.get('network', 'wwan')) uci.remove('network', 'wwan');
			if (uci.get('network', 'relay_bridge')) uci.remove('network', 'relay_bridge');
			uci.sections('firewall', 'zone').forEach(z => {
				if (z.name != 'wan') return;
				const nets = uci.get('firewall', z['.name'], 'network') || [];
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
				const nets = uci.get('firewall', z['.name'], 'network') || [];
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
			ports([ 'lan1', 'lan2' ]);
			wanOn('wan', true); wanOn('wan6', true);
			lanStatic();
			dropAuxIfaces();
			staOff();
			for (const k in wSet) uci.set('network', 'wan', k, wSet[k]);
			for (const o of wDel) uci.unset('network', 'wan', o);
		}
		else if (mode == 'ap') {
			const ip = document.getElementById('md-ap-ip').value.trim();
			if (!ip) { td.toast(T('请填写本机 IP 地址', 'Please enter the device IP')); return; }
			ports([ 'lan1', 'lan2', 'wan' ]);
			wanOn('wan', false); wanOn('wan6', false);
			lanSet.proto = 'static';
			lanSet.ipaddr = ip;
			lanSet.netmask = document.getElementById('md-ap-mask').value.trim() || '255.255.255.0';
			const gw = document.getElementById('md-ap-gw').value.trim();
			if (gw) lanSet.gateway = gw; else lanDel.push('gateway');
			const a1 = document.getElementById('md-ap-dns1').value.trim();
			const a2 = document.getElementById('md-ap-dns2').value.trim();
			if (a1 || a2) lanSet.dns = [a1, a2].filter(v => v); else lanDel.push('dns');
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
			uci.set('wireless', 'mode_sta', 'wds', '1');
			dropRelayBridge();
			dropAuxIfaces();
			ports([ 'lan1', 'lan2' ]);
			wanOn('wan', false); wanOn('wan6', false);
			if (document.getElementById('md-if-mode').value == 'static') {
				/* 手动指定：桥接口（LAN）静态地址 */
				const ip = document.getElementById('md-if-ip').value.trim();
				if (!ip) { td.toast(T('请填写桥接口 IP 地址', 'Please enter the bridge interface IP')); return; }
				lanSet.proto = 'static';
				lanSet.ipaddr = ip;
				lanSet.netmask = document.getElementById('md-if-mask').value.trim() || '255.255.255.0';
				const gw = document.getElementById('md-if-gw').value.trim();
				if (gw) lanSet.gateway = gw; else lanDel.push('gateway');
				const r1 = document.getElementById('md-if-dns1').value.trim();
				const r2 = document.getElementById('md-if-dns2').value.trim();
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
			ports([ 'lan1', 'lan2' ]);
			/* 有线 WAN 保留兜底（wan metric 10 优先，wwan metric 20 随后） */
			wanOn('wan', true); wanOn('wan6', true);
			if (document.getElementById('md-if-mode').value == 'static') {
				/* 手动指定：中继接口（wwan）静态地址 */
				const ip = document.getElementById('md-if-ip').value.trim();
				const gw = document.getElementById('md-if-gw').value.trim();
				if (!ip || !gw) { td.toast(T('请填写 IP 地址和网关', 'Please enter the IPv4 address and gateway')); return; }
				uci.set('network', 'wwan', 'proto', 'static');
				uci.set('network', 'wwan', 'ipaddr', ip);
				uci.set('network', 'wwan', 'netmask', document.getElementById('md-if-mask').value.trim() || '255.255.255.0');
				uci.set('network', 'wwan', 'gateway', gw);
				const w1 = document.getElementById('md-if-dns1').value.trim();
				const w2 = document.getElementById('md-if-dns2').value.trim();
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

		return uci.load(['network', 'dhcp', 'wireless', 'bingo']).then(() => {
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
