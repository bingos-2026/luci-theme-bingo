'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 安全 → 管理安全（WAP 线 20261223 裁剪定案）：
 * 1) 管理密码：ubus luci.setPassword（与原生 system/password.js 同管道，改的是 /etc/shadow）；
 * 2) WEB 管理：HTTP/HTTPS 端口可改、强制 HTTPS 开关（AP 无 WAN，原「WAN 访问」开关删除）；
 * 3) SSH（dropbear）：开关（默认开）+ 端口可改（留空=默认 22），改后重启 dropbear。
 *    AP 只有 LAN——原「监听范围」下拉删除，监听恒为 LAN（出厂固化 Interface=lan）。 */

const T = td.T;
const callSetPassword = rpc.declare({
	object: 'luci', method: 'setPassword',
	params: [ 'username', 'password' ],
	expect: { result: false }
});
const callExec = rpc.declare({
	object: 'file', method: 'exec',
	params: [ 'command', 'params' ],
	expect: { code: 0 }
});

const SSH_PORT_DEFAULT = '22';

return view.extend({
	load() {
		return L.resolveDefault(uci.load([ 'firewall', 'dropbear', 'uhttpd' ]), null);
	},

	render() {
		const self = this;

		const mkSwitch = (on) => {
			const btn = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch' });
			btn.addEventListener('click', () => { btn.classList.toggle('on'); paint(); });
			const paint = () => btn.setAttribute('aria-checked', btn.classList.contains('on') ? 'true' : 'false');
			if (on) btn.classList.add('on');
			paint();
			return { btn: btn, get: () => btn.classList.contains('on') };
		};
		const mkRow = (label, ctrl, hint) => {
			const r = E('div', { 'class': 'net-f' }, [ E('label', {}, [label]), ctrl ]);
			if (hint) r.appendChild(E('div', { 'class': 'md-hint' }, [hint]));
			return r;
		};
		const mkCard = (title, rows) => E('section', { 'class': 'td-card td-sect' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [title])])
		].concat(rows));

		/* ---- 卡片 1：管理密码 ---- */
		const pw1 = E('input', { id: 'sec-pw1', 'class': 'net-i', type: 'password', placeholder: T('至少 8 位，建议含字母+数字+符号', 'At least 8 chars'), autocomplete: 'new-password' });
		const pw2 = E('input', { id: 'sec-pw2', 'class': 'net-i', type: 'password', placeholder: T('再输入一次', 'Repeat'), autocomplete: 'new-password' });
		td.pwdEye(pw1);
		td.pwdEye(pw2);
		const cardPw = mkCard(T('管理密码', 'Admin password'), [
			mkRow(T('新密码', 'New password'), pw1),
			mkRow(T('确认新密码', 'Confirm'), pw2)
		]);

		/* ---- 卡片 2：WEB 管理（WAN 访问已裁剪，无 mgmtRule） ---- */
		const webHttpPort = E('input', { id: 'sec-web-http-port', 'class': 'net-i', type: 'text',
			value: '', placeholder: '80（默认）', autocomplete: 'off' });
		const webHttpsPort = E('input', { id: 'sec-web-https-port', 'class': 'net-i', type: 'text',
			value: '', placeholder: '443（默认）', autocomplete: 'off' });
		/* 现状回显：仅与默认不同才填值 */
		const curListen = String(uci.get('uhttpd', 'main', 'listen_http') || '');
		const curPortM = /:(\d+)\s*$/.exec(curListen.trim());
		if (curPortM && curPortM[1] != '80') webHttpPort.value = curPortM[1];
		const curListenS = String(uci.get('uhttpd', 'main', 'listen_https') || '');
		const curPortS = /:(\d+)\s*$/.exec(curListenS.trim());
		if (curPortS && curPortS[1] != '443') webHttpsPort.value = curPortS[1];
		const httpsSw = mkSwitch((uci.get('uhttpd', 'main', 'redirect_https') || '0') == '1');
		const cardWan = mkCard(T('WEB 管理', 'Web admin'), [
			mkRow(T('HTTP 访问端口', 'HTTP port'), webHttpPort,
				T('留空使用默认 80。', 'Empty = default 80.')),
			mkRow(T('HTTPS 访问端口', 'HTTPS port'), webHttpsPort,
				T('留空使用默认 443。', 'Empty = default 443.')),
			mkRow(T('强制 HTTPS 访问', 'Force HTTPS'), httpsSw.btn,
				T('开启后 HTTP 访问自动跳转到 HTTPS 端口，密码经加密传输。默认关闭。', 'HTTP access is redirected to the HTTPS port. Off by default.'))
		]);

		/* ---- 卡片 3：SSH 服务（AP 只有 LAN——监听范围恒为 LAN，原下拉删除） ---- */
		const sshOn = (uci.get('dropbear', 'main', 'enable') || '0') == '1' &&
		              (uci.get('dropbear', 'main', 'enabled') || '1') != '0';
		const sshSw = mkSwitch(sshOn);
		const sshPort = E('input', { id: 'sec-ssh-port', 'class': 'net-i', type: 'text',
			value: uci.get('dropbear', 'main', 'Port') || '', placeholder: SSH_PORT_DEFAULT, autocomplete: 'off' });
		const cardSsh = mkCard(T('SSH 服务', 'SSH service'), [
			mkRow(T('启用 SSH', 'Enable SSH'), sshSw.btn),
			mkRow(T('端口', 'Port'), sshPort,
				T('1-65535；留空使用默认 22。', '1-65535. Empty = default 22.'))
		]);
		/* 页面唯一注（一页一注）：管理密码 + SSH 监听恒为 LAN */
		const pageNote = E('div', { 'class': 'md-note', id: 'sec-mgmt-note' });
		td.note(pageNote, [
			T('管理员密码-留空不修改：留空表示不修改密码。', 'Admin password - empty keeps current: leave empty to keep the current password.'),
			T('出厂默认密码建议尽快更改。', 'Change the factory default password as soon as possible.'),
			T('SSH 仅监听局域网（LAN）口，不对公网开放。', 'SSH listens on the LAN interface only and is never exposed to a WAN.')
		]);

		this.apply = function() {
			/* 密码：留空 = 不改 */
			const p1 = pw1.value, p2 = pw2.value;
			if (p1 || p2) {
				if (p1.length < 8)
					throw T('新密码至少 8 位', 'Password must be at least 8 characters');
				if (p1 !== p2)
					throw T('两次输入的密码不一致', 'Passwords do not match');
			}

			/* WEB 管理：HTTP/HTTPS 端口留空 = 默认 80/443；强制 HTTPS 默认关 */
			let httpPortMsg = null;  /* null = 未改（默认 80） */
			let httpsPortMsg = null; /* null = 未改（默认 443） */
			let certCmd = null;
			{
				const vp = webHttpPort.value.trim();
				if (vp) {
					if (!(Number.isInteger(+vp) && +vp >= 1 && +vp <= 65535))
						throw T('HTTP 端口不合法（1-65535）', 'Invalid HTTP port');
					httpPortMsg = vp;
				}
				const vs = webHttpsPort.value.trim();
				if (vs) {
					if (!(Number.isInteger(+vs) && +vs >= 1 && +vs <= 65535))
						throw T('HTTPS 端口不合法（1-65535）', 'Invalid HTTPS port');
					httpsPortMsg = vs;
				}
				if (httpPortMsg && httpsPortMsg && httpPortMsg === httpsPortMsg)
					throw T('HTTP 与 HTTPS 端口不能相同', 'HTTP and HTTPS ports must differ');
			}
			if (httpPortMsg) {
				uci.set('uhttpd', 'main', 'listen_http', '0.0.0.0:' + httpPortMsg + ' [::]:' + httpPortMsg);
			} else {
				const cur = String(uci.get('uhttpd', 'main', 'listen_http') || '');
				const m = /:(\d+)\s*$/.exec(cur.trim());
				if (m && m[1] != '80') uci.set('uhttpd', 'main', 'listen_http', '0.0.0.0:80 [::]:80');
			}
			if (httpsPortMsg) {
				uci.set('uhttpd', 'main', 'listen_https', '0.0.0.0:' + httpsPortMsg + ' [::]:' + httpsPortMsg);
			} else {
				const curS = String(uci.get('uhttpd', 'main', 'listen_https') || '');
				const mS = /:(\d+)\s*$/.exec(curS.trim());
				if (mS && mS[1] != '443') uci.set('uhttpd', 'main', 'listen_https', '0.0.0.0:443 [::]:443');
			}
			if (httpsSw.get()) {
				uci.set('uhttpd', 'main', 'redirect_https', '1');
				/* HTTPS 自签证书兜底（px5g 依赖，出厂镜像需带） */
				certCmd = '[ -f /etc/uhttpd.crt ] || px5g eckey /etc/uhttpd.key /etc/uhttpd.crt';
			} else {
				uci.set('uhttpd', 'main', 'redirect_https', '0');
			}

			/* WAN 访问（20261223 裁剪）：AP 无 WAN——出厂 bingo_mgmt 残留规则一律清除 */
			uci.remove('firewall', 'bingo_mgmt');

			/* SSH：监听恒为 LAN（Interface=lan 固化）；端口留空 = 默认 22 */
			let sshPortMsg = SSH_PORT_DEFAULT;
			const sp = sshPort.value.trim();
			if (sp) {
				if (!(Number.isInteger(+sp) && +sp >= 1 && +sp <= 65535))
					throw T('SSH 端口不合法（1-65535）', 'Invalid SSH port');
				sshPortMsg = sp;
			}
			uci.set('dropbear', 'main', 'enable', sshSw.get() ? '1' : '0');
			uci.set('dropbear', 'main', 'PasswordAuth', 'on');
			uci.set('dropbear', 'main', 'Port', sshPortMsg);
			uci.set('dropbear', 'main', 'Interface', 'lan');

			const st = uci.state || {};
			const cnt = k => (st[k] ? Object.keys(st[k].dropbear || {}).length + Object.keys(st[k].firewall || {}).length + Object.keys(st[k].uhttpd || {}).length : 0);
			const changed = (cnt('creates') + cnt('changes') + cnt('deletes')) > 0;

			return uci.save()
				.then(() => uci.apply(120, false))
				.then(() => {
					const pwStep = (p1 && p1.length >= 8 && p1 === p2)
						? L.resolveDefault(callSetPassword('root', p1), null)
							.then(r => (r !== null)
								? T('；管理密码已更新', '; admin password updated')
								: Promise.reject(T('管理密码更新失败', 'Password update failed')))
						: Promise.resolve(null);
					/* uhttpd/dropbear 重启走异步 shell（先 sleep 再重启），响应先返回不中断会话；
					 * uhttpd 重启后若改了访问端口需要用新端口重登 */
					const cmds = [ 'sleep 1; /etc/init.d/uhttpd restart; /etc/init.d/dropbear restart' ];
					if (certCmd) cmds.unshift(certCmd);
					const restarts = changed
						? L.resolveDefault(callExec('/bin/sh', [ '-c', cmds.join('; ') ]), null)
						: Promise.resolve(null);
					return pwStep.then(pwMsg => restarts.then(() => pwMsg));
				})
				.then(pwMsg => {
					let msg = T('设置已应用', 'Settings applied');
					if (httpPortMsg)
						msg += T('；HTTP 端口已改为 ', '; HTTP port changed to ') + httpPortMsg;
					if (httpsPortMsg)
						msg += T('；HTTPS 端口已改为 ', '; HTTPS port changed to ') + httpsPortMsg;
					if (httpPortMsg || httpsPortMsg)
						msg += T('（需用新端口重新登录）', ' (re-login with the new port)');
					msg += httpsSw.get()
						? T('；强制 HTTPS 已开启', '; HTTPS redirect on')
						: T('；强制 HTTPS 已关闭', '; HTTPS redirect off');
					if (pwMsg) msg += pwMsg;
					if (changed) msg += T('；服务已重启生效', '; services restarted');
					return msg;
				});
		};

		/* 三卡片版式：td-head + 三张独立 td-card + 保存按钮 + 结果框（卡片间距由 cascade.css 的 .td-card 提供） */
		const result = E('div', { 'class': 'td-hint' });
		const saveBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' }, [T('保存并应用', 'Save and apply')]);
		saveBtn.addEventListener('click', () => {
			if (saveBtn.disabled) return;
			saveBtn.disabled = true;
			result.textContent = T('正在保存…', 'Saving…');
			Promise.resolve().then(() => this.apply()).then(msg => {
				result.textContent = msg;
				/* 应用成功后刷新「未保存的配置」徽标：以服务端 uci.changes() 为准（用户定案） */
				try { td.refreshChangesIndicator(); window.setTimeout(() => td.refreshChangesIndicator(), 1500); } catch (e) {}
				saveBtn.disabled = false;
			}).catch(e => {
				result.textContent = T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e);
				saveBtn.disabled = false;
			});
		});

		/* 58r：被管态全站配置锁 */
		td.managedLock();

		return E('div', { 'class': 'td-adv' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('管理安全', 'Admin security')]),
				E('small', {}, [T('管理密码、远程管理入口与 SSH 服务的加固设置。', 'Harden admin password, remote access and SSH.')])
			]),
			cardPw, cardWan, cardSsh,
			pageNote,
			saveBtn,
			result
		]);
	}
});
