'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 局域网：内网（LAN）配置页 —— 网络 → 局域网（互联网右侧）。
 * 设备地址/子网掩码写 network.lan；DHCP 开关/地址池/租约/DNS 写 dhcp.lan。
 * 应用走 LuCI 原生 uci 模块管道：uci.set/unset → save → apply(120, false)。
 * 设计原则：能不动的不动——字段留空即保持原值。 */

const T = td.T, esc = td.esc;

function ip2int(s) {
	const m = String(s || '').trim().match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
	if (!m) return null;
	const v = (+m[1] << 24 | +m[2] << 16 | +m[3] << 8 | +m[4]) >>> 0;
	/* 各段 <=255 才算合法 */
	return (+m[1] < 256 && +m[2] < 256 && +m[3] < 256 && +m[4] < 256) ? v : null;
}
function int2ip(v) {
	return [ (v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255 ].join('.');
}
function maskPrefix(mask) {
	const v = ip2int(mask);
	if (v == null) return null;
	let p = 0, x = v;
	while (x & 0x80000000) { p++; x = (x << 1) >>> 0; }
	/* 掩码必须连续（如 255.255.255.0），全 1 后不许再出现 0 */
	return (x === 0) ? p : null;
}
/* dnsmasq 的 leasetime 可能是秒数或 '12h'/'30m' 字符串，归一成小时（浮点，便于回显） */
function leaseHours(v, fallback) {
	if (v == null || v === '') return fallback;
	if (typeof v == 'number') return v / 3600;
	const m = String(v).match(/^(\d+)([smh]?)$/);
	if (!m) return fallback;
	const n = +m[1];
	return n * ({ s: 1, m: 60, h: 3600, '': 1 }[m[2]]) / 3600;
}

return view.extend({
	load() {
		return L.resolveDefault(uci.load(['network', 'dhcp']), null).then(() => ({
			lan: uci.get('network', 'lan') || {},
			dhcp: uci.get('dhcp', 'lan') || {}
		}));
	},

	render(data) {
		const lan = data.lan, dhcp = data.dhcp;
		const ip = lan.ipaddr || '192.168.1.1';
		const mask = lan.netmask || '255.255.255.0';

		/* ---- 设备地址 / 子网掩码（network.lan） ---- */
		const ipIn = E('input', { id: 'lan-ip', 'class': 'net-i', type: 'text', value: ip });
		const maskIn = E('input', { id: 'lan-mask', 'class': 'net-i', type: 'text', value: mask });

		/* ---- DHCP 开关（dhcp.lan.ignore）：开关样式按钮 ---- */
		const dhOn = !(dhcp.ignore == '1');
		const dhSw = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'id': 'lan-dhcp', 'aria-checked': dhOn ? 'true' : 'false' });
		if (dhOn) dhSw.classList.add('on');

		/* ---- 地址池：dhcp.start 是相对子网基址的偏移，页面按真实 IP 展示/录入 ---- */
		const base = (ip2int(ip) & (maskPrefix(mask) != null ? (maskPrefix(mask) == 0 ? 0 : (0xFFFFFFFF << (32 - maskPrefix(mask))) >>> 0) : 0xFFFFFF00)) >>> 0;
		const st = parseInt(dhcp.start, 10);
		const lim = parseInt(dhcp.limit, 10);
		const startIp = (isNaN(st)) ? null : int2ip((base + st) >>> 0);
		const endIp = (!isNaN(st) && !isNaN(lim)) ? int2ip((base + st + lim - 1) >>> 0) : null;

		const startIn = E('input', { id: 'lan-start', 'class': 'net-i', type: 'text', value: startIp || '', placeholder: T('如 192.168.1.100', 'e.g. 192.168.1.100') });
		const endIn = E('input', { id: 'lan-end', 'class': 'net-i', type: 'text', value: endIp || '', placeholder: T('如 192.168.1.249', 'e.g. 192.168.1.249') });
		const leaseIn = E('input', { id: 'lan-lease', 'class': 'net-i', type: 'text', value: String(Math.round(leaseHours(dhcp.leasetime, 12) * 10) / 10), placeholder: '12' });

		/* ---- 主/次 DNS（dhcp.lan 的 option 6，下发给内网客户端） ---- */
		const opts = Array.isArray(dhcp.dhcp_option) ? dhcp.dhcp_option : (dhcp.dhcp_option ? [ dhcp.dhcp_option ] : []);
		let curDns = [];
		for (const o of opts)
			if (String(o).replace(/\s+/g, '').indexOf('6,') == 0)
				curDns = curDns.concat(String(o).replace(/\s+/g, '').slice(2).split(','));
		/* ---- DNS：自动（沿用 WAN 口 DNS）/手动指定。自动=下发的 option 6 不存在，
		 * dnsmasq 会把 WAN 侧 DNS 同步给内网客户端；手动=写 dhcp_option 的 6 项 ---- */
		const dnsMode = E('select', { id: 'lan-dns-mode', 'class': 'net-i' }, [
			E('option', { value: 'auto' }, [T('自动（使用 WAN 口 DNS）', 'Auto (use WAN DNS)')]),
			E('option', { value: 'manual' }, [T('手动指定', 'Manual')])
		]);
		dnsMode.value = curDns.length ? 'manual' : 'auto';
		const dns1 = E('input', { id: 'lan-dns1', 'class': 'net-i', type: 'text', value: curDns[0] || '', placeholder: T('如 223.5.5.5', 'e.g. 223.5.5.5') });
		const dns2 = E('input', { id: 'lan-dns2', 'class': 'net-i', type: 'text', value: curDns[1] || '', placeholder: T('如 114.114.114.114', 'e.g. 114.114.114.114') });

		const pool = E('div', { 'class': 'net-grp' }, [
			fldWrap('lan-start', T('开始地址', 'Start address'), startIn),
			fldWrap('lan-end', T('结束地址', 'End address'), endIn),
			fldWrap('lan-lease', T('租约时间（小时）', 'Lease time (hours)'), leaseIn),
			fldWrap('lan-dns-mode', T('DNS 服务器', 'DNS servers'), dnsMode),
			fldWrap('lan-dns1', T('主 DNS 服务器', 'Primary DNS'), dns1),
			fldWrap('lan-dns2', T('次 DNS 服务器', 'Secondary DNS'), dns2)
		]);

		const sync = () => {
			const on = dhSw.classList.contains('on');
			pool.style.display = on ? '' : 'none';
			dns1.parentNode.style.display = (on && dnsMode.value == 'manual') ? '' : 'none';
			dns2.parentNode.style.display = dns1.parentNode.style.display;
			dhSw.setAttribute('aria-checked', on ? 'true' : 'false');
		};
		dhSw.addEventListener('click', () => { dhSw.classList.toggle('on'); sync(); });
		dnsMode.addEventListener('change', sync);
		sync();

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' },
			[T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));
		this._ctx = { ipIn, maskIn, dhSw, startIn, endIn, leaseIn, dnsMode, dns1, dns2, dhcpOption: opts };

		return E('div', { 'class': 'td-lan' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('局域网', 'LAN')]),
				E('small', {}, [T('配置本机内网地址与 DHCP。不填的字段保持原样。', 'LAN address and DHCP. Empty fields keep their current value.')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('内网设置', 'LAN setup')])]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'lan-ip' }, [T('设备地址', 'Device address')]), ipIn]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'lan-mask' }, [T('子网掩码', 'Subnet mask')]), maskIn]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'lan-dhcp' }, [T('DHCP 服务器', 'DHCP server')]), dhSw]),
				pool
			]),
			applyBtn,
			E('div', { id: 'lan-result' })
		]);

		function fldWrap(id, label, input) {
			return E('div', { 'class': 'net-f' }, [E('label', { 'for': id }, [label]), input]);
		}
	},

	apply() {
		const c = this._ctx, ctx = c;
		const setNet = {}, setDhcp = {}, delDhcp = [];

		/* ---- 设备地址/掩码：填了才写；掩码必须连续合法 ---- */
		const maskV = c.maskIn.value.trim();
		if (maskV && maskPrefix(maskV) == null) {
			td.toast(T('子网掩码格式不正确', 'Invalid subnet mask')); return;
		}
		const ipV = c.ipIn.value.trim();
		if (ipV && ip2int(ipV) == null) {
			td.toast(T('设备地址格式不正确', 'Invalid device address')); return;
		}
		if (ipV) setNet.ipaddr = ipV;
		if (maskV) setNet.netmask = maskV;

		/* 修正 IP/掩码后子网基址可能变化：DHCP 按新基址校验 */
		const baseIp = ipV || '192.168.1.1', baseMask = maskV || '255.255.255.0';
		const pref = maskPrefix(baseMask);
		const base = (ip2int(baseIp) & ((pref == 0) ? 0 : (0xFFFFFFFF << (32 - pref)) >>> 0)) >>> 0;
		const size = (pref >= 31) ? 2 : (2 ** (32 - pref));

		/* ---- DHCP ---- */
		if (!c.dhSw.classList.contains('on')) {
			setDhcp.ignore = '1';
		} else {
			setDhcp.ignore = '0';
			const s = ip2int(c.startIn.value.trim());
			const e = ip2int(c.endIn.value.trim());
			const lease = parseFloat(c.leaseIn.value);
			if (isNaN(s) || isNaN(e)) { td.toast(T('请填写开始地址和结束地址', 'Enter the start and end addresses')); return; }
			if ((s >>> 0) < base + 1 || (s >>> 0) > base + size - 2) {
				td.toast(T('开始地址不在本机子网内', 'Start address is outside the LAN subnet')); return;
			}
			if ((e >>> 0) < (s >>> 0) || (e >>> 0) > base + size - 2) {
				td.toast(T('结束地址必须不小于开始地址且在本机子网内', 'End address must be ≥ start and inside the LAN subnet')); return;
			}
			if (isNaN(lease) || lease <= 0) { td.toast(T('请填写租约时间（小时）', 'Enter the lease time in hours')); return; }
			setDhcp.start = String((s >>> 0) - base);
			setDhcp.limit = String((e >>> 0) - (s >>> 0) + 1);
			setDhcp.leasetime = (Number.isInteger(lease) ? String(lease) + 'h' : String(Math.round(lease * 3600)));

			/* DNS：自动=移除下发的 option 6（保留其它自定义 option）；手动=主/次写 option 6 */
			const remain = (this._ctx.dhcpOption || []).filter(o => String(o).replace(/\s+/g, '').indexOf('6,') != 0);
			if (ctx.dnsMode.value == 'manual') {
				const d1 = c.dns1.value.trim(), d2 = c.dns2.value.trim();
				const arr = [ d1, d2 ].filter(v => v);
				if (!arr.length) { td.toast(T('请填写 DNS 服务器，或选回自动（使用 WAN 口 DNS）', 'Enter a DNS server, or switch back to automatic')); return; }
				for (const v of arr) if (ip2int(v) == null) { td.toast(T('DNS 服务器格式不正确', 'Invalid DNS server address')); return; }
				setDhcp.dhcp_option = remain.concat(arr.map(v => '6,' + v));
			} else {
				if (remain.length) setDhcp.dhcp_option = remain;
				else delDhcp.push('dhcp_option');
			}
		}
		/* 关闭 DHCP 时 DNS/地址池配置无意义，一并清掉 */
		if (c.dhSel.value == 'off') delDhcp.push('start', 'limit', 'leasetime', 'dhcp_option');

		return uci.load(['network', 'dhcp']).then(() => {
			for (const k in setNet) uci.set('network', 'lan', k, setNet[k]);
			for (const k in setDhcp) uci.set('dhcp', 'lan', k, setDhcp[k]);
			for (const o of delDhcp) uci.unset('dhcp', 'lan', o);

			return uci.save().then(() => uci.apply(120, false)).then(() => {
				const box = document.getElementById('lan-result');
				box.innerHTML = '<div class="alert-message info"><h4>' +
					esc(T('已保存，正在应用…', 'Saved, applying…')) + '</h4></div>';
				/* 改设备地址后本机可能换网段，8 秒后按 lan 口回读提示 */
				return new Promise(res => setTimeout(res, 8000)).then(() => {
					const h = box.querySelector('h4');
					if (h) h.textContent = T('已应用。若修改了设备地址，请用新地址重新访问本机。',
						'Applied. If the device address changed, reconnect using the new address.');
				});
			}).catch(e => {
				td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e));
			});
		});
	}
});
