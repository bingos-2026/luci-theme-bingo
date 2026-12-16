'use strict';
'require view';
'require poll';
'require rpc';
'require bingo.common as td';

/* 活动连接：当前设备 conntrack 跟踪表（网络 / 协议 / 源 / 目的 / 传输量）。
 * 数据源 luci.getConntrackList（与原生「实时信息→连接」同款 rpc，luci 对象方法，无需额外 ACL）。 */

const T = td.T, esc = td.esc;

const callConntrack = rpc.declare({ object: 'luci', method: 'getConntrackList', expect: { result: [] } });

/* 字节 GiB/MiB/KiB/B */
const fmtBytes = n => {
	n = +n || 0;
	if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GiB';
	if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MiB';
	if (n >= 1024) return (n / 1024).toFixed(0) + ' KiB';
	return n + ' B';
};
/* 端点：IPv6 地址加方括号（IPv4 直接 addr:port） */
const ep = (addr, port) => (addr && addr.includes(':')) ? `[${addr}]:${port}` : `${addr}:${port}`;

return view.extend({
	load() {
		return L.resolveDefault(callConntrack(), []).then(r => this.parse(r || []));
	},

	parse(list) {
		const rows = [];
		(list || []).forEach(c => {
			if (!c || !c.src || !c.dst) return;
			/* 跳过本机回环自连 */
			if ((c.src == '127.0.0.1' && c.dst == '127.0.0.1') || (c.src == '::1' && c.dst == '::1')) return;
			rows.push({
				net: (c.layer3 === 'ipv6') ? 'IPv6' : 'IPv4',
				proto: (c.layer4 || '').toUpperCase(),
				src: Object.prototype.hasOwnProperty.call(c, 'sport') ? ep(c.src, c.sport) : c.src,
				dst: Object.prototype.hasOwnProperty.call(c, 'dport') ? ep(c.dst, c.dport) : c.dst,
				bytes: c.bytes || 0, packets: c.packets || 0
			});
		});
		rows.sort((a, b) => b.bytes - a.bytes);
		return rows;
	},

	render(rows) {
		const root = td.html(`<div class="td-conn">
			<div class="td-head"><div>
				<h1 class="td-serif">${esc(T('活动连接', 'Active Connections'))}</h1>
				<p class="td-sub" id="ct-sum">&nbsp;</p>
			</div></div>
			<section class="td-card td-tablecard">
				<table class="table">
					<thead><tr>
						<th>${esc(T('网络', 'Network'))}</th>
						<th>${esc(T('协议', 'Protocol'))}</th>
						<th>${esc(T('源地址', 'Source'))}</th>
						<th>${esc(T('目的地址', 'Destination'))}</th>
						<th>${esc(T('传输量', 'Transfer'))}</th>
					</tr></thead>
					<tbody id="ct-body"></tbody>
				</table>
				<p class="td-empty-row" id="ct-empty" hidden>${esc(T('暂无活动连接', 'No active connections'))}</p>
			</section>
		</div>`);

		this.root = root;
		this.paint(rows);
		poll.add(() => this.load().then(rows => this.paint(rows)), 10);
		return root;
	},

	paint(rows) {
		const body = this.root.querySelector('#ct-body');
		const html = rows.map(r => `<tr>
			<td>${esc(r.net)}</td>
			<td>${esc(r.proto)}</td>
			<td>${esc(r.src)}</td>
			<td>${esc(r.dst)}</td>
			<td>${esc(fmtBytes(r.bytes))} / ${esc(r.packets)} ${esc(T('包', 'pkts'))}</td>
		</tr>`).join('');
		if (body._html !== html) body.innerHTML = body._html = html;
		this.root.querySelector('#ct-empty').hidden = rows.length > 0;
		const sum = this.root.querySelector('#ct-sum');
		const v = rows.length
			? T(`共 ${rows.length} 条活动连接。`, `${rows.length} active connection${rows.length == 1 ? '' : 's'}.`)
			: T('暂无活动连接。', 'No active connections.');
		if (sum.textContent !== v) sum.textContent = v;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
