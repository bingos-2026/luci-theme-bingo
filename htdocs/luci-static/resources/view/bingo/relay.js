'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require fs';
'require bingo.common as td';

/* 中继页 v2 —— Wi-Fi 组第二个子页（20261124 需求定稿）：
 * 1) 中继开关 = td-switch 点一下开/关；
 * 2) 工作模式套用「工作模式」页（mode.js）的 WDS 中继 / 万能中继语义（20261208 改名定案）：
 *    - WDS 中继（id=relay）：STA 具名段 wireless.mode_sta 带 wds=1 桥入 lan（Client+AP 真桥，
 *      20261208 用户定案放开 WDS 红线），wan/wan6 disabled，lan proto=dhcp（静态字段留存）
 *      或手动静态，DHCP 服务关；lan 取上级一个地址作管理地址。
 *    - 万能中继（id=wisp）：mode_sta 并入 wan 走 NAT（有线 WAN 保留兜底），lan 静态，DHCP 服务开。
 *    与 mode.js 共用 wireless.mode_sta 具名段与 bingo.mode.cur 模式记忆，两边页面互认。
 *    旧版 wifi_relay_sta/ap + relay_wwan 段在 apply 时幂等清理。
 * 关闭中继 = 还原路由态：mode_sta disabled、wan/wan6 启用、lan 静态恢复、DHCP 服务开。
 * STA 密码语义沿用 mode.js：留空且 SSID 未变 = 保持现有 key；切了 SSID 留空 = 开放网。 */

const T = td.T, esc = td.esc;
const callScan = rpc.declare({ object: 'iwinfo', method: 'scan', params: ['device'], expect: { '': {} } });
const callWlStatus = rpc.declare({ object: 'network.wireless', method: 'status', expect: { '': {} } });
const callAssoc = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: ['device'], expect: { results: [] } });

/* STA 具名段按模式拆分（20261212 用户定案：两中继接口名分开）：
 *  WDS 中继=wds_sta（桥入 lan），万能中继=wisp_sta（独占 wwan）。load/apply 按 mode 切换。 */
let STA = 'wisp_sta';
function pickSta(mode) { STA = (mode == 'relay') ? 'wds_sta' : 'wisp_sta'; }
function activeSta() {  /* 探测现役 STA 段：两个新段谁启用用谁；旧 mode_sta 兼容回退 */
	for (const n of ['wds_sta', 'wisp_sta', 'mode_sta']) {
		const sec = uci.get('wireless', n);
		if (sec && sec.disabled != '1') return n;
	}
	return (uci.get('wireless', 'wds_sta') ? 'wds_sta' : (uci.get('wireless', 'wisp_sta') ? 'wisp_sta' : 'mode_sta'));
}
function migrateSta() {  /* 旧 mode_sta 段迁移到按其 network 判定的新段名 */
	const old = uci.get('wireless', 'mode_sta');
	if (!old) return;
	const nets = asList(old.network);
	const dst = (nets.indexOf('lan') > -1) ? 'wds_sta' : 'wisp_sta';
	if (!uci.get('wireless', dst)) {
		uci.add('wireless', 'wifi-iface', dst);
		for (const k of [ 'device', 'mode', 'network', 'ssid', 'encryption', 'key', 'disabled', 'wds' ])
			if (old[k] != null && old[k] !== '') uci.set('wireless', dst, k, old[k]);
	}
	uci.remove('wireless', 'mode_sta');
}
/* 旧版中继遗留段（幂等清理） */
const LEGACY = ['wifi_relay_sta', 'wifi_relay_ap', 'relay_wwan'];
const LEGACY_FW = ['relaywwan', 'fwd_relaywwan'];

function asList(v) { return Array.isArray(v) ? v : (v ? String(v).split(/\s+/) : []); }
function radios() {
	const m = {};
	for (const r of uci.sections('wireless', 'wifi-device'))
		if (r.band == '2g') m['2g'] = r['.name'];
		else if (r.band == '5g') m['5g'] = r['.name'];
	return m;
}

