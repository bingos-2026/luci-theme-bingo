'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require fs';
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
/* 与 WAC 连接状态（wac-agent ubus 状态）：mqtt/broker/sn */
const callAgent = rpc.declare({
	object: 'wac-agent', method: 'status', expect: { '': {} }
});

return view.extend({
	load() {
		return L.resolveDefault(uci.load(['network']), null).then(() =>
			L.resolveDefault(callLanStatus(), {}).then(st =>
				L.resolveDefault(callAgent(), {}).then(ag => ({
					lan: uci.get('network', 'lan') || {},
					status: st || {},
					agent: ag || {}
				}))));
	},

	render(data) {
		const lan = data.lan, st = data.status, ag = data.agent;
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

		/* ---- 卡片 0：与 WAC 连接状态（只读） ---- */
		const mqttOk = (ag.mqtt == 'online');
		const pill = E('span', { 'class': 'td-pill' + (mqttOk ? ' ok' : ' off') }, [mqttOk ? T('已连接', 'Connected') : T('未连接', 'Disconnected')]);
		const agRow = (t, v) => E('div', { 'class': 'net-f' }, [E('label', {}, [t]), E('span', { 'class': 'td-v6-val' }, [v || '—'])]);
		/* AC 地址（20261223 用户定案）：已连接=只读；未连接=可编辑输入框，保存后写 wac-agent.main.broker_host 并重启 agent */
		let acAddr;
		if (mqttOk) {
			acAddr = agRow(T('AC 地址', 'AC address'), ag.broker);
		} else {
			acAddr = E('div', { 'class': 'net-f' }, [
				E('label', { 'for': 'net-ac-addr' }, [T('AC 地址', 'AC address')]),
				E('input', { id: 'net-ac-addr', 'class': 'net-i', type: 'text',
					value: ag.broker || uci.get('wac-agent', 'main', 'broker_host') || '',
					placeholder: T('如 192.168.1.1', 'e.g. 192.168.1.1') })
			]);
		}
		const cardWac = E('section', { 'class': 'td-card td-sect' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [T('与 WAC 连接', 'WAC connection')])]),
			agRow(T('连接状态', 'Status'), pill),
			acAddr,
			agRow(T('设备序列号', 'Device SN'), ag.sn || (L.env && L.env.hostname))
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

		/* ---- IPv6 卡片（20261223 用户定案：默认关闭，支持关闭/自动获取/手动指定） ---- */
		const proto6 = E('select', { id: 'net6-proto', 'class': 'net-i' }, [
			E('option', { value: 'off' }, [T('关闭（默认）', 'Disabled (default)')]),
			E('option', { value: 'auto' }, [T('自动获取', 'Automatic')]),
			E('option', { value: 'static' }, [T('手动指定（Static）', 'Manual (Static)')])
		]);
		proto6.value = (lan.ipv6 == '0') ? 'off'
			: (oldProto == 'static' && lan.ip6addr) ? 'static'
			: (lan.ipv6 == '1' || lan.ip6assign) ? 'auto'
			: 'off'; /* 未明确配置一律默认关闭（20261223 用户定案） */

		/* ---- 高级项（IPv4 卡片尾部）：VLAN / MTU / MAC 克隆（语义与 WAC 互联网页一致，落 lan 接口） ---- */
		const vlanSec = uci.sections('network', 'device').find(s => /^lan\.\d+$/.test(s.name || '')) || null;
		const vlanSid = vlanSec ? vlanSec['.name'] : null;
		const curVid = vlanSec ? String(vlanSec.vid || '') : '';
		const vlanSw = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'id': 'net-vlan-sw', 'aria-checked': curVid ? 'true' : 'false' });
		if (curVid) vlanSw.classList.add('on');
		const vlanIn = E('input', { id: 'net-vlan-id', 'class': 'net-i', type: 'text', value: curVid, placeholder: T('如 100（1–4094）', 'e.g. 100 (1–4094)') });
		const vlanGrp = E('div', { 'class': 'net-f' }, [E('label', { 'for': 'net-vlan-id' }, [T('VLAN ID', 'VLAN ID')]), vlanIn]);
		const syncVlan = () => {
			const on = vlanSw.classList.contains('on');
			vlanGrp.style.display = on ? '' : 'none';
			vlanSw.setAttribute('aria-checked', on ? 'true' : 'false');
		};
		vlanSw.addEventListener('click', () => { vlanSw.classList.toggle('on'); syncVlan(); });
		syncVlan();

		const mtu = fld('net-mtu', T('MTU（字节）', 'MTU (bytes)'), lan.mtu || '1500');
		/* MAC 克隆：值=network.lan.macaddr（已克隆），占位=br-lan 当前 MAC（还原后恢复） */
		const hwMac = (st['device'] && st['device'].macaddr) ? st['device'].macaddr.join(':').toUpperCase() : '';
		const mac = E('input', { id: 'net-mac', 'class': 'net-i', type: 'text',
			value: (lan.macaddr || '').toUpperCase(), placeholder: hwMac || 'AA:BB:CC:DD:EE:FF', autocomplete: 'off' });
		const macRow = E('div', { 'class': 'net-f' }, [E('label', { 'for': 'net-mac' }, [T('MAC 地址克隆', 'MAC address clone')]), mac]);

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
/* 58r：被 AC 托管时锁本地配置——所有配置由 WAC 下发，本地修改会在同步时被覆盖 */
		L.resolveDefault(rpc.declare({ object: 'wac-agent', method: 'status' }), null).then(s => {
			if (s && s.managed) {
				applyBtn.disabled = true;
				applyBtn.title = T('已由 AC 管理，配置由 AC 下发', 'Managed by AC');
				requestAnimationFrame(() => {
					const lock = E('div', { 'class': 'alert-message info', 'style': 'margin-top:10px' }, [
						E('h4', {}, [T('本设备已由 AC 统一管理', 'Managed by AC')]),
						T('所有配置由 AC 下发，本地修改将在同步时被覆盖；请到 AC 的「AP 管理」页修改。', 'All settings are pushed from the AC and local changes will be overwritten. Edit from the AC AP management page.')
					]);
					(applyBtn.parentNode || document.body).insertBefore(lock, applyBtn);
				});
			}
		});

		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));
		this._ctx = { proto: proto, dnsMode: dnsMode, proto6: proto6, vlanSw: vlanSw, vlanSid: vlanSid, vlanIn: vlanIn, mac: mac, mtu: mtu };

		const root = E('div', { 'class': 'td-internet' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('网络', 'Network')]),
				E('small', {}, [T('配置本机（AP）的网络地址。不填的字段保持原样。', 'Configure the AP network address. Empty fields keep their current value.')])
			]),
			cardWac,
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('IPv4', 'IPv4')])]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'net4-proto' }, [T('IP 地址获取方式', 'Address method')]), proto]),
				st4, dnsRow, dnsManual,
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'net-vlan-sw' }, [T('VLAN', 'VLAN')]), vlanSw]), vlanGrp,
				mtu, macRow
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

		/* IPv6：off=ipv6='0'（默认）；auto=ip6assign 由 RA/网关分发；手动=写 ip6addr（addr/plen）+ ip6gw */
		if (p6 == 'off') {
			lanSet.ipv6 = '0';
			lanDel.push('ip6addr', 'ip6gw', 'ip6assign');
		} else {
			lanDel.push('ipv6');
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
		}

		/* VLAN：开=建 8021q 子设备 lan.vid（over br-lan）并让 lan 挂上去；关=删子设备还原直通。
		 * 保留 ID：1（默认）、2、WAC 组播/管理 VLAN——AP 管理面不得与业务 tag 冲突 */
		const vlanOn = ctx.vlanSw.classList.contains('on');
		const vlanV = ctx.vlanIn.value.trim();
		if (vlanOn && (!/^\d+$/.test(vlanV) || +vlanV < 1 || +vlanV > 4094)) {
			td.toast(T('VLAN ID 须为 1–4094 的整数', 'VLAN ID must be an integer between 1 and 4094')); return;
		}
		if (vlanOn && (vlanV == '1' || vlanV == '2')) {
			td.toast(T('VLAN ID 1 和 2 为系统保留，不可使用', 'VLAN IDs 1 and 2 are reserved')); return;
		}
		const devSet = {}, devDel = [];
		let lanNewDev = null;
		if (vlanOn) {
			if (ctx.vlanSid) {
				uci.set('network', ctx.vlanSid, 'name', 'lan.' + vlanV);
				uci.set('network', ctx.vlanSid, 'vid', vlanV);
			}
			lanSet.device = 'lan.' + vlanV;
			if (!ctx.vlanSid) lanNewDev = { name: 'lan.' + vlanV, type: '8021q', ifname: 'br-lan', vid: vlanV };
		} else if (ctx.vlanSid) {
			devDel.push(ctx.vlanSid);
			/* 必须显式指回桥设备：unset 会让 netifd 悬空（lan 起不来） */
			lanSet.device = 'br-lan';
		}

		/* MTU：填了才写（576–9000），留空还原默认（unset） */
		const mtuV = ctx.mtu.querySelector('input').value.trim();
		if (mtuV) {
			if (!/^\d+$/.test(mtuV) || +mtuV < 576 || +mtuV > 9000) {
				td.toast(T('MTU 须为 576–9000 的整数', 'MTU must be an integer between 576 and 9000')); return;
			}
			if (mtuV != '1500') lanSet.mtu = mtuV; else lanDel.push('mtu');
		} else lanDel.push('mtu');

		/* MAC 地址克隆：填了才写（12 位十六进制冒号分隔），留空=还原物理 MAC（unset） */
		const macV = ctx.mac.value.trim().toUpperCase();
		if (macV) {
			if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(macV)) {
				td.toast(T('MAC 地址格式不正确（如 AA:BB:CC:DD:EE:FF）', 'Invalid MAC address (e.g. AA:BB:CC:DD:EE:FF)')); return;
			}
			if (macV == ctx.mac.placeholder) lanDel.push('macaddr');
			else lanSet.macaddr = macV;
		} else lanDel.push('macaddr');

		return uci.load(['network', 'wac-agent']).then(() => {
			for (const k in lanSet) uci.set('network', 'lan', k, lanSet[k]);
			for (const o of lanDel) uci.unset('network', 'lan', o);
			for (const d of devDel) uci.remove('network', d);
			/* AC 地址（仅未连接时可编辑）：填写则写 wac-agent.main.broker_host（随主链 save 落盘，apply 后重启 agent） */
			const acIn = document.getElementById('net-ac-addr');
			const acV = acIn ? acIn.value.trim() : '';
			let acRestart = false;
			if (acIn && acV) {
				if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(acV)) { td.toast(T('AC 地址须为 IPv4 地址', 'AC address must be an IPv4 address')); return; }
				if (acV != uci.get('wac-agent', 'main', 'broker_host')) {
					uci.set('wac-agent', 'main', 'broker_host', acV);
					acRestart = true;
				}
			}
			if (lanNewDev) {
				const ns = uci.add('network', 'device');
				uci.set('network', ns, 'name', lanNewDev.name);
				uci.set('network', ns, 'type', lanNewDev.type);
				uci.set('network', ns, 'ifname', lanNewDev.ifname);
				uci.set('network', ns, 'vid', lanNewDev.vid);
			}

			return uci.save().then(() => uci.apply(120, false)).then(() => {
				/* AC 地址变更：网络应用完成后重启 agent 重新连 AC */
				if (acRestart) fs.exec('/etc/init.d/wac-agent', ['restart']);
				const box = document.getElementById('net-result');
				box.innerHTML = '<div class="alert-message info"><h4>' +
					esc(T('已保存，正在应用…若修改了 IP 地址，请用新地址重新访问本页。', 'Saved, applying… If the address changed, reopen this page with the new address.')) + '</h4></div>';
			}).catch(e => {
				td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e));
			});
		});
	}
});
