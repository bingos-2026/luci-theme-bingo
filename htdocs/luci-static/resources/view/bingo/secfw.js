'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 安全 → 防火墙（WAP 线 20261223 用户定案：桥模式防火墙）：
 * AP 模式只有 LAN——页面只管理 lan 区入站规则（谁能访问本机/桥内资源）；
 * zone 只读卡只显示 lan；wan/guest 等区域配置仍保留在配置文件但不在页面展示；
 * 新增规则固定 src=lan、无 dest（入站过滤），转发语义规则不在此显示。 */

const T = td.T;

function validIP(v) {
	if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return false;
	return v.split('.').every(o => +o >= 0 && +o <= 255);
}
function validPortRange(v) {
	const m = /^(\d+)-(\d+)$/.exec(v);
	const ok1 = n => Number.isInteger(+n) && +n >= 1 && +n <= 65535;
	if (m) return ok1(m[1]) && ok1(m[2]) && +m[1] <= +m[2];
	return ok1(v);
}
function normProto(v) { return v == 'both' ? 'tcp udp' : v; }

return view.extend({
	load() {
		return L.resolveDefault(uci.load([ 'firewall', 'network' ]), null);
	},

	render() {
		const self = this;
		/* 桥模式：只展示 lan 区（wan/guest 等区段保留在配置但不显示） */
		const zones = uci.sections('firewall', 'zone').filter(z => z.name == 'lan');

		/* ---- 上卡：zone 只读 ---- */
		const zoneCards = zones.map(z => {
			const mk = (t, v) => E('div', { 'class': 'net-f' }, [E('label', {}, [t]), E('span', { 'class': 'td-v6-val' }, [v || '—'])]);
			const nets = Array.isArray(z.network) ? z.network.join(', ') : (z.network || '');
			/* 58r：被管态全站配置锁 */
			td.managedLock();

			return E('div', { 'class': 'sec-zone' }, [
				E('h3', {}, [z.name || '?']),
				mk(T('入站', 'Input'), z.input), mk(T('出站', 'Output'), z.output),
				mk(T('转发', 'Forward'), z.forward), mk(T('接口', 'Networks'), nets)
			]);
		});
		const zoneWrap = E('div', { 'class': 'sec-zones' }, zoneCards);

		/* ---- 中卡：规则表格 ---- */
		const tbody = E('tbody', { id: 'sec-fw-tbody' });
		self._ctx = { drafts: {} };
		const zoneOpts = () => zones.map(z => [ z.name, z.name ]);
		const anyZones = () => zones.map(z => z.name);

		const rules = () => uci.sections('firewall', 'rule')
			.filter(s => (s.src || 'lan') == 'lan' && !s.dest)   /* 桥模式：只管 lan 入站规则（带 dest 的转发规则不展示） */
			.map(s => ({
				sid: s['.name'],
				name: s.name || '',
				proto: (s.proto || 'tcp udp') == 'tcp udp' ? 'both' : (s.proto || 'any'),
				src: s.src || 'lan', dest: '',
				sip: s.src_ip || '', dip: s.dest_ip || '',
				sport: s.src_port || '', dport: s.dest_port || '',
				target: s.target || '', en: s.enabled != '0'
			}));

		const sel = (opts, v) => {
			const s = E('select', { 'class': 'net-i fw-sel' });
			for (const [val, txt] of opts) s.appendChild(E('option', { value: val }, [txt]));
			s.value = v;
			return s;
		};
		const zoneSel = (v, withAny) => {
			const o = [[ '', T('任意', 'Any') ]].concat(anyZones().map(z => [ z, z ]));
			const s = sel(withAny ? o : anyZones().map(z => [ z, z ]), v || (withAny ? '' : 'lan'));
			return s;
		};

		const saveRow = (tr) => {
			const sid = tr.dataset.sid;
			if (!sid) return;
			const g = c => tr.querySelector(c);
			uci.set('firewall', sid, 'name', g('.fw-name').value.trim());
			uci.set('firewall', sid, 'proto', normProto(g('.fw-proto').value));
			uci.set('firewall', sid, 'src', 'lan');          /* 桥模式：入站固定 lan */
			uci.unset('firewall', sid, 'dest');               /* 入站规则无 dest */
			uci.unset('firewall', sid, 'src_port');           /* 入站不过滤源端口 */
			if (g('.fw-sip').value.trim()) uci.set('firewall', sid, 'src_ip', g('.fw-sip').value.trim());
			else uci.unset('firewall', sid, 'src_ip');
			if (g('.fw-dip').value.trim()) uci.set('firewall', sid, 'dest_ip', g('.fw-dip').value.trim());
			else uci.unset('firewall', sid, 'dest_ip');
			if (g('.fw-sport').value.trim()) uci.set('firewall', sid, 'src_port', g('.fw-sport').value.trim());
			else uci.unset('firewall', sid, 'src_port');
			if (g('.fw-dport').value.trim()) uci.set('firewall', sid, 'dest_port', g('.fw-dport').value.trim());
			else uci.unset('firewall', sid, 'dest_port');
			uci.set('firewall', sid, 'target', g('.fw-target').value);
		};
		self._ctx.saveRow = saveRow;

		const checkRow = (tr) => {
			const g = c => tr.querySelector(c);
			const sip = g('.fw-sip').value.trim(), dip = g('.fw-dip').value.trim();
			const dport = g('.fw-dport').value.trim();
			if (sip && !validIP(sip)) return T('来源 IP 不合法', 'Invalid source IP');
			if (dip && !validIP(dip)) return T('目标 IP 不合法', 'Invalid dest IP');
			if (dport && !validPortRange(dport)) return T('目标端口不合法', 'Invalid dest port');
			if ((dport || g('.fw-dip').value.trim()) && g('.fw-proto').value == 'any')
				return T('协议为「全部」时不能指定端口', 'Cannot set ports with proto any');
			return null;
		};

		const FIELDS = [
			[T('名称', 'Name'), 'fw-name', 'text', ''],
			[T('来源区域', 'Src zone'), 'fw-src', 'zone', ''],
			[T('协议', 'Proto'), 'fw-proto', 'proto', ''],
			[T('来源 IP', 'Src IP'), 'fw-sip', 'text', '192.168.1.100'],
			[T('目标 IP', 'Dest IP'), 'fw-dip', 'text', ''],
			[T('目标端口', 'Dest port'), 'fw-dport', 'text', ''],
			[T('动作', 'Action'), 'fw-target', 'target', '']
		];

		const rows = () => {
			tbody.innerHTML = '';
			const list = rules();
			if (!list.length)
				tbody.appendChild(E('tr', {}, [E('td', { colspan: '4', style: 'text-align:center;color:#888;padding:10px' }, [T('暂无规则。', 'No rules.')])]));
			list.forEach(r => {
				const sw = E('button', { 'class': 'btn small pc-sw' + (r.en ? ' on' : '') }, [r.en ? T('启用', 'On') : T('停用', 'Off')]);
				sw.addEventListener('click', () => {
					r.en = !r.en;
					uci.set('firewall', r.sid, 'enabled', r.en ? '1' : '0');
					rows();
				});
				const mkField = (f) => {
					if (f[2] == 'zone') return zoneSel(r.src).cloneNode(true);
					if (f[2] == 'zoneany') return zoneSel(r.dest, true);
					if (f[2] == 'proto') {
						const s = sel([['tcp', 'TCP'], ['udp', 'UDP'], ['both', 'TCP+UDP'], ['any', T('全部', 'Any')]], r.proto);
						return s;
					}
					if (f[2] == 'target')
						return sel([['ACCEPT', T('放行', 'Accept')], ['REJECT', T('拒绝', 'Reject')], ['DROP', T('丢弃', 'Drop')]], r.target);
					return E('input', { 'class': 'net-i ' + f[1], type: 'text', value: r[f[1].replace('fw-', '')] || '', placeholder: f[3] });
				};
				const tr = E('tr', { 'data-sid': r.sid }, [
					E('td', { 'class': 'sec-fw-main' }, [
						E('div', { 'class': 'sec-fw-name' }, [r.name || T('（未命名）', '(unnamed)')]),
						E('div', { 'class': 'sec-fw-sum' }, [
							(r.sip ? r.sip + ' · ' : T('入站', 'Inbound') + ' · ') +
							(r.proto == 'both' ? 'TCP+UDP' : r.proto.toUpperCase()) +
							(r.dport ? ' · :' + r.dport : '') +
							' · ' + r.target
						])
					]),
					E('td', {}, [sw]),
					E('td', {}, (() => {
						const act = [E('button', { 'class': 'btn small adv-del' }, [T('删除', 'Delete')])];
						if (self._ctx.drafts[r.sid]) act.push(E('button', { 'class': 'btn small primary adv-ok' }, [T('完成', 'Done')]));
						else act.unshift(E('button', { 'class': 'btn small adv-edit' }, [T('编辑', 'Edit')]));
						return [E('div', { 'class': 'pc-act' }, act)];
					})())
				]);
				const editBtn = tr.querySelector('.adv-edit');
				if (editBtn) editBtn.addEventListener('click', () => {
					self._ctx.drafts[r.sid] = true;
					rows();
					const tr2 = tbody.querySelector('tr[data-sid="' + r.sid + '"]');
					if (tr2) tr2.scrollIntoView({ block: 'center' });
				});
				tr.querySelector('.adv-del').addEventListener('click', () => {
					ui.showModal(T('删除规则', 'Delete rule'), E('p', {}, [T('确定删除规则「', 'Delete rule "') + (r.name || r.sid) + T('」吗？删除需点「保存并应用」后生效。', '"? Takes effect after Save and apply.')]), {
						[T('删除', 'Delete')]: () => {
							ui.hideModal();
							uci.remove('firewall', r.sid);
							delete self._ctx.drafts[r.sid];
							rows();
						},
						[T('取消', 'Cancel')]: ui.hideModal
					});
				});
				const done = tr.querySelector('.adv-ok');
				if (done) done.addEventListener('click', () => {
					const err = checkRow(tr);
					if (err) { ui.addNotification(null, E('p', {}, [err]), 'error'); return; }
					saveRow(tr);
					delete self._ctx.drafts[r.sid];
					rows();
				});
				/* 草稿态：展开编辑行（字段表单插入 main 单元格）；锁定态折叠为一行摘要 */
				if (self._ctx.drafts[r.sid]) {
					const form = E('div', { 'class': 'sec-fw-form' });
					for (const f of FIELDS) {
						const row = E('div', { 'class': 'net-f' }, [E('label', {}, [f[0]]), mkField(f)]);
						form.appendChild(row);
					}
					tr.children[0].appendChild(form);
				}
				tbody.appendChild(tr);
			});
		};
		rows();

		/* 草稿态的行内实时保存：change 事件委托（draft 行重建后重新挂） */
		tbody.addEventListener('change', ev => {
			const tr = ev.target.closest('tr[data-sid]');
			if (tr && self._ctx.drafts[tr.dataset.sid]) self._ctx.saveRow(tr);
		});

		const head = [T('规则', 'Rule'), T('启用', 'Enabled'), T('操作', 'Actions')];
		const tbl = E('table', { 'class': 'adv-tbl sec-fw-tbl', id: 'sec-fw-tbl' }, [
			E('thead', {}, [E('tr', {}, head.map(h => E('th', {}, [h])))])
		]);
		tbl.appendChild(tbody);

		const addBtn = E('button', { 'class': 'btn adv-add', type: 'button' }, ['＋ ' + T('添加规则', 'Add rule')]);
		addBtn.addEventListener('click', () => {
			let n = 0;
			for (const s of uci.sections('firewall', 'rule'))
				if ((s['.name'] || '').indexOf('bingo_fwrule') === 0)
					n = Math.max(n, +(s['.name'].slice('bingo_fwrule'.length)) + 1);
			const sid = 'bingo_fwrule' + n;
			uci.add('firewall', 'rule', sid);
			uci.set('firewall', sid, 'name', '');
			uci.set('firewall', sid, 'proto', 'tcp udp');
			uci.set('firewall', sid, 'src', 'lan');   /* 桥模式：入站固定 lan，无 dest */
			uci.set('firewall', sid, 'target', 'REJECT');
			uci.set('firewall', sid, 'enabled', '1');
			self._ctx.drafts[sid] = true;
			rows();
			const tr = tbody.querySelector('tr[data-sid="' + sid + '"]');
			if (tr) tr.scrollIntoView({ block: 'center' });
		});

		this.apply = function() {
			if (Object.keys(self._ctx.drafts).length)
				throw T('有未完成的草稿规则，请先点「完成」或删除', 'Finish or delete draft rules first');
			const st = uci.state || {};
			const has = k => st[k] && st[k].firewall && Object.keys(st[k].firewall).length;
			if (!has('creates') && !has('changes') && !has('deletes')) return T('没有需要应用的改动。', 'Nothing to apply.');
			return uci.save()
				.then(() => uci.apply(120, false))
				.then(() => T('防火墙规则已应用，当前规则 ', 'Firewall rules applied, active rules: ') + rules().filter(r => r.en).length + T(' 条。', '.'));
		};

		return td.makePage(this, {
			title: T('防火墙', 'Firewall'),
			desc: T('桥模式防火墙：管理进入本机的入站流量规则（来源 IP/端口/协议/动作）。区域默认策略（lan 入站放行）为安全基线，不在此开放修改。', 'Bridge-mode firewall: manage inbound rules (source IP/port/proto/action). Zone policies are the product baseline and locked here.'),
			body: [
				E('h2', {}, [T('区域状态', 'Zones')]),
				zoneWrap,
				E('h2', {}, [T('入站规则', 'Inbound rules')]),
				tbl, addBtn,
				(() => {
					const np = E('div', { 'class': 'td-hint' });
					td.note(np, [
						T('AP 桥模式下仅 LAN 入站过滤生效；带目标区域的转发规则（如出厂放行规则）不在本页展示，也不受影响。', 'In AP bridge mode only inbound filtering applies; forward rules (e.g. factory accept rules) are neither shown nor affected.')
					]);
					return np;
				})()
				],
			apply: this.apply
		});
	}
});
