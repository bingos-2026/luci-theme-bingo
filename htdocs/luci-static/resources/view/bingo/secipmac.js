'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 安全 → IP/MAC 过滤：
 * 设备级上网管控（lan→wan 方向），底层 fw4 rule 具名段 bingo_ipmacN（src_mac/src_ip）。
 * 模式存 bingo.ipmac.mode：'' 关闭 / black 黑名单（命中禁出网）/ white 白名单（仅命中可出网）。
 * 白名单的"默认拒绝"规则 bingo_ipmac_deny 在 apply 时删除重建（uci.add 追加在末尾），
 * 保证新添加的放行条目始终排在拒绝规则之前。
 * 与 Wi-Fi 页无线黑白名单分工：那边管"能不能连上 Wi-Fi"（hostapd 准入），这边管"连上后能不能上网"。 */

const T = td.T;
const callLeases = rpc.declare({
	object: 'luci-rpc', method: 'getDHCPLeases',
	expect: { dhcp_leases: [] }
});

function validIP(v) {
	if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return false;
	return v.split('.').every(o => +o >= 0 && +o <= 255);
}
function validMAC(v) {
	return /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(v);
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load([ 'firewall', 'bingo' ]), null),
			L.resolveDefault(callLeases(), [])
		]).then(([, leases]) => ({ leases: leases || [] }));
	},

	render(data) {
		const self = this;
		const tbody = E('tbody', { id: 'sec-ipmac-tbody' });
		self._ctx = { leases: data.leases, drafts: {} };

		const entries = () => uci.sections('firewall', 'rule')
			.filter(s => (s['.name'] || '').indexOf('bingo_ipmac') === 0 && s['.name'] != 'bingo_ipmac_deny')
			.map(s => ({
				sid: s['.name'],
				note: s.name || '',
				mac: s.src_mac || '',
				ip: s.src_ip || '',
				en: s.enabled != '0'
			}));
		const modeOf = () => (uci.get('bingo', 'ipmac', 'mode') || '');
		const denyRule = () => uci.sections('firewall', 'rule')
			.find(s => s['.name'] == 'bingo_ipmac_deny');

		const ipField = (id, value) => {
			const wrap = E('div', { 'class': 'adv-ipwrap' });
			const sel = E('select', { 'class': 'net-i' }, [
				E('option', { value: '' }, [T('— 从 DHCP 设备选择 —', '— Pick a DHCP device —')]),
				E('option', { value: '__manual__' }, [T('手动输入 IP', 'Manual IP')])
			]);
			for (const l of self._ctx.leases)
				sel.appendChild(E('option', { value: l.ipaddr }, [(l.hostname || T('未知设备', 'Unknown')) + (l.ipaddr ? ' (' + l.ipaddr + ')' : '')]));
			const inp = E('input', { id: id, 'class': 'net-i adv-ip', type: 'text', value: value || '', placeholder: '192.168.1.100', autocomplete: 'off', style: 'display:none' });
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
					sel.options[sel.selectedIndex].textContent = sel.value;
					/* 选中租约设备时，若 MAC 列为空则自动带出（有线设备也能从租约拿到 MAC） */
					const l = (self._ctx.leases || []).find(x => x.ipaddr === sel.value);
					if (l && l.macaddr && !trMac.value) trMac.value = l.macaddr;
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
			/* 供 change 回调填充 MAC（闭包先声明后引用，函数调用发生在挂载之后） */
			let trMac = null;
			wrap.setMacRef = el => { trMac = el; };
			return wrap;
		};

		const saveRow = (tr) => {
			const sid = tr.dataset.sid;
			if (!sid) return;
			const ins = tr.querySelectorAll('input');
			uci.set('firewall', sid, 'name', ins[0].value.trim());
			uci.set('firewall', sid, 'src_mac', ins[1].value.trim().toUpperCase());
			uci.set('firewall', sid, 'src_ip', ins[2].value.trim());
		};
		self._ctx.saveRow = saveRow;

		const checkRow = (tr) => {
			const ins = tr.querySelectorAll('input');
			const mac = ins[1].value.trim(), ip = ins[2].value.trim();
			if (!mac && !ip) return T('MAC 与 IP 至少填一项', 'MAC or IP required');
			if (mac && !validMAC(mac)) return T('MAC 地址格式不合法（如 AA:BB:CC:DD:EE:FF）', 'Invalid MAC');
			if (ip && !validIP(ip)) return T('IP 地址不合法', 'Invalid IP');
			return null;
		};

		/* 模式选择：关闭 / 黑名单 / 白名单 */
		const modeSel = E('select', { id: 'sec-ipmac-mode', 'class': 'net-i' }, [
			E('option', { value: '' }, [T('关闭', 'Disabled')]),
			E('option', { value: 'black' }, [T('黑名单（名单内禁止上网）', 'Blacklist (listed cannot go online)')]),
			E('option', { value: 'white' }, [T('白名单（仅名单内可上网）', 'Whitelist (only listed can go online)')])
		]);
		modeSel.value = modeOf();

		const rows = () => {
			tbody.innerHTML = '';
			const list = entries();
			if (!list.length)
				tbody.appendChild(E('tr', {}, [E('td', { colspan: '5', style: 'text-align:center;color:#888;padding:10px' }, [T('暂无条目，点击下方按钮添加。', 'No entries yet.')])]));
			list.forEach(r => {
				const sw = E('button', { 'class': 'btn small pc-sw' + (r.en ? ' on' : '') }, [r.en ? T('启用', 'On') : T('停用', 'Off')]);
				sw.addEventListener('click', () => {
					r.en = !r.en;
					uci.set('firewall', r.sid, 'enabled', r.en ? '1' : '0');
					rows();
				});
				const macInp = E('input', { 'class': 'net-i', value: r.mac, placeholder: 'AA:BB:CC:DD:EE:FF' });
				const tr = E('tr', { 'data-sid': r.sid }, [
					E('td', {}, [E('input', { 'class': 'net-i', value: r.note, placeholder: T('备注', 'Note') })]),
					E('td', {}, [macInp]),
					E('td', {}, [ipField('sec-ipmac-ip-' + r.sid, r.ip)]),
					E('td', {}, [sw]),
					E('td', {}, (() => {
						const act = [E('button', { 'class': 'btn small adv-del' }, [T('删除', 'Delete')])];
						if (self._ctx.drafts[r.sid]) act.push(E('button', { 'class': 'btn small primary adv-ok' }, [T('完成', 'Done')]));
						else act.unshift(E('button', { 'class': 'btn small adv-edit' }, [T('修改', 'Edit')]));
						return [E('div', { 'class': 'pc-act' }, act)];
					})())
				]);
				[T('备注', 'Note'), 'MAC', 'IP', T('启用', 'Enabled'), T('操作', 'Actions')]
					.forEach((t, i) => { if (tr.children[i]) tr.children[i].setAttribute('data-label', t); });
				const ipw = tr.children[2].firstChild;
				if (ipw && ipw.setMacRef) ipw.setMacRef(macInp);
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
				const isDraft = !!self._ctx.drafts[r.sid];
				tr.querySelectorAll('input, select').forEach(el => el.disabled = !isDraft);
				if (isDraft) tr.addEventListener('change', () => saveRow(tr));
				tbody.appendChild(tr);
			});
		};
		rows();

		const head = [T('备注', 'Note'), 'MAC', 'IP', T('启用', 'Enabled'), T('操作', 'Actions')];
		const tbl = E('table', { 'class': 'adv-tbl', id: 'sec-ipmac-tbl' }, [
			E('thead', {}, [E('tr', {}, head.map(h => E('th', {}, [h])))])
		]);
		tbl.appendChild(tbody);

		const addBtn = E('button', { 'class': 'btn adv-add', type: 'button' }, ['＋ ' + T('添加条目', 'Add entry')]);
		addBtn.addEventListener('click', () => {
			let n = 0;
			for (const s of uci.sections('firewall', 'rule'))
				if ((s['.name'] || '').indexOf('bingo_ipmac') === 0 && s['.name'] != 'bingo_ipmac_deny')
					n = Math.max(n, +(s['.name'].slice('bingo_ipmac'.length)) + 1);
			const sid = 'bingo_ipmac' + n;
			uci.add('firewall', 'rule', sid);
			uci.set('firewall', sid, 'name', '');
			uci.set('firewall', sid, 'src', 'lan');
			uci.set('firewall', sid, 'dest', 'wan');
			uci.set('firewall', sid, 'proto', 'any');
			uci.set('firewall', sid, 'enabled', '1');
			self._ctx.drafts[sid] = true;
			rows();
			const tr = tbody.querySelector('tr[data-sid="' + sid + '"]');
			if (tr) tr.querySelector('input').focus();
		});

		this.apply = function() {
			if (Object.keys(self._ctx.drafts).length)
				throw T('有未完成的草稿条目，请先点「完成」或删除', 'Finish or delete draft entries first');
			const mode = modeSel.value;

			/* 空名单开白名单会把全网断掉，拦截 */
			if (mode == 'white' && !entries().length)
				throw T('白名单模式下请至少添加一个条目，否则所有设备都无法上网', 'Add at least one entry in whitelist mode');

			if (!uci.get('bingo', 'ipmac'))
				uci.add('bingo', 'ipmac', 'ipmac');
			uci.set('bingo', 'ipmac', 'mode', mode);

			/* 条目规则：按模式下发 target */
			for (const r of entries()) {
				uci.set('firewall', r.sid, 'src', 'lan');
				uci.set('firewall', r.sid, 'dest', 'wan');
				uci.set('firewall', r.sid, 'proto', 'any');
				uci.set('firewall', r.sid, 'target', mode == 'white' ? 'ACCEPT' : 'REJECT');
				if (mode == '') uci.set('firewall', r.sid, 'enabled', '0');
			}

			/* 白名单默认拒绝：删除重建保证排在所有条目之后（uci.add 追加在末尾） */
			if (denyRule()) uci.remove('firewall', 'bingo_ipmac_deny');
			if (mode == 'white') {
				uci.add('firewall', 'rule', 'bingo_ipmac_deny');
				uci.set('firewall', 'bingo_ipmac_deny', 'name', 'IPMAC-Whitelist-Deny');
				uci.set('firewall', 'bingo_ipmac_deny', 'src', 'lan');
				uci.set('firewall', 'bingo_ipmac_deny', 'dest', 'wan');
				uci.set('firewall', 'bingo_ipmac_deny', 'proto', 'any');
				uci.set('firewall', 'bingo_ipmac_deny', 'target', 'REJECT');
			}

			return uci.save()
				.then(() => uci.apply(120, false))
				.then(() => {
					if (mode == '') return T('过滤已关闭（条目保留但停用）。', 'Filtering disabled.');
					if (mode == 'black')
						return T('黑名单已生效，名单内设备禁止上网，共 ', 'Blacklist active, entries: ') + entries().length + T(' 条。', '.');
					return T('白名单已生效，仅名单内设备可上网，共 ', 'Whitelist active, entries: ') + entries().length + T(' 条。', '.');
				});
		};

		return td.makePage(this, {
			title: T('IP/MAC 过滤', 'IP/MAC filter'),
			desc: T('设备级上网管控：按 MAC 或 IP 限制指定设备的上网权限（含有线与无线设备）。', 'Per-device internet access control by MAC or IP.'),
			body: [
				E('div', { 'class': 'net-f' }, [
					E('label', {}, [T('过滤模式', 'Mode')]),
					modeSel
				]),
				E('div', { 'class': 'md-hint' }, (() => {
					const np = E('div', { 'class': 'md-hint' });
					/* 页面唯一注：黑白名单区别 + 匹配规则合并（一页一注） */
					td.note(np, [
						T('与 Wi-Fi 黑白名单的区别-管辖范围：那边管「能不能连上 Wi-Fi」，这边管「连上后能不能上网」（含网线接入的设备）。', 'Vs the Wi-Fi ACL page - scope: that page controls Wi-Fi association; this one controls internet access, including wired devices.'),
						T('匹配规则-多条件匹配：MAC 与 IP 都填时必须同时匹配；只填其一按单条件匹配。', 'Matching rules - multi-condition: when both MAC and IP are set, both must match; either one alone matches on its own.'),
						T('白名单模式下未列入名单的设备全部禁止上网，请先确认本机在名单内。', 'In whitelist mode every unlisted device is blocked from internet — make sure this device is listed first.')
					]);
					return np;
				})()),
				tbl, addBtn
			],
			apply: this.apply
		});
	}
});
