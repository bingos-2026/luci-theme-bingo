'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 设置向导：外网设置 + Wi-Fi 快速设置，一个页面设完。
 * 上网方式一级单选：有线 / 万能中继；有线再分自动获取/宽带拨号/手动指定；
 * 中继新建独立 wwan 接口（proto dhcp、metric 20），不动 wan 与原有 AP 段。
 * 多WAN：wan metric 10 优先、wwan metric 20 兜底，双线上网不引入 mwan3。
 * 应用走 uci commit + uci.apply（netifd 会同时重载无线）。
 * 设计原则：能不动的不动——字段留空即保持原值。 */

const T = td.T, icon = td.icon, esc = td.esc;

const callReload = rpc.declare({ object: 'network', method: 'reload' });
const callWanStatus = rpc.declare({
	object: 'network.interface.wan', method: 'status', expect: { '': {} }
});
/* 中继接口 wwan 的状态（wire 模式下不存在，resolveDefault 兜底返回 null） */
const callWwanStatus = rpc.declare({
	object: 'network.interface.wwan', method: 'status', expect: { '': {} }
});
/* WISP 中继：扫描指定 radio 下的上级 Wi-Fi（走 iwinfo scan，需要 ACL 放行 iwinfo scan） */
const callWispScan = rpc.declare({
	object: 'iwinfo', method: 'scan', params: [ 'device' ], expect: { 'results': [] }
});

/* 读取 radioX 下第一个非访客 AP 段（mode=ap 且不在 guest 网络里） */
function mainAp(radio) {
	return (uci.sections('wireless', 'wifi-iface') || []).find(s =>
		s.device == radio && s.mode == 'ap' &&
		!((Array.isArray(s.network) ? s.network : String(s.network || '').split(' ')).some(n => /guest/i.test(n))));
}

function firstIf(config, type) {
	return (uci.sections(config, type) || [])[0];
}

function opt(section, name, fallback) {
	const v = section ? section[name] : null;
	return (v == null || v === '') ? (fallback || '') : v;
}

/* 接口的 network 列表（可能是数组或空格分隔字符串） */
function netsOf(s) {
	return Array.isArray(s.network) ? s.network : String(s.network || '').split(' ');
}

