'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 家长控制页 —— Wi-Fi 组第四个子页。
 * 规则模型（自建 /etc/config/parent_control，具名段 pcN）：
 *   name=设备名(取自 DHCP 租约 hostname，可改)  mac=目标 MAC  ip=目标 IPv4
 *   mark=防火墙标记(0x10+N，便于抓包/联动核对)  tstart/tend=禁止上网时段(HH:MM，空=全天)
 *   tdays=生效日(all/workday/weekend)  enabled=是否生效
 * 目标识别优先 MAC（DHCP 换 IP 不失效），无 MAC 回退 IP。
 * 应用时同步 firewall 具名规则 pcN（fw4 set_mark + REJECT，可带 start_time/stop_time/weekdays），
 * 关闭时整条移除。
 * Mark 核对位置：CLI `nft list ruleset | grep pc_` 看规则渲染；`conntrack -L | grep 0x1x`
 * （或 /proc/net/nf_conntrack）看标记命中。 */

const T = td.T, esc = td.esc;
const callLeases = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases', expect: { '': {} } });
const callAssoc = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: ['device'], expect: { results: [] } });
const callWlStatus = rpc.declare({ object: 'network.wireless', method: 'status', expect: { '': {} } });
/* 58q10：家长控制属模板 profile——保存后即时同步到所有 AP */
const callSync = rpc.declare({ object: 'wacd', method: 'sync', params: ['force'], expect: { '': {} } });

function rules() {
	const out = [];
	for (const s of uci.sections('parent_control', 'rule'))
		out.push({
			sid: s['.name'], name: s.name || '', mac: (s.mac || '').toUpperCase(),
			ip: s.ip || '', mark: s.mark || '',
			tstart: s.tstart || '', tend: s.tend || '',
			tdays: s.tdays || 'all', enabled: s.enabled != '0'
		});
	return out;
}

function okMAC(m) { return /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(m); }
function okIP(ip) {
	return /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(ip) &&
		ip.split('.').every(o => +o >= 0 && +o <= 255);
}
function okHM(t) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(t); }

