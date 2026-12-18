'use strict';
'require view';
'require fs';
'require poll';
'require rpc';
'require bingo.common as td';

/* 设备子页：
   DHCP列表 — 表格（用户名/IP/MAC/连接时长/固定IP）
   无线用户 — 频段/信号强度/上下行协商速率
   行内「固定IP」一键写入静态租约（/usr/libexec/bingo-devices.sh）。 */

const T = td.T, icon = td.icon, esc = td.esc;
/* conntrack 数据源（与活动连接页同款 rpc，luci 对象方法，无需额外 ACL） */
const callConntrack = rpc.declare({ object: 'luci', method: 'getConntrackList', expect: { result: [] } });
const VIEWS = [
	[ 'wifi', 'Wi‑Fi', c => c.online && c.conn == 'wifi' ],
	[ 'wired', T('有线', 'Wired'), c => c.online && c.conn != 'wifi', T('局域网', 'LAN') ],
	[ 'off', T('最近连接过', 'Recently seen'), c => !c.online ]
];
/* 按当前路径决定子页形态 */
function pageMode() {
	const p = location.pathname;
	if (/bingo\/dhcplist/.test(p)) return { mode: 'dhcp',   title: T('DHCP 列表', 'DHCP list') };
	if (/bingo\/online/.test(p)) return { mode: 'list', title: T('在线用户', 'Online'), filter: c => c.online };
	if (/bingo\/wclients/.test(p)) return { mode: 'wifi',   title: T('无线用户', 'Wi‑Fi clients'), filter: c => c.online && c.conn == 'wifi' };
	if (/bingo\/wdclients/.test(p)) return { mode: 'list',  title: T('有线用户', 'Wired clients'), filter: c => c.online && c.conn != 'wifi' };
	if (/bingo\/rclients/.test(p)) return { mode: 'list',   title: T('最近连接', 'Recently connected'), filter: c => !c.online };
	return { mode: 'dhcp', title: T('DHCP 列表', 'DHCP list') };
}

