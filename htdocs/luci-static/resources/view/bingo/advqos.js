'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require fs';
'require bingo.common as td';

/* 高级 → 设备限速：bingo limit 具名段（ip/down/up/enabled），数据面 bingo-qos.sh（tc HTB）。
 * 表格处理方式对齐家长控制页：行直接挂 uci，增/删/改即时落 uci 并重渲染，
 * 草稿行「完成」固化（校验在此），保存并应用只做 uci.save+apply+重启 runner。 */

const T = td.T;
const callLeases = rpc.declare({
	object: 'luci-rpc', method: 'getDHCPLeases',
	expect: { dhcp_leases: [] }
});
const callFsExec = (path, params) => L.resolveDefault(fs.exec(path, params || []), null);

function validIP(v) {
	if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return false;
	return v.split('.').every(o => +o >= 0 && +o <= 255);
}
const validMbps = (v) => /^\d{1,4}$/.test(v) && +v >= 1 && +v <= 1000;

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load(['bingo']), null),
			L.resolveDefault(callLeases(), [])
		]).then(([, leases]) => ({ leases: leases || [] }));
	},

	render(data) {
		const self = this;
		const tbody = E('tbody', { id: 'adv-qos-tbody' });
		self._ctx = { leases: data.leases, drafts: {} };

		/* uci → 行数据 */
		const rules = () => uci.sections('bingo', 'limit').map(s => ({
			sid: s['.name'],
			ip: s.ip || '', down: s.down || '', up: s.up || '',
			en: s.enabled != '0'
		}));

		const ipField = (id, value) => {
			const wrap = E('div', { 'class': 'adv-ipwrap' });
			const sel = E('select', { 'class': 'net-i' }, [
				E('option', { value: '' }, [T('— 从 DHCP 设备选择 —', '— Pick a DHCP device —')]),
				E('option', { value: '__manual__' }, [T('手动输入 IP', 'Manual IP')])
			]);
			for (const l of self._ctx.leases)
				sel.appendChild(E('option', { value: l.ipaddr }, [(l.hostname || T('未知设备', 'Unknown')) + (l.ipaddr ? ' (' + l.ipaddr + ')' : '')]));
			const inp = E('input', { id: id, 'class': 'net-i adv-ip', type: 'text', value: value || '', placeholder: '192.168.1.100', autocomplete: 'off', style: 'display:none' });
			/* 选中主机后只显示纯 IP；重新展开下拉时恢复「主机名 (IP)」便于辨认 */
			const restoreNames = () => {
				for (const o of sel.options) {
					const ip = o.getAttribute('value');
					if (!ip || ip === '__manual__') continue;
					const l = (self._ctx.leases || []).find(x => x.ipaddr === ip);
					o.textContent = (l ? (l.hostname || T('未知设备', 'Unknown')) : ip) + ' (' + ip + ')';
				}
			};
			sel.addEventListener('mousedown', restoreNames);
			sel.addEventListener('focus', restoreNames);
			sel.addEventListener('change', () => {
				if (sel.value === '__manual__') {
					restoreNames();
					inp.style.display = '';
					inp.focus();
				} else if (sel.value) {
					inp.value = sel.value;
					inp.style.display = 'none';
					sel.options[sel.selectedIndex].textContent = sel.value;  /* 显示纯 IP */
					inp.dispatchEvent(new Event('change', { bubbles: true }));
				}
			});
			if (value) {
				let known = false;
				for (const o of sel.options) if (o.value === value && o.value !== '__manual__' && o.value !== '') known = true;
				if (known) { sel.value = value; inp.style.display = 'none'; sel.options[sel.selectedIndex].textContent = sel.value; }
				else { sel.value = '__manual__'; inp.style.display = ''; }
			}
			wrap.appendChild(sel);
			wrap.appendChild(inp);
			return wrap;
		};

		/* 行内值 → uci（不校验，校验在「完成」时做） */
		const saveRow = (tr) => {
			const sid = tr.dataset.sid;
			if (!sid) return;
			const ins = tr.querySelectorAll('input');
			uci.set('bingo', sid, 'ip', ins[0].value.trim());
			uci.set('bingo', sid, 'down', ins[1].value.trim());
			uci.set('bingo', sid, 'up', ins[2].value.trim());
		};
		self._ctx.saveRow = saveRow;

		/* 草稿行校验（「完成」时） */
		const checkRow = (tr) => {
			const ins = tr.querySelectorAll('input');
			if (!validIP(ins[0].value.trim())) return T('请选择或填写合法的设备 IP', 'Invalid IP');
			if (!validMbps(ins[1].value.trim()) || !validMbps(ins[2].value.trim()))
				return T('限速值请填 1-1000 的整数', '1-1000 Mbps');
			return null;
		};

		const rows = () => {
			tbody.innerHTML = '';
			const list = rules();
			if (!list.length)
				tbody.appendChild(E('tr', {}, [E('td', { colspan: '5', style: 'text-align:center;color:#888;padding:10px' }, [T('暂无限速设备，点击下方按钮添加。', 'No devices yet.')])]));
			list.forEach(r => {
				const sw = E('button', { 'class': 'btn small pc-sw' + (r.en ? ' on' : '') }, [r.en ? T('启用', 'On') : T('停用', 'Off')]);
				sw.addEventListener('click', () => {
					const on = r.en ? 0 : 1;
					r.en = !!on;
					uci.set('bingo', r.sid, 'enabled', String(on));
					rows();
				});
				const tr = E('tr', { 'data-sid': r.sid }, [
					E('td', { 'data-label': T('设备', 'Device') }, [ipField('adv-qos-ip-' + r.sid, r.ip)]),
					E('td', { 'data-label': T('下载上限 (Mbps)', 'Down (Mbps)') }, [E('input', { 'class': 'net-i', type: 'text', value: r.down, placeholder: T('如 50', 'e.g. 50') })]),
					E('td', { 'data-label': T('上传上限 (Mbps)', 'Up (Mbps)') }, [E('input', { 'class': 'net-i', type: 'text', value: r.up, placeholder: T('如 20', 'e.g. 20') })]),
					E('td', { 'data-label': T('启用', 'Enabled') }, [sw]),
					E('td', { 'data-label': T('操作', 'Actions') }, (function () {
						/* 编辑态（草稿）不显示「修改」；锁定态才有 */
						const act = self._ctx.drafts[r.sid]
							? [E('button', { 'class': 'btn small adv-del' }, [T('删除', 'Delete')])]
							: [E('button', { 'class': 'btn small adv-edit' }, [T('修改', 'Edit')]),
							   E('button', { 'class': 'btn small adv-del' }, [T('删除', 'Delete')])];
						if (self._ctx.drafts[r.sid]) act.push(E('button', { 'class': 'btn small primary adv-ok' }, [T('完成', 'Done')]));
						return [E('div', { 'class': 'pc-act' }, act)];
					}).call(self))
				]);
				const editBtn = tr.querySelector('.adv-edit');
				if (editBtn) editBtn.addEventListener('click', () => {
					self._ctx.drafts[r.sid] = true;
					rows();
					const tr2 = tbody.querySelector('tr[data-sid="' + r.sid + '"]');
					if (tr2) tr2.querySelector('input').focus();
				});
				/* E() 会丢弃带连字符的属性键，列名用 setAttribute 补（手机端堆叠卡片显示用） */
				[T('设备', 'Device'), T('下载上限 (Mbps)', 'Down (Mbps)'), T('上传上限 (Mbps)', 'Up (Mbps)'),
				 T('启用', 'Enabled'), T('操作', 'Actions')]
					.forEach((t, i) => { if (tr.children[i]) tr.children[i].setAttribute('data-label', t); });
				tr.querySelector('.adv-del').addEventListener('click', () => {
					uci.remove('bingo', r.sid);
					delete self._ctx.drafts[r.sid];
					rows();
				});
				const done = tr.querySelector('.adv-ok');
				if (done) done.addEventListener('click', () => {
					const err = checkRow(tr);
					if (err) { ui.addNotification(null, E('p', {}, [err]), 'error'); return; }
					saveRow(tr);
					delete self._ctx.drafts[r.sid];
					rows();
				});
				/* 已完成的规则锁定不可修改；点操作列「修改」解锁为草稿态，改完再「完成」 */
				const isDraft = !!self._ctx.drafts[r.sid];
				tr.querySelectorAll('input, select').forEach(el => el.disabled = !isDraft);
				if (isDraft) tr.addEventListener('change', () => saveRow(tr));
				tbody.appendChild(tr);
			});
		};
		rows();

		const head = [T('设备', 'Device'), T('下载上限 (Mbps)', 'Down (Mbps)'), T('上传上限 (Mbps)', 'Up (Mbps)'), T('启用', 'Enabled'), T('操作', 'Actions')];
		const tbl = E('table', { 'class': 'adv-tbl', id: 'adv-qos-tbl' }, [
			E('thead', {}, [E('tr', {}, head.map(h => E('th', {}, [h])))])
		]);
		tbl.appendChild(tbody);

		/* 添加：立即建 uci 草稿段（默认启用），改完点「完成」固化 */
		const addBtn = E('button', { 'class': 'btn adv-add', type: 'button' }, ['＋ ' + T('添加设备', 'Add device')]);
		addBtn.addEventListener('click', () => {
			let n = 0;
			for (const s of uci.sections('bingo', 'limit'))
				n = Math.max(n, +(s['.name'].replace('q', '')) + 1);
			const sid = 'q' + n;
			uci.add('bingo', 'limit', sid);
			uci.set('bingo', sid, 'enabled', '1');
			self._ctx.drafts[sid] = true;
			rows();
			const tr = tbody.querySelector('tr[data-sid="' + sid + '"]');
			if (tr) tr.querySelector('input').focus();
		});

		this.apply = function() {
			if (Object.keys(self._ctx.drafts).length)
				throw T('有未完成的草稿规则，请先点「完成」或删除', 'Finish or delete draft rules first');
			const st = uci.state || {};
				const has = k => st[k] && st[k].bingo && Object.keys(st[k].bingo).length;
				if (!has('creates') && !has('changes') && !has('deletes')) return T('没有需要应用的改动。', 'Nothing to apply.');
				return uci.save()
					.then(() => uci.apply(120, false))
					.then(() => callFsExec('/etc/init.d/bingo-qos', ['restart']))
					.then(() => T('应用完成，正在限速设备 ', 'Applied, shaped devices: ') + rules().filter(r => r.en).length + T(' 台。', '.'));
		};

		return td.makePage(this, {
			title: T('设备限速', 'Device speed limits'),
			desc: T('按设备限制上下行带宽，防止单台设备占满宽带影响他人。未列出的设备不限速。', 'Cap bandwidth per device; unlisted devices are unlimited.'),
			body: [tbl, addBtn],
			apply: this.apply
		});
	}
});
