'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 高级 → 端口转发：firewall redirect 具名段 bingo_pf*（src=wan, target=DNAT）。
 * 表格处理方式对齐家长控制页：行直接挂 uci，增/删/改即时落 uci 并重渲染，
 * 草稿行「完成」固化（校验在此），保存并应用只做 uci.save+apply。
 * 外部端口字段必须用 src_dport（fw4 语义），内部端口 dest_port。 */

const T = td.T;
const callLeases = rpc.declare({
	object: 'luci-rpc', method: 'getDHCPLeases',
	expect: { dhcp_leases: [] }
});

function validIP(v) {
	if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return false;
	return v.split('.').every(o => +o >= 0 && +o <= 255);
}
function validPort(v) {
	const n = Number(v);
	return Number.isInteger(n) && n >= 1 && n <= 65535;
}
function validPortRange(v) {
	const m = /^(\d+)-(\d+)$/.exec(v);
	if (m) return validPort(m[1]) && validPort(m[2]) && +m[1] <= +m[2];
	return validPort(v);
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load(['firewall']), null),
			L.resolveDefault(callLeases(), [])
		]).then(([, leases]) => ({ leases: leases || [] }));
	},

	render(data) {
		const self = this;
		const tbody = E('tbody', { id: 'adv-pf-tbody' });
		self._ctx = { leases: data.leases, drafts: {} };

		/* uci → 行数据 */
		const rules = () => uci.sections('firewall', 'redirect')
			.filter(s => (s['.name'] || '').indexOf('bingo_pf') === 0)
			.map(s => ({
				sid: s['.name'],
				name: s.name || '', ext: s.src_dport || '', ip: s.dest_ip || '',
				int: s.dest_port || '',
				proto: (s.proto || 'tcp udp') == 'tcp udp' ? 'both' : (s.proto || 'tcp'),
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

		/* 行内值 → uci（不校验，校验在「完成」时做，与家长控制页一致） */
		const saveRow = (tr) => {
			const sid = tr.dataset.sid;
			if (!sid) return;
			const ins = tr.querySelectorAll('input');
			const proto = tr.querySelector('select').value;
			uci.set('firewall', sid, 'name', ins[0].value.trim());
			uci.set('firewall', sid, 'src_dport', ins[1].value.trim());
			uci.set('firewall', sid, 'dest_ip', ins[2].value.trim());
			uci.set('firewall', sid, 'dest_port', ins[3].value.trim());
			uci.set('firewall', sid, 'proto', proto == 'both' ? 'tcp udp' : proto);
		};
		self._ctx.saveRow = saveRow;

		/* 草稿行校验（「完成」时） */
		const checkRow = (tr) => {
			const ins = tr.querySelectorAll('input');
			const ext = ins[1].value.trim(), ip = ins[2].value.trim(), int = ins[3].value.trim();
			if (!ext) return T('请填写外部端口', 'External port required');
			if (!validPortRange(ext)) return T('外部端口格式不合法（1-65535 或 N-M）', 'Invalid external port');
			if (!validIP(ip)) return T('请选择或填写合法的内网主机 IP', 'Invalid host IP');
			if (int && !validPort(int)) return T('内部端口不合法', 'Invalid internal port');
			return null;
		};

		const rows = () => {
			tbody.innerHTML = '';
			const list = rules();
			if (!list.length)
				tbody.appendChild(E('tr', {}, [E('td', { colspan: '7', style: 'text-align:center;color:#888;padding:10px' }, [T('暂无规则，点击下方按钮添加。', 'No rules yet.')])]));
			list.forEach(r => {
				const sw = E('button', { 'class': 'btn small pc-sw' + (r.en ? ' on' : '') }, [r.en ? T('启用', 'On') : T('停用', 'Off')]);
				sw.addEventListener('click', () => {
					const on = r.en ? 0 : 1;
					r.en = !!on;
					uci.set('firewall', r.sid, 'enabled', String(on));
					rows();
				});
				const tr = E('tr', { 'data-sid': r.sid }, [
					E('td', { 'data-label': T('名称', 'Name') }, [E('input', { 'class': 'net-i', value: r.name, placeholder: T('名称', 'Name') })]),
					E('td', { 'data-label': T('外部端口', 'External port') }, [E('input', { 'class': 'net-i', value: r.ext, placeholder: T('8080 或 5000-6000', '8080 or 5000-6000') })]),
					E('td', { 'data-label': T('内网主机', 'Host') }, [ipField('adv-pf-ip-' + r.sid, r.ip)]),
					E('td', { 'data-label': T('内部端口', 'Internal port') }, [E('input', { 'class': 'net-i', value: r.int, placeholder: T('同外部端口可留空', 'Optional') })]),
					E('td', { 'data-label': T('协议', 'Protocol') }, [
						(() => {
							const s = E('select', { 'class': 'net-i' });
							[['tcp', 'TCP'], ['udp', 'UDP'], ['both', 'TCP+UDP']].forEach(([v, t]) => s.appendChild(E('option', { value: v }, [t])));
							return s;
						})()
					]),
					E('td', { 'data-label': T('启用', 'Enabled') }, [sw]),
					E('td', { 'data-label': T('操作', 'Actions') }, (function () {
						/* 操作列：删除常驻；草稿行追加「完成」。null 不能进 E() 子数组 */
						/* 编辑态（草稿）不显示「修改」；锁定态才有 */
						const act = self._ctx.drafts[r.sid]
							? [E('button', { 'class': 'btn small adv-del' }, [T('删除', 'Delete')])]
							: [E('button', { 'class': 'btn small adv-edit' }, [T('修改', 'Edit')]),
							   E('button', { 'class': 'btn small adv-del' }, [T('删除', 'Delete')])];
						if (self._ctx.drafts[r.sid]) act.push(E('button', { 'class': 'btn small primary adv-ok' }, [T('完成', 'Done')]));
						return [E('div', { 'class': 'pc-act' }, act)];
					}).call(self))
				]);
				/* E() 会丢弃带连字符的属性键，列名用 setAttribute 补（手机端堆叠卡片显示用） */
				[T('名称', 'Name'), T('外部端口', 'External port'), T('内网主机', 'Host'), T('内部端口', 'Internal port'),
				 T('协议', 'Protocol'), T('启用', 'Enabled'), T('操作', 'Actions')]
					.forEach((t, i) => { if (tr.children[i]) tr.children[i].setAttribute('data-label', t); });
				tr.querySelector('select').value = r.proto;
				const editBtn = tr.querySelector('.adv-edit');
				if (editBtn) editBtn.addEventListener('click', () => {
					self._ctx.drafts[r.sid] = true;
					rows();
					const tr2 = tbody.querySelector('tr[data-sid="' + r.sid + '"]');
					if (tr2) tr2.querySelector('input').focus();
				});
				tr.querySelector('.adv-del').addEventListener('click', () => {
					uci.remove('firewall', r.sid);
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

		const head = [T('名称', 'Name'), T('外部端口', 'External port'), T('内网主机', 'Host'), T('内部端口', 'Internal port'), T('协议', 'Protocol'), T('启用', 'Enabled'), T('操作', 'Actions')];
		const tbl = E('table', { 'class': 'adv-tbl', id: 'adv-pf-tbl' }, [
			E('thead', {}, [E('tr', {}, head.map(h => E('th', {}, [h])))])
		]);
		tbl.appendChild(tbody);

		/* 添加：立即建 uci 草稿段（默认启用），改完点「完成」固化 */
		const addBtn = E('button', { 'class': 'btn adv-add', type: 'button' }, ['＋ ' + T('添加规则', 'Add rule')]);
		addBtn.addEventListener('click', () => {
			let n = 0;
			for (const s of uci.sections('firewall', 'redirect'))
				if ((s['.name'] || '').indexOf('bingo_pf') === 0)
					n = Math.max(n, +(s['.name'].slice('bingo_pf'.length)) + 1);
			const sid = 'bingo_pf' + n;
			uci.add('firewall', 'redirect', sid);
			uci.set('firewall', sid, 'name', '');
			uci.set('firewall', sid, 'src', 'wan');
			uci.set('firewall', sid, 'target', 'DNAT');
			uci.set('firewall', sid, 'proto', 'tcp udp');
			uci.set('firewall', sid, 'enabled', '1');
			self._ctx.drafts[sid] = true;
			rows();
			const tr = tbody.querySelector('tr[data-sid="' + sid + '"]');
			if (tr) tr.querySelector('input').focus();
		});

		this.apply = function() {
			if (Object.keys(self._ctx.drafts).length)
				throw T('有未完成的草稿规则，请先点「完成」或删除', 'Finish or delete draft rules first');
			const st = uci.state || {};
				const has = k => st[k] && st[k].firewall && Object.keys(st[k].firewall).length;
				if (!has('creates') && !has('changes') && !has('deletes')) return T('没有需要应用的改动。', 'Nothing to apply.');
				return uci.save()
					.then(() => uci.apply(120, false))
					.then(() => T('应用完成，已生效规则 ', 'Applied, active rules: ') + rules().filter(r => r.en).length + T(' 条。', '.'));
		};

		return td.makePage(this, {
			title: T('端口转发', 'Port forwarding'),
			desc: T('将公网指定端口转发到内网设备，用于 NAS 远程访问、摄像头查看等。仅填写需要开放的端口，避免整台设备暴露。', 'Forward WAN ports to LAN hosts.'),
			body: [tbl, addBtn,
				(() => {
					const np = E('div', { 'class': 'td-hint' });
					td.note(np, [
						T('端口填写规则-单端口与端口段：单个端口 1–65535，如 8080。', 'Port rules - single & range: a single port is 1-65535, e.g. 8080.'),
						T('端口段用「-」连接，如 5000-6000；外部与内部端口均支持。', 'A range joins two ports with "-", e.g. 5000-6000. Both external and internal ports support this.'),
						T('内部端口留空表示与外部端口相同。', 'Leave the internal port empty to use the same as the external port.')
					]);
					return np;
				})()
				],
			apply: this.apply
		});
	}
});
