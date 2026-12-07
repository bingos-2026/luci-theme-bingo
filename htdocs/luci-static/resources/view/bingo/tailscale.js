/* Tailscale：纯 CLI 应用的 Web 管理页。数据面 /usr/libexec/bingo-tailscale.sh；
 * 未安装时（installed=no）显示引导卡；导航入口是否显示由 common.js loadMenu() 按 installed 结果收编。 */
'use strict';
'require fs';
'require view';

const T = (zh, en) => (/^zh/i.test(document.documentElement.getAttribute('lang') || '') ? zh : en);

var HELPER = '/usr/libexec/bingo-tailscale.sh';

function callExec(params) {
	return L.resolveDefault(fs.exec(HELPER, params), { code: -1, stdout: '', stderr: 'helper exec failed' });
}

/* 解析 status 的 key=value 行 */
function parse(res) {
	var out = {};
	String(res.stdout || '').trim().split('\n').forEach(function(ln) {
		var i = ln.indexOf('=');
		if (i > 0) out[ln.slice(0, i)] = ln.slice(i + 1);
	});
	return out;
}

return view.extend({
	load: function() {
		return Promise.all([callExec(['status']), callExec(['get'])]).then(function(rs) {
			return { st: parse(rs[0]), cfg: parse(rs[1]) };
		});
	},

	render: function(res) {
		var st = res.st, cfg = res.cfg;
		var root = E('div', { 'class': 'td-look' });

		root.appendChild(E('div', { 'class': 'td-head' }, [
			E('div', {}, [
				E('p', { 'class': 'td-eyebrow' }, [T('应用', 'Apps')]),
				E('h1', { 'class': 'td-serif' }, ['Tailscale']),
				E('p', { 'class': 'td-sub' }, [T('基于 WireGuard 的异地组网服务：让外部设备经加密隧道访问本路由器所在的局域网。', 'WireGuard-based mesh VPN: lets external devices reach this router\'s LAN over an encrypted tunnel.')])
			])
		]));

		/* ---------- 未安装：引导卡 ---------- */
		if (st.installed != 'yes') {
			root.appendChild(E('div', { 'class': 'td-card td-sect' }, [
				E('h2', {}, [T('未安装', 'Not installed')]),
				E('div', { 'class': 'td-hint' }, [T('本机尚未安装 Tailscale。请先在「应用 → 安装应用」中上传 Tailscale 的 ipk 安装包，安装后刷新本页。', 'Tailscale is not installed on this device. Upload its ipk via Apps → Install apps, then reload this page.')])
			]));
			return root;
		}

		var running = st.running == '1';
		var loggedIn = !!(st.ip && st.ip.length > 0);

		/* ---------- 服务开关 ---------- */
		var out = E('div', { 'class': 'td-hint', 'style': 'white-space:pre-wrap' });
		var sw = E('button', { 'class': 'td-switch' + (running ? ' on' : ''), 'role': 'switch', 'aria-checked': running ? 'true' : 'false', 'id': 'ts-switch' });
		var swLabel = E('span', {}, [T('Tailscale 服务', 'Tailscale service')]);
		var swHint = E('div', { 'class': 'td-hint' }, [running
			? T('服务运行中，开机自启已开启。', 'Service is running and enabled at boot.')
			: T('服务已停止。开启后开机自动运行。', 'Service is stopped. It will start at boot when enabled.')]);

		sw.addEventListener('click', function() {
			if (sw.disabled) return;
			sw.disabled = true;
			var turnOn = !sw.classList.contains('on');
			out.hidden = false;
			out.textContent = turnOn ? T('正在启动 Tailscale 服务…', 'Starting Tailscale service…') : T('正在停止 Tailscale 服务…', 'Stopping Tailscale service…');
			callExec([turnOn ? 'enable' : 'disable']).then(function(r) {
				if ((r.code || 0) != 0)
					throw String(r.stdout || r.stderr || '');
				out.textContent = turnOn
					? T('服务已启动。若尚未登录，请点击下方「连接」完成账号授权。', 'Service started. If not logged in yet, press Connect below to authorize.')
					: T('服务已停止。', 'Service stopped.');
				sw.classList.toggle('on', turnOn);
				sw.setAttribute('aria-checked', turnOn ? 'true' : 'false');
				swHint.textContent = turnOn
					? T('服务运行中，开机自启已开启。', 'Service is running and enabled at boot.')
					: T('服务已停止。开启后开机自动运行。', 'Service is stopped. It will start at boot when enabled.');
			}).catch(function(e) {
				out.textContent = T('操作失败：', 'Operation failed: ') + String(e.message || e);
			}).finally(function() { sw.disabled = false; });
		});

		root.appendChild(E('section', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [T('服务', 'Service')]),
			E('div', { 'class': 'net-grp', 'style': 'display:flex;gap:12px;align-items:center' }, [sw, swLabel]),
			swHint
		]));

		/* ---------- 连接状态卡 ---------- */
		var stateText = !running
			? T('服务已停止', 'Service stopped')
			: (loggedIn ? T('已登录', 'Logged in') : T('未登录', 'Not logged in'));
		var kv = E('dl', { 'class': 'td-kv' });
		[
			[T('运行状态', 'Status'), stateText],
			['Tailscale IP', st.ip || '—'],
			[T('版本', 'Version'), st.version || '—']
		].forEach(function(row) {
			kv.appendChild(E('div', {}, [E('dt', {}, [row[0]]), E('dd', {}, [row[1]])]));
		});
		if (loggedIn && st.state && st.state.length > 0)
			kv.appendChild(E('div', {}, [
				E('dt', {}, [T('网络状态', 'Network')]),
				E('dd', {}, [st.state])
			]));

		root.appendChild(E('section', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [T('连接状态', 'Connection')]),
			kv
		]));

		/* ---------- 配置参数卡 ---------- */
		var cfgOut = E('div', { 'class': 'td-hint', 'hidden': '' });

		var fHost = E('input', { 'class': 'net-i', 'type': 'text', 'value': cfg.hostname || '',
			'placeholder': T('留空使用默认主机名', 'Empty = default hostname') });
		var fRoutes = E('input', { 'class': 'net-i', 'type': 'text', 'value': cfg.routes || '',
			'placeholder': T('如 192.168.1.0/24，多个用英文逗号分隔', 'e.g. 192.168.1.0/24, comma-separated') });

		var mkSwitch = function(label, on) {
			var b = E('button', { 'class': 'td-switch' + (on ? ' on' : ''), 'role': 'switch', 'aria-checked': on ? 'true' : 'false' });
			var wrap = E('div', { 'class': 'net-grp', 'style': 'display:flex;gap:12px;align-items:center' }, [b, E('span', {}, [label])]);
			wrap._btn = b;
			b.addEventListener('click', function() {
				if (b.disabled) return;
				b.classList.toggle('on');
				b.setAttribute('aria-checked', b.classList.contains('on') ? 'true' : 'false');
			});
			return wrap;
		};
		var swExit = mkSwitch(T('开放为出口节点（Exit Node）', 'Advertise as Exit Node'), cfg.exitnode == '1');
		var swAccRoutes = mkSwitch(T('接受其他节点的子网路由', 'Accept subnet routes'), cfg.acceptroutes == '1');
		var swAccDns = mkSwitch(T('接受 Tailscale 下发的 DNS', 'Accept Tailscale DNS'), cfg.acceptdns == '1');

		var cfgSave = E('button', { 'class': 'btn primary large' }, [T('保存并应用', 'Save & apply')]);
		cfgSave.addEventListener('click', function() {
			if (cfgSave.disabled) return;
			cfgSave.disabled = true;
			cfgOut.hidden = false;
			cfgOut.textContent = T('正在保存配置参数…', 'Saving settings…');
			var sets = [
				['hostname', fHost.value.trim()],
				['routes', fRoutes.value.trim()],
				['exitnode', swExit._btn.classList.contains('on') ? '1' : '0'],
				['acceptroutes', swAccRoutes._btn.classList.contains('on') ? '1' : '0'],
				['acceptdns', swAccDns._btn.classList.contains('on') ? '1' : '0']
			];
			var i = 0, errs = [];
			var next = function() {
				if (i >= sets.length) {
					if (errs.length) {
						cfgOut.textContent = T('保存失败：', 'Save failed: ') + errs.join('；');
					} else {
						cfgOut.textContent = running
							? T('已保存。参数在下次「连接/重新连接」时生效。', 'Saved. Takes effect on next Connect.')
							: T('已保存。开启服务并连接后生效。', 'Saved. Takes effect when the service connects.');
					}
					cfgSave.disabled = false;
					return;
				}
				var s = sets[i++];
				callExec(['set', s[0], s[1]]).then(function(r) {
					if ((r.code || 0) != 0 || /invalid|bad|missing/i.test(String(r.stdout)))
						errs.push(s[0]);
					next();
				}).catch(function(e) { errs.push(String(e.message || e)); next(); });
			};
			next();
		});

		root.appendChild(E('section', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [T('配置参数', 'Settings')]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('主机名', 'Hostname')]), fHost]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('广告子网路由', 'Advertise routes')]), fRoutes]),
			swExit, swAccRoutes, swAccDns,
			cfgSave,
			E('div', { 'class': 'md-note' }, [
				E('span', {}, [T('注：配置参数——Tailscale 连接参数，保存后于下次连接时生效。', 'Note: Settings — connection options, applied on the next Connect.')]),
				E('span', {}, [T('1、主机名——本机在 Tailnet 中显示的名称，留空用默认；', '1. Hostname — name shown in the Tailnet; empty = default.')]),
				E('span', {}, [T('2、广告子网路由——把本路由器的局域网网段暴露给 Tailnet 内其他设备，格式如 192.168.1.0/24；', '2. Advertise routes — expose this router\'s LAN subnet to the Tailnet, e.g. 192.168.1.0/24.')]),
				E('span', {}, [T('3、出口节点——允许 Tailnet 内设备把本路由器当作上网出口；', '3. Exit node — let Tailnet devices use this router as their internet exit.')]),
				E('span', {}, [T('4、接受子网路由——经 Tailnet 访问其他节点广告的网段；', '4. Accept subnet routes — reach subnets advertised by other nodes.')]),
				E('span', {}, [T('5、接受 DNS——默认关闭，避免覆盖本机 dnsmasq 的局域网域名解析。', '5. Accept DNS — off by default so local dnsmasq name resolution is not overridden.')])
			]),
			cfgOut
		]));

		/* ---------- 连接/断开/退出登录 ---------- */
		var btnConn = E('button', { 'class': 'btn primary large' }, [T('连接', 'Connect')]);
		var btnDown = E('button', { 'class': 'btn large' }, [T('断开连接', 'Disconnect')]);
		var btnOut = E('button', { 'class': 'btn large' }, [T('退出登录', 'Log out')]);

		btnConn.addEventListener('click', function() {
			if (btnConn.disabled) return;
			btnConn.disabled = true; btnDown.disabled = true; btnOut.disabled = true;
			out.hidden = false;
			out.textContent = T('正在连接（首次会生成登录链接）…', 'Connecting (first time generates a login link)…');
			out.querySelectorAll('a').forEach(function(a) { a.remove(); });
			callExec(['up']).then(function(r) {
				var txt = String(r.stdout || '');
				var urlM = /^url=(\S+)$/m.exec(txt);
				if (urlM) {
					out.textContent = T('请打开下方链接完成账号授权，授权后本页状态会变为已登录：', 'Open the link below to authorize; status will show logged in once done:');
					var a = E('a', { 'href': urlM[1], 'target': '_blank', 'rel': 'noopener' }, [urlM[1]]);
					a.style.display = 'block';
					a.style.wordBreak = 'break-all';
					out.appendChild(a);
				} else if (/\b(connected|Success|Logged in)/i.test(txt) || (r.code || 0) == 0) {
					out.textContent = txt.trim() || T('已连接。', 'Connected.');
				} else {
					out.textContent = txt.trim() || String(r.stderr || '');
				}
			}).catch(function(e) {
				out.textContent = String(e.message || e);
			}).finally(function() { btnConn.disabled = false; btnDown.disabled = false; btnOut.disabled = false; });
		});

		btnDown.addEventListener('click', function() {
			if (btnDown.disabled) return;
			btnDown.disabled = true; btnConn.disabled = true;
			out.hidden = false;
			out.textContent = T('正在断开…', 'Disconnecting…');
			callExec(['down']).then(function(r) {
				out.textContent = String(r.stdout || '').trim() || T('已断开（服务仍在运行，可点「连接」恢复）。', 'Disconnected (service still running; press Connect to resume).');
			}).catch(function(e) {
				out.textContent = String(e.message || e);
			}).finally(function() { btnDown.disabled = false; btnConn.disabled = false; });
		});

		btnOut.addEventListener('click', function() {
			if (btnOut.disabled) return;
			btnOut.disabled = true;
			out.hidden = false;
			out.textContent = T('正在退出登录…', 'Logging out…');
			callExec(['logout']).then(function(r) {
				out.textContent = String(r.stdout || '').trim() || T('已退出登录。重新使用需再点「连接」。', 'Logged out. Press Connect to sign in again.');
			}).catch(function(e) {
				out.textContent = String(e.message || e);
			}).finally(function() { btnOut.disabled = false; });
		});

		root.appendChild(E('section', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [T('账号', 'Account')]),
			E('div', { 'class': 'net-grp', 'style': 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, [btnConn, btnDown, btnOut]),
			out,
			E('div', { 'class': 'md-note' }, [
				E('span', {}, [T('注：Tailscale——设备接入名为 Tailnet 的私有网络，' +
					'同一账号下的手机/电脑可经加密隧道访问本路由器及局域网设备。', 'Note: Tailscale — the device joins a private network (Tailnet); ' +
					'devices on the same account can reach this router and its LAN over an encrypted tunnel.')]),
				E('span', {}, [T('1、连接——首次连接生成登录链接，在浏览器打开并授权后完成入网；', '1. Connect — the first run generates a login link; open and authorize it to join.')]),
				E('span', {}, [T('2、断开连接——隧道关闭但服务仍在运行，随时可再连接；', '2. Disconnect — closes the tunnel while the service keeps running;')]),
				E('span', {}, [T('3、退出登录——移除本机授权，需重新授权才能入网。', '3. Log out — removes this device\'s authorization; re-authorize to rejoin.')])
			])
		]));

		return root;
	}
});
