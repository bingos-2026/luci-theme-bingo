'use strict';
'require view';
'require poll';
'require rpc';
'require fs';
'require bingo.common as td';

/* 活动连接：当前设备 conntrack 跟踪表（网络 / 协议 / 源 / 目的 / 传输量）。
 * 数据源 luci.getConntrackList（与原生「实时信息→连接」同款 rpc，luci 对象方法，无需额外 ACL）。
 * 20261218 用户定案：
 *  ① 显示设备支持的最大连接数（内核 nf_conntrack_max，ACL 白名单放行只读）；
 *  ② 支持按网络 / 协议 / 关键字筛选；
 *  ③ 每页条数 10/50/100/全部，默认 10，分页浏览。 */

const T = td.T, esc = td.esc;

const callConntrack = rpc.declare({ object: 'luci', method: 'getConntrackList', expect: { result: [] } });

/* 设备 conntrack 上限：读内核 sysctl（fs.read 走 rpcd file.read，ACL read.file 白名单） */
const callCtMax = () => L.resolveDefault(fs.read('/proc/sys/net/netfilter/nf_conntrack_max'), null);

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

/* 归入「其他」协议的判定（筛选下拉里的第四项） */
const isOtherProto = p => p != 'TCP' && p != 'UDP' && p != 'ICMP';

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(callConntrack(), []),
			callCtMax()
		]).then(([list, maxResp]) => {
			/* fs.read 成功返回 { data: '16384\n' }；兼容失败/旧端形态 */
			const raw = (maxResp && typeof maxResp === 'object' && 'data' in maxResp) ? maxResp.data : maxResp;
			const mx = parseInt((raw || '').trim(), 10);
			this.max = (mx > 0) ? mx : null;
			return this.parse(list || []);
		});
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
				<div class="ct-tools">
					<label>${esc(T('网络', 'Network'))}
						<select id="ct-f-net">
							<option value="all">${esc(T('全部', 'All'))}</option>
							<option value="IPv4">IPv4</option>
							<option value="IPv6">IPv6</option>
						</select>
					</label>
					<label>${esc(T('协议', 'Protocol'))}
						<select id="ct-f-proto">
							<option value="all">${esc(T('全部', 'All'))}</option>
							<option value="TCP">TCP</option>
							<option value="UDP">UDP</option>
							<option value="ICMP">ICMP</option>
							<option value="other">${esc(T('其他', 'Other'))}</option>
						</select>
					</label>
					<label>${esc(T('搜索', 'Search'))}
						<input id="ct-q" type="text" placeholder="${esc(T('地址 / 端口…', 'address / port…'))}">
					</label>
					<label>${esc(T('每页', 'Per page'))}
						<select id="ct-per">
							<option value="10" selected>10</option>
							<option value="50">50</option>
							<option value="100">100</option>
							<option value="0">${esc(T('全部', 'All'))}</option>
						</select>
					</label>
				</div>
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
				<p class="td-empty-row" id="ct-empty" hidden>${esc(T('暂无符合条件的连接', 'No matching connections'))}</p>
				<div class="ct-pager" id="ct-pager"></div>
			</section>
		</div>`);

		/* 筛选/分页状态（轮询刷新不影响用户所选） */
		this.fNet = 'all';
		this.fProto = 'all';
		this.q = '';
		this.per = 10;
		this.page = 1;

		const rebind = (sel, fn, ev) => root.querySelector(sel).addEventListener(ev || 'change', fn);
		rebind('#ct-f-net', e => { this.fNet = e.target.value; this.page = 1; this.paint(this.last); });
		rebind('#ct-f-proto', e => { this.fProto = e.target.value; this.page = 1; this.paint(this.last); });
		rebind('#ct-q', e => { this.q = e.target.value.trim().toLowerCase(); this.page = 1; this.paint(this.last); }, 'input');
		rebind('#ct-per', e => { this.per = +e.target.value; this.page = 1; this.paint(this.last); });
		/* 分页按钮（事件委托，pager 内容每次重画） */
		root.querySelector('#ct-pager').addEventListener('click', e => {
			const b = e.target.closest('button[data-p]');
			if (b && !b.disabled) { this.page = +b.dataset.p; this.paint(this.last); }
		});

		this.root = root;
		this.paint(rows);
		poll.add(() => this.load().then(r => this.paint(r)), 10);
		return root;
	},

	paint(rows) {
		this.last = rows;
		const root = this.root;
		const body = root.querySelector('#ct-body');
		const fNet = this.fNet, fProto = this.fProto, q = this.q || '';

		/* 筛选：网络 + 协议 + 关键字（源/目的，含端口） */
		const list = rows.filter(r =>
			(fNet == 'all' || r.net == fNet) &&
			(fProto == 'all' || (fProto == 'other' ? isOtherProto(r.proto) : r.proto == fProto)) &&
			(!q || r.src.toLowerCase().includes(q) || r.dst.toLowerCase().includes(q))
		);

		const total = list.length;
		const per = this.per || 0;
		const pages = per > 0 ? Math.max(1, Math.ceil(total / per)) : 1;
		if (this.page > pages) this.page = pages;
		if (this.page < 1) this.page = 1;
		const start = per > 0 ? (this.page - 1) * per : 0;
		const view = per > 0 ? list.slice(start, start + per) : list;

		const html = view.map(r => `<tr>
			<td>${esc(r.net)}</td>
			<td>${esc(r.proto)}</td>
			<td>${esc(r.src)}</td>
			<td>${esc(r.dst)}</td>
			<td>${esc(fmtBytes(r.bytes))} / ${esc(r.packets)} ${esc(T('包', 'pkts'))}</td>
		</tr>`).join('');
		if (body._html !== html) body.innerHTML = body._html = html;
		root.querySelector('#ct-empty').hidden = total > 0;

		/* 副标题：全量条数 + 设备上限（nf_conntrack_max）与使用率 */
		const sum = root.querySelector('#ct-sum');
		const v = this.max
			? T(`共 ${rows.length} 条活动连接 · 设备上限 ${this.max}（使用率 ${(rows.length / this.max * 100).toFixed(1)}%）`,
				`${rows.length} active connection${rows.length == 1 ? '' : 's'} · max ${this.max} (${(rows.length / this.max * 100).toFixed(1)}%)`)
			: (rows.length
				? T(`共 ${rows.length} 条活动连接。`, `${rows.length} active connection${rows.length == 1 ? '' : 's'}.`)
				: T('暂无活动连接。', 'No active connections.'));
		if (sum.textContent !== v) sum.textContent = v;

		/* 分页条：显示区间 + 上一页/下一页（每页「全部」时只显示总数） */
		const pg = root.querySelector('#ct-pager');
		let pHtml = '';
		if (total > 0 && per > 0) {
			const end = Math.min(start + per, total);
			pHtml = `<span>${esc(T(`第 ${total ? start + 1 : 0}–${end} 条，共 ${total} 条`,
				`${total ? start + 1 : 0}–${end} of ${total}`))}</span>`
				+ `<button data-p="${this.page - 1}"${this.page <= 1 ? ' disabled' : ''}>${esc(T('上一页', 'Prev'))}</button>`
				+ `<span>${this.page} / ${pages}</span>`
				+ `<button data-p="${this.page + 1}"${this.page >= pages ? ' disabled' : ''}>${esc(T('下一页', 'Next'))}</button>`
				+ `<span>${esc(T(`每页 ${per}`, `${per} / page`))}</span>`;
		}
		if (pg._html !== pHtml) pg.innerHTML = pg._html = pHtml;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