return view.extend({
	load() {
		/* 物理端口自适应（20261213 用户报障修复：lan3 被硬编码端口表丢桥，与 mode.js 同口径） */
		return L.resolveDefault(fs.read('/etc/board.json'), null).then((txt) => {
			try {
				const bn = (JSON.parse(txt || '{}').network || {});
				/* board.json 结构：network.lan.ports=[lan1..] 数组 + network.wan.ports=['wan'] */
				this._physPorts = ((bn.lan || {}).ports || []).concat((bn.wan && bn.wan.ports) || ['wan']);  /* board.json 的 wan 段无 ports 字段，兜底 'wan' */
			} catch (e) { this._physPorts = null; }
			return L.resolveDefault((function(){ try { uci.unload('wireless'); } catch (e) {} return uci.load(['network', 'wireless', 'dhcp', 'bingo', 'firewall']); })(), null).then(() => {
			migrateSta();
			/* 频段映射走 ubus（uci 缓存竞态不可靠，与 mode.js M8 同口径） */
			return L.resolveDefault(td.wifiInfo(), null).then(wifi => {
			const radiosW = (wifi || {}).radios || {};
			const br = { g2: null, g5: null };
			Object.keys(radiosW).forEach(rn => {
				const b = ((radiosW[rn] || {}).config || {}).band;
				if (b == '2g' && !br.g2) br.g2 = rn;
				if (b == '5g' && !br.g5) br.g5 = rn;
			});
			this._br = br;
			let mode = uci.get('bingo', 'mode', 'cur') || '';
			const sta = uci.get('wireless', activeSta()) || {};
			const on = !!sta['.name'] && sta.disabled != '1';
			if (mode != 'relay' && mode != 'wisp') {
				const nets = asList(sta.network);
				if (nets.indexOf('wan') > -1)
					mode = 'wisp';
				else if (nets.indexOf('wwan') > -1)
					mode = uci.get('network', 'relay_bridge') ? 'relay' : 'wisp';
				else
					mode = 'relay';
			}
			pickSta(mode);
			/* WDS/万能中继两套配置独立回显（20261211 用户定案：配置文件不能混用）——
			 * 每套各自的 ssid/key/加密/频段，切模式卡时表单按选中模式回显对应段的配置 */
			const segCfg = (name) => {
				const s = uci.get('wireless', name) || {};
				return { exists: !!s['.name'], enabled: !!s['.name'] && s.disabled != '1',
					ssid: s.ssid || '', key: s.key || '', enc: s.encryption || '',
					band: (s.device == br.g2) ? 'g2' : (s.device == br.g5 ? 'g5' : (br.g2 ? 'g2' : 'g5')) };
			};
			return {
				on: on,
				mode: (on ? mode : (uci.get('bingo', 'mode', 'cur') == 'wisp' ? 'wisp' : 'relay')),
				band: (sta.device == br.g2) ? 'g2' : (sta.device == br.g5 ? 'g5' : (br.g2 ? 'g2' : 'g5')),
				wds: segCfg('wds_sta'),
				wisp: segCfg('wisp_sta'),
				staSsid: sta.ssid || '',
				staEnc: (sta.encryption && sta.encryption != 'none') ? true : false,
				staKey: sta.key || '',
				lan: uci.get('network', 'lan') || {},
				wan: uci.get('network', 'wan') || {}
			};
			});
			});
		});
	},

	render(data) {
		const self = this;

		/* ---- 中继开关 ---- */
		const onSw = (() => {
			const btn = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'aria-checked': data.on ? 'true' : 'false' });
			const paint = () => btn.setAttribute('aria-checked', btn.classList.contains('on') ? 'true' : 'false');
			btn.addEventListener('click', () => { btn.classList.toggle('on'); paint(); });
			if (data.on) btn.classList.add('on');
			paint();
			return { btn: btn, get: () => btn.classList.contains('on') };
		})();
		const st = E('div', { 'class': 'net-f' }, [
			E('label', {}, [T('连接状态', 'Status')]),
			E('span', { 'class': 'td-v6-val', id: 'rl-status' }, [data.on ? '—' : T('未开启', 'Off')])
		]);

		/* ---- 中继参数（工作模式套用 mode.js 的 WDS 中继/万能中继） ---- */
		const md = E('select', { id: 'rl-mode', 'class': 'net-i' }, [
			E('option', { value: 'relay' }, [T('WDS 中继（桥入上级网络，本机从上级取 IP）', 'WDS Bridge (bridged into upstream)')]),
			E('option', { value: 'wisp' }, [T('万能中继（无线当 WAN 走 NAT，路由照常）', 'Universal Repeater (wireless WAN with NAT)')])
		]);
		md.value = data.mode;

		const br = this._br || { g2: null, g5: null };
		const band = E('select', { id: 'rl-band', 'class': 'net-i' }, [
			E('option', { value: 'g2' }, [T('2.4G 频段', '2.4 GHz')]),
			E('option', { value: 'g5' }, [T('5G 频段', '5 GHz')])
		]);
		band.value = data.band;

		const ssidMode = E('select', { id: 'rl-ssid-mode', 'class': 'net-i' }, [
			E('option', { value: 'scan' }, [T('扫描选择', 'Pick from scan')]),
			E('option', { value: 'manual' }, [T('手动输入', 'Enter manually')])
		]);
		const ssidSel = E('select', { id: 'rl-ssid', 'class': 'net-i' });
		const ssidManual = E('input', { id: 'rl-ssid-manual', 'class': 'net-i', type: 'text',
			value: data.staSsid, placeholder: T('上级 Wi-Fi 名称（手动填写）', 'Upstream SSID (manual)') });
		const pass = E('input', { id: 'rl-pass', 'class': 'net-i', type: 'password', value: data.staKey || '' });
		td.pwdEye(pass);

		const scanBtn = E('button', { 'class': 'btn', 'type': 'button' }, [T('重新扫描', 'Rescan')]);
		const scanState = E('span', { 'class': 'md-hint', id: 'rl-scan-state' });

		/* 接口地址：WDS 中继落在 LAN，万能中继落在 WAN（与 mode.js 同口径） */
		const ifMode = E('select', { id: 'rl-if-mode', 'class': 'net-i' }, [
			E('option', { value: 'auto' }, [T('自动获取（DHCP）', 'Automatic (DHCP)')]),
			E('option', { value: 'static' }, [T('手动指定（Static）', 'Manual (Static IP)')])
		]);
		ifMode.value = 'auto';
		const ifIp = E('input', { id: 'rl-if-ip', 'class': 'net-i', type: 'text', placeholder: T('如 192.168.10.88', 'e.g. 192.168.10.88') });
		const ifMask = E('input', { id: 'rl-if-mask', 'class': 'net-i', type: 'text', value: '255.255.255.0' });
		const ifGw = E('input', { id: 'rl-if-gw', 'class': 'net-i', type: 'text', placeholder: T('上级网段网关，如 192.168.10.1', 'Upstream gateway, e.g. 192.168.10.1') });
		const ifDns1 = E('input', { id: 'rl-if-dns1', 'class': 'net-i', type: 'text', placeholder: '223.5.5.5' });
		const ifDns2 = E('input', { id: 'rl-if-dns2', 'class': 'net-i', type: 'text', placeholder: '114.114.114.114' });
		const ifFields = E('div', { 'class': 'net-grp', id: 'rl-if-fields' }, [
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'rl-if-ip' }, [T('IP 地址', 'IPv4 address')]), ifIp]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'rl-if-mask' }, [T('子网掩码', 'Subnet mask')]), ifMask]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'rl-if-gw' }, [T('网关', 'Gateway')]), ifGw]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'rl-if-dns1' }, [T('主 DNS 服务器', 'Primary DNS')]), ifDns1]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'rl-if-dns2' }, [T('次 DNS 服务器', 'Secondary DNS')]), ifDns2])
		]);
		const syncIfMode = () => { ifFields.style.display = (ifMode.value == 'static') ? '' : 'none'; };
		ifMode.addEventListener('change', syncIfMode);

		const note = E('p', { 'class': 'md-note', id: 'rl-note' });
		const fillIf = () => {
			const sec = (md.value == 'wisp') ? data.wan : data.lan;
			const dnsList = Array.isArray(sec.dns) ? sec.dns : (sec.dns ? [sec.dns] : []);
			/* 接口地址恒默认「自动获取」（20261208 定稿）：出厂 lan/wan 为 static，
			 * 若镜像当前 proto 会让表单默认卡在「手动指定」且网关为空，保存被校验拦下导致看似无响应。 */
			ifMode.value = 'auto';
			ifIp.value = sec.ipaddr || '';
			ifMask.value = sec.netmask || '255.255.255.0';
			ifGw.value = sec.gateway || '';
			ifDns1.value = dnsList[0] || '';
			ifDns2.value = dnsList[1] || '';
			syncIfMode();
		};
		/* 注格式规范：「注：」单独一行，多条说明加序列号分行，首条带模式名前缀 */
		const noteFill = (items) => {
			note.replaceChildren.apply(note, [E('span', { 'style': 'display:block' }, [T('注：', 'Note:')])].concat(
				items.map((s, i) => E('span', { 'style': 'display:block' }, ['%d、'.format(i + 1), s]))
			));
		};
		const relayNote = () => noteFill([
			T('WDS 中继-本机桥接入上级网络：本机与上级二层互通（WDS 四地址），本机 Wi-Fi 名称不变，自身 DHCP 服务关闭。', 'WDS Bridge - bridges into the upstream network over WDS (4-address): local Wi-Fi names stay unchanged and the built-in DHCP server is off.'),
			T('LAN 口与无线客户端同桥，电脑直接取上级网段地址。注意：上级 AP 需支持 WDS，不支持的上级会无法通信。', 'The LAN ports, wireless clients and the upstream link share one bridge - computers get upstream addresses directly. Note: the upstream AP must support WDS.'),
			T('接口地址选「自动」= 本机向上级 DHCP 取管理地址；选「手动」需填写上级网段的 IP 地址、网关与主 DNS。', 'Pick "Automatic" to let the device take its management address from upstream DHCP, or "Manual" to enter the upstream subnet IP, gateway and primary DNS.'),
			T('中继（桥接）模式下 bingos.setup 域名不可用（桥上 DNS 无法重定向），请使用设备 IP（地址栏所示）访问管理页。', 'In bridged relay mode the bingos.setup domain is unavailable (bridged DNS cannot be redirected) - access the admin page via the device IP shown in the address bar.')
		]);
		const wispNote = () => noteFill([
			T('万能中继-无线信号作为 WAN 上联走 NAT，路由 / DHCP / Wi-Fi 功能照常；WAN 口插线时作为备用上行。', 'Universal Repeater - the wireless link becomes the WAN uplink behind NAT; routing, DHCP and Wi-Fi keep working. A cable on the WAN port acts as a fallback uplink.'),
			T('接口地址默认由上级自动分配，选「手动」需填写上级网段的 IP 地址、网关与主 DNS。', 'Pick "Automatic" for an upstream address, or "Manual" to enter the upstream subnet IP, gateway and primary DNS.')
		]);
		/* 切模式卡联动：表单按选中模式回显对应配置段的 SSID/密码/频段/加密（两套配置独立，20261211 用户定案） */
		const applySegForm = () => {
			const seg = (md.value == 'relay') ? data.wds : data.wisp;
			if (!seg) return;
			if (seg.band) band.value = seg.band;
			if (ssidMode.value == 'manual') {
				const m = document.getElementById('rl-ssid-manual');
				if (m) m.value = seg.ssid;
			}
			if (seg.enc && seg.enc != 'none') { pass.value = seg.key || ''; }
			else { pass.value = ''; pass.disabled = true; }
		};
		const syncMode = () => {
			(md.value == 'wisp') ? wispNote() : relayNote();
			fillIf();
			applySegForm();
		};
		md.addEventListener('change', syncMode);
		applySegForm();   /* 初次渲染按当前模式回显对应段 */

		/* ---- SSID 扫描（空下拉自动扫；带空值占位，避免隐式替用户选网） ---- */
		const initialSsid = data.staSsid;
		const fillScan = (keepSsid) => {
			scanState.textContent = T('扫描中…', 'Scanning…');
			L.resolveDefault(callScan((this._br || { g2: 'radio0', g5: 'radio1' })[band.value] || band.value), {}).then(res => {
				const list = ((res && res.results) || []).slice()
					/* 按信号强度降序：强的上级网络排前面，肉眼可先挑信号好的 */
					.sort((a, b) => (b.signal != null ? b.signal : -999) - (a.signal != null ? a.signal : -999));
				const prev = ssidSel.value;
				ssidSel.innerHTML = '';
				ssidSel.appendChild(E('option', { value: '' }, [T('请扫描后选择', 'Scan and pick')]));
				for (const r of list) {
					if (!r.ssid) continue;
					ssidSel.appendChild(E('option', { value: r.ssid },
						[ r.ssid + '  (' + (r.signal != null ? r.signal + ' dBm' : '?') +
						  (r.channel != null ? ', ch ' + r.channel : '') + ')' ]));
				}
				scanState.textContent = list.length
					? T('共 ' + list.length + ' 个网络', list.length + ' networks found')
					: T('未扫到网络，请重扫或改用手动输入', 'No networks found — rescan or enter manually');
				const keep = keepSsid || prev;
				if (keep) for (const o of ssidSel.options) if (o.value == keep) ssidSel.value = keep;
			});
		};
		band.addEventListener('change', () => { pass.value = ''; fillScan(null); });
		scanBtn.addEventListener('click', () => { pass.value = ''; fillScan(null); });

		const scanRow = E('div', { 'class': 'net-f', id: 'rl-ssid-row' }, [
			E('label', { 'for': 'rl-ssid' }, [T('上级网络', 'Upstream network')]),
			ssidSel, scanBtn, scanState
		]);
		const manRow = E('div', { 'class': 'net-f', id: 'rl-ssid-manual-row' }, [
			E('label', { 'for': 'rl-ssid-manual' }, [T('上级网络', 'Upstream network')]),
			ssidManual
		]);

		const syncSsidMode = () => {
			const scan = ssidMode.value == 'scan';
			scanRow.style.display = scan ? '' : 'none';
			manRow.style.display = scan ? 'none' : '';
		};
		ssidMode.addEventListener('change', syncSsidMode);

		/* 回显现状：中继已配置（STA 有 SSID 且开启）时不触发扫描，直接显示既有参数；
		 * 重新扫描/换频段仍可更换上级。未配置过才进手动模式。 */
		if (data.on) {
			if (data.staSsid) {
				ssidSel.innerHTML = '';
				ssidSel.appendChild(E('option', { value: data.staSsid },
					[ data.staSsid + T('（当前配置）', ' (current)') ]));
				ssidSel.value = data.staSsid;
				scanState.textContent = T('已配置上级网络，点「重新扫描」可更换', 'Upstream configured — rescan to change');
			} else {
				ssidMode.value = 'manual';
				ssidSel.appendChild(E('option', { value: '' }, [T('请扫描后选择', 'Scan and pick')]));
			}
		}
		syncSsidMode();
		syncMode();

		/* 开关联动：显示/隐藏参数卡 */
		const settingSec = E('section', { 'class': 'td-card td-sect', id: 'rl-setting' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [T('中继参数', 'Relay settings')])]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'rl-mode' }, [T('工作模式', 'Work mode')]), md]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'rl-band' }, [T('上级频段', 'Upstream band')]), band]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'rl-ssid-mode' }, [T('SSID 方式', 'SSID source')]), ssidMode]),
			scanRow,
			manRow,
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'rl-pass' }, [T('Wi-Fi 密码', 'Wi-Fi password')]), pass]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'rl-if-mode' }, [T('接口地址', 'Interface address')]), ifMode]),
			ifFields,
			note
		]);
		const syncOn = () => {
			const on = onSw.get();
			settingSec.style.display = on ? '' : 'none';
			/* 不预扫描（用户定案 20261208）：点「重新扫描」按钮才扫描 */
		};
		onSw.btn.addEventListener('click', syncOn);
		syncOn();
		/* 中继已开启时进页即探测连接状态（apply 后的探测带 8s 等待，这里不等） */
		if (data.on) self._report(800);

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' }, [T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));
		this._ctx = { onSw: onSw, md: md, band: band, ssidMode: ssidMode, pass: pass, initialSsid: initialSsid };

		return E('div', { 'class': 'td-relay' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('中继', 'Relay')]),
				E('small', {}, [T('把现有 Wi-Fi 信号放大扩展。WDS 中继桥入上级网络（二层互通），万能中继走 NAT 放大。', 'Extend an existing Wi-Fi: WDS Bridge joins the upstream network at L2; Universal Repeater relays behind NAT.')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('中继开关', 'Relay switch')]), onSw.btn]),
				st
			]),
			settingSec, applyBtn,
			E('div', { id: 'rl-result' })
		]);
	},

	async _report(delay) {
		/* apply 后 netifd 重建需要时间（STA 挂上 + wwan 拿租约可超 10s），轮询重试避免误报「未连上」 */
		return new Promise(res => setTimeout(res, delay == null ? 8000 : delay)).then(async () => {
			const el = document.getElementById('rl-status');
			if (!el) return;
			let sta = false;
			for (let n = 0; n < 4 && !sta; n++) {
				const s = await L.resolveDefault(callWlStatus(), {});
				let staIf = '';
				for (const r in s) for (const i of (s[r].interfaces || []))
					if (i.section == STA && (i.config || {}).mode == 'sta') staIf = i.ifname || '';
				if (staIf) {
					const al = await L.resolveDefault(callAssoc(staIf), []);
					sta = (al || []).length > 0;
				}
				if (!sta && n < 3) await new Promise(res => setTimeout(res, 6000));
			}
			el.textContent = sta ? T('已连接上级网络，中继运行中。', 'Connected to upstream.') : T('未连上上级，请检查名称/密码。', 'Not connected — check SSID/key.');
		});
	},

	apply() {
		const ctx = this._ctx;
		const on = ctx.onSw.get();
		const md = ctx.md.value;

		/* 旧版遗留段幂等清理 */
		const cleanLegacy = () => {
			for (const s of LEGACY) if (uci.get('wireless', s)) uci.remove('wireless', s);
			for (const s of LEGACY_FW) if (uci.get('firewall', s)) uci.remove('firewall', s);
			if (uci.get('network', 'relay_wwan')) uci.remove('network', 'relay_wwan');
		};
		/* wisp/relay 各自切换时回收对方的接口段（relayd 由 init 的 network reload 触发自动停启） */
		const dropRelayBridge = () => {
			if (uci.get('network', 'relay_bridge')) uci.remove('network', 'relay_bridge');
		};
		/* 独立 wwan/relay_bridge 段的幂等清理（wisp/relay 各自使用，关闭时一并回收） */
		const dropAuxIfaces = () => {
			/* 辅助接口段保留只停用（disabled=1），切回时原样恢复——20261211 用户定案 */
			if (uci.get('network', 'wwan')) uci.set('network', 'wwan', 'disabled', '1');
			if (uci.get('network', 'relay_bridge')) uci.remove('network', 'relay_bridge');
			/* wan zone 里可能残留 wwan 成员（浏览器端 uci 无 @zone[N] 语法，遍历具名段） */
			uci.sections('firewall', 'zone').forEach(z => {
				if (z.name != 'wan') return;
				const nets = asList(uci.get('firewall', z['.name'], 'network'));
				if (nets.indexOf('wwan') > -1)
					uci.set('firewall', z['.name'], 'network', nets.filter(n => n != 'wwan'));
			});
		};
		/* wisp/relay 共用：确保独立 wwan 接口（STA 独占 DHCP 上行），并挂进 wan zone */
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

		/* 域名劫持（仅 WDS 中继，20261208 r95 修订，wan input 放行按用户定案）：
		 * WDS 中继是桥模式，不存在传统 WAN——上级流量从 wwan（wan zone）入栈也是"本机桥入侧"，
		 * 防火墙 wan zone input 直接放行（关闭中继还原 REJECT）。
		 * 域名可达三件套：
		 * ① fw4 端口重定向 bingo_relay_dns——lan 侧 53 拉回本机 dnsmasq，dest_ip（=STA 实际地址）
		 *   由 hotplug 60-bingo-relay-mgmt 动态写入（br-lan 无 IP 时裸 redirect 到不了 dnsmasq，实测坑）；
		 * ② wan zone input='ACCEPT'（本函数内，随中继开关切换）；
		 * ③ 设备端 addnhosts（/tmp/bingo-relay-mgmt.hosts，hotplug 维护）应答 bingos.setup——
		 *   旧 address=/域名/# 的 '#' 按入接口地址应答，br-lan 无 IP 时永远答不出，方案废弃。
		 * 旧版 IP 劫持段 bingo_relay_hijack 在 apply 时幂等清理。 */
		const HIJACK = 'bingo_relay_hijack';      /* 遗留：按 IP 的 DNAT，一律清除 */
		const DNS_HIJACK = 'bingo_relay_dns';     /* lan→53 端口重定向（dest_ip 由 hotplug 维护） */
		const HIJACK_DOMAIN = 'bingos.setup';
		const wanZone = () => (uci.sections('firewall', 'zone') || []).find(z => z.name === 'wan');
		/* bingos.setup 域名劫持全模式恒开（20261212 用户定案：所有状态下都能登录）——
		 * redirect 段与 wan zone input 由 uci-defaults 46 出厂创建，本函数只做幂等维护，
		 * dest_ip/addnhosts/bridge-nf 由设备端 hotplug 60 按 lan 实际地址维护（中继/路由/AP 通用）。 */
		const dnsHijackSet = (enabled) => {
			if (!uci.get('firewall', DNS_HIJACK)) uci.add('firewall', 'redirect', DNS_HIJACK);
			uci.set('firewall', DNS_HIJACK, 'src', 'lan');
			uci.set('firewall', DNS_HIJACK, 'proto', 'tcpudp');
			uci.set('firewall', DNS_HIJACK, 'src_dport', '53');
			uci.set('firewall', DNS_HIJACK, 'dest_port', '53');
			uci.set('firewall', DNS_HIJACK, 'target', 'DNAT');
			uci.set('firewall', DNS_HIJACK, 'name', DNS_HIJACK);
			uci.unset('firewall', DNS_HIJACK, 'dest_ip');  /* 待 hotplug 按本机地址写入 */
			const wz = wanZone();
			if (wz) uci.set('firewall', wz['.name'], 'input', 'ACCEPT');
			/* 旧 address/# 残留清理（addnhosts 由设备端 hotplug 用 CLI list 语义维护） */
			for (const d of (uci.sections('dhcp', 'dnsmasq') || [])) uci.remove('dhcp', d['.name'], 'address');
		};
		/* 遗留 IP 劫持清理（幂等） */
		const hijackLegacyClean = () => { if (uci.get('firewall', HIJACK)) uci.remove('firewall', HIJACK); };

		/* 手动指定：IP/网关/主 DNS 必填且须为合法 IPv4（次 DNS 选填） */
		const ipRe = /^\d{1,3}(\.\d{1,3}){3}$/;
		const ipOk = v => ipRe.test(v) && v.split('.').every(n => +n <= 255);
		const ifStatic = () => {
			const ip = document.getElementById('rl-if-ip').value.trim();
			const mask = document.getElementById('rl-if-mask').value.trim() || '255.255.255.0';
			const gw = document.getElementById('rl-if-gw').value.trim();
			const d1 = document.getElementById('rl-if-dns1').value.trim();
			const d2 = document.getElementById('rl-if-dns2').value.trim();
			if (!ipOk(ip)) { td.toast(T('请填写合法的 IP 地址', 'Enter a valid IPv4 address')); return null; }
			if (!ipOk(gw)) { td.toast(T('手动指定时网关必填', 'Gateway is required for manual setup')); return null; }
			if (!ipOk(d1)) { td.toast(T('手动指定时主 DNS 必填', 'Primary DNS is required for manual setup')); return null; }
			if (d2 && !ipOk(d2)) { td.toast(T('次 DNS 须为合法 IPv4 地址', 'Secondary DNS must be a valid IPv4')); return null; }
			return { ip: ip, mask: mask, gw: gw, dns: [d1, d2].filter(v => v) };
		};

		if (on) {
			const manual = ctx.ssidMode.value == 'manual';
			const ssidEl = document.getElementById(manual ? 'rl-ssid-manual' : 'rl-ssid');
			const ssid = ((ssidEl && ssidEl.value) || '').trim();
			if (!ssid) { td.toast(T('请扫描选择或手动填写上级 Wi-Fi 名称', 'Pick or enter the upstream SSID')); return; }
		}

		return L.resolveDefault((function(){ try { uci.unload('wireless'); } catch (e) {} return uci.load(['network', 'wireless', 'dhcp', 'bingo', 'firewall']); })(), null).then(() => {
			/* radio 存在性用 load 时 ubus 提取的 _br（uci 缓存竞态下 radios() 会读空误判，20261211 M9 回归根因） */
			const rd = this._br;
			if (!rd || !rd.g2 || !rd.g5) { td.toast(T('无线频段缺失，无法配置中继')); return; }

			/* STA 具名段（与 mode.js 共用 mode_sta） */
			const staWrite = (network) => {
				if (!uci.get('wireless', STA)) uci.add('wireless', 'wifi-iface', STA);
				uci.set('wireless', STA, 'device', (this._br || { g2: 'radio0', g5: 'radio1' })[ctx.band.value] || ctx.band.value);
				uci.set('wireless', STA, 'mode', 'sta');
				uci.set('wireless', STA, 'network', network);
				uci.set('wireless', STA, 'disabled', '0');
				const manual = ctx.ssidMode.value == 'manual';
				const ssidEl = document.getElementById(manual ? 'rl-ssid-manual' : 'rl-ssid');
				const ssid = ((ssidEl && ssidEl.value) || '').trim();
				uci.set('wireless', STA, 'ssid', ssid);
				const key = ctx.pass.value;
				if (key) {
					uci.set('wireless', STA, 'encryption', 'psk2');
					uci.set('wireless', STA, 'key', key);
				} else if (ssid != ctx.initialSsid) {
					/* 切了 SSID 又留空 = 上级是开放网 */
					uci.set('wireless', STA, 'encryption', 'none');
					uci.unset('wireless', STA, 'key');
				}
			};

			const wanOn = (name, onv) => uci.set('network', name, 'disabled', onv ? '0' : '1');
			/* 模式记忆：bingo.mode 段缺省时创建（与 mode.js 互通） */
			const modeMemo = (m) => {
				if (!uci.get('bingo', 'mode')) uci.add('bingo', 'net', 'mode');
				uci.set('bingo', 'mode', 'cur', m);
			};
			const ports = (list) => {
				if (Array.isArray(this._physPorts) && this._physPorts.length)
					list = list.filter(p => this._physPorts.indexOf(p) > -1);
				uci.set('network', '@device[0]', 'ports', list);
			};
			/* 桥端口集动态构建（20261213 用户定案：所有模式 lan 全部进桥，AP 额外 wan 入桥） */
			const lanN = (this._physPorts || ['lan1','lan2']).filter(p => /^lan\d+$/.test(p));

			/* LAN 静态口径：只改 proto 不删 ipaddr/netmask 字段（切回路由/AP 即恢复） */
			const lanStatic = () => {
				uci.set('network', 'lan', 'proto', 'static');
				uci.set('network', 'lan', 'ipaddr', uci.get('network', 'lan', 'ipaddr') || '192.168.1.1');
				uci.set('network', 'lan', 'netmask', uci.get('network', 'lan', 'netmask') || '255.255.255.0');
				uci.unset('network', 'lan', 'gateway');
				uci.set('dhcp', 'lan', 'ignore', '0');
				uci.set('dhcp', 'lan', 'ra', 'server');
				uci.set('dhcp', 'lan', 'ra_slaac', '1');
			};

			cleanLegacy();
			hijackLegacyClean();
			/* 劫持目的地记忆已废弃（IP DNAT→域名），不再读取既有规则值 */
			if (!on) {
				/* 关闭：两套 STA 段都停用（配置保留不删除，20261211 用户定案） */
				for (const n of ['wds_sta', 'wisp_sta', 'mode_sta']) {
					if (uci.get('wireless', n)) {
					uci.set('wireless', n, 'disabled', '1');
					uci.unset('wireless', n, 'wds');   /* 真桥 WDS 标志回收 */
				}
				}
			ports(lanN);
			wanOn('wan', true); wanOn('wan6', true);
			dropAuxIfaces();
			lanStatic();
			hijackLegacyClean();
			dnsHijackSet(false);
			modeMemo('router');
			} else if (md == 'relay') {
				/* WDS 中继：WDS 四地址真桥（20261208 用户定案，放开「不用 WDS」红线）。
				 * STA 带 wds=1 桥入 br-lan，LAN1/LAN2 与无线 AP/STA 同桥；lan 接口向上级
				 * DHCP 取一个地址（设备管理可达），LAN 客户端经真桥透传直接取上级租约。
				 * 不用 relayd 伪桥（其不代理设备自身地址，管理页不可达，实测坑）。
				 * bingos.setup 劫持依赖 kmod-br-netfilter 拦桥上 DNS（fw4 DNAT 生效前提）。 */
				staWrite('lan');
				uci.set('wireless', STA, 'wds', '1');
				dropRelayBridge();
				dropAuxIfaces();
				ports(lanN);
				wanOn('wan', false); wanOn('wan6', false);
				if (document.getElementById('rl-if-mode').value == 'static') {
					const f = ifStatic();
					if (!f) return;
					uci.set('network', 'lan', 'proto', 'static');
					uci.set('network', 'lan', 'ipaddr', f.ip);
					uci.set('network', 'lan', 'netmask', f.mask);
					uci.set('network', 'lan', 'gateway', f.gw);
					uci.set('network', 'lan', 'dns', f.dns);
				} else {
					uci.unset('network', 'lan', 'ipaddr');
					uci.unset('network', 'lan', 'netmask');
					uci.unset('network', 'lan', 'gateway');
					uci.unset('network', 'lan', 'dns');
					uci.set('network', 'lan', 'proto', 'dhcp');
				}
				uci.set('dhcp', 'lan', 'ignore', '1');
				uci.set('dhcp', 'lan', 'ra', 'disabled');
				pickSta('relay');  /* 本分支写 wds_sta */
				/* 停用对方段（万能中继 wisp_sta）——两套配置独立保存，互不覆盖，只停用不删除 */
				if (uci.get('wireless', 'wisp_sta')) uci.set('wireless', 'wisp_sta', 'disabled', '1');
				if (uci.get('wireless', 'mode_sta')) uci.set('wireless', 'mode_sta', 'disabled', '1');
				/* WDS 中继：启用域名劫持（bingos.setup→本机，DNS 拉回+dnsmasq 应答） */
				dnsHijackSet(true);
				modeMemo('relay');
			} else {
				pickSta('wisp');  /* 本分支写 wisp_sta */
				/* 停用对方段（WDS 中继 wds_sta）——两套配置独立保存，互不覆盖，只停用不删除 */
				if (uci.get('wireless', 'wds_sta')) uci.set('wireless', 'wds_sta', 'disabled', '1');
				if (uci.get('wireless', 'mode_sta')) uci.set('wireless', 'mode_sta', 'disabled', '1');
				/* 万能中继：STA 独占 wwan 接口（修复：旧实现与有线 wan 共用接口，
				 * udhcpc 只跑在有线 netdev 上，纯无线场景拿不到地址）。网线插着时
				 * wan 仍是备用上行（同 zone 双 DHCP，wwan metric=20 优先级靠后）。 */
				ensureWwan();
				dropRelayBridge();
				staWrite('wwan');
				ports(lanN);
				wanOn('wan', true); wanOn('wan6', true);
				if (document.getElementById('rl-if-mode').value == 'static') {
					const f = ifStatic();
					if (!f) return;
					uci.set('network', 'wan', 'proto', 'static');
					uci.set('network', 'wan', 'ipaddr', f.ip);
					uci.set('network', 'wan', 'netmask', f.mask);
					uci.set('network', 'wan', 'gateway', f.gw);
					uci.set('network', 'wan', 'dns', f.dns);
				} else {
					uci.set('network', 'wan', 'proto', 'dhcp');
					uci.unset('network', 'wan', 'ipaddr');
					uci.unset('network', 'wan', 'netmask');
					uci.unset('network', 'wan', 'gateway');
					uci.unset('network', 'wan', 'dns');
				}
				/* 万能中继：本机 LAN 仍是 192.168.1.1，无需劫持 */
				dnsHijackSet(false);
				lanStatic();
				modeMemo('wisp');
			}

			return uci.save().then(() => uci.apply(150, false)).then(() => {
				/* 刷新「未保存的配置」徽标：以服务端 uci.changes() 为准（与其他页面同口径） */
				try { td.refreshChangesIndicator(); window.setTimeout(() => td.refreshChangesIndicator(), 1500); } catch (e) {}
				document.getElementById('rl-result').innerHTML =
					'<div class="alert-message info"><h4>' + esc(
						on
						? (md == 'relay'
							? T('已开启中继（WDS 中继，二层桥）。本机与上级二层互通，本机管理地址由上级分配（一个地址），浏览器访问 bingos.setup 即可回到管理页。', 'Repeater enabled (WDS Bridge). This device is L2-bridged to the upstream and takes one upstream address as its management address — reach the admin page via bingos.setup.')
							: T('已开启中继（万能中继，带 NAT）。无线作为 WAN 上联走 NAT。', 'Repeater enabled (Universal Repeater). The wireless link works as the WAN uplink behind NAT.'))
						: T('已关闭中继，网络恢复路由模式。', 'Relay disabled; back to router mode.')
					) + '</h4></div>';
				if (on) return this._report();
				else {
					const el = document.getElementById('rl-status');
					if (el) el.textContent = T('未开启', 'Off');
				}
			}).catch(e => td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e)));
		});
	}
});
