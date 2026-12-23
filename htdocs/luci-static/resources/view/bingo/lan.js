'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 网络：AP 管理地址配置页 —— 网络 → 网络（WAP 线 20261223 定案：参考 WAC 互联网页结构改造）。
 * IPv4 / IPv6 两张卡片，方式默认自动获取（DHCP），支持手动指定（Static）。
 * AP 模式语义：本页配置的是 AP 自身管理地址（LAN 口），AP 不做 DHCP server、无 WAN。
 * 应用走 LuCI 原生 uci 模块管道：uci.set/unset → save → apply(120, false)。
 * 设计原则：能不动的不动——字段留空即保持原值。 */

const T = td.T, esc = td.esc;

const callLanStatus = rpc.declare({
	object: 'network.interface.lan', method: 'status', expect: { '': {} }
});

return view.extend({
	load() {
		return L.resolveDefault(uci.load(['network']), null).then(() =>
			L.resolveDefault(callLanStatus(), {}).then(st => ({
				lan: uci.get('network', 'lan') || {},
				status: st || {}
			})));
	},

	render(data) {
		const lan = data.lan, st = data.status;
		const oldProto = (lan.proto == 'dhcp') ? 'dhcp' : 'static';
		/* 当前生效地址：优先 netifd 状态（自动获取回显真实地址），回退 uci 配置 */
		const curV4 = (st['ipv4-address'] || [])[0] || lan.ipaddr || '192.168.1.109';
		const cfgMask = lan.netmask || '255.255.255.0';
		const curV6 = (st['ipv6-address'] || []).find(a => !/^(fe80|fdd).*/.test(a || '')) || lan.ip6addr || '';

		const fld = (id, label, value, type) =>
			E('div', { 'class': 'net-f' }, [
				E('label', { 'for': id }, [label]),
				E('input', { id: id, 'class': 'net-i', type: type || 'text', value: value || '' })
			]);

		/* ---- IPv4 卡片 ---- */
		const proto = E('select', { id: 'net4-proto', 'class': 'net-i' }, [
			E('option', { value: 'dhcp' }, [T('自动获取（DHCP）', 'Automatic (DHCP)')]),
			E('option', { value: 'static' }, [T('手动指定（Static）', 'Manual (Static IP)')])
		]);
		proto.value = oldProto;

		const st4 = E('div', { 'class': 'net-grp' }, [
			fld('net4-ip', T('IP 地址', 'IPv4 address'), (oldProto == 'static' ? lan.ipaddr : curV4)),
			fld('net4-mask', T('子网掩码', 'Subnet mask'), cfgMask),
			fld('net4-gw', T('网关', 'Gateway'), lan.gateway)
		]);

		/* DNS：自动（网关下发）/手动主次 */
		const curDns = Array.isArray(lan.dns) ? lan.dns : (lan.dns ? [ lan.dns ] : []);
		const dnsMode = E('select', { id: 'net4-dns-mode', 'class': 'net-i' }, [
			E('option', { value: 'auto' }, [T('自动获取 DNS 服务器', 'Automatic (from gateway)')]),
			E('option', { value: 'manual' }, [T('手动指定 DNS 服务器', 'Manual')])
		]);
		dnsMode.value = curDns.length ? 'manual' : 'auto';

		const dnsManual = E('div', { 'class': 'net-grp' }, [
			fld('net4-dns1', T('主 DNS 服务器', 'Primary DNS'), curDns[0]),
			fld('net4-dns2', T('次 DNS 服务器', 'Secondary DNS'), curDns[1])
		]);
		const dnsRow = E('div', { 'class': 'net-f' }, [E('label', { 'for': 'net4-dns-mode' }, [T('DNS 服务器', 'DNS servers')]), dnsMode]);

		const sync4 = () => {
			const p = proto.value;
			st4.style.display = (p == 'static') ? '' : 'none';
			dnsRow.style.display = (p == 'static') ? 'none' : '';
			dnsManual.style.display = (p == 'static' || dnsMode.value == 'manual') ? '' : 'none';
		};
		proto.addEventListener('change', sync4);
		dnsMode.addEventListener('change', sync4);
		sync4();

		/* ---- IPv6 卡片 ---- */
		const proto6 = E('select', { id: 'net6-proto', 'class': 'net-i' }, [
			E('option', { value: 'auto' }, [T('自动获取', 'Automatic')]),
			E('option', { value: 'static' }, [T('手动指定（Static）', 'Manual (Static)')])
		]);
		proto6.value = (oldProto == 'static' && lan.ip6addr) ? 'static' : 'auto';

		/* 手动指定：ip6addr 形如 '2001:db8::10/64'；地址与前缀拆开录入 */
		const cur6addr = String(lan.ip6addr || curV6 || '').split('/')[0];
		const cur6plen = (String(lan.ip6addr || '').split('/')[1]) || '64';
		const st6 = E('div', { 'class': 'net-grp' }, [
			fld('net6-addr', T('IPv6 地址', 'IPv6 address'), cur6addr),
			fld('net6-plen', T('前缀长度', 'Prefix length'), cur6plen),
			fld('net6-gw', T('IPv6 网关', 'IPv6 gateway'), lan.ip6gw)
		]);

		const sync6 = () => {
			st6.style.display = (proto6.value == 'static') ? '' : 'none';
		};
		proto6.addEventListener('change', sync6);
		sync6();

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' },
			[T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));
		this._ctx = { proto: proto, dnsMode: dnsMode, proto6: proto6 };

		const root = E('div', { 'class': 'td-internet' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('网络', 'Network')]),
				E('small', {}, [T('配置本机（AP）的网络地址。不填的字段保持原样。', 'Configure the AP network address. Empty fields keep their current value.')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('IPv4', 'IPv4')])]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'net4-proto' }, [T('IP 地址获取方式', 'Address method')]), proto]),
				st4, dnsRow, dnsManual
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('IPv6', 'IPv6')])]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'net6-proto' }, [T('IP 地址获取方式', 'Address method')]), proto6]),
				st6
			]),
			applyBtn,
			E('div', { id: 'net-result' })
		]);

		return root;
	},

	apply() {
		const ctx = this._ctx;
		const p = ctx.proto.value;
		const p6 = ctx.proto6.value;

		const lanSet = {}, lanDel = [];
		lanSet.proto = p;

		if (p == 'static') {
			const ip = document.getElementById('net4-ip').value.trim();
			const mask = document.getElementById('net4-mask').value.trim();
			const gw = document.getElementById('net4-gw').value.trim();
			if (!ip || !gw) { td.toast(T('请填写 IP 地址和网关', 'Please enter the IPv4 address and gateway')); return; }
			lanSet.ipaddr = ip;
			if (mask) lanSet.netmask = mask;
			lanSet.gateway = gw;
		} else {
			lanDel.push('ipaddr', 'netmask', 'gateway');
		}

		/* DNS：自动=不写（网关 WAC 下发）；手动=写主/次 */
		const dnsManualMode = (p == 'static') || (ctx.dnsMode.value == 'manual');
		if (dnsManualMode) {
			const d1 = document.getElementById('net4-dns1').value.trim();
			const d2 = document.getElementById('net4-dns2').value.trim();
			if (d1 || d2) lanSet.dns = [ d1, d2 ].filter(v => v);
			else if (p == 'static') lanDel.push('dns');
			else { td.toast(T('请至少填写一条 DNS 服务器，或选回自动获取', 'Enter at least one DNS server, or switch back to automatic')); return; }
		} else {
			lanDel.push('dns');
		}

		/* IPv6：自动=ip6assign 由 RA/网关分发；手动=写 ip6addr（addr/plen）+ ip6gw */
		if (p6 == 'static') {
			const a6 = document.getElementById('net6-addr').value.trim();
			const pl6 = document.getElementById('net6-plen').value.trim();
			const gw6 = document.getElementById('net6-gw').value.trim();
			if (!a6) { td.toast(T('请填写 IPv6 地址', 'Please enter the IPv6 address')); return; }
			if (!/^\d+$/.test(pl6) || +pl6 < 1 || +pl6 > 128) {
				td.toast(T('前缀长度须为 1–128 的整数', 'Prefix length must be an integer between 1 and 128'));
				return;
			}
			lanSet.ip6addr = a6 + '/' + pl6;
			if (gw6) lanSet.ip6gw = gw6; else lanDel.push('ip6gw');
			lanDel.push('ip6assign');
		} else {
			lanDel.push('ip6addr', 'ip6gw');
			lanSet.ip6assign = '64';
		}

		return uci.load(['network']).then(() => {
			for (const k in lanSet) uci.set('network', 'lan', k, lanSet[k]);
			for (const o of lanDel) uci.unset('network', 'lan', o);

			return uci.save().then(() => uci.apply(120, false)).then(() => {
				const box = document.getElementById('net-result');
				box.innerHTML = '<div class="alert-message info"><h4>' +
					esc(T('已保存，正在应用…若修改了 IP 地址，请用新地址重新访问本页。', 'Saved, applying… If the address changed, reopen this page with the new address.')) + '</h4></div>';
			}).catch(e => {
				td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e));
			});
		});
	}
});