return view.extend({
	load() {
		if (!td.active) {
			location.replace(L.url('admin/status/overview'));
			return new Promise(() => {});
		}
		return Promise.all([ td.clients(), this.callStatic([ 'static' ]), this.callStatic([ 'blacklist' ]), this.callStatic([ 'rates' ]), L.resolveDefault(callConntrack(), []) ]).then(([ l, s, b, r, ct ]) => {
			this.blacks = this.parseBlacks(b);
			this.rtRates = this.calcRates(this.parseRates(r));
			this.connByIp = this.countConns(ct || []);
			return l;
		});
	},

	parseBlacks(out) {
		const set = {};
		String(out || '').trim().split(/\s+/).forEach(m => { if (/^[0-9A-Fa-f:]{17}$/.test(m)) set[m.toUpperCase()] = true; });
		return set;
	},

	/* 解析 rates 输出：mac → {rx, tx}（累计字节，AP 视角） */
	parseRates(out) {
		const map = {};
		String(out || '').trim().split('\n').forEach(line => {
			const p = line.trim().split(/\s+/);
			if (p.length == 3 && /^[0-9A-F:]{17}$/.test(p[0])) map[p[0]] = { rx: parseInt(p[1]), tx: parseInt(p[2]) };
		});
		return map;
	},

	/* 实时速率：本次与上次累计字节的差值 / 间隔；-1 表示无该终端或刚重置 */
	calcRates(cur) {
		const now = Date.now();
		const map = {};
		if (this._prevBytes && this._prevT && now - this._prevT > 1000) {
			const dt = (now - this._prevT) / 1000;
			for (const mac in cur) {
				const p = this._prevBytes[mac];
				const c = cur[mac];
				if (p && p.rx >= 0 && c.rx >= 0 && c.rx >= p.rx && p.tx >= 0 && c.tx >= p.tx) {
					map[mac] = { up: (c.rx - p.rx) * 8 / dt / 1e6, down: (c.tx - p.tx) * 8 / dt / 1e6 };
				}
			}
		}
		this._prevBytes = cur;
		this._prevT = now;
		return map;
	},

	/* 每终端活动连接数：conntrack 按 src 地址计数（跳过本机回环自连） */
	countConns(rows) {
		const map = {};
		(rows || []).forEach(c => {
			if (!c || !c.src || !c.dst) return;
			if (c.src == '127.0.0.1' || c.src == '::1') return;
			map[c.src] = (map[c.src] || 0) + 1;
		});
		return map;
	},

	addBlack(mac, btn) {
		if (!mac) return;
		if (confirm(T('将禁止该设备上网，确认加入黑名单？', 'Block this device from internet access?'))) {
			btn.disabled = true;
			this.callStatic([ 'addblack', mac ]).then(out => {
				btn.disabled = false;
				td.toast(out.indexOf('ok') == 0 ? T('已加入黑名单，该设备无法上网', 'Added to blacklist') : T('操作失败：', 'Failed: ') + out);
				this.blacks[mac.toUpperCase()] = true;
				this.paint(this.list);
			});
		}
	},

	callStatic(args) {
		return L.resolveDefault(fs.exec('/usr/libexec/bingo-devices.sh', args), { stdout: '' }).then(r => r.stdout || '');
	},

	parseStatics(out) {
		const map = {};
		(out || '').split('\n').forEach(line => {
			const m = line.match(/mac=([0-9A-Fa-f:]+)/);
			if (m) map[m[1].toUpperCase()] = line;
		});
		return map;
	},

	render(list, statics_out) {
		this.mode = pageMode();
		this.statics = this.parseStatics(statics_out || '');
		const table = this.mode.mode == 'dhcp'
			? `<section class="td-card td-tablecard"><table class="table" id="td-dtable">
				<thead><tr>
					<th>${esc(T('主机名', 'Hostname'))}</th><th>IP</th><th>MAC</th><th>${esc(T('租约剩余', 'Lease left'))}</th><th>${esc(T('操作', 'Actions'))}</th>
				</tr></thead>
				<tbody id="td-dbody"></tbody>
			</table><p class="td-empty-row" id="td-tempty" hidden>${esc(T('这里暂时没有设备', 'No devices here'))}</p>
			<div class="td-pager" id="td-dpager"></div>
			<p class="td-hint"><span style="display:block">${esc(T('注：', 'Note:'))}</span><span style="display:block">${esc(T('1、租约-IP 地址有效期：路由器分配给设备 IP 地址的有效期，租期内设备可正常使用该地址，到期前会自动续约。', '1. Lease - address validity: the validity period of the IP address assigned to a device; it auto-renews before expiry.'))}</span><span style="display:block">${esc(T('2、「租约剩余」倒计时归零前设备持续在线则会自动延长；静态IP（固定IP）设备的地址长期固定，不受租约到期影响。', '2. "Lease left" auto-extends as long as the device stays online before expiry; devices with a static IP keep their address permanently and are not affected by lease expiry.'))}</span><span style="display:block">${esc(T('3、「租约剩余」显示「—」表示该设备当前没有 DHCP 租约记录（如 dnsmasq 重启后租约表被清空、设备尚未重新续约，或地址由静态绑定/手工指定），属正常现象。', '3. A dash in "Lease left" means the device currently has no DHCP lease record (e.g. the lease table was cleared after a dnsmasq restart, the device has not renewed yet, or the address is statically bound / manually set) — this is normal.'))}</span></p></section>`
			: this.mode.mode == 'list'
			? `<section class="td-card td-tablecard"><table class="table" id="td-otable">
				<thead><tr>
					<th>${esc(T('主机名', 'Hostname'))}</th><th>IP</th><th>MAC</th><th>${esc(T('上行/下行速率', 'Up/Down rate'))}</th><th>${esc(T('活动连接数', 'Conns'))}</th><th>${esc(T('操作', 'Actions'))}</th>
				</tr></thead>
				<tbody id="td-obody"></tbody>
			</table><p class="td-empty-row" id="td-oempty" hidden>${esc(T('这里暂时没有设备', 'No devices here'))}</p>
			<div class="td-pager" id="td-opager"></div>
			<p class="td-hint">${esc(T('注：上行/下行速率——实时统计（约5秒刷新），需关闭快速转发功能「硬件/软件转发」方可正常统计。', 'Note: Up/Down rates — real-time statistics (refreshed every ~5s). Both hardware and software flow offloading must be disabled for accurate accounting.'))}</p></section>`
			: this.mode.mode == 'wifi'
			? `<section class="td-card td-tablecard"><table class="table" id="td-wtable">
				<thead><tr>
					<th>${esc(T('主机名', 'Hostname'))}</th><th>IP</th><th>MAC</th><th>${esc(T('信号强度', 'Signal'))}</th><th>${esc(T('协商速率', 'Link rate'))}</th><th>${esc(T('上行/下行速率', 'Up/Down rate'))}</th><th>${esc(T('活动连接数', 'Conns'))}</th><th>${esc(T('操作', 'Actions'))}</th>
				</tr></thead>
				<tbody id="td-wbody"></tbody>
			</table><p class="td-empty-row" id="td-wempty" hidden>${esc(T('这里暂时没有设备', 'No devices here'))}</p>
			<div class="td-pager" id="td-wpager"></div>
			<p class="td-hint">${esc(T('注：上行/下行速率——实时统计（约5秒刷新），需关闭快速转发功能「硬件/软件转发」方可正常统计。', 'Note: Up/Down rates — real-time statistics (refreshed every ~5s). Both hardware and software flow offloading must be disabled for accurate accounting.'))}</p></section>`
			: `<section class="td-card"><div class="td-devlist" id="td-dlist"></div></section>`;
		const root = td.html(`<div class="td-devices">
			<div class="td-head"><div>
				<h1 class="td-serif">${esc(this.mode.title)}</h1>
				<p class="td-sub" id="td-dsum">&nbsp;</p>
			</div></div>
			${table}
		</div>`);

		this.root = root;
		this.list = list;
		/* 分页（20261218 用户定案：每页默认 10，可选 10/50/100/全部，分页条右下角；卡片视图除外） */
		this.pager = td.makePager({ onChange: () => this.paint(this.list) });
		const pg = root.querySelector('#td-dpager, #td-opager, #td-wpager');
		if (pg) this.pager.bindPager(pg);
		root.addEventListener('click', ev => {
			const b = ev.target.closest('[data-fix]');
			if (b) this.fixIp(b.dataset.fix, b.dataset.ip, b.dataset.name, b);
			const k = ev.target.closest('[data-black]');
			if (k) this.addBlack(k.dataset.black, k);
		});
		this.paint(list);
		poll.add(() => Promise.all([ td.clients(), this.callStatic([ 'static' ]), this.callStatic([ 'blacklist' ]), this.callStatic([ 'rates' ]), L.resolveDefault(callConntrack(), []) ]).then(([ l, s, b, r, ct ]) => {
			this.statics = this.parseStatics(s);
			this.blacks = this.parseBlacks(b);
			this.rtRates = this.calcRates(this.parseRates(r));
			this.connByIp = this.countConns(ct || []);
			this.paint(l);
		}), 5);
		return root;
	},

	fixIp(mac, ip, name, btn) {
		if (!ip) { td.toast(T('该设备没有 IP，暂无法固定', 'Device has no IP')); return; }
		if (this.statics[mac.toUpperCase()]) { td.toast(T('已在静态 IP 列表中', 'Already reserved')); return; }
		btn.disabled = true;
		this.callStatic([ 'addstatic', mac, ip, name || '' ]).then(out => {
			this.statics = this.parseStatics(this._last_static_out = out);
			td.toast(out.indexOf('ok') == 0 ? T('已添加到静态 IP 列表', 'Added to static list') : T('添加失败：', 'Failed: ') + out);
			this.paint(this.list);
		});
	},

	paint(list) {
		this.list = list;
		const shown = list.filter(this.mode.filter || (c => c.online));
		const $ = id => this.root.querySelector('#' + id);
		if (this.mode.mode == 'wifi')
			$('td-dsum').textContent = shown.length
				? T(`现在有 ${shown.length} 台无线设备在线。`, `${shown.length} Wi‑Fi client${shown.length == 1 ? '' : 's'} online right now.`)
				: T('现在没有无线设备在线。', 'No Wi‑Fi clients online right now.');
		else if (this.mode.mode == 'dhcp')
			$('td-dsum').textContent = T(`共 ${shown.length} 条租约记录。`, `${shown.length} lease record${shown.length == 1 ? '' : 's'}.`);
		else if (this.mode.mode == 'list' && this.mode.title == T('有线用户', 'Wired clients'))
			$('td-dsum').textContent = shown.length
				? T(`现在有 ${shown.length} 台有线设备在线。`, `${shown.length} wired device${shown.length == 1 ? '' : 's'} online right now.`)
				: T('现在没有有线设备在线。', 'No wired devices online right now.');
		else
			$('td-dsum').textContent = shown.length
				? T(`现在有 ${shown.length} 台设备在线。`, `${shown.length} device${shown.length == 1 ? '' : 's'} online right now.`)
				: T('现在没有设备在线。', 'No devices online right now.');

		if (this.mode.mode == 'dhcp') {
			/* 静态IP用户也纳入列表（带静态IP标签），不再排除；分页切片 */
			const r = this.pager.slice(list);
			const html = r.view.length ? r.view.map(c => this.drow(c)).join('') : '';
			const body = $('td-dbody');
			if (body._html !== html) body.innerHTML = body._html = html;
			$('td-tempty').hidden = r.total > 0;
			this.pager.render($('td-dpager'), r);
		} else if (this.mode.mode == 'list') {
			const rows = list.filter(this.mode.filter || (c => c.online));
			const r = this.pager.slice(rows);
			const html = r.view.length ? r.view.map(c => this.orow(c)).join('') : '';
			const body = $('td-obody');
			if (body._html !== html) body.innerHTML = body._html = html;
			$('td-oempty').hidden = r.total > 0;
			this.pager.render($('td-opager'), r);
		} else if (this.mode.mode == 'wifi') {
			const rows = list.filter(this.mode.filter || (c => c.online));
			const r = this.pager.slice(rows);
			const html = r.view.length ? r.view.map(c => this.wrow(c)).join('') : '';
			const body = $('td-wbody');
			if (body._html !== html) body.innerHTML = body._html = html;
			$('td-wempty').hidden = r.total > 0;
			this.pager.render($('td-wpager'), r);
		} else {
			const rows = list.filter(this.mode.filter || (c => c.online));
			const html = rows.length ? rows.map(c => this.row(c)).join('') : `<div class="td-empty-row">${esc(T('这里暂时没有设备', 'No devices here'))}</div>`;
			const box = $('td-dlist');
			if (box._html !== html) box.innerHTML = box._html = html;
		}
	},

	/* 在线用户操作标识：静态IP / 黑名单为标签，否则提供固定IP按钮；未拉黑再给黑名单按钮 */
	action(c) {
		const macU = (c.mac || '').toUpperCase();
		const tags = [];
		if (macU && this.statics && this.statics[macU]) tags.push(`<span class="td-tag">${esc(T('静态IP', 'Static'))}</span>`);
		if (macU && this.blacks && this.blacks[macU]) tags.push(`<span class="td-tag td-tag-block">${esc(T('黑名单', 'Blocked'))}</span>`);
		if (tags.length) return tags.join(' ');
		if (c.mac && c.ip) return `<button type="button" class="btn small" data-fix="${esc(c.mac)}" data-ip="${esc(c.ip)}" data-name="${esc(c.display || '')}">${esc(T('固定IP', 'Reserve IP'))}</button><button type="button" class="btn small" data-black="${esc(c.mac)}">${esc(T('黑名单', 'Block'))}</button>`;
		return '';
	},

	/* 在线用户行：主机名 / IP / MAC / 实时下行/上行速率 / 活动连接数 / 固定IP + 黑名单 */
	orow(c) {
		const macU = (c.mac || '').toUpperCase();
		const r = this.rtRates && this.rtRates[macU];
		const fmt = v => (v >= 100 ? Math.round(v) : v.toFixed(1)) + ' Mbps';
		const rate = r ? `↓${fmt(r.down)} / ↑${fmt(r.up)}` : '—';
		const conns = c.ip && this.connByIp ? (this.connByIp[c.ip] || 0) : '—';
		return `<tr>
			<td>${esc(c.display)}</td>
			<td>${esc(c.ip || '—')}</td>
			<td>${esc(c.mac || '—')}</td>
			<td>${esc(rate)}</td>
			<td>${esc(conns)}</td>
			<td>${this.action(c)}</td>
		</tr>`;
	},

	/* 无线用户行：主机名(频段) / IP / MAC / 信号强度 / 协商速率 / 实时下行/上行速率 / 活动连接数 / 固定IP + 黑名单 */
	wrow(c) {
		const macU = (c.mac || '').toUpperCase();
		const r = this.rtRates && this.rtRates[macU];
		const fmt = v => (v >= 100 ? Math.round(v) : v.toFixed(1)) + ' Mbps';
		const [ s ] = td.signal(c.signal);
		const sig = s + (c.signal ? ` (${c.signal} dBm)` : '');
		const rx = c.rx_rate ? fmt(c.rx_rate) : '—';
		const tx = c.tx_rate ? fmt(c.tx_rate) : '—';
		const rate = r ? `↓${fmt(r.down)} / ↑${fmt(r.up)}` : '—';
		const conns = c.ip && this.connByIp ? (this.connByIp[c.ip] || 0) : '—';
		return `<tr>
			<td>${esc(c.display)}<br><span style="font-size:12px;color:var(--ink-3,#999)">Wi‑Fi ${esc(td.bandName(c.band))}</span></td>
			<td>${esc(c.ip || '—')}</td>
			<td>${esc(c.mac || '—')}</td>
			<td>${esc(sig)}</td>
			<td>${esc(T('↓', ''))}${esc(tx)} / ${esc(T('↑', ''))}${esc(rx)}</td>
			<td>${esc(rate)}</td>
			<td>${esc(conns)}</td>
			<td>${this.action(c)}</td>
		</tr>`;
	},

	/* DHCP 列表行：用户名 / IP / MAC / 连接时长 / 固定IP */
	drow(c) {
		const since = c.expires > 0 ? T('剩余 ', '') + td.duration(c.expires) : '—';
		return `<tr>
			<td>${esc(c.display)}</td>
			<td>${esc(c.ip || '—')}</td>
			<td>${esc(c.mac || '—')}</td>
			<td>${esc(since)}</td>
			<td>${this.action(c)}</td>
		</tr>`;
	},

	row(c) {
		const meta = [ this.action(c) ];
		let sub;
		if (!c.online) sub = c.expires > 0 ? T('租约剩余 ', 'Lease ') + td.duration(c.expires) : T('离线', 'Offline');
		else if (c.conn == 'wifi') {
			const [ s ] = td.signal(c.signal);
			sub = `Wi‑Fi ${td.bandName(c.band)} · ${s}${c.signal ? ` (${c.signal} dBm)` : ''}`;
			/* 上下行协商速率 */
			const rx = c.rx_rate ? Math.round(c.rx_rate) : 0, tx = c.tx_rate ? Math.round(c.tx_rate) : 0;
			if (rx || tx) meta.unshift(`<span><b>↓${rx} ↑${tx}</b> Mbps</span>`);
			if (c.since) meta.push(`<span>${esc(T('已连接 ', 'Connected ') + td.duration(c.since))}</span>`);
		}
		else sub = td.connName(c);
		if (c.ip) meta.push(`<span>${esc(c.ip)}</span>`);

		return `<div class="td-dev"><div class="td-av">${icon(c.kind)}</div><div class="nm"><b>${esc(c.display)}</b><small>${esc(sub)}</small></div><div class="meta">${meta.join('')}</div></div>`;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