return view.extend({
	load() {
		return L.resolveDefault(uci.load(['network', 'wireless']), null).then(() => {
			const wan = uci.get('network', 'wan') || {};
			const wifi = [];
			uci.sections('wireless', 'wifi-device').forEach(r => {
				const ap = mainAp(r['.name']);
				if (ap) wifi.push({ radio: r['.name'], band: r.band || (r['.name'].indexOf('0') > -1 ? '2g' : '5g'), ap: ap, disabled: !!r.disabled || !!ap.disabled });
			});
			/* STA 现状回显（与 mode.js/relay.js 同口径：wisp_sta，legacy wwan 兼容） */
			const sta = (uci.sections('wireless', 'wifi-iface') || [])
				.find(s => s['.name'] == 'wisp_sta') || (uci.sections('wireless', 'wifi-iface') || []).find(s => s['.name'] == 'wwan') || null;
			/* 中继在用判定（20261213 用户报障修复）：万能中继走独立 wwan 接口、wan.proto 始终
			 * 是 dhcp，不能只看 wan.proto 推断上网方式；有启用的 wisp_sta/wwan STA 段即视为中继 */
			const staOn = !!(sta && sta.mode == 'sta' && (sta.disabled == null || sta.disabled == '' || sta.disabled == '0'));
			return { wan: wan, wifi: wifi, staSsid: sta ? (sta.ssid || '') : '', staKey: sta ? (sta.key || '') : '', staOn: staOn, staRadio: sta ? (sta.device || '') : '' };
		});
	},

	render(data) {
		const wan = data.wan, wifi = data.wifi, staSsid = data.staSsid || '', staKey = data.staKey || '', staRadio = data.staRadio || '';
		const oldProto = wan.proto || 'dhcp';

		/* ---- 外网设置：一级单选（有线 / 万能中继） ---- */
		/* wz-i：向导页输入框/下拉框统一尺寸（宽高一致、左缘对齐，见 cascade.css） */
		const connMode = E('select', { id: 'wz-proto', 'class': 'wz-i' }, [
			E('option', { value: 'wire' }, [T('有线联网', 'Wired')]),
			E('option', { value: 'wisp' }, [T('万能中继', 'Universal Repeater')])
		]);
		/* 上网方式：中继 STA 在用 → 万能中继；否则按 wan.proto（20261213 用户报障修复） */
		connMode.value = (data.staOn || oldProto == 'wisp') ? 'wisp' : 'wire';

		/* 二级下拉（仅有线）：自动获取 / 宽带拨号 / 手动指定 */
		const wireProto = E('select', { id: 'wz-wire-proto', 'class': 'wz-i' }, [
			E('option', { value: 'dhcp' }, [T('自动获取（DHCP）', 'Automatic (DHCP)')]),
			E('option', { value: 'pppoe' }, [T('宽带拨号（PPPoE）', 'PPPoE dial-up')]),
			E('option', { value: 'static' }, [T('手动指定（Static）', 'Manual (Static IP)')])
		]);
		wireProto.value = (oldProto == 'wisp') ? 'r-dhcp' : oldProto;
		/* 万能中继回显：wwan/lan proto=static → relayProto=static + 地址回填（r-dhcp/r-static 供 sync 显示用） */
		const wwanSec = (uci.get('network', 'wwan') || {});
		if (oldProto == 'wisp' && wwanSec.proto == 'static') {
			relayProto.value = 'static'; syncRelayProto();
			const el = (id, v) => { const n = document.getElementById(id); if (n && v) n.value = v; };
			el('wz-rl-ip', wwanSec.ipaddr); el('wz-rl-mask', wwanSec.netmask);
			el('wz-rl-gw', wwanSec.gateway);
			el('wz-rl-dns', Array.isArray(wwanSec.dns) ? wwanSec.dns[0] : (wwanSec.dns || ''));
			el('wz-rl-dns2', Array.isArray(wwanSec.dns) ? (wwanSec.dns[1] || '') : '');
		}

		const fld = (id, label, value, type) =>
			E('div', { 'class': 'wz-f' }, [
				E('label', { 'for': id }, [label]),
				E('input', { id: id, 'class': 'wz-i', type: type || 'text', value: value || '', placeholder: '' })
			]);

		const pp = E('div', { 'class': 'wz-grp' }, [
			fld('wz-pppoe-user', T('宽带账号', 'ISP username'), wan.username),
			fld('wz-pppoe-pass', T('宽带密码', 'ISP password'), wan.password, 'password')
		]);

		const st = E('div', { 'class': 'wz-grp' }, [
			fld('wz-st-ip', T('IP 地址', 'IPv4 address'), wan.ipaddr),
			fld('wz-st-mask', T('子网掩码', 'Subnet mask'), wan.netmask || '255.255.255.0'),
			fld('wz-st-gw', T('网关', 'Gateway'), wan.gateway),
			fld('wz-st-dns', T('主 DNS 服务器', 'Primary DNS'), (Array.isArray(wan.dns) ? wan.dns[0] : wan.dns) || ''),
			fld('wz-st-dns2', T('次 DNS 服务器', 'Secondary DNS'), Array.isArray(wan.dns) ? (wan.dns[1] || '') : '')
		]);

	/* ---- WISP 中继子区域：选上级 radio、扫描上级 SSID、填密码 ---- */
	/* 频段标签：必须明确 2.4G / 5G。band 属性优先，缺省时用 .name 里的数字猜 */
	const bandLabel = r => {
		const b = r.band || (String(r['.name']).indexOf('0') > -1 ? '2g' : '5g');
		return td.bandFull(b == '2g' ? '2g' : '5g');
	};
	/* 频段下拉：列出全部 wifi-device，用户明确选中继哪个频段的 radio */
	const radios = uci.sections('wireless', 'wifi-device') || [];
	const wispRadio = E('select', { id: 'wz-wisp-radio', 'class': 'wz-i' },
		radios.map(r => E('option', { value: r['.name'] }, [bandLabel(r)])));
	/* 频段预选当前 STA 的 radio（20261213 用户报障：中继在 5G，回进向导默认 2.4G 把频段改坏） */
	const _staRadio = staSsid ? staRadio : '';

	/* SSID 方式（与 mode.js/relay.js 同款实现，20261209 用户定稿三处统一）：
	 * 扫描选择=下拉展示扫描结果；手动输入=独立手输行 */
	const wispSsidMode = E('select', { id: 'wz-ssid-mode', 'class': 'wz-i' }, [
		E('option', { value: 'scan' }, [T('扫描选择', 'Pick from scan')]),
		E('option', { value: 'manual' }, [T('手动输入', 'Enter manually')])
	]);
	/* 上级 SSID：下拉展示扫描结果 */
	const wispSsid = E('select', { id: 'wz-wisp-ssid', 'class': 'wz-i' }, [E('option', { value: '' }, [T('（点"扫描"查找上级 Wi‑Fi）', '(press "Scan" to find upstream Wi‑Fi)')])]);
	const wispSsidManual = E('input', { id: 'wz-wisp-ssid-manual', 'class': 'wz-i', type: 'text', placeholder: T('上级 Wi-Fi 名称（手动填写）', 'Upstream SSID (manual)') });
	const wispScanState = E('span', { 'class': 'md-hint', id: 'wz-scan-state' });
	const wispKey = E('input', { id: 'wz-wisp-key', 'class': 'wz-i', type: 'password', placeholder: T('留空 = 开放网络', 'empty = open network') });
	td.pwdEye(wispKey);

	/* 本次扫描结果表：ssid → 是否开放网（apply 前校验 + 开放网清密码都要用） */
	const wispSeen = {};

	/* 开放网联动：选中的上级是开放网络时清空并禁用密码框，避免旧密码污染开放网 */
	const syncWispKey = ssid => {
		if (wispSeen[ssid] === true) {
			wispKey.value = '';
			wispKey.disabled = true;
			wispKey.placeholder = T('开放网络无需密码', 'No password needed for an open network');
		} else {
			wispKey.disabled = false;
			wispKey.placeholder = T('留空 = 开放网络', 'empty = open network');
		}
	};
	wispSsid.addEventListener('change', () => syncWispKey(wispSsid.value));

	/* 把扫描结果填进下拉：去重、排除本机 AP 的 SSID；prev 是重扫前用户已选的 SSID，扫完恢复 */
	const fillSsidOptions = (entries, radio, prev) => {
		/* 本机已有 SSID 集合（自己的 AP，别中继自己） */
		const own = new Set((uci.sections('wireless', 'wifi-iface') || [])
			.filter(s => s.device == radio)
			.map(s => String(s.ssid || '')).filter(v => v));
		const seen = new Set();
		wispSsid.innerHTML = '';
		let n = 0;
		for (const e of (entries || [])) {
			const ssid = String(e.ssid || '');
			if (!ssid || own.has(ssid) || seen.has(ssid)) continue;
			seen.add(ssid);
			/* 信号强度：优先 quality（0-100），否则由 dBm 估算 */
			const sig = (e.quality != null) ? Number(e.quality)
				: Math.min(100, Math.max(0, Math.round((Number(e.signal || -100) + 100) * 1.4)));
			/* 加密方式简述；同时记录是否开放网（open），供选择联动与 apply 校验 */
			const enc = e.encryption;
			const open = !(enc && enc.enabled !== false && (typeof enc == 'string' || enc.wpa || enc.wpa2 || enc.wpa3));
			wispSeen[ssid] = open;
			let encTxt = T('开放', 'Open');
			if (!open) {
				const arr = (typeof enc == 'string') ? [enc] : [].concat(enc.wpa || [], enc.wpa2 || [], enc.wpa3 || []);
				encTxt = arr.length ? arr.join('/') : T('加密', 'Encrypted');
			}
			wispSsid.appendChild(E('option', { value: ssid },
				[T('%s (加密: %s, 信号%d%%)', '%s (encryption: %s, signal %d%%)').format(ssid, encTxt, sig)]));
			n++;
		}
		if (!n) wispSsid.appendChild(E('option', { value: '' }, [T('（未扫到可用网络）', '(no networks found)')]));
		/* 切频段自动重扫后恢复用户已选值，避免 apply 读到别的 AP */
		if (prev && seen.has(prev)) {
			wispSsid.value = prev;
			syncWispKey(prev);
		} else syncWispKey(wispSsid.value);
	};

	/* 扫描动作：拿选中 radio 的上级 Wi-Fi 列表填下拉（记住重扫前已选的 SSID） */
	const scanWisp = () => {
		const radio = wispRadio.value;
		if (!radio) return;
		const prev = wispSsid.value;
		wispSsid.innerHTML = '';
		wispSsid.appendChild(E('option', { value: '' }, [T('（扫描中…）', '(scanning…)')]));
		return L.resolveDefault(callWispScan(radio), null).then(res => {
			if (res == null) {
				/* rpc 失败（ACL/超时/驱动忙）：不再静默吞掉，明确提示（20261212 用户报「点扫描没反应」） */
				wispSsid.innerHTML = '';
				wispSsid.appendChild(E('option', { value: '' }, [T('（扫描失败，请重试或换频段）', '(scan failed, retry or switch band)')]));
				return;
			}
			const list = Array.isArray(res) ? res : (res && res.results) || [];
			fillSsidOptions(list, radio, prev);
		}).catch(() => {
			wispSsid.innerHTML = '';
			wispSsid.appendChild(E('option', { value: '' }, [T('（扫描失败，请重试或换频段）', '(scan failed, retry or switch band)')]));
		});
	};

	/* 万能中继联网方式（20261212 用户定案：仅「自动获取/手动指定」两项）+ 手动地址组 */
	const relayProto = E('select', { id: 'wz-rl-proto', 'class': 'wz-i' }, [
		E('option', { value: 'dhcp' }, [T('自动获取（DHCP）', 'Automatic (DHCP)')]),
		E('option', { value: 'static' }, [T('手动指定（Static）', 'Manual (Static IP)')])
	]);
	relayProto.value = 'dhcp';
	const relayAddr = E('div', { 'class': 'wz-grp', id: 'wz-rl-addr' }, [
		fld('wz-rl-ip', T('IP 地址', 'IPv4 address'), ''),
		fld('wz-rl-mask', T('子网掩码', 'Subnet mask'), '255.255.255.0'),
		fld('wz-rl-gw', T('网关', 'Gateway'), ''),
		fld('wz-rl-dns', T('主 DNS 服务器', 'Primary DNS'), ''),
		fld('wz-rl-dns2', T('次 DNS 服务器', 'Secondary DNS'), '')
	]);
	const syncRelayProto = () => { relayAddr.style.display = (relayProto.value == 'static') ? '' : 'none'; };
	relayProto.addEventListener('change', syncRelayProto);
	syncRelayProto();

	/* 扫描按钮：显式 addEventListener（20261209 修复——E() 的 'click' 键会被静默丢弃，
	   createHandlerFn 包装从未挂上，按钮点了无反应；写法对齐 relay.js/mode.js 定稿；
	   必须先于 wisp 组装声明，const TDZ 否则整页 ReferenceError） */
	const scanBtn = E('button', { 'class': 'btn', 'type': 'button' }, [T('扫描', 'Scan')]);
	scanBtn.addEventListener('click', scanWisp);

	const wispScanRow = E('div', { 'class': 'wz-f', 'id': 'wz-ssid-scan-row' }, [
		E('label', { 'for': 'wz-wisp-ssid' }, [T('上级 Wi‑Fi 名称', 'Upstream SSID')]),
		wispSsid,
		scanBtn,
		wispScanState
	]);
	const wispManualRow = E('div', { 'class': 'wz-f', 'id': 'wz-ssid-manual-row' }, [
		E('label', { 'for': 'wz-wisp-ssid-manual' }, [T('上级 Wi‑Fi 名称', 'Upstream SSID')]),
		wispSsidManual
	]);
	const wisp = E('div', { 'class': 'wz-grp' }, [
		E('div', { 'class': 'wz-f' }, [E('label', { 'for': 'wz-rl-proto' }, [T('联网方式', 'Connection method')]), relayProto]),
		relayAddr,
		E('div', { 'class': 'wz-f' }, [E('label', { 'for': 'wz-wisp-radio' }, [T('中继频段', 'Relay band')]), wispRadio]),
		E('div', { 'class': 'wz-f' }, [E('label', { 'for': 'wz-ssid-mode' }, [T('SSID 方式', 'SSID source')]), wispSsidMode]),
		wispScanRow,
		wispManualRow,
		E('div', { 'class': 'wz-f' }, [E('label', { 'for': 'wz-wisp-key' }, [T('Wi‑Fi 密码', 'Password')]), wispKey])
	]);

	/* 不预扫描（用户定案 20261208）：点「扫描」按钮才扫描；频段切换只清空列表 */
	const scanPlaceholder = () => {
		wispSsid.innerHTML = '';
		wispSsid.appendChild(E('option', { value: '' }, [T('（请点「扫描」扫描上级 Wi‑Fi）', '(press Scan to search)')]));
	};
	wispRadio.addEventListener('change', scanPlaceholder);

	/* ---- 有线二级下拉行（一级选"有线"时才显示） ---- */
	const wireRow = E('div', { 'class': 'wz-f' }, [E('label', { 'for': 'wz-wire-proto' }, [T('联网方式', 'Connection method')]), wireProto]);

		/* ---- Wi-Fi 快速设置 ---- */
		const wifiRows = wifi.map(w => {
			const band = td.bandFull(w.band == '2g' ? '2g' : '5g');
			/* 两频段默认开启，不再提供开关；ssid/key 直接用唯一 id 取值 */
			return E('div', { 'class': 'wz-wifi', 'data-radio': w.radio }, [
				E('b', {}, [band]),
				fld('wz-ssid-' + w.radio, T('Wi‑Fi 名称', 'Network name (SSID)'), opt(w.ap, 'ssid', 'OpenWrt')),
				fld('wz-key-' + w.radio, T('Wi‑Fi 密码', 'Password (8+ characters)'), opt(w.ap, 'key'), 'password')
			]);
		});
		const wifiCard = wifi.length
			? E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('Wi‑Fi 快速设置', 'Quick Wi‑Fi setup')])]),
				E('small', { 'class': 'wz-note' }, [T('留空密码表示不修改当前密码。', 'Leave the password empty to keep the current one.')]),
				...wifiRows
			])
			: null;

		/* ---- 显示切换：一级选有线 → 二级联网方式 + 对应字段；选中继 → 中继配置 ---- */
		const sync = () => {
			const relay = connMode.value != 'wire';   /* wisp=万能中继，走中继 UI */
			let p = wireProto.value;
			if (p[0] == 'r') p = p.slice(2);          /* r-dhcp/r-static → dhcp/static（中继侧口径） */
			wireRow.style.display = relay ? 'none' : '';
			pp.style.display = (!relay && p == 'pppoe') ? '' : 'none';
			st.style.display = (!relay && p == 'static') ? '' : 'none';
			wisp.style.display = relay ? '' : 'none';
			/* 首次切到中继：不预扫描（用户定案 20261208），点「扫描」按钮才扫描 */
		};
		connMode.addEventListener('change', sync);
		wireProto.addEventListener('change', sync);
		sync();

		/* SSID 扫描/手动切换（mode.js 同款）。注意：render 阶段节点尚未挂 DOM，
		 * 必须持引用，不能 getElementById（游离节点查不到 → null 崩载入） */
		if (_staRadio && radios.some(r => r['.name'] == _staRadio)) wispRadio.value = _staRadio;

		const syncSsidMode = () => {
			const scan = wispSsidMode.value == 'scan';
			wispScanRow.style.display = scan ? '' : 'none';
			wispManualRow.style.display = scan ? 'none' : '';
		};
		wispSsidMode.addEventListener('change', syncSsidMode);

		/* STA 现状回显（mode.js/relay.js 同口径）：已配置 SSID 直显「当前配置」，
		 * 不依赖扫描结果命中；密码回显；未配置则默认手动输入 */
		if (staSsid) {
			wispSsid.appendChild(E('option', { value: staSsid }, [staSsid + T('（当前配置）', ' (current)')]));
			wispSsid.value = staSsid;
			wispScanState.textContent = T('已配置上级网络，点「扫描」可更换', 'Upstream configured — scan to change');
			if (staKey) wispKey.value = staKey;
		} else {
			wispSsidMode.value = 'manual';
		}
		syncSsidMode();

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' },
			[T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));
		this._ctx = { connMode: connMode, wireProto: wireProto, wan: wan, wifi: wifi, wispSeen: wispSeen, staSsid: staSsid };

		const root = E('div', { 'class': 'td-wizard' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('设置向导', 'Setup wizard')]),
				E('small', {}, [T('两步设完：外网 → Wi‑Fi。不填的字段保持原样。', 'Internet, then Wi‑Fi. Empty fields keep their current value.')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('外网设置', 'Internet setup')])]),
				E('div', { 'class': 'wz-f' }, [E('label', {}, [T('上网方式', 'Connection type')]), connMode]),
				wireRow, pp, st, wisp
			]),
			wifiCard,
			applyBtn,
			E('div', { id: 'wz-result' })
		]);

		return root;
	},

	/* 8 秒后回报：wan 与 wwan 双状态（wire 模式下 wwan 不存在属正常） */
	_report(box, mode) {
			if (mode == 'relay') mode = 'wisp';  /* 兼容旧调用 */
		return new Promise(res => setTimeout(res, 8000)).then(() =>
			Promise.all([
				L.resolveDefault(callWanStatus(), {}),
				L.resolveDefault(callWwanStatus(), {})
			]).then(([ s, r ]) => {
				const wanUp = s && (s.up || (s['ipv4-address'] || []).length);
				const wwUp = r && (r.up || (r['ipv4-address'] || []).length);
				let msg;
				if (mode == 'wisp') {
					msg = wwUp
						? (wanUp ? T('中继已连通（有线 + 中继多WAN 同时在线）', 'Relay is up (wired + relay multi-WAN both online)')
						         : T('中继已连通', 'Relay is up'))
						: T('已应用。中继暂未连通，请核对上级 Wi‑Fi 名称与密码。', 'Applied. Relay is not up yet — check the upstream SSID and password.');
				} else {
					msg = wanUp
						? T('外网已连通', 'Internet is up')
						: T('已应用。外网暂未连通，请核对宽带账号或线路。', 'Applied. Internet is not up yet — check the ISP credentials or the line.');
				}
				const h = box.querySelector('h4');
				if (h) h.textContent = msg;
			}));
	},

	apply() {
		/* 渲染时把上下文存到 this._ctx，避免依赖 createHandlerFn 的参数传递 */
		const ctx = this._ctx;

		/* ---- 一级选中继：走中继专用链路（不动 wan 的 proto） ---- */
		if (ctx.connMode.value != 'wire')
			return this._applyRelay();

		/* ---- 有线：按二级联网方式写 wan，同时关闭中继 ---- */
		let proto = ctx.wireProto.value;
		if (proto[0] == 'r') proto = proto.slice(2);   /* r-dhcp/r-static → dhcp/static（有线侧口径） */

		const wanSet = {}, wanDel = [];
		wanSet.proto = proto;
		wanSet.metric = '10';   /* 有线优先：多WAN 双默认路由 wan=10、wwan=20（不引入 mwan3） */
		if (proto == 'pppoe') {
			const user = document.getElementById('wz-pppoe-user').value;
			if (!user) { td.toast(T('请填写宽带账号', 'Please enter the ISP username')); return; }
			wanSet.username = user;
			const pass = document.getElementById('wz-pppoe-pass').value;
			if (pass) wanSet.password = pass;
		} else if (proto == 'static') {
			const ip = document.getElementById('wz-st-ip').value;
			const gw = document.getElementById('wz-st-gw').value;
			if (!ip || !gw) { td.toast(T('请填写 IP 地址和网关', 'Please enter the IPv4 address and gateway')); return; }
			wanSet.ipaddr = ip; wanSet.netmask = document.getElementById('wz-st-mask').value; wanSet.gateway = gw;
			/* 主/次 DNS（20261209 用户定稿）：写 list，与 mode.js 口径一致；两项皆空则不写 */
			const dns1 = document.getElementById('wz-st-dns').value.trim();
			const dns2 = document.getElementById('wz-st-dns2').value.trim();
			const dnsList = [dns1, dns2].filter(v => v);
			if (dnsList.length) wanSet.dns = dnsList;
		}
		if (proto != 'pppoe') { wanDel.push('username', 'password'); }
		if (proto != 'static') { wanDel.push('ipaddr', 'netmask', 'gateway', 'dns'); }

		/* 无线：只动主 AP 段的 ssid/key；两频段一律保持开启（radio 与 AP 段 disabled='0'，不从 UI 读取） */
		const wifiSet = {};
		for (const w of ctx.wifi) {
			const ssid = document.getElementById('wz-ssid-' + w.radio);
			const keyEl = document.getElementById('wz-key-' + w.radio);
			if (!ssid || !keyEl) return;
			const set = {};
			const ssidV = ssid.value, key = keyEl.value;
			if (ssidV) set.ssid = ssidV;
			if (key) {
				if (key.length < 8) { td.toast(T('Wi‑Fi 密码至少 8 位', 'The Wi‑Fi password needs at least 8 characters')); return; }
				set.key = key;
			}
			set.disabled = '0';
			wifiSet[w.ap['.name']] = set;
			wifiSet[w.radio] = { disabled: '0' };
		}

		return uci.load(['network', 'wireless']).then(() => {
			/* 统一走 LuCI 的 uci 模块管道（与原生配置页同一条已验证路径）；uci.set 是逐选项签名 */
			for (const k in wanSet) uci.set('network', 'wan', k, wanSet[k]);
			for (const o of wanDel) uci.unset('network', 'wan', o);
			for (const sid in wifiSet)
				for (const k in wifiSet[sid]) uci.set('wireless', sid, k, wifiSet[sid][k]);

			/* 有线模式：停用中继——STA 段与 wwan 接口段保留只停用（disabled=1，20261211 用户定案：
			 * 之前的配置也需要保存只是不应用），不删除段本身 */
			(uci.sections('wireless', 'wifi-iface') || []).forEach(s => {
				if (s['.name'] == 'wwan' || (s.mode == 'sta' && netsOf(s).indexOf('wwan') > -1))
					uci.set('wireless', s['.name'], 'disabled', '1');
			});
			if (uci.get('network', 'wwan'))
				uci.set('network', 'wwan', 'disabled', '1');
			/* 恢复有线：wan 配置从未被删，清停用标记即原样生效（20261213 用户定案，与 mode/relay 同口径） */
			uci.unset('network', 'wan', 'auto');
			uci.set('network', 'wan', 'disabled', '0');

			return uci.save().then(() => uci.apply(120, false)).then(() => {
				/* 刷新「未保存的配置」徽标：以服务端 uci.changes() 为准（与其他页面同口径，用户定案） */
				try { td.refreshChangesIndicator(); window.setTimeout(() => td.refreshChangesIndicator(), 1500); } catch (e) {}
				const box = document.getElementById('wz-result');
				box.innerHTML = '<div class="alert-message info"><h4>' +
					esc(T('已保存，正在应用…', 'Saved, applying…')) +
					'</h4><p>' + esc(T('Wi‑Fi 名称或密码变了的话，手机需要重新连一次。', 'If the Wi‑Fi name or password changed, reconnect your devices.')) + '</p></div>';
				return this._report(box, 'wire');
			}).catch(e => {
				td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e));
			});
			});
	},

	/* 中继专用应用：不动 wan 的 proto；新建/复用独立接口段 wwan（proto dhcp、metric 20 兜底），
	 * STA 段固定名 wwan 且改绑 ['wwan']；原有 AP 接口（default_radio0/1 等）完全不动 */
	_applyRelay() {
		const radio = document.getElementById('wz-wisp-radio').value;
		const byMode = document.getElementById('wz-ssid-mode').value == 'manual';
		const manual = document.getElementById('wz-wisp-ssid-manual').value.trim();
		const dropdown = document.getElementById('wz-wisp-ssid').value;
		/* 按「SSID 方式」取值（mode.js 同款）：手动=手输行；扫描=下拉值 */
		const ssid = byMode ? manual : dropdown;
		const keyEl = document.getElementById('wz-wisp-key');
		const key = keyEl.disabled ? '' : keyEl.value;   /* 开放网禁用时强制无密码 */

		return uci.load(['network', 'wireless', 'bingo']).then(() => {
			const ifaces = uci.sections('wireless', 'wifi-iface') || [];
			/* 本机 AP 的 ssid/key 同步处理（20261213 修复：中继路径此前不处理 Wi-Fi 段，
			 * 用户在向导里改本机 Wi‑Fi 会被静默丢弃；与有线路径同口径） */
			for (const w of (this._ctx || {}).wifi || []) {
				const ssidEl = document.getElementById('wz-ssid-' + w.radio);
				const keyEl = document.getElementById('wz-key-' + w.radio);
				if (!ssidEl || !keyEl) continue;
				if (ssidEl.value) uci.set('wireless', w.ap['.name'], 'ssid', ssidEl.value);
				if (keyEl.value) {
					if (keyEl.value.length < 8) { td.toast(T('Wi‑Fi 密码至少 8 位', 'The Wi‑Fi password needs at least 8 characters')); return; }
					uci.set('wireless', w.ap['.name'], 'key', keyEl.value);
				}
				uci.set('wireless', w.radio, 'disabled', '0');
				uci.set('wireless', w.ap['.name'], 'disabled', '0');
			}
			/* STA 具名段统一 wisp_sta（20261212 定案：万能中继=wisp_sta，与工作模式页同段互认）；
			 * 旧 'wwan' 无线段为遗留，迁移后删除 */
			let sta = ifaces.find(s => s['.name'] == 'wisp_sta')
				|| ifaces.find(s => s['.name'] == 'wwan') || null;
			/* legacy 'wwan' 无线段迁移为 wisp_sta（统一段名；20261212 定案） */
			const legacy = ifaces.find(s => s['.name'] == 'wwan');
			if (legacy && legacy != sta) {
				if (!uci.get('wireless', 'wisp_sta')) uci.add('wireless', 'wifi-iface', 'wisp_sta');
				for (const k of [ 'device', 'mode', 'network', 'ssid', 'encryption', 'key', 'disabled' ])
					if (legacy[k] != null && legacy[k] !== '') uci.set('wireless', 'wisp_sta', k, legacy[k]);
				uci.remove('wireless', 'wwan');
				sta = uci.get('wireless', 'wisp_sta');
			}
			if (sta && sta['.name'] != 'wisp_sta') {
				/* 极少见：复用段既不是 wisp_sta 也不是 wwan —— 原样使用（不破坏用户手配段） */
			}

			/* 校验 1：没有 SSID 且没有任何既有 STA 时无从连接 */
			if (!ssid && !sta) {
				td.toast(T('请选择或输入要中继的上级 Wi‑Fi', 'Please pick or enter an upstream SSID to relay'));
				return;
			}
			/* 校验 2：扫描模式下，非「当前配置」的选中值必须在本次扫描结果里（防读到别的 AP）；
			 * 手动输入不受限（mode.js 同口径） */
			const wispSeen = (this._ctx || {}).wispSeen || {};
			const initialSsid = (this._ctx || {}).staSsid || '';
			if (!byMode && dropdown && dropdown != initialSsid && !(dropdown in wispSeen)) {
				td.toast(T('上级 Wi‑Fi 不在扫描结果中，请手动输入或重新扫描',
				           'The upstream Wi‑Fi is not in the scan results — enter it manually or scan again'));
				return;
			}
			/* 选中开放网（仅扫描模式且扫到的加密: 开放）：写 none、不写 key，旧密码不能污染开放网 */
			const openAp = !byMode && dropdown && wispSeen[dropdown] === true;
			if (!openAp && key && key.length < 8) {
				td.toast(T('Wi‑Fi 密码至少 8 位', 'The Wi‑Fi password needs at least 8 characters'));
				return;
			}

			/* 独立接口段 wwan：proto dhcp + metric 20（wan=10 优先、wwan=20 兜底 → 多WAN）。
			 * wan 不改 proto，仅补 metric '10' 保证路由优先级。 */
			if (!uci.get('network', 'wwan'))
				uci.add('network', 'interface', 'wwan');   /* uci.add 第三参即段名 */
			/* 联网方式：自动获取=dhcp；手动指定=static（IP/掩码/网关/DNS）——20261212 定案 */
			const rp = document.getElementById('wz-rl-proto');
			if (rp && rp.value == 'static') {
				const rip = document.getElementById('wz-rl-ip').value.trim();
				if (!rip) { td.toast(T('手动指定时请填写 IP 地址', 'Enter the IPv4 address for manual mode')); return; }
				uci.set('network', 'wwan', 'proto', 'static');
				uci.set('network', 'wwan', 'ipaddr', rip);
				uci.set('network', 'wwan', 'netmask', document.getElementById('wz-rl-mask').value.trim() || '255.255.255.0');
				const rgw = document.getElementById('wz-rl-gw').value.trim();
				if (rgw) uci.set('network', 'wwan', 'gateway', rgw);
				const rdns1 = document.getElementById('wz-rl-dns').value.trim();
				const rdns2 = document.getElementById('wz-rl-dns2').value.trim();
				const rdnsList = [rdns1, rdns2].filter(v => v);
				if (rdnsList.length) uci.set('network', 'wwan', 'dns', rdnsList);
			} else {
				uci.set('network', 'wwan', 'proto', 'dhcp');
				uci.unset('network', 'wwan', 'ipaddr');
				uci.unset('network', 'wwan', 'netmask');
				uci.unset('network', 'wwan', 'gateway');
				uci.unset('network', 'wwan', 'dns');
			}
			uci.set('network', 'wwan', 'metric', '20');
			uci.set('network', 'wan', 'metric', '10');
			/* wan 配置整段保留（proto/ipaddr/网关等原样），只停用不删除（20261213 用户定案）。
			 * 用 disabled='1' 与 mode.js/relay.js 同一选项口径，避免 auto/disabled 双轨打架 */
			uci.set('network', 'wan', 'disabled', '1');
			/* 模式记忆：必须落在 uci.save() 之前（写在 apply 之后只改浏览器缓存不落盘，
			 * 20261211 实锤：向导建万能中继后工作模式页仍显示「路由 当前」） */
			if (!uci.get('bingo', 'mode')) uci.add('bingo', 'net', 'mode');
			uci.set('bingo', 'mode', 'cur', 'wisp');  /* 向导=万能中继，与工作模式页互认 */

			/* 没有可复用的 STA 段就新建固定名 wisp_sta（20261212 定案） */
			if (!sta) {
				const sid = uci.add('wireless', 'wifi-iface', 'wisp_sta');
				sta = { '.name': sid };
			}

			/* STA 段基础项：device 必须是用户选中的 radio（随选择变化，不固定 radio0）；
			 * network 改绑 ['wwan']（不再占用 wan） */
			uci.set('wireless', sta['.name'], 'device', radio);
			uci.set('wireless', sta['.name'], 'mode', 'sta');
			uci.set('wireless', sta['.name'], 'network', ['wwan']);
			uci.set('wireless', sta['.name'], 'disabled', '0');

			/* SSID：留空且已有 STA → 保持原 ssid 不动 */
			if (ssid) uci.set('wireless', sta['.name'], 'ssid', ssid);

			/* 加密：选中开放网 → 强制 none 并清 key（旧密码不上）；
			 * 有密码且（不同段或密码变了）→ psk2 + key；
			 * 无密码：若复用的 STA 已有 key 则保持原密码不动，否则设为开放（none）并清 key */
			if (openAp) {
				uci.set('wireless', sta['.name'], 'encryption', 'none');
				uci.unset('wireless', sta['.name'], 'key');
			} else if (key) {
				uci.set('wireless', sta['.name'], 'encryption', 'psk2');
				uci.set('wireless', sta['.name'], 'key', key);
			} else if (!sta.key) {
				uci.set('wireless', sta['.name'], 'encryption', 'none');
				uci.unset('wireless', sta['.name'], 'key');
			}

			/* 其它频段上的旧 STA（绑 wan 或 wwan 的）一律停用，避免双 STA 抢上行；
			 * 原有 AP 段（default_radio0/1）完全不碰。wifi reload 由 uci.apply 触发。 */
			for (const s of ifaces) {
				if (s['.name'] == sta['.name']) continue;
				const n = netsOf(s);
				if (s.mode == 'sta' && (n.indexOf('wan') > -1 || n.indexOf('wwan') > -1))
					uci.set('wireless', s['.name'], 'disabled', '1');
			}

			return uci.save().then(() => uci.apply(120, false)).then(() => {
				/* 刷新「未保存的配置」徽标：以服务端 uci.changes() 为准（与其他页面同口径，用户定案） */
				try { td.refreshChangesIndicator(); window.setTimeout(() => td.refreshChangesIndicator(), 1500); } catch (e) {}
				const box = document.getElementById('wz-result');
				box.innerHTML = '<div class="alert-message info"><h4>' +
					esc(T('已保存，正在应用…', 'Saved, applying…')) +
					'</h4><p>' + esc(T('中继已生效，正在连接上级 Wi‑Fi。', 'Relay applied — connecting to the upstream Wi‑Fi.')) + '</p></div>';
				return this._report(box, 'wisp');
			}).catch(e => {
				td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e));
			});
		});
	}
	});
