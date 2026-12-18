'use strict';
'require view';
'require fs';
'require poll';
'require bingo.common as td';

/* ARP 表：内核 ARP 缓存（IP / MAC / 网口），数据面 /usr/libexec/bingo-devices.sh arp。
 * 20261218 用户定案：全站表格统一分页（每页默认 10，可选 10/50/100/全部，分页条右下角）。 */

const T = td.T, esc = td.esc;

return view.extend({
	load() {
		return L.resolveDefault(fs.exec('/usr/libexec/bingo-devices.sh', [ 'arp' ]), { stdout: '' }).then(r => this.parse(r.stdout || ''));
	},

	parse(out) {
		const rows = [];
		(out || '').split('\n').forEach(line => {
			const f = line.trim().split(/\s+/);
			if (f.length == 3 && /^[0-9.]+$/.test(f[0])) rows.push({ ip: f[0], mac: f[1], dev: f[2] });
		});
		return rows;
	},

	render(rows) {
		const root = td.html(`<div>
			<h1 class="td-serif">${esc(T('ARP 表', 'ARP table'))}</h1>
			<p class="td-sub">${esc(T('设备已知 IP 与网卡的对应关系（内核 ARP 缓存）。', 'Known IP-to-MAC mappings (kernel ARP cache).'))}</p>
			<div class="td-card" style="padding:16px 20px">
				<table class="table">
					<thead><tr><th>IP</th><th>MAC</th><th>${esc(T('网口', 'Device'))}</th></tr></thead>
					<tbody id="arp-body"></tbody>
				</table>
				<p class="td-empty-row" id="arp-empty" hidden>${esc(T('ARP 表为空', 'ARP table is empty'))}</p>
				<div class="td-pager" id="arp-pager"></div>
			</div>
		</div>`);

		/* 分页：轮询刷新保持页码（超界回落由控件处理） */
		this.pager = td.makePager({ onChange: () => this.paint(this.last) });
		this.pager.bindPager(root.querySelector('#arp-pager'));

		this.root = root;
		this.paint(rows);
		poll.add(() => this.load().then(rows => this.paint(rows)), 10);
		return root;
	},

	paint(rows) {
		this.last = rows;
		const r = this.pager.slice(rows);
		const body = this.root.querySelector('#arp-body');
		const html = r.view.map(row => `<tr><td>${esc(row.ip)}</td><td>${esc(row.mac)}</td><td>${esc(row.dev)}</td></tr>`).join('');
		if (body._html !== html) body.innerHTML = body._html = html;
		this.root.querySelector('#arp-empty').hidden = r.total > 0;
		this.pager.render(this.root.querySelector('#arp-pager'), r);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
