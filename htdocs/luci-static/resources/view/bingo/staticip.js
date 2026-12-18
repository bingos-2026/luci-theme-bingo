'use strict';
'require view';
'require fs';
'require poll';
'require bingo.common as td';

/* 静态 IP：卡片网格。第一张为「添加」卡片，其余为已绑定条目卡片。
   数据面 /usr/libexec/bingo-devices.sh：static / addstatic / delstatic */

const T = td.T, esc = td.esc;

return view.extend({
	load() {
		return L.resolveDefault(fs.exec('/usr/libexec/bingo-devices.sh', [ 'static' ]), { stdout: '' }).then(r => this.parse(r.stdout || ''));
	},

	parse(out) {
		const rows = [];
		(out || '').split('\n').forEach(line => {
			if (!/mac=/.test(line)) return;
			rows.push({
				idx: (line.match(/idx=(\d+)/) || [])[1],
				mac: (line.match(/mac=([0-9A-Fa-f:]+)/) || [])[1] || '',
				ip: (line.match(/ip=([0-9.]+)/) || [])[1] || '',
				name: (line.match(/name=(.*)/) || [])[1] || ''
			});
		});
		return rows;
	},

	call(args) {
		return L.resolveDefault(fs.exec('/usr/libexec/bingo-devices.sh', args), { stdout: '' }).then(r => r.stdout || '');
	},

	render(rows) {
		const root = td.html(`<div>
			<h1 class="td-serif">${esc(T('静态 IP', 'Static IP'))}</h1>
			<p class="td-sub">${esc(T('给设备固定 IP 地址，重连后不变。', 'Reserve an IP per device so it never changes.'))}</p>
			<section class="td-card td-tablecard">
				<h3 class="td-sect-t">${esc(T('静态 IP', 'Static IP'))}</h3>
				<table class="table">
					<thead><tr>
						<th>${esc(T('主机名', 'Hostname'))}</th><th>${esc(T('IP地址', 'IP'))}</th><th>${esc(T('MAC地址', 'MAC'))}</th><th>${esc(T('操作', 'Actions'))}</th>
					</tr></thead>
					<tbody id="si-body"></tbody>
				</table>
				<p class="td-empty-row" id="si-empty" hidden>${esc(T('暂无静态 IP 条目', 'No static entries yet'))}</p>
				<div class="td-pager" id="si-pager"></div>
			</section>
			<section class="td-card td-tablecard">
				<h3 class="td-sect-t" id="si-cardtitle">${esc(T('添加', 'Add'))}</h3>
				<div class="si-add">
					<input id="si-name" type="text" placeholder="${esc(T('主机名(选填)', 'Hostname (opt)'))}">
					<input id="si-mac" type="text" placeholder="MAC  00:11:22:33:44:55">
					<input id="si-ip" type="text" placeholder="IP  192.168.1.100">
					<button type="button" class="btn cbi-button-add" id="si-addbtn">${esc(T('添加', 'Add'))}</button>
					<button type="button" class="btn" id="si-cancelbtn" hidden>${esc(T('取消', 'Cancel'))}</button>
					<button type="button" class="btn cbi-button-add" id="si-donebtn" hidden>${esc(T('完成', 'Done'))}</button>
				</div>
			</section>
		</div>`);

		this.root = root;
		/* 分页（20261218 用户定案：每页默认 10，可选 10/50/100/全部，分页条右下角） */
		this.pager = td.makePager({ onChange: () => this.paint(this._rows || []) });
		this.pager.bindPager(root.querySelector('#si-pager'));
		this.paint(rows);
		root.addEventListener('click', ev => {
			if (ev.target.closest('#si-addbtn') || ev.target.closest('#si-donebtn')) this.add();
			if (ev.target.closest('#si-cancelbtn')) this.cancelEdit();
			const d = ev.target.closest('[data-del]');
			if (d) this.del(d.dataset.del);
			const e = ev.target.closest('[data-edit]');
			if (e) this.edit(e);
		});
		poll.add(() => this.load().then(rows => this.paint(rows)), 10);
		return root;
	},

	paint(rows) {
		this._rows = rows;
		const body = this.root.querySelector('#si-body');
		const r = this.pager.slice(rows);
		const html = r.view.map(row => {
			const editing = this.editIdx && this.editIdx == row.idx;
			const ops = editing
				? `<span style="opacity:.45">${esc(T('修改中…', 'Editing…'))}</span>`
				: `<button type="button" class="btn" data-edit="${row.idx}" data-name="${esc(row.name || '')}" data-mac="${esc(row.mac)}" data-ip="${esc(row.ip)}">${esc(T('修改', 'Edit'))}</button>
					<button type="button" class="btn cbi-button-remove" data-del="${row.idx}">${esc(T('删除', 'Delete'))}</button>`;
			return `<tr${editing ? ' style="opacity:.45;pointer-events:none"' : ''}>
				<td><b>${esc(row.name || T('未命名', 'Unnamed'))}</b></td>
				<td>${esc(row.ip)}</td>
				<td>${esc(row.mac)}</td>
				<td>${ops}</td>
			</tr>`;
		}).join('');
		if (body._html !== html) body.innerHTML = body._html = html;
		this.root.querySelector('#si-empty').hidden = r.total > 0;
		this.pager.render(this.root.querySelector('#si-pager'), r);
		const ab = this.root.querySelector('#si-addbtn');
		if (ab) ab.disabled = false;   /* 添加/更新成功后恢复按钮 */
	},

	edit(btn) {
		/* 回填到卡片并进入修改模式：标题「修改」，按钮变「取消/完成」，该条目置灰不可操作 */
		const $ = id => this.root.querySelector('#' + id);
		$('si-name').value = btn.dataset.name;
		$('si-mac').value = btn.dataset.mac;
		$('si-ip').value = btn.dataset.ip;
		$('si-name').focus();
		this.editIdx = btn.dataset.edit;
		this.paint(this._rows || []);
		this.setMode(true);
		td.toast(T('已回填，改好后点「完成」保存（按 MAC 更新）', 'Loaded; click Done to update (keyed by MAC)'));
	},

	/* 编辑模式切换：true=修改（取消/完成），false=添加 */
	setMode(editing) {
		const $ = id => this.root.querySelector('#' + id);
		$('si-cardtitle').textContent = T(editing ? '修改' : '添加', editing ? 'Edit' : 'Add');
		$('si-addbtn').hidden = !!editing;
		$('si-cancelbtn').hidden = !editing;
		$('si-donebtn').hidden = !editing;
	},

	cancelEdit() {
		const $ = id => this.root.querySelector('#' + id);
		$('si-name').value = '';
		$('si-mac').value = '';
		$('si-ip').value = '';
		this.editIdx = null;
		this.paint(this._rows || []);
		this.setMode(false);
	},

	add() {
		const $ = id => this.root.querySelector('#' + id);
		const name = $('si-name').value.trim(), mac = $('si-mac').value.trim(), ip = $('si-ip').value.trim();
		if (!mac || !ip) { td.toast(T('MAC 和 IP 都要填', 'MAC and IP are required')); return; }
		$('si-addbtn').disabled = true;
		$('si-donebtn').disabled = true;
		this.call([ 'addstatic', mac, ip, name ]).then(out => {
			if (out.indexOf('ok') == 0) {
				td.toast(out.indexOf('updated') >= 0 ? T('该设备已有绑定，IP 已更新', 'Existing entry updated') : T('已添加', 'Added'));
				this.cancelEdit();
				this.load().then(rows => this.paint(rows));
			} else { td.toast(T('添加失败：', 'Failed: ') + out); $('si-addbtn').disabled = false; }
		}).finally(() => { $('si-donebtn').disabled = false; });
	},

	del(idx) {
		this.call([ 'delstatic', idx ]).then(out => {
			if (out.indexOf('ok') == 0) { td.toast(T('已删除', 'Deleted')); this.load().then(rows => this.paint(rows)); }
			else td.toast(T('删除失败：', 'Failed: ') + out);
		});
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
