'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require fs';
'require bingo.common as td';

/* 高级 → DDNS：ddns 具名段 bingo_ddns，服务列表由 helper 脚本 sed /usr/share/ddns/default/*.json。
 * 状态读 /var/run/ddns/<段>.dat + /var/log/ddns/<段>.log（ACL 白名单）。默认关。 */

const T = td.T;
const callFsExec = (path, params) => L.resolveDefault(fs.exec(path, params || []), null);
const callFsRead = (path) => L.resolveDefault(fs.read(path), null);

function validDomain(v) {
	return /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(v);
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load(['ddns']), null),
			callFsExec('/usr/libexec/bingo-ddns.sh', ['list'])
		]).then(([, providers]) => {
			const provs = [];
			for (const ln of String((providers && providers.stdout) || '').split('\n')) {
				const m = /^([^:]+):(.*)$/.exec(ln.trim());
				if (m && m[1] && m[2]) provs.push({ id: m[1], name: m[2] });
			}
			const s = uci.get('ddns', 'bingo_ddns');
			const ids = provs.map(p => p.id);
			let dprov = s ? (s.service_name || '') : '';
			/* 兜底：已存值不在列表内时回退到列表内常用服务商，避免下拉空白选中 */
			if (ids.indexOf(dprov) < 0)
				dprov = (ids.indexOf('oray.com') >= 0) ? 'oray.com' : (ids[0] || '');
			return {
				provs: provs,
				on: !!s && s.enabled != '0',
				domain: s ? (s.domain || '') : '',
				prov: dprov,
				user: s ? (s.username || '') : '',
				pass: s ? (s.password || '') : ''
			};
		});
	},

	render(data) {
		const swBtn = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'aria-checked': data.on ? 'true' : 'false' });
		const paint = () => swBtn.setAttribute('aria-checked', swBtn.classList.contains('on') ? 'true' : 'false');
		swBtn.addEventListener('click', () => { swBtn.classList.toggle('on'); paint(); });
		if (data.on) swBtn.classList.add('on');
		paint();

		const mkSel = (opts, value) => {
			const s = E('select', { 'class': 'net-i' });
			for (const o of opts) s.appendChild(E('option', { value: o.v }, [o.t]));
			s.value = value;
			return s;
		};

		const domain = E('input', { id: 'adv-ddns-domain', 'class': 'net-i', type: 'text', value: data.domain || '', placeholder: T('如 home.example.com', 'home.example.com') });
		const prov = mkSel(data.provs.map(p => ({ v: p.id, t: p.name })), data.prov);
		const user = E('input', { id: 'adv-ddns-user', 'class': 'net-i', type: 'text', value: data.user || '', autocomplete: 'off' });
		const pass = E('input', { id: 'adv-ddns-pass', 'class': 'net-i', type: 'password', value: data.pass || '', autocomplete: 'new-password' });

		/* 锁定/编辑（与端口转发规则一致）：已有配置默认锁定，点「修改」解锁，改完「完成」再锁 */
		const editBtn = E('button', { 'class': 'btn small', type: 'button' }, [T('修改', 'Edit')]);
		const doneBtn = E('button', { 'class': 'btn small primary', type: 'button' }, [T('完成', 'Done')]);
		const setLock = (lk) => {
			editBtn.style.display = lk ? '' : 'none';
			doneBtn.style.display = (!lk && hasCfg) ? '' : 'none';
			swBtn.disabled = lk;
			domain.disabled = lk;
			prov.disabled = lk;
			user.disabled = lk;
			pass.disabled = lk;
		};
		const hasCfg = !!uci.get('ddns', 'bingo_ddns');
		editBtn.addEventListener('click', () => setLock(false));
		doneBtn.addEventListener('click', () => setLock(true));
		setLock(hasCfg);

		const status = E('div', { 'class': 'td-hint', id: 'adv-ddns-status' });
		const statusBtn = E('button', { 'class': 'btn adv-add', type: 'button' }, [T('查看状态', 'Status')]);
		statusBtn.addEventListener('click', () => {
			statusBtn.disabled = true;
			callFsExec('/usr/libexec/bingo-ddns.sh', ['status', 'bingo_ddns']).then(r => {
				statusBtn.disabled = false;
				status.textContent = String((r && r.stdout) || '').trim() || T('DDNS 未启用或暂无状态。', 'No status.');
			});
		});

		this.apply = function() {
			const on = swBtn.classList.contains('on');
			if (uci.get('ddns', 'bingo_ddns')) uci.remove('ddns', 'bingo_ddns');
			if (on) {
				const dom = String(domain.value || '').trim();
				if (!validDomain(dom)) throw T('请填写合法的域名', 'Invalid domain');
				const pw = String(pass.value || '');
				if (!String(user.value || '').trim() || !pw) throw T('请填写服务商账号与密钥', 'Credentials required');
				uci.add('ddns', 'service', 'bingo_ddns');
				uci.set('ddns', 'bingo_ddns', 'enabled', '1');
				uci.set('ddns', 'bingo_ddns', 'service_name', String(prov.value));
				uci.set('ddns', 'bingo_ddns', 'domain', dom);
				uci.set('ddns', 'bingo_ddns', 'username', String(user.value).trim());
				uci.set('ddns', 'bingo_ddns', 'password', pw);
				uci.set('ddns', 'bingo_ddns', 'ip_source', 'wan');
				uci.set('ddns', 'bingo_ddns', 'update_interval', '600');
				uci.set('ddns', 'bingo_ddns', 'retry_interval', '60');
				uci.set('ddns', 'bingo_ddns', 'force_interval', '86400');
			}
			const st = uci.state || {};
				const has = k => st[k] && st[k].ddns && Object.keys(st[k].ddns).length;
				if (!has('creates') && !has('changes') && !has('deletes')) return T('没有需要应用的改动。', 'Nothing to apply.');
				return uci.save()
				.then(() => uci.apply(120, false))
				.then(() => callFsExec('/etc/init.d/ddns', ['restart']))
				.then(() => setLock(on))
				.then(() => T('应用完成，DDNS 已', 'Done, DDNS ') + (on ? T('开启，首次解析约需 1-2 分钟。', 'on.') : T('关闭。', 'off.')));
		};

		return td.makePage(this, {
			title: T('动态域名 DDNS', 'Dynamic DNS'),
			desc: T('将当前公网 IP 自动同步到你的域名，配合端口转发实现远程访问。需先在服务商处创建域名并获取密钥。', 'Keep a domain pointed at your WAN IP.'),
			body: [
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('DDNS 开关', 'DDNS switch')]), swBtn]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'adv-ddns-domain' }, [T('我的域名', 'Domain')]), domain]),
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('服务商', 'Provider')]), prov]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'adv-ddns-user' }, [T('账号', 'User')]), user]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'adv-ddns-pass' }, [T('密钥', 'Secret')]), pass]),
				E('div', { 'class': 'net-f' }, [E('span', {}, [editBtn, doneBtn])]),
				E('div', { 'class': 'adv-foot-inline' }, [statusBtn]),
				status
			],
			apply: this.apply
		});
	}
});