/* 设备候选：DHCP 租约（hostname+MAC+IP）为主，辅以在线无线用户（仅 MAC） */
function devices(leases, assoc) {
	const seen = {}, out = [];
	const push = (mac, name, ip, online) => {
		if (!mac || seen[mac]) return;
		seen[mac] = 1;
		out.push({ mac: mac.toUpperCase(), name: name || '', ip: ip || '', online: !!online });
	};
	for (const l of (leases || []))
		push(l.macaddr, l.hostname, l.ipaddr, false);
	for (const a of (assoc || []))
		push((a && a.mac) || a, '', '', true);   /* assoclist 元素是对象 {mac:...}，兜底字符串 */
	return out;
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load('parent_control'), null),
			L.resolveDefault(callLeases(), {}),
			L.resolveDefault(callWlStatus(), {})
		]).then(([a, lh, wl]) => {
			const ifaces = [];
			for (const r in wl) for (const i of (wl[r].interfaces || []))
				if (i.ifname) ifaces.push(i.ifname);
			return Promise.all(ifaces.map(i => L.resolveDefault(callAssoc(i), [])))
				.then(lists => ({
					list: rules(),
					devs: devices(lh.dhcp_leases, lists.flat())
				}));
		});
	},

	render(data) {
	const tbody = E('tbody', { id: 'pc-tbody' });
	this._ctx = { devs: data.devs || [], drafts: {}, pickMac: '' };

		const timeCell = (r, k) => E('input', { type: 'time', 'class': 'net-i pc-time', value: (k == 's' ? r.tstart : r.tend) || '' });
		const dayOpts = { all: T('每天', 'Every day'), workday: T('工作日', 'Mon-Fri'), weekend: T('周末', 'Sat-Sun') };

		const rows = () => {
			tbody.innerHTML = '';
			const list = rules();
			if (!list.length)
				tbody.appendChild(E('tr', {}, [E('td', { colspan: '6', style: 'text-align:center;color:#888;padding:10px' }, [T('暂无规则，点击下方按钮添加设备。', 'No rules yet.')])]));
			list.forEach(r => {
				const sw = E('button', { 'class': 'btn small pc-sw' + (r.enabled ? ' on' : '') }, [r.enabled ? T('启用', 'On') : T('停用', 'Off')]);
				sw.addEventListener('click', () => {
					/* 状态一击切换：默认启用，点一下停用，再点恢复 */
					const on = r.enabled ? 0 : 1;
					r.enabled = on;
					uci.set('parent_control', r.sid, 'enabled', String(on));
					rows();
				});
				const tr = E('tr', { 'data-sid': r.sid }, [
					E('td', {}, [E('input', { 'class': 'net-i', value: r.name, placeholder: T('设备名', 'Name') })]),
					E('td', {}, [E('input', { 'class': 'net-i', value: r.mac, placeholder: 'AA:BB:CC:DD:EE:FF' })]),
					E('td', {}, [E('input', { 'class': 'net-i', value: r.ip, placeholder: '192.168.1.100' })]),
					E('td', {}, [E('div', { 'class': 'pc-hh' }, [timeCell(r, 's'), timeCell(r, 'e')]), E('select', { 'class': 'net-i pc-day', 'style': 'margin-top:4px' }, [
						E('option', { value: 'all' }, [dayOpts.all]),
						E('option', { value: 'workday' }, [dayOpts.workday]),
						E('option', { value: 'weekend' }, [dayOpts.weekend])
					])]),
					E('td', {}, [sw]),
					E('td', {}, (function () {
					/* 操作列：删除常驻；草稿行追加完成。null 不能进 E() 子数组——LuCI dom.append 会把 null 渲染成文本 */
					const act = [E('button', { 'class': 'btn small rt-del' }, [T('删除', 'Delete')])];
					if (this._ctx.drafts[r.sid]) act.push(E('button', { 'class': 'btn small primary rt-done' }, [T('完成', 'Done')]));
					return [E('div', { 'class': 'pc-act' }, act)];
				}).call(this))
				]);
				tr.querySelector('.pc-day').value = r.tdays;
				tr.querySelector('.rt-del').addEventListener('click', () => {
					/* 删除对所有行可用（含草稿行）；删除后该设备回到 DHCP 选择候选 */
					uci.remove('parent_control', r.sid);
					delete this._ctx.drafts[r.sid];
					rows();
					this._ctx.fillPick();
				});
				const done = tr.querySelector('.rt-done');
				if (done) done.addEventListener('click', () => {
					/* 草稿行：完成 → 固化为正式规则 */
					saveRow(tr);
					delete this._ctx.drafts[r.sid];
					rows();
				});
				tr.addEventListener('change', () => saveRow(tr));
				tbody.appendChild(tr);
			});
		};
		const saveRow = tr => {
			const sid = tr.dataset.sid;
			if (!sid) return;
			uci.set('parent_control', sid, 'name', tr.children[0].querySelector('input').value.trim());
			uci.set('parent_control', sid, 'mac', tr.children[1].querySelector('input').value.trim().toUpperCase());
			uci.set('parent_control', sid, 'ip', tr.children[2].querySelector('input').value.trim());
			const ts = tr.children[3];
			uci.set('parent_control', sid, 'tstart', ts.querySelectorAll('input[type="time"]')[0].value || '');
			uci.set('parent_control', sid, 'tend', ts.querySelectorAll('input[type="time"]')[1].value || '');
			uci.set('parent_control', sid, 'tdays', ts.querySelector('select').value);
		};
		this._ctx.saveRow = saveRow;
		rows();

		/* 添加：选中 DHCP 设备则带出名称/MAC/IP，否则空白行手动填。
		 * 新行一律为草稿（默认启用），改完禁止时段点「完成」固化为正式规则。 */
		const addBtn = E('button', { 'class': 'btn small' }, [T('＋ 添加设备', '＋ Add device')]);
		addBtn.addEventListener('click', () => {
			const sid = uci.add('parent_control', 'rule') || ('pc' + Date.now().toString(36));
			/* 优先用下拉登记的设备（pickMac 兜底 pick.value），未选则空白行手动填 */
			const mac = this._ctx.pickMac || pick.value || '';
			const d = mac ? (this._ctx.devs.find(x => x.mac == mac) || {}) : {};
			uci.set('parent_control', sid, 'name', d.name || '');
			uci.set('parent_control', sid, 'mac', d.mac || '');
			uci.set('parent_control', sid, 'ip', d.ip || '');
			uci.set('parent_control', sid, 'mark', '0x' + (0x10 + rules().length).toString(16));
			uci.set('parent_control', sid, 'tdays', 'all');
			uci.set('parent_control', sid, 'enabled', '1');
			this._ctx.drafts[sid] = 1;
			this._ctx.pickMac = '';
			pick.selectedIndex = 0;
			rows();
			fillPick();
		});

		/* 手动添加：不选设备，直接生成空白草稿行，手动输入设备名/MAC/IP/时段后点「完成」固化 */
		const manBtn = E('button', { 'class': 'btn small' }, [T('＋ 手动添加', '＋ Manual add')]);
		manBtn.addEventListener('click', () => {
			const sid = uci.add('parent_control', 'rule') || ('pc' + Date.now().toString(36));
			uci.set('parent_control', sid, 'mark', '0x' + (0x10 + rules().length).toString(16));
			uci.set('parent_control', sid, 'tdays', 'all');
			uci.set('parent_control', sid, 'enabled', '1');
			this._ctx.drafts[sid] = 1;
			rows();
			/* 焦点落在新行设备名输入框，方便直接手输 */
			const trs = tbody.querySelectorAll('tr[data-sid]');
			const last = trs[trs.length - 1];
			if (last) {
				const inp = last.querySelector('input');
				if (inp) inp.focus();
			}
		});

		/* 从 DHCP 租约选择：仅列出未入名单的设备；添加/删除后同步刷新候选 */
		const pick = E('select', { 'class': 'net-i', 'style': 'max-width:280px;height:32px;font-size:13px' }, [E('option', {}, [T('— 从 DHCP 设备选择 —', '— Pick a DHCP device —')])]);
		const fillPick = () => {
			const listed = {};
			for (const r of rules()) if (r.mac) listed[r.mac.toLowerCase()] = 1;
			pick.innerHTML = '';
			pick.appendChild(E('option', {}, [T('— 从 DHCP 设备选择 —', '— Pick a DHCP device —')]));
			for (const d of this._ctx.devs) {
				if (!d.name || listed[d.mac.toLowerCase()]) continue;
				pick.appendChild(E('option', { value: d.mac }, [d.name + (d.ip ? ' (' + d.ip + ')' : '')]));
			}
			this._ctx.pickMac = '';
		};
		fillPick();
		this._ctx.fillPick = fillPick;
		pick.addEventListener('change', () => { this._ctx.pickMac = pick.value; });

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' }, [T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));

		return E('div', { 'class': 'td-parent' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('家长控制', 'Parental Control')]),
				E('small', {}, [T('按设备（MAC/IP）禁止其上网或限定时段；设备名取自 DHCP 租约。优先按 MAC 识别，换 IP 不失效。', 'Block a device (MAC/IP) from the Internet, fully or by schedule. Names come from DHCP leases; MAC takes precedence so rules survive IP changes.')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('管控规则', 'Rules')])]),
				E('table', { id: 'pc-tbl' }, [
					E('thead', {}, [E('tr', {}, [
						E('th', { style: 'width:14%' }, [T('设备名', 'Name')]),
						E('th', { style: 'width:15%' }, ['MAC']),
						E('th', { style: 'width:12%' }, ['IP']),
						E('th', { style: 'width:34%' }, [T('禁止时段', 'Blocked hours')]),
						E('th', { style: 'width:11%' }, [T('状态', 'Status')]),
						E('th', { style: 'width:14%' }, [T('操作', 'Action')])
					])]),
					tbody
				]),
				E('div', { style: 'margin-top:8px;display:flex;gap:8px;align-items:center' }, [pick, addBtn, manBtn])
			]),
			applyBtn,
			E('div', { id: 'pc-result' })
		]);
	},

	apply() {
		/* 统一从 DOM 收集（不依赖行内监听） */
		document.querySelectorAll('#pc-tbody tr[data-sid]').forEach(tr => this._ctx.saveRow(tr));
		const list = rules();
		for (const r of list) {
			if (!r.enabled) continue;
			if (r.mac && !okMAC(r.mac)) { td.toast(T('设备「', 'Device ') + r.name + T('」MAC 格式不正确', '": invalid MAC')); return; }
			if (r.ip && !okIP(r.ip)) { td.toast(T('设备「', 'Device ') + r.name + T('」IP 格式不正确', '": invalid IP')); return; }
			if (!r.mac && !r.ip) { td.toast(T('设备「', 'Device ') + r.name + T('」未填 MAC 或 IP', '": no MAC/IP')); return; }
			if (r.tstart && !okHM(r.tstart) || r.tend && !okHM(r.tend)) { td.toast(T('设备「', 'Device ') + r.name + T('」时段格式不正确', '": invalid hours')); return; }
			if (r.tstart && r.tend && r.tstart >= r.tend) {
				td.toast(T('设备「', 'Device ') + r.name + T('」结束时间需晚于开始（跨零点请分两条规则）', '": end must be after start; split rules across midnight')); return;
			}
		}
		/* 同步 firewall 具名规则：先清全部 pc_*，再落当前启用项 */
		const DAYS = {
			workday: 'Mon Tue Wed Thu Fri',
			weekend: 'Sat Sun'
		};
		const sync = L.resolveDefault(uci.load('firewall'), null).then(() => {
			for (const s of uci.sections('firewall', 'rule'))
				if ((s['.name'] || '').indexOf('pc_') === 0) uci.remove('firewall', s['.name']);
			for (const r of list) {
				if (!r.enabled || (!r.mac && !r.ip)) continue;
				const base = 'pc_' + (r.sid || 'x');
				const mkSid = base + '_mark', rjSid = base + '_rej';
				const common = sid => {
					if (!uci.get('firewall', sid)) uci.add('firewall', 'rule', sid);
					uci.set('firewall', sid, 'name', '家长控制-' + (r.name || r.mac || r.ip));
					uci.set('firewall', sid, 'src', 'lan');
					uci.set('firewall', sid, 'dest', 'wan');
					uci.set('firewall', sid, 'proto', 'all');
					if (r.mac) uci.set('firewall', sid, 'src_mac', r.mac);
					else uci.set('firewall', sid, 'src_ip', r.ip);
					if (r.tstart) {
						uci.set('firewall', sid, 'start_time', r.tstart + ':00');
						uci.set('firewall', sid, 'stop_time', r.tend + ':00');
						uci.set('firewall', sid, 'weekdays', DAYS[r.tdays] || '');
					}
					uci.set('firewall', sid, 'enabled', '1');
				};
				common(mkSid);
				uci.set('firewall', mkSid, 'target', 'MARK');
				uci.set('firewall', mkSid, 'set_mark', r.mark);
				common(rjSid);
				uci.set('firewall', rjSid, 'target', 'REJECT');
			}
			return uci.save();
		}).then(() => uci.apply(120, false)).then(() => {
			document.getElementById('pc-result').innerHTML =
				'<div class="alert-message info"><h4>' + esc(T('已保存并应用，管控即时生效。', 'Saved and applied.')) + '</h4></div>';
			/* 58q10：家长控制属模板 profile 的一部分——保存后即时同步到所有 AP */
			window.setTimeout(() => { L.resolveDefault(callSync('1'), null); }, 8000);
		}).catch(e => td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e)));
		return sync;
	}
});
