'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require fs';
'require bingo.common as td';

/* 高级 → UPnP：upnpd.config.enabled + /etc/init.d/miniupnpd restart。
 * 映射表读 /var/run/miniupnpd.leases（ACL 白名单）。默认关。 */

const T = td.T;
const callFsExec = (path, params) => L.resolveDefault(fs.exec(path, params || []), null);
const callFsRead = (path) => L.resolveDefault(fs.read(path), null);

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load(['upnpd']), null)
		]).then(() => ({
			on: (uci.get('upnpd', 'config') || {}).enabled == '1'
		}));
	},

	render(data) {
		const swBtn = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'aria-checked': data.on ? 'true' : 'false' });
		const paint = () => swBtn.setAttribute('aria-checked', swBtn.classList.contains('on') ? 'true' : 'false');
		swBtn.addEventListener('click', () => { swBtn.classList.toggle('on'); paint(); });
		if (data.on) swBtn.classList.add('on');
		paint();

		const head = [T('应用描述', 'Description'), T('外部端口', 'External port'), T('内部主机', 'Internal host'), T('内部端口', 'Internal port'), T('协议', 'Protocol'), T('租期', 'Lease')];
		const tbl = E('table', { 'class': 'adv-tbl', id: 'adv-upnp-tbl' }, [
			E('thead', {}, [E('tr', {}, head.map(h => E('th', {}, [h])))])
		]);
		const tbody = E('tbody', {}, [E('tr', { 'class': 'adv-empty' }, [E('td', { colspan: '6', style: 'text-align:center;color:#888;padding:10px' }, [T('暂无映射，点击「刷新映射」获取', 'No mappings yet')])])]);
		tbl.appendChild(tbody);
		/* 分页容器（20261218 用户定案：每页默认 10，可选 10/50/100/全部，分页条右下角） */
		const pgEl = E('div', { 'class': 'td-pager', id: 'adv-upnp-pager' });

		/* 租约行渲染（分页切片）：数据存 this._leaseRows，翻页/改每页重画 */
		this.paintLeases = () => {
			const rows = this._leaseRows || [];
			const r = this.pager.slice(rows);
			tbody.innerHTML = '';
			if (!rows.length) {
				tbody.appendChild(E('tr', { 'class': 'adv-empty' }, [E('td', { colspan: '6', style: 'text-align:center;color:#888;padding:10px' }, [T('暂无映射（UPnP 关闭或无应用申请）', 'No mappings')])]));
				this.pager.render(pgEl, r);
				return;
			}
			for (const row of r.view) {
				tbody.appendChild(E('tr', {}, [
					E('td', {}, [row[0]]),
					E('td', {}, [row[1]]),
					E('td', {}, [row[2]]),
					E('td', {}, [row[3]]),
					E('td', {}, [row[4]]),
					E('td', {}, [row[5]])
				]));
			}
			this.pager.render(pgEl, r);
		};

		const refBtn = E('button', { 'class': 'btn adv-add', type: 'button' }, [T('刷新映射', 'Refresh')]);
		refBtn.addEventListener('click', () => {
			refBtn.textContent = T('读取中…', 'Reading…');
			callFsRead('/var/run/miniupnpd.leases').then(txt => {
				refBtn.textContent = T('刷新映射', 'Refresh');
				const lines = String(txt || '').split('\n').filter(Boolean);
				const parsed = [];
				for (const ln of lines) {
					/* 格式: IGD版本 租期结束戳 内部IP 内部端口 外部端口 协议 描述 */
					const f = ln.trim().split(/\s+/);
					if (f.length < 6) continue;
					const exp = new Date((+f[1]) * 1000);
					const pad = n => String(n).padStart(2, '0');
					const expStr = isNaN(exp) ? f[1] :
						exp.getFullYear() + '-' + pad(exp.getMonth() + 1) + '-' + pad(exp.getDate()) + ' ' + pad(exp.getHours()) + ':' + pad(exp.getMinutes());
					parsed.push([f[6] || '—', f[4] || '', f[2] || '', f[3] || '', f[5] || '', expStr]);
				}
				this._leaseRows = parsed;
				this.paintLeases();
			});
		});

		this.pager = td.makePager({ onChange: () => this.paintLeases() });
		this.pager.bindPager(pgEl);

		this.apply = function() {
			const on = swBtn.classList.contains('on');
			const st = uci.state || {};
				const has = k => st[k] && st[k].upnpd && Object.keys(st[k].upnpd).length;
				if (!has('creates') && !has('changes') && !has('deletes')) return T('没有需要应用的改动。', 'Nothing to apply.');
				return uci.save()
				.then(() => uci.apply(120, false))
				.then(() => callFsExec('/etc/init.d/miniupnpd', ['restart']))
				.then(() => T('应用完成，UPnP 已', 'Done, UPnP ') + (on ? T('开启（仅允许 1024 以上高位端口申请，安全模式已启用）。', 'on.') : T('关闭。', 'off.')));
		};

		return td.makePage(this, {
			title: T('UPnP', 'UPnP'),
			desc: T('允许局域网应用（游戏主机、下载工具等）自动向路由器申请端口映射。默认关闭。', 'Let apps open ports automatically. Off by default.'),
			body: [
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('UPnP 开关', 'UPnP switch')]), swBtn]),
				tbl, pgEl, refBtn
			],
			apply: this.apply
		});
	}
});
