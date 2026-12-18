'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* IPv6：统一开关 + 互联网（WAN）+ 局域网（LAN）配置页 —— 网络 → IPv6。
 * 参照 TP-Link（WAN 连接类型 + LAN 地址分配）与小米（总开关 + 模式选择）的页面结构：
 * - 顶部总开关：关闭后 WAN 与 LAN 的 IPv6 一并关闭；
 * - 互联网：DHCPv6（自动获取，可选前缀委托长度）/ 静态 IPv6（地址/网关/DNS）/ 关闭；
 * - 局域网：服务器（本机下发，含前缀分配长度与分配模式）/ 中继上级 / 关闭；
 * - 两个区各带一行只读状态（当前地址/前缀），应用后 8 秒回报。
 * 应用走 LuCI 原生 uci 模块管道：uci.set/unset → save → apply(120, false)。 */

const T = td.T, esc = td.esc;

const callWan6Status = rpc.declare({
	object: 'network.interface.wan6', method: 'status', expect: { '': {} }
});
const callIfDump = rpc.declare({
	object: 'network.interface', method: 'dump', expect: { interface: [] }
});

function opt(section, name, fallback) {
	const v = section ? section[name] : null;
	return (v == null || v === '') ? (fallback || '') : v;
}

/* IPv6 地址（必须带 /前缀长度）粗校验 */
function v6addr(s) {
	return /^\s*([0-9A-Fa-f:]{2,45})\/(\d{1,3})\s*$/.test(String(s || ''));
}

