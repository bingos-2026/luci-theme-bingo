'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 互联网：外网（WAN）配置页 —— 网络 → 互联网。
 * 联网方式：自动获取（DHCP）/ 宽带拨号（PPPoE）/ 手动指定（Static IP）。
 * 应用走 LuCI 原生 uci 模块管道：uci.set/unset → save → apply(120, false)。
 * 设计原则：能不动的不动——字段留空即保持原值；metric 维持向导的多WAN 口径（wan=10）。 */

const T = td.T, icon = td.icon, esc = td.esc;

const callWanStatus = rpc.declare({
	object: 'network.interface.wan', method: 'status', expect: { '': {} }
});

function opt(section, name, fallback) {
	const v = section ? section[name] : null;
	return (v == null || v === '') ? (fallback || '') : v;
}

return view.extend({
	load() {
		return L.resolveDefault(uci.load(['network']), null).then(() => {
			return { wan: uci.get('network', 'wan') || {} };
		});
	},

	render(data) {
		const wan = data.wan;
		const oldProto = wan.proto || 'dhcp';

		/* ---- VLAN：wan.device 形如 'wan.N' 视为已开启（N=VLAN ID）；复用已有的 8021q 子设备段 ----
		 * 系统保留 VLAN ID：
		 *   1/2 —— IPTV 单线复用方案的 LAN/WAN 数据面（iptv.js WAN_VID=2、LAN 数据面=1）；
		 *   IPTV VLAN（bingo_iptv_tv.vid，默认 43）—— 已被组播透传面占用。
		 * 外网 VLAN 不得与之重复。 */
		const RES_VIDS = [1, 2];
		const iptvVid = uci.get('network', 'bingo_iptv_tv', 'vid');
		if (iptvVid && /^\d+$/.test(String(iptvVid))) RES_VIDS.push(+iptvVid);
		const curDev = wan.device || 'wan';
		const curVid = (/^wan\.(\d+)$/.exec(curDev) ? RegExp.$1 : '');
		const vlanSec = uci.sections('network', 'device').find(s => /^wan\.\d+$/.test(s.name || '')) || null;
		const vlanSid = vlanSec ? vlanSec['.name'] : null;

		/* net-i / net-f / net-grp：互联网页输入控件类，与向导页 wz-i/wz-f/wz-grp 同规格（cascade.css） */
		const proto = E('select', { id: 'net-proto', 'class': 'net-i' }, [
			E('option', { value: 'dhcp' }, [T('自动获取（DHCP）', 'Automatic (DHCP)')]),
			E('option', { value: 'pppoe' }, [T('宽带拨号（PPPoE）', 'PPPoE dial-up')]),
			E('option', { value: 'static' }, [T('手动指定（Static）', 'Manual (Static IP)')])
		]);
		proto.value = oldProto;

		const fld = (id, label, value, type) =>
			E('div', { 'class': 'net-f' }, [
				E('label', { 'for': id }, [label]),
				E('input', { id: id, 'class': 'net-i', type: type || 'text', value: value || '' })
			]);

		const pp = E('div', { 'class': 'net-grp' }, [
			fld('net-pppoe-user', T('宽带账号', 'ISP username'), wan.username),
			fld('net-pppoe-pass', T('宽带密码', 'ISP password'), wan.password, 'password')
		]);

		const st = E('div', { 'class': 'net-grp' }, [
			fld('net-st-ip', T('IP 地址', 'IPv4 address'), wan.ipaddr),
			fld('net-st-mask', T('子网掩码', 'Subnet mask'), wan.netmask || '255.255.255.0'),
			fld('net-st-gw', T('网关', 'Gateway'), wan.gateway)
		]);

		/* ---- DNS：选择自动/手动，手动给主/次两条（三种联网方式通用） ---- */
		const curDns = Array.isArray(wan.dns) ? wan.dns : (wan.dns ? [ wan.dns ] : []);
		const dnsMode = E('select', { id: 'net-dns-mode', 'class': 'net-i' }, [
			E('option', { value: 'auto' }, [T('自动获取 DNS 服务器', 'Automatic (from ISP)')]),
			E('option', { value: 'manual' }, [T('手动指定 DNS 服务器', 'Manual')])
		]);
		dnsMode.value = curDns.length ? 'manual' : 'auto';

		const dns1 = E('input', { id: 'net-dns1', 'class': 'net-i', type: 'text', value: curDns[0] || '', placeholder: T('如 223.5.5.5', 'e.g. 223.5.5.5') });
		const dns2 = E('input', { id: 'net-dns2', 'class': 'net-i', type: 'text', value: curDns[1] || '', placeholder: T('如 114.114.114.114', 'e.g. 114.114.114.114') });

		const dnsManual = E('div', { 'class': 'net-grp' }, [
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'net-dns1' }, [T('主 DNS 服务器', 'Primary DNS')]), dns1]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'net-dns2' }, [T('次 DNS 服务器', 'Secondary DNS')]), dns2])
		]);

		const dnsRow = E('div', { 'class': 'net-f' }, [E('label', { 'for': 'net-dns-mode' }, [T('DNS 服务器', 'DNS servers')]), dnsMode]);

		/* ---- MTU：三种联网方式通用；默认值=当前生效 MTU（自定义值>PPPoE 1492>其它 1500），留空恢复默认的入口改为清空后填标准值 ---- */
		const mtuDefault = wan.mtu || (oldProto == 'pppoe' ? '1492' : '1500');
		const mtu = fld('net-mtu', T('MTU（字节）', 'MTU (bytes)'), mtuDefault);

		/* ---- VLAN 开关（联网方式上方）：开=wan 走 wan.vid 子接口打 802.1Q 标签 ---- */
		const vlanSw = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'id': 'net-vlan-sw', 'aria-checked': curVid ? 'true' : 'false' });
		if (curVid) vlanSw.classList.add('on');
		const vlanIn = E('input', { id: 'net-vlan-id', 'class': 'net-i', type: 'text', value: curVid, placeholder: T('如 100（1–4094）', 'e.g. 100 (1–4094)') });
		const vlanGrp = E('div', { 'class': 'net-f' }, [E('label', { 'for': 'net-vlan-id' }, [T('VLAN ID', 'VLAN ID')]), vlanIn]);
		const vlanNote = E('p', { 'class': 'md-note', id: 'net-vlan-note' },
			[T('注：外网 VLAN——用于运营商要求外网线路打 VLAN 标签的场景（如 QINQ、专线认证）。开启后本机外网数据经指定 VLAN ID 打标转发，VLAN ID 范围 1–4094（1、2 及 IPTV VLAN 为系统保留，不可使用）；关闭则直通转发。', 'Note: WAN VLAN — for ISPs that require VLAN tagging on the WAN line (e.g. QINQ, dedicated-line auth). WAN traffic is tagged with the VLAN ID (1–4094; 1, 2 and the IPTV VLAN are reserved); disabled means untagged pass-through.')]);
		const syncVlan = () => {
			const on = vlanSw.classList.contains('on');
			vlanGrp.style.display = on ? '' : 'none';
			vlanSw.setAttribute('aria-checked', on ? 'true' : 'false');
		};
		vlanSw.addEventListener('click', () => { vlanSw.classList.toggle('on'); syncVlan(); });
		syncVlan();

		const sync = () => {
			const p = proto.value;
			pp.style.display = (p == 'pppoe') ? '' : 'none';
			st.style.display = (p == 'static') ? '' : 'none';
			/* 手动指定（Static）下 DNS 本来就是手动：不显示选择器，直接给主/次两条 */
			dnsRow.style.display = (p == 'static') ? 'none' : '';
			dnsManual.style.display = (p == 'static' || dnsMode.value == 'manual') ? '' : 'none';
		};
		proto.addEventListener('change', sync);
		dnsMode.addEventListener('change', sync);
		sync();

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' },
			[T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));
		this._ctx = { proto: proto, dnsMode: dnsMode, vlanSw: vlanSw, vlanSid: vlanSid, resVids: RES_VIDS };

		const root = E('div', { 'class': 'td-internet' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('互联网', 'Internet')]),
				E('small', {}, [T('配置外网上网方式。不填的字段保持原样。', 'Configure the WAN connection. Empty fields keep their current value.')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('外网设置', 'Internet setup')])]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'net-vlan-sw' }, [T('VLAN', 'VLAN')]), vlanSw]),
				vlanGrp,
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'net-proto' }, [T('联网方式', 'Connection method')]), proto]),
				pp, st, dnsRow, dnsManual, mtu, vlanNote
			]),
			applyBtn,
			E('div', { id: 'net-result' })
		]);

		return root;
	},

	/* 8 秒后按 WAN 状态回报连通性 */
	_report(box) {
		return new Promise(res => setTimeout(res, 8000)).then(() =>
			L.resolveDefault(callWanStatus(), {}).then(s => {
				const wanUp = s && (s.up || (s['ipv4-address'] || []).length);
				const h = box.querySelector('h4');
				if (h) h.textContent = wanUp
					? T('外网已连通', 'Internet is up')
					: T('已应用。外网暂未连通，请核对宽带账号或线路。', 'Applied. Internet is not up yet — check the ISP credentials or the line.');
			}));
	},

	apply() {
		const ctx = this._ctx;
		const p = ctx.proto.value;

		const wanSet = {}, wanDel = [];
		wanSet.proto = p;
		wanSet.metric = '10';   /* 与向导口径一致：wan=10 优先（多WAN 时 wwan=20 兜底） */
		if (p == 'pppoe') {
			const user = document.getElementById('net-pppoe-user').value;
			if (!user) { td.toast(T('请填写宽带账号', 'Please enter the ISP username')); return; }
			wanSet.username = user;
			const pass = document.getElementById('net-pppoe-pass').value;
			if (pass) wanSet.password = pass;
		} else if (p == 'static') {
			const ip = document.getElementById('net-st-ip').value;
			const gw = document.getElementById('net-st-gw').value;
			if (!ip || !gw) { td.toast(T('请填写 IP 地址和网关', 'Please enter the IPv4 address and gateway')); return; }
			wanSet.ipaddr = ip;
			wanSet.netmask = document.getElementById('net-st-mask').value;
			wanSet.gateway = gw;
		}

		/* ---- DNS：dhcp/pppoe 用"自动/手动"选择器；static 恒为手动（主/次两条）。
		 * 自动=不写 dns（dhcp/pppoe 走运营商下发）；手动=写 dns 列表（主/次），
		 * dhcp/pppoe 同时 peerdns='0' 防运营商 DNS 混入 ---- */
		const dnsManualMode = (p == 'static') || (ctx.dnsMode.value == 'manual');
		const ppp = (p == 'dhcp' || p == 'pppoe');
		if (dnsManualMode) {
			const d1 = document.getElementById('net-dns1').value.trim();
			const d2 = document.getElementById('net-dns2').value.trim();
			if (!d1 && !d2) {
				/* static 允许留空=不指定 DNS；dhcp/pppoe 手动模式必须至少一条 */
				if (ppp) { td.toast(T('请至少填写一条 DNS 服务器，或选回自动获取', 'Enter at least one DNS server, or switch back to automatic')); return; }
				wanDel.push('dns');
			} else {
				wanSet.dns = [ d1, d2 ].filter(v => v);
				if (ppp) wanSet.peerdns = '0';
			}
		} else {
			wanDel.push('dns');
			if (ppp) wanDel.push('peerdns');
		}
		if (p != 'pppoe') wanDel.push('username', 'password');
		if (p != 'static') wanDel.push('ipaddr', 'netmask', 'gateway');

		/* ---- VLAN：开=建 8021q 子设备 wan.vid 并让 wan 挂上去；关=删子设备还原直通 ---- */
		const vlanOn = ctx.vlanSw.classList.contains('on');
		const vlanV = document.getElementById('net-vlan-id').value.trim();
		if (vlanOn && (!/^\d+$/.test(vlanV) || +vlanV < 1 || +vlanV > 4094)) {
			td.toast(T('VLAN ID 须为 1–4094 的整数', 'VLAN ID must be an integer between 1 and 4094'));
			return;
		}
		if (vlanOn && ctx.resVids.includes(+vlanV)) {
			td.toast(T('该 VLAN ID 为系统保留（LAN/WAN 数据面或 IPTV），请更换', 'This VLAN ID is reserved by the system (LAN/WAN data plane or IPTV), pick another'));
			return;
		}
		if (vlanOn) {
			const sid = ctx.vlanSid || uci.add('network', 'device');
			uci.set('network', sid, 'name', 'wan.' + vlanV);
			uci.set('network', sid, 'type', '8021q');
			uci.set('network', sid, 'ifname', 'wan');
			uci.set('network', sid, 'vid', vlanV);
			uci.set('network', 'wan', 'device', 'wan.' + vlanV);
		} else {
			if (ctx.vlanSid) uci.remove('network', ctx.vlanSid);
			/* 必须显式指回物理口：unset 会让 netifd 悬空（Permission denied、wan 起不来） */
			uci.set('network', 'wan', 'device', 'wan');
		}

		/* ---- MTU：填了才写（范围 576–9000），留空=还原默认（删除自定义） ---- */
		const mtuV = document.getElementById('net-mtu').value.trim();
		if (mtuV) {
			const n = +mtuV;
			if (!/^\d+$/.test(mtuV) || n < 576 || n > 9000) {
				td.toast(T('MTU 须为 576–9000 的整数', 'MTU must be an integer between 576 and 9000'));
				return;
			}
			wanSet.mtu = mtuV;
		} else {
			wanDel.push('mtu');
		}

		return uci.load(['network']).then(() => {
			for (const k in wanSet) uci.set('network', 'wan', k, wanSet[k]);
			for (const o of wanDel) uci.unset('network', 'wan', o);

			return uci.save().then(() => uci.apply(120, false)).then(() => {
				const box = document.getElementById('net-result');
				box.innerHTML = '<div class="alert-message info"><h4>' +
					esc(T('已保存，正在应用…', 'Saved, applying…')) + '</h4></div>';
				return this._report(box);
			}).catch(e => {
				td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e));
			});
		});
	}
});
