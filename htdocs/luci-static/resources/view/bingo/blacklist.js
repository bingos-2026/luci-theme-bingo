'use strict';
/*
 * 黑名单页：名单内设备禁止上网（lan→wan REJECT，LAN 内互访不受影响）
 * 数据面：/usr/libexec/bingo-devices.sh blacklist|addblack <MAC>|delblack <MAC>
 */
'require view';
'require poll';
'require dom';
'require ui';
'require fs';
'require rpc';
'require bingo.common as td';

const T = td.T, esc = td.esc;
/* 58q10：黑白名单属模板 profile（firewall.bingo_blacklist 段）——增删后即时同步到所有 AP */
const callSync = rpc.declare({ object: 'wacd', method: 'sync', params: ['force'], expect: { '': {} } });

return view.extend({
	root: null,
	rows: [],

	load() {
		return this.callBl([ 'blacklist' ]);
	},

	callBl(args) {
		return L.resolveDefault(fs.exec('/usr/libexec/bingo-devices.sh', args), { stdout: '' }).then(r => r.stdout || '');
	},

	parseRows(out) {
		const list = [];
		String(out || '').trim().split(/\s+/).forEach(m => {
			if (/^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$/.test(m)) list.push(m.toUpperCase());
		});
		return list;
	},

	render() {
		const root = E('div', { 'class': 'cbi-map' });
		this.root = root;
		root.innerHTML = `
			<h3 class="td-sect-t">${esc(T('黑名单', 'Blacklist'))}</h3>
			<section class="td-card td-tablecard">
				<table class="table" id="bl-table">
					<thead><tr>
						<th>${esc(T('MAC地址', 'MAC'))}</th><th>${esc(T('操作', 'Actions'))}</th>
					</tr></thead>
					<tbody id="bl-body"></tbody>
				</table>
				<p class="td-empty-row" id="bl-empty" hidden>${esc(T('黑名单为空', 'Blacklist is empty'))}</p>
				<div class="td-pager" id="bl-pager"></div>
			</section>
			<section class="td-card">
				<h3 class="td-sect-t">${esc(T('添加', 'Add'))}</h3>
				<div class="si-add">
					<input id="bl-mac" type="text" placeholder="MAC  00:11:22:33:44:55">
					<button type="button" class="btn cbi-button-add" id="bl-addbtn">${esc(T('添加', 'Add'))}</button>
				</div>
				<p class="td-hint">${esc(T('注：黑名单——名单内的设备将被禁止上网（不影响局域网内互访）。也可在「在线用户」页对设备一键加入。', 'Note: Blocklist — devices on the list are blocked from internet access (LAN access is not affected). You can also block devices from the Online Users page.'))}</p>
			</section>`;
		/* 分页（20261218 用户定案：每页默认 10，可选 10/50/100/全部，分页条右下角） */
		this.pager = td.makePager({ onChange: () => this.paint(this.rows) });
		this.pager.bindPager(root.querySelector('#bl-pager'));
		root.querySelector('#bl-addbtn').addEventListener('click', ev => this.add(ev.currentTarget));
		root.addEventListener('click', ev => {
			const d = ev.target.closest('[data-del]');
			if (d) {
				if (confirm(T('从黑名单移除该设备？', 'Remove this device from blacklist?'))) {
					d.disabled = true;
					this.callBl([ 'delblack', d.dataset.del ]).then(() => {
						this.refresh();
						/* 58q10：名单变化即时同步（等脚本 uci 落盘后） */
						window.setTimeout(() => L.resolveDefault(callSync('1'), null), 3000);
					});
				}
			}
		});
		this.paint(this.rows);
		poll.add(() => this.callBl([ 'blacklist' ]).then(out => {
			this.paint(this.parseRows(out));
		}), 10);
		return root;
	},

	paint(list) {
		this.rows = list;
		const $ = id => this.root.querySelector('#' + id);
		if (!$('bl-body')) return;
		const r = this.pager.slice(list);
		const html = r.view.map(m => `<tr>
			<td>${esc(m)}</td>
			<td><button type="button" class="btn small" data-del="${esc(m)}">${esc(T('移除', 'Remove'))}</button></td>
		</tr>`).join('');
		const body = $('bl-body');
		if (body._html !== html) body.innerHTML = body._html = html;
		$('bl-empty').hidden = r.total > 0;
		this.pager.render($('bl-pager'), r);
	},

	refresh() {
		return this.callBl([ 'blacklist' ]).then(out => this.paint(this.parseRows(out)));
	},

	add(btn) {
		const inp = this.root.querySelector('#bl-mac');
		const mac = inp.value.trim().toUpperCase();
		if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) {
			ui.addNotification(null, E('p', {}, T('MAC 地址格式不正确', 'Invalid MAC address')), 'error');
			return;
		}
		if (this.rows.indexOf(mac) >= 0) {
			ui.addNotification(null, E('p', {}, T('该设备已在黑名单中', 'Already in blacklist')), 'error');
			return;
		}
		btn.disabled = true;
		this.callBl([ 'addblack', mac ]).then(out => {
			btn.disabled = false;
			ui.addNotification(null, E('p', {}, out.indexOf('ok') == 0
				? T('已加入黑名单，该设备无法上网', 'Added to blacklist')
				: T('添加失败：', 'Failed: ') + esc(out)), out.indexOf('ok') == 0 ? 'info' : 'error');
			if (out.indexOf('ok') == 0) inp.value = '';
			this.refresh();
			/* 58q10：名单变化即时同步（等脚本 uci 落盘后） */
			if (out.indexOf('ok') == 0) window.setTimeout(() => L.resolveDefault(callSync('1'), null), 3000);
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