/* 状态列表里的第一个地址（去 zone 后缀） */
function firstAddr(list) {
	const a = Array.isArray(list) ? list[0] : null;
	return a && a.address ? String(a.address).split('%')[0] : '';
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load(['network', 'dhcp', 'bingo']), null),
			L.resolveDefault(callWan6Status(), {}),
			L.resolveDefault(callIfDump(), { interface: [] })
		]).then(([ , wan6st, dump]) => {
			const lanIf = (dump.interface || []).find(i => i.interface === 'lan') || {};
			return {
				wan6: uci.get('network', 'wan6') || {},
				dhcp: uci.get('dhcp', 'lan') || {},
				lan6: uci.get('network', 'lan') || {},
				bingo6: uci.get('bingo', 'ipv6') || {},
				wan6st: wan6st,
				lanAddr: firstAddr(lanIf['ipv6-address'])
			};
		});
	},

	render(data) {
		const wan6 = data.wan6, dhcp = data.dhcp, bingo6 = data.bingo6 || {};
		/* 总开关独立存 bingo.ipv6.master（20261218 用户定案：总开关只是入口，WAN/LAN
		 * 各自默认「关闭」，用户明确设置才启用；master 未设视为开，兼容旧机升级） */
		const masterOn = bingo6.master != '0';
		/* WAN/LAN 下拉按 uci 真实态回显：wan6.disabled=1 → WAN「关闭」；ra disabled → LAN「关闭」 */
		const wanMode = wan6.disabled == '1' ? 'off' : (wan6.proto == 'static' ? 'static' : 'dhcpv6');
		const lanMode = dhcp.ra == 'relay' ? 'relay' : (dhcp.ra == 'disabled' ? 'off' : 'server');

		const mkSel = (id, cur, items) => {
			const s = E('select', { id: id, 'class': 'net-i' },
				items.map(it => E('option', { value: it[0] }, [it[1]])));
			/* 现值不在标准选项（如出厂 ip6assign=60）时原样补一项：
			 * 否则 select 值变空串，应用时会把 uci 写空、ULA 不再分配（20261218 实测坑） */
			if (cur != null && cur !== '' && !items.some(it => String(it[0]) === String(cur)))
				s.appendChild(E('option', { value: String(cur) }, [String(cur)]));
			s.value = cur;
			return s;
		};
		const fld = (id, label, value, placeholder) =>
			E('div', { 'class': 'net-f' }, [
				E('label', { 'for': id }, [label]),
				E('input', { id: id, 'class': 'net-i', type: 'text', value: value || '', placeholder: placeholder || '' })
			]);
		const kv = (label, value) =>
			E('div', { 'class': 'net-f' }, [
				E('label', {}, [label]),
				E('span', { 'class': 'td-v6-val' }, [value || '—'])
			]);

		/* ---- 总开关：td-switch 点一下开/关 ---- */
		const enSel = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'id': 'ip6-en', 'aria-checked': masterOn ? 'true' : 'false' });
		if (masterOn) enSel.classList.add('on');

		/* ---- 互联网 IPv6 ---- */
		const wanSt = firstAddr(data.wan6st['ipv6-address']);
		const wanPf = (data.wan6st['ipv6-prefix'] || [])[0];
		const wanSel = mkSel('ip6-wan-mode', wanMode, [
			[ 'dhcpv6', T('DHCPv6（自动获取）', 'DHCPv6 (automatic)') ],
			[ 'static', T('静态 IPv6', 'Static IPv6') ],
			[ 'off', T('关闭', 'Off') ]
		]);
		const pfSel = mkSel('ip6-wan-prefix', opt(wan6, 'reqprefix', 'auto'), [
			[ 'auto', T('自动', 'Automatic') ],
			[ '64', '64' ], [ '56', '56' ], [ '48', '48' ]
		]);
		const wanDhcp = E('div', { 'class': 'net-grp' }, [
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'ip6-wan-prefix' }, [T('前缀委托长度', 'Delegated prefix length')]), pfSel])
		]);
		const wanStatic = E('div', { 'class': 'net-grp' }, [
			fld('ip6-wan-addr', T('IPv6 地址', 'IPv6 address'), opt(wan6, 'ip6addr', ''), T('如 2001:db8::2/64', 'e.g. 2001:db8::2/64')),
			fld('ip6-wan-gw', T('网关', 'Gateway'), opt(wan6, 'ip6gw', ''), T('选填', 'Optional')),
			fld('ip6-wan-dns1', T('主 DNS', 'Primary DNS'), (Array.isArray(wan6.dns) ? wan6.dns[0] : wan6.dns) || '', T('选填', 'Optional')),
			fld('ip6-wan-dns2', T('次 DNS', 'Secondary DNS'), (Array.isArray(wan6.dns) ? wan6.dns[1] : '') || '', T('选填', 'Optional'))
		]);
		const wanSec = E('section', { 'class': 'td-card td-sect' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [T('互联网 IPv6', 'WAN IPv6')])]),
			kv(T('当前地址/前缀', 'Current address/prefix'), wanSt || wanPf),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'ip6-wan-mode' }, [T('获取方式', 'Obtain method')]), wanSel]),
			wanDhcp, wanStatic
		]);

		/* ---- 局域网 IPv6 ---- */
		const asSel = mkSel('ip6-lan-assign', opt(data.lan6, 'ip6assign', '64'), [
			[ '64', '64' ], [ '56', '56' ], [ '48', '48' ]
		]);
		const rmSel = mkSel('ip6-lan-ramgt', opt(dhcp, 'ra_management', '1'), [
			[ '1', T('SLAAC + 无状态 DHCPv6（默认）', 'SLAAC + stateless DHCPv6 (default)') ],
			[ '0', T('仅 SLAAC（无状态地址）', 'SLAAC only (stateless)') ],
			[ '2', T('有状态 DHCPv6（DHCPv6 分配地址）', 'Stateful DHCPv6') ]
		]);
		const lanServer = E('div', { 'class': 'net-grp' }, [
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'ip6-lan-assign' }, [T('前缀分配长度', 'Assigned prefix length')]), asSel]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'ip6-lan-ramgt' }, [T('地址分配模式', 'Address assignment')]), rmSel])
		]);
		const lanRelay = E('p', { 'class': 'td-hint' },
			[T('中继上级（如光猫）下发的 RA/DHCPv6，本机不再自己分配前缀，无需其他配置。', 'Relay the RA/DHCPv6 from the upstream device; no extra settings needed.')]);
		const lanSel = mkSel('ip6-lan-mode', lanMode, [
			[ 'server', T('服务器（本机下发）', 'Server (from this router)') ],
			[ 'relay', T('中继上级', 'Relay upstream') ],
			[ 'off', T('关闭', 'Off') ]
		]);
		const lanSec = E('section', { 'class': 'td-card td-sect' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [T('局域网 IPv6', 'LAN IPv6')])]),
			kv(T('当前地址', 'Current address'), data.lanAddr),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'ip6-lan-mode' }, [T('配置方式', 'Mode')]), lanSel]),
			lanServer, lanRelay
		]);

		/* ---- 条件显隐：总开关 → 整页；WAN/LAN 模式 → 各自配置项 ---- */
		const sync = () => {
			const on = enSel.classList.contains('on');
			const lanM = lanSel.value;
			wanSec.style.display = on ? '' : 'none';
			lanSec.style.display = on ? '' : 'none';
			wanDhcp.style.display = (on && wanSel.value == 'dhcpv6') ? '' : 'none';
			wanStatic.style.display = (on && wanSel.value == 'static') ? '' : 'none';
			lanServer.style.display = (on && lanM == 'server') ? '' : 'none';
			lanRelay.style.display = (on && lanM == 'relay') ? '' : 'none';
		};
		enSel.addEventListener('click', () => {
			enSel.classList.toggle('on');
			const nowOn = enSel.classList.contains('on');
			enSel.setAttribute('aria-checked', nowOn ? 'true' : 'false');
			if (!nowOn) {
				/* 总开关关：下拉同步重置为「关闭」（20261218 用户定案：重开后默认全关，
				 * 用户重新设置才开；否则同页重开+应用会凭 DOM 残留值恢复旧配置） */
				wanSel.value = 'off';
				lanSel.value = 'off';
			}
			sync();
		});
		wanSel.addEventListener('change', sync);
		lanSel.addEventListener('change', sync);
		sync();

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' },
			[T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));
		this._ctx = { enSel: enSel };

		return E('div', { 'class': 'td-ipv6' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('IPv6', 'IPv6')]),
				E('small', {}, [T('IPv6 统一开关与互联网/局域网配置。', 'IPv6 master switch with WAN and LAN configuration.')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('IPv6 功能', 'IPv6 support')])]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'ip6-en' }, [T('IPv6 开关', 'IPv6 switch')]), enSel])
			]),
			wanSec, lanSec,
			applyBtn,
			E('div', { id: 'ip6-result' })
		]);
	},

	/* 8 秒后按 WAN6 状态回报（off=WAN 关或总开关关：不再报「暂未连通」） */
	_report(box, off) {
		return new Promise(res => setTimeout(res, 8000)).then(() =>
			L.resolveDefault(callWan6Status(), {}).then(s => {
				const up = s && (s.up || (s['ipv6-address'] || []).length || (s['ipv6-prefix'] || []).length);
				const h = box.querySelector('h4');
				if (h) h.textContent = off
					? T('已应用。互联网 IPv6 已关闭。', 'Applied. WAN IPv6 is off.')
					: (up
						? T('已应用，IPv6 前缀/地址已获取', 'Applied — IPv6 prefix/address acquired')
						: T('已应用。IPv6 暂未连通：若上级不支持 IPv6，可把获取方式改回关闭。', 'Applied. IPv6 is not up yet — if the upstream does not provide IPv6, switch the obtain method back to Off.'));
			}));
	},

	apply() {
		const on = (this._ctx.enSel.classList.contains('on'));
		const wanMode = document.getElementById('ip6-wan-mode').value;
		const lanMode = document.getElementById('ip6-lan-mode').value;

		/* 静态模式校验：地址必须带前缀长度 */
		if (on && wanMode == 'static') {
			const addr = document.getElementById('ip6-wan-addr').value.trim();
			if (!v6addr(addr)) {
				td.toast(T('请填写带前缀长度的 IPv6 地址，如 2001:db8::2/64', 'Enter an IPv6 address with prefix length, e.g. 2001:db8::2/64'));
				return;
			}
		}

		return uci.load(['network', 'dhcp', 'bingo']).then(() => {
			/* 总开关独立状态（20261218 用户定案：总开关只是入口，WAN/LAN 各自默认
			 * 「关闭」，用户明确设置才启用；WAN off ⇔ wan6.disabled=1，LAN off ⇔ ra disabled） */
			if (!uci.get('bingo', 'ipv6')) uci.add('bingo', 'net', 'ipv6');
			uci.set('bingo', 'ipv6', 'master', on ? '1' : '0');

			if (!on) {
				/* ---- 总开关关：WAN/LAN 一并强关，不问下面的选择 ---- */
				uci.set('network', 'wan6', 'disabled', '1');
				uci.set('dhcp', 'lan', 'ra', 'disabled');
				uci.set('dhcp', 'lan', 'dhcpv6', 'disabled');
				uci.set('dhcp', 'lan', 'ndp', 'disabled');
				/* 实接口也停 IPv6——WAN 口不再吃 RA；LAN 还需摘除 ip6assign（实测
				 * ipv6=0 拦不住静态接口的 ULA 前缀分配，ifup 重建后 fdbc:…::1/60 仍在；
				 * 摘 ip6assign 后 netifd 不再生成 ULA 与其 static 路由） */
				uci.set('network', 'wan', 'ipv6', '0');
				uci.set('network', 'lan', 'ipv6', '0');
				uci.unset('network', 'lan', 'ip6assign');
			} else {
				uci.unset('network', 'wan', 'ipv6');   /* 恢复 auto（接受 RA） */
				uci.unset('network', 'lan', 'ipv6');

				/* ---- 互联网侧：默认关闭，用户设置才开 ---- */
				if (wanMode == 'off') {
					uci.set('network', 'wan6', 'disabled', '1');
					uci.unset('network', 'wan6', 'reqprefix');
				} else {
					uci.unset('network', 'wan6', 'disabled');
					if (wanMode == 'dhcpv6') {
						uci.set('network', 'wan6', 'proto', 'dhcpv6');
						uci.set('network', 'wan6', 'reqprefix', document.getElementById('ip6-wan-prefix').value);
						uci.unset('network', 'wan6', 'ip6addr');
						uci.unset('network', 'wan6', 'ip6gw');
						uci.unset('network', 'wan6', 'dns');
					} else if (wanMode == 'static') {
						uci.set('network', 'wan6', 'proto', 'static');
						uci.set('network', 'wan6', 'ip6addr', document.getElementById('ip6-wan-addr').value.trim());
						const gw = document.getElementById('ip6-wan-gw').value.trim();
						if (gw) uci.set('network', 'wan6', 'ip6gw', gw); else uci.unset('network', 'wan6', 'ip6gw');
						const d1 = document.getElementById('ip6-wan-dns1').value.trim();
						const d2 = document.getElementById('ip6-wan-dns2').value.trim();
						if (d1 || d2) uci.set('network', 'wan6', 'dns', [ d1, d2 ].filter(v => v));
						else uci.unset('network', 'wan6', 'dns');
						uci.unset('network', 'wan6', 'reqprefix');
					}
				}

				/* ---- 局域网侧：默认关闭，用户设置才开 ---- */
				if (lanMode == 'server') {
					uci.set('dhcp', 'lan', 'ra', 'server');
					uci.set('dhcp', 'lan', 'dhcpv6', 'server');
					uci.set('dhcp', 'lan', 'ndp', 'disabled');
					uci.set('network', 'lan', 'ip6assign', document.getElementById('ip6-lan-assign').value);
					uci.set('dhcp', 'lan', 'ra_management', document.getElementById('ip6-lan-ramgt').value);
				} else if (lanMode == 'relay') {
					uci.set('dhcp', 'lan', 'ra', 'relay');
					uci.set('dhcp', 'lan', 'dhcpv6', 'relay');
					uci.set('dhcp', 'lan', 'ndp', 'relay');
				} else {
					uci.set('dhcp', 'lan', 'ra', 'disabled');
					uci.set('dhcp', 'lan', 'dhcpv6', 'disabled');
					uci.set('dhcp', 'lan', 'ndp', 'disabled');
				}
			}

			return uci.save().then(() => uci.apply(120, false)).then(() => {
				const box = document.getElementById('ip6-result');
				box.innerHTML = '<div class="alert-message info"><h4>' +
					esc(T('已保存，正在应用…', 'Saved, applying…')) + '</h4></div>';
				return this._report(box, !on || wanMode == 'off');
			}).catch(e => {
				td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e));
			});
		});
	}
});
