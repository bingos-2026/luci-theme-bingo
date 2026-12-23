'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require fs';
'require bingo.common as td';

/* VPN 客户端：开关 + 类型选择（PPTP/L2TP/WireGuard/OpenVPN）+ 按模式参数 —— 网络 → VPN。
 * 参照 TP-Link/ASUS VPN 客户端页：模式切换显隐对应参数，支持"全局代理"（默认路由走 VPN）。
 * 底层：独立 network.vpn 接口（proto=pptp/l2tp/wireguard），加入 firewall wan zone（NAT 覆盖）；
 * WireGuard peers 写 wireguard_vpn 段（route_allowed_ips 开启）。
 * 全局代理=把 wan metric 提到 30，VPN 路由优先生效；关闭时还原 wan metric 10。
 * 应用走 LuCI 原生 uci 管道：uci.add/set/unset → save → apply(120, false)。 */

const T = td.T, esc = td.esc;

const callVpnStatus = rpc.declare({
	object: 'network.interface.vpn', method: 'status', expect: { '': {} }
});

function asList(v) {
	if (Array.isArray(v)) return v.slice();
	return String(v || '').trim() ? String(v).trim().split(/\s+/) : [];
}

return view.extend({
	load() {
		return L.resolveDefault(uci.load(['network', 'firewall']), null).then(() =>
			L.resolveDefault(fs.stat('/etc/openvpn/client.ovpn'), null).then(st => {
			const vpn = uci.get('network', 'vpn') || {};
			const peer = (uci.sections('network', 'wireguard_vpn') || [])[0] || {};
			/* 类型回显：vpn 段的 proto；未配置则当前无 VPN */
			const mode = ['pptp', 'l2tp', 'wireguard', 'openvpn'].indexOf(vpn.proto) > -1 ? vpn.proto : '';
			const wanZone = (uci.sections('firewall', 'zone') || []).find(z =>
				z.name == 'wan' && asList(z.network).indexOf('vpn') > -1);
			/* 手动指定网段：route 段（interface=vpn），target 为 CIDR */
			const routes = (uci.sections('network', 'route') || [])
				.filter(r => r.interface == 'vpn' && r.target)
				.map(r => r.target);
			return {
				mode: mode,
				vpn: vpn,
				peer: peer,
				enabled: !!mode,
				global: (routes.length && uci.get('network', 'wan', 'metric') != '30') ? 'manual'
					: (uci.get('network', 'wan', 'metric') == '30' && !!wanZone ? 'on' : 'off'),
				routes: routes,
				keepalive: uci.get('network', 'vpn', 'auto_reconnect') != '0',
				/* 全局代理的还原值记录（首次使用前 wan metric 应为 10） */
				wanMetric: uci.get('network', 'wan', 'metric') || '10',
				ovpnFile: !!(st && st.size > 0)
				};
			}));
	},

	render(data) {
		const mkSel = (id, cur, items) => {
			const s = E('select', { id: id, 'class': 'net-i' },
				items.map(it => E('option', { value: it[0] }, [it[1]])));
			s.value = cur;
			return s;
		};
		const fld = (id, label, value, placeholder, type) =>
			E('div', { 'class': 'net-f' }, [
				E('label', { 'for': id }, [label]),
				E('input', { id: id, 'class': 'net-i', type: type || 'text', value: value || '', placeholder: placeholder || '' })
			]);
		const kv = (label, value) =>
			E('div', { 'class': 'net-f' }, [
				E('label', {}, [label]),
				E('span', { 'class': 'td-v6-val' }, [value || '—'])
			]);

		const enSel = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'id': 'vpn-en', 'aria-checked': data.enabled ? 'true' : 'false' });
		if (data.enabled) enSel.classList.add('on');
		const modeSel = mkSel('vpn-mode', data.mode || 'pptp', [
			[ 'pptp', 'PPTP' ],
			[ 'l2tp', 'L2TP' ],
			[ 'wireguard', 'WireGuard' ],
			[ 'openvpn', 'OpenVPN' ]
		]);
		const gSel = mkSel('vpn-global', data.global || 'off', [
			[ 'on', T('全局代理（默认路由走 VPN）', 'Global (default route via VPN)') ],
			[ 'manual', T('手动指定（按网段走 VPN）', 'Manual (per-subnet via VPN)') ],
			[ 'off', T('仅接口路由', 'Interface routes only') ]
		]);
		/* 手动指定：多网段，英文逗号分隔，逐条生成 network route 走 vpn 接口 */
		const rtIn = E('input', { id: 'vpn-routes', 'class': 'net-i', type: 'text', value: (data.routes || []).join(','), placeholder: T('如 192.168.10.0/24,10.8.0.0/16', 'e.g. 192.168.10.0/24,10.8.0.0/16') });
		const rtGrp = E('div', { 'class': 'net-f' }, [E('label', { 'for': 'vpn-routes' }, [T('指定网段', 'Subnets')]), rtIn]);
		/* 代理范围三选项的差异化提示（随 gSel 切换，始终显示）——注格式：多项说明序号分行 */
		const GNOTES = {
			on: [
				T('代理范围-全局代理：所有上网流量（默认路由）将经 VPN 转发。', 'Routing scope - Global: ALL traffic (default route) goes through the VPN.'),
				T('VPN 断开期间外网访问会中断，请谨慎用于生产环境。', 'Internet access breaks while the VPN is down — use with caution in production.')
			],
			manual: [
				T('代理范围-手动指定网段：多个网段之间用英文逗号隔开，如 192.168.10.0/24,10.8.0.0/16。', 'Routing scope - Manual: separate multiple subnets with commas, e.g. 192.168.10.0/24,10.8.0.0/16.'),
				T('仅所填网段的访问流量经 VPN 转发，其余流量直连。', 'Only traffic to these subnets goes through the VPN; the rest is direct.')
			],
			off: [
				T('代理范围-仅接口路由：仅 VPN 接口自身的点对点路由生效（通常只有隧道两端可达）。', 'Routing scope - Interface routes only: only the point-to-point routes of the VPN interface itself take effect (usually only both tunnel ends are reachable).'),
				T('局域网设备的流量不经过 VPN。', 'LAN traffic does not go through the VPN.')
			]
		};
		const GNOTES_WG = {
			on: [
				T('代理范围-全局代理：「允许的网段」为 0.0.0.0/0，所有上网流量（默认路由）经 VPN 转发。', 'Routing scope - Global: Allowed IPs is 0.0.0.0/0: ALL traffic (default route) goes through the VPN.'),
				T('VPN 断开期间外网访问会中断，请谨慎用于生产环境。', 'Internet access breaks while the VPN is down — use with caution in production.')
			],
			manual: [
				T('代理范围-手动指定网段：「允许的网段」填目标网段，多个用英文逗号隔开（如 192.168.10.0/24,10.8.0.0/16）。', 'Routing scope - Manual: set Allowed IPs to the target subnets, comma-separated (e.g. 192.168.10.0/24,10.8.0.0/16).'),
				T('仅这些网段的访问流量经 VPN 转发，其余流量直连。', 'Only those subnets go through the VPN; the rest is direct.')
			],
			off: [
				T('代理范围-仅接口路由：「允许的网段」仅填隧道网段（如 172.100.3.0/24），仅隧道两端可达。', 'Routing scope - Interface routes only: Allowed IPs covers the tunnel subnet only (e.g. 172.100.3.0/24); only both tunnel ends are reachable.'),
				T('局域网设备的流量不经过 VPN。', 'LAN traffic does not go through the VPN.')
			]
		};
		const rtNote = E('p', { 'class': 'md-note', id: 'vpn-rt-note' });
		/* 初始按回填的 VPN 类型选注（data.mode 由 load() 提供），sync() 里再随切换更新 */
		/* 页面唯一注：代理范围（随选项切换）+ 断联自动重拨（一页一注） */
		const RENOTE = T('断联自动重拨-掉线自愈：开启后系统每分钟检测 VPN 状态，断联时自动重拨（WireGuard 无连接概念，等效于自动重启接口）。', 'Auto reconnect - self-healing: when on, the system checks the VPN every minute and reconnects on failure (WireGuard is connectionless — the interface is restarted instead).');
		const fillRtNote = (items) => td.note(rtNote, items.concat([RENOTE]));
		fillRtNote(((data.mode == 'wireguard') ? GNOTES_WG : GNOTES)[data.global || 'off'] || GNOTES.off);
	/* 分隔横线：与注说明（.md-note）的 border-top 同款 */
	const hrLine = E('div', { 'class': 'td-hr' });

		/* 手动连接 / 断开连接：已连接时锁定设置，按钮切换语义 */
		const callVpnUp = rpc.declare({ object: 'network.interface.vpn', method: 'up' });
		const callVpnDown = rpc.declare({ object: 'network.interface.vpn', method: 'down' });
		const manualBtn = E('button', { 'class': 'btn primary', 'type': 'button', id: 'vpn-manual' },
			[T('手动连接', 'Connect now')]);
		manualBtn.style.width = 'auto';

		/* 轮询等待连接结果（拨号约 10~25 秒），最多 40 秒 */
		this._waitUp = () => new Promise(res => {
			const poll = (n) => L.resolveDefault(callVpnStatus(), {}).then(s => {
				if ((s && s.up) || n <= 0) return res(s);
				setTimeout(() => poll(n - 1), 3000);
			});
			poll(13);
		});

		/* 锁定/解锁 VPN 设置区（连接成功后不可修改，断开后恢复） */
		this._setLocked = (locked) => {
			[modeSel, gSel, rtIn].forEach(el => { el.disabled = locked; });
			pppGrp.querySelectorAll('input').forEach(el => { el.disabled = locked; });
			wgGrp.querySelectorAll('input').forEach(el => { el.disabled = locked; });
			ovGrp.querySelectorAll('input').forEach(el => { el.disabled = locked; });
			const ovpBtn = document.getElementById('vpn-ov-up');
			if (ovpBtn) ovpBtn.disabled = locked;
		};

		manualBtn.addEventListener('click', ui.createHandlerFn(this, () => {
			const connected = manualBtn.getAttribute('data-mode') == 'connected';
			if (connected) {
				const el = document.getElementById('vpn-status-val');
				if (el) el.textContent = T('正在断开…', 'Disconnecting…');
				return Promise.resolve(callVpnDown()).then(() => this._report(4000));
			}
			return Promise.resolve(callVpnUp()).then(() => {
				const el = document.getElementById('vpn-status-val');
				if (el) el.textContent = T('正在连接…', 'Connecting…');
				td.toast(T('已发起连接，正在拨号…', 'Connection requested, dialing…'));
				return this._waitUp().then(() => this._report(0));
			});
		}));

		/* ---- 保活设置：断联自动重拨（每分钟 watchdog，uci network.vpn.auto_reconnect） ---- */
		const kaSw = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'id': 'vpn-ka', 'aria-checked': data.keepalive ? 'true' : 'false' });
		if (data.keepalive) kaSw.classList.add('on');
		const kaGrp = E('div', { 'class': 'net-f' }, [E('label', { 'for': 'vpn-ka' }, [T('断联自动重拨', 'Auto reconnect')]), kaSw]);

		/* ---- PPTP / L2TP 公用：服务器 + 账号密码 ---- */
		const srv = fld('vpn-server', T('服务器地址', 'Server address'), data.vpn.server || '', 'vpn.example.com:1723');
		const user = fld('vpn-user', T('用户名', 'Username'), data.vpn.username || '', '');
		const pass = fld('vpn-pass', T('密码', 'Password'), data.vpn.password || '', '', 'password');
		const pppGrp = E('div', { 'class': 'net-grp' }, [ srv, user, pass ]);

		/* ---- WireGuard ---- */
		const allowIn = fld('vpn-wg-allow', T('允许的网段', 'Allowed IPs'), (asList(data.peer.allowed_ips)[0]) || '0.0.0.0/0', '0.0.0.0/0');
		const allowInput = allowIn.querySelector('input');
		const wgGrp = E('div', { 'class': 'net-grp' }, [
			fld('vpn-wg-key', T('本端私钥', 'Local private key'), data.vpn.private_key || '', T('Base64 私钥', 'Base64 private key')),
			fld('vpn-wg-addr', T('本端地址', 'Local address'), (asList(data.vpn.addresses)[0]) || '', '172.100.3.2/32'),
			fld('vpn-wg-pub', T('对端公钥', 'Peer public key'), data.peer.public_key || '', T('Base64 公钥', 'Base64 public key')),
			fld('vpn-wg-ep', T('对端 Endpoint', 'Peer endpoint'), (data.peer.endpoint_host || '') + ((data.peer.endpoint_port && data.peer.endpoint_port != '51820') ? ':' + data.peer.endpoint_port : ''), 'vpn.example.com:51820'),
			allowIn
		]);

		/* ---- OpenVPN：.ovpn 配置文件上传 + 可选账号（凭据写入 uci，由 proto 脚本生成 userpass 文件） ---- */
		const ovpSt = E('span', { 'class': 'td-v6-val', id: 'vpn-ov-st' },
			[data.ovpnFile ? '/etc/openvpn/client.ovpn' : T('未上传', 'Not uploaded')]);
		const ovpBtn = E('button', { 'class': 'btn', 'type': 'button', id: 'vpn-ov-up', 'style': 'width:auto' },
			[data.ovpnFile ? T('更换配置', 'Replace config') : T('上传 .ovpn 配置', 'Upload .ovpn config')]);
		const ovGrp = E('div', { 'class': 'net-grp' }, [
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('配置文件', 'Config file')]), ovpBtn, ovpSt]),
			fld('vpn-ov-user', T('用户名（选填）', 'Username (optional)'), data.vpn.auth_username || '', ''),
			fld('vpn-ov-pass', T('密码（选填）', 'Password (optional)'), data.vpn.auth_password || '', '', 'password')
		]);
		ovpBtn.addEventListener('click', ui.createHandlerFn(this, () =>
			ui.uploadFile('/etc/openvpn/client.ovpn').then(() => {
				ovpSt.textContent = '/etc/openvpn/client.ovpn';
				ovpBtn.textContent = T('更换配置', 'Replace config');
				td.toast(T('配置文件已上传，保存后生效。', 'Config uploaded — takes effect after saving.'));
			}).catch(() => td.toast(T('配置文件上传失败', 'Config upload failed')))));

		const vpnSt = E('div', { 'class': 'net-f' }, [
			E('label', {}, [T('连接状态', 'Connection status')]),
			E('span', { 'class': 'td-v6-val', id: 'vpn-status-val' }, ['—'])
		]);

		const settingSec = E('section', { 'class': 'td-card td-sect' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [T('VPN 设置', 'VPN settings')])]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'vpn-mode' }, [T('VPN 类型', 'VPN type')]), modeSel]),
			pppGrp, wgGrp, ovGrp,
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'vpn-global' }, [T('代理范围', 'Routing scope')]), gSel]),
			rtGrp,
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'vpn-manual' }, [T('手动连接', 'Manual connect')]), manualBtn]),
			rtNote
		]);

		const kaSec = E('section', { 'class': 'td-card td-sect' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [T('保活设置', 'Keepalive')])]),
			kaGrp
		]);

		/* ---- 条件显隐 ---- */
		const sync = () => {
			const on = enSel.classList.contains('on');
			kaSec.style.display = on ? '' : 'none';
			settingSec.style.display = on ? '' : 'none';
			if (on) {
				const isWg = modeSel.value == 'wireguard';
				const isOv = modeSel.value == 'openvpn';
				pppGrp.style.display = (isWg || isOv) ? 'none' : '';
				wgGrp.style.display = isWg ? '' : 'none';
				ovGrp.style.display = isOv ? '' : 'none';
				rtGrp.style.display = (gSel.value == 'manual' && !isWg) ? '' : 'none';
				/* 提示随代理范围选项切换，始终显示（并入重拨说明，一页一注）；WireGuard 用「允许的网段」口径的专属提示 */
				fillRtNote((isWg ? GNOTES_WG : GNOTES)[gSel.value] || (isWg ? GNOTES_WG.off : GNOTES.off));
				rtNote.style.display = '';
			}
		};
		/* 网段字段 ↔ 代理范围 联动（所有模式）：WireGuard=允许的网段；PPTP/L2TP=指定网段 */
		const scopeFromVal = v => {
			v = (v || '').trim();
			if (v == '0.0.0.0/0' || v == '::/0') return 'on';
			if (!v) return 'off';
			return 'manual';
		};
		allowInput.addEventListener('change', () => {
			if (modeSel.value != 'wireguard') return;
			gSel.value = scopeFromVal(allowInput.value);
			sync();
		});
		rtIn.addEventListener('change', () => {
			if (modeSel.value == 'wireguard') return;
			gSel.value = scopeFromVal(rtIn.value);
			sync();
		});
		gSel.addEventListener('change', () => {
			if (modeSel.value != 'wireguard') return;
			const addr = (document.getElementById('vpn-wg-addr') || {}).value || '';
			if (gSel.value == 'on') allowInput.value = '0.0.0.0/0';
			else if (gSel.value == 'off') allowInput.value = /\d+\.\d+\.\d+\.\d+\/\d+/.test(addr) ? addr.replace(/\.\d+\/\d+$/, '.0/24') : allowInput.value;
			else if (allowInput.value.trim() == '0.0.0.0/0') allowInput.value = '';
		});
		enSel.addEventListener('click', () => { enSel.classList.toggle('on'); sync(); enSel.setAttribute('aria-checked', enSel.classList.contains('on') ? 'true' : 'false'); });
		modeSel.addEventListener('change', sync);
		gSel.addEventListener('change', sync);
		sync();

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' },
			[T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));
		this._ctx = { enSel: enSel, wanMetric: data.wanMetric };

		/* 页面加载即回显连接状态（短暂延时等 DOM 挂载） */
		this._report(1200);

		return E('div', { 'class': 'td-vpn' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('VPN', 'VPN')]),
				E('small', {}, [T('VPN 客户端：PPTP / L2TP / WireGuard / OpenVPN。', 'VPN client: PPTP / L2TP / WireGuard / OpenVPN.')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('VPN 功能', 'VPN support')])]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'vpn-en' }, [T('VPN 开关', 'VPN switch')]), enSel]),
				hrLine,
				vpnSt
			]),
			settingSec,
			kaSec,
			applyBtn,
			E('div', { id: 'vpn-result' })
		]);
	},

	_report(delay) {
		return new Promise(res => setTimeout(res, delay || 8000)).then(() =>
			L.resolveDefault(callVpnStatus(), {}).then(s => {
				const up = !!(s && s.up);
				const el = document.getElementById('vpn-status-val');
				if (el) el.textContent = up
					? T('已连接（%s）', 'Connected (%s)').replace('%s', ({ pptp: 'PPTP', l2tp: 'L2TP', wireguard: 'WireGuard', openvpn: 'OpenVPN' })[s.proto] || s.l3_device || 'VPN')
					: T('未连接：请核对服务器地址与账号，或服务器暂不可达。', 'Not connected: check server address/credentials or reachability.');
				const btn = document.getElementById('vpn-manual');
				if (btn) {
					btn.textContent = up ? T('断开连接', 'Disconnect') : T('手动连接', 'Connect now');
					btn.setAttribute('data-mode', up ? 'connected' : 'disconnected');
				}
				if (this._setLocked) this._setLocked(up);
			}));
	},

	apply() {
		const on = (this._ctx.enSel.classList.contains('on'));
		const mode = document.getElementById('vpn-mode').value;
		const scope = document.getElementById('vpn-global').value;
		const kaOn = document.getElementById('vpn-ka').classList.contains('on');
		const val = id => document.getElementById(id).value.trim();

		if (on) {
			if (mode == 'wireguard') {
				if (!val('vpn-wg-key') || !val('vpn-wg-pub') || !val('vpn-wg-ep')) {
					td.toast(T('WireGuard 参数不完整（私钥/对端公钥/Endpoint）', 'WireGuard params incomplete (private key / peer key / endpoint)'));
					return;
				}
			} else if (!val('vpn-server') || !val('vpn-user') || !val('vpn-pass')) {
				td.toast(T('请填写服务器地址、用户名和密码', 'Fill server address, username and password'));
				return;
			}
		}

		/* 手动指定：解析多网段（空格/逗号分隔），逐条校验 CIDR */
		let subnets = [];
		if (on && scope == 'manual') {
			subnets = val('vpn-routes').split(/[\s,]+/).filter(Boolean);
			if (!subnets.length) { td.toast(T('请至少填写一个网段，或换回全局代理/仅接口路由', 'Enter at least one subnet, or switch back to global/interface scope')); return; }
			for (const s of subnets) {
				if (!/^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(s) || s.split('/').some((o, i) => +o > (i ? 32 : 255))) {
					td.toast(T('网段格式须为 CIDR（如 192.168.10.0/24）', 'Subnets must be CIDR (e.g. 192.168.10.0/24)'));
					return;
				}
			}
		}

		/* OpenVPN：校验配置文件已上传（未上传拒绝保存） */
		return (mode == 'openvpn'
			? L.resolveDefault(fs.stat('/etc/openvpn/client.ovpn'), null)
			: Promise.resolve(true)
		).then(st => {
			if (mode == 'openvpn' && (!st || st.size <= 0)) {
				td.toast(T('请先上传 .ovpn 配置文件', 'Upload the .ovpn config file first'));
				return;
			}
			return uci.load(['network', 'firewall']).then(() => {
			/* 旧的手动路由段先清（代理范围切换时重建） */
			for (const r of uci.sections('network', 'route').filter(r => r.interface == 'vpn')) uci.remove('network', r['.name']);
			/* firewall wan zone 加/移 vpn（list 追加=读整表 concat 重写） */
			const zones = uci.sections('firewall', 'zone');
			const zWan = zones.find(z => z.name == 'wan');
			if (zWan) {
				const nets = asList(zWan.network);
				const newList = on ? nets.concat(nets.indexOf('vpn') < 0 ? ['vpn'] : [])
					: nets.filter(n => n != 'vpn');
				uci.set('firewall', zWan['.name'], 'network', newList);
			}

			if (on) {
				if (!uci.get('network', 'vpn')) uci.add('network', 'interface', 'vpn');
				uci.set('network', 'vpn', 'proto', mode);
				/* 切协议清理不相关字段 */
				for (const o of ['server', 'username', 'password', 'private_key', 'addresses', 'config', 'auth_username', 'auth_password']) uci.unset('network', 'vpn', o);
				if (mode == 'wireguard') {
					uci.set('network', 'vpn', 'private_key', val('vpn-wg-key'));
					uci.set('network', 'vpn', 'addresses', [ val('vpn-wg-addr') || '172.100.3.2/32' ]);
					const ep = val('vpn-wg-ep').split(':');
					const host = ep[0], port = (ep.length > 1 && /^\d+$/.test(ep[1])) ? ep[1] : '51820';
					for (const s of uci.sections('network', 'wireguard_vpn')) uci.remove('network', s['.name']);
					const sid = uci.add('network', 'wireguard_vpn');
					uci.set('network', sid, 'public_key', val('vpn-wg-pub'));
					uci.set('network', sid, 'allowed_ips', [ val('vpn-wg-allow') || '0.0.0.0/0' ]);
					uci.set('network', sid, 'endpoint_host', host);
					uci.set('network', sid, 'endpoint_port', port);
					uci.set('network', sid, 'persistent_keepalive', '25');
					uci.set('network', sid, 'route_allowed_ips', '1');
				} else if (mode == 'pptp' || mode == 'l2tp') {
					uci.set('network', 'vpn', 'server', val('vpn-server'));
					uci.set('network', 'vpn', 'username', val('vpn-user'));
					uci.set('network', 'vpn', 'password', val('vpn-pass'));
				} else if (mode == 'openvpn') {
					uci.set('network', 'vpn', 'config', '/etc/openvpn/client.ovpn');
					/* 账号可选：留空则 unset，proto 脚本据此决定是否带 --auth-user-pass */
					if (val('vpn-ov-user')) uci.set('network', 'vpn', 'auth_username', val('vpn-ov-user'));
					if (val('vpn-ov-pass')) uci.set('network', 'vpn', 'auth_password', val('vpn-ov-pass'));
				}
				/* 代理范围：全局=wan metric 提到 30；手动=还原 metric 并按网段加路由；仅接口=还原 */
				if (scope == 'on') {
					uci.set('network', 'wan', 'metric', '30');
				} else {
					uci.set('network', 'wan', 'metric', (this._ctx && this._ctx.wanMetric) || '10');
					if (scope == 'manual') {
						for (const s of subnets) {
							const rid = uci.add('network', 'route');
							uci.set('network', rid, 'interface', 'vpn');
							uci.set('network', rid, 'target', s);
						}
					}
				}
				/* 保活：断联自动重拨（bingo-vpn-keepalive.sh 每分钟读该开关） */
				uci.set('network', 'vpn', 'auto_reconnect', kaOn ? '1' : '0');
			} else {
				uci.remove('network', 'vpn');
				for (const s of uci.sections('network', 'wireguard_vpn')) uci.remove('network', s['.name']);
				uci.set('network', 'wan', 'metric', '10');
			}

			return uci.save().then(() => uci.apply(120, false)).then(() => {
				/* VPN 保活 crontab 同步（20261223 用户定案）：init 双向幂等——auto_reconnect=1 注册、否则删行 */
				fs.exec('/etc/init.d/bingo-acc', ['restart']).catch(() => {});
				const box = document.getElementById('vpn-result');
				box.innerHTML = '<div class="alert-message info"><h4>' +
					esc(T('已保存，正在应用并等待 VPN 连接…', 'Saved, applying and waiting for the VPN…')) + '</h4></div>';
				return this._report().then(() => {
					/* 状态回显完成后移除提示，不留常驻条 */
					const r = document.getElementById('vpn-result');
					if (r) r.innerHTML = '';
				});
			}).catch(e => {
				td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e));
			});
			});
			});
	}
});
