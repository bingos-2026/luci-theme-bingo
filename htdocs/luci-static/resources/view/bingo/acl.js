'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 无线黑白名单页 —— Wi-Fi 组第六个子页。
 * 模式：关闭 / 黑名单（名单内禁止连接）/ 白名单（仅名单内可连接）。
 * 名单 MAC 作用于两频段（wifi-iface(bss) 段 macfilter/maclist，hostapd.sh 只认 bss 段）。
 * 设备名存 bingo 配置 acldev 具名段（name+mac），与 maclist 幂等同步。
 * 「添加设备」：从无线用户列表（DHCP 租约 hostname + 在线无线用户 assoclist）选设备，
 *   自动把设备名和 MAC 写入名单；「手动添加」：手动输入设备名和 MAC。
 * MAC 校验 xx:xx:xx:xx:xx:xx（统一小写存储）。 */

const T = td.T, esc = td.esc;
const MACRE = /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/;
const callLeases = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases', expect: { '': {} } });
const callAssoc = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: ['device'], expect: { results: [] } });
const callWlStatus = rpc.declare({ object: 'network.wireless', method: 'status', expect: { '': {} } });

/* 设备候选：仅无线用户列表（assoclist 在线无线用户），DHCP 租约仅用于补设备名——有线设备不显示 */
function devices(leases, assoc) {
	const seen = {}, out = [], names = {};
	for (const l of (leases || []))
		if (l.macaddr) names[String(l.macaddr).toLowerCase()] = l.hostname || '';
	for (let m of (assoc || [])) {
		/* assoclist 返回对象数组 {mac:...}，兼容字符串元素 */
		const mac = String((m && m.mac) || m || '').toLowerCase();
		if (!MACRE.test(mac) || seen[mac]) continue;
		seen[mac] = 1;
		out.push({ mac: mac, name: names[mac] || '', online: true });
	}
	return out;
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load('wireless'), null),
			L.resolveDefault(uci.load('bingo'), null),
			L.resolveDefault(callLeases(), {}),
			L.resolveDefault(callWlStatus(), {})
		]).then(([, , lh, wl]) => {
			let mode = 'disable', macs = [];
			for (const i of uci.sections('wireless', 'wifi-iface')) {
				const mf = i.macfilter || 'disable';
				if (mode == 'disable' && mf != 'disable') mode = mf;
				for (const m of (i.maclist || []))
					if (macs.indexOf(m.toLowerCase()) < 0) macs.push(m.toLowerCase());
			}
			/* 设备名回读：bingo.acldev 段 mac→name 映射（maclist 里存在但无记录的 MAC 名字留空） */
			const names = {};
			for (const s of uci.sections('bingo', 'acldev'))
				if (s.mac) names[String(s.mac).toLowerCase()] = s.name || '';
			const ifaces = [];
			for (const r in wl) for (const i of (wl[r].interfaces || []))
				if (i.ifname) ifaces.push(i.ifname);
			return Promise.all(ifaces.map(i => L.resolveDefault(callAssoc(i), [])))
				.then(lists => ({
					mode: mode,
					macs: macs,
					names: names,
					devs: devices(lh.dhcp_leases, lists.flat())
				}));
		});
	},

	render(data) {
		const mode = E('select', { id: 'acl-mode', 'class': 'net-i' }, [
			E('option', { value: 'disable' }, [T('关闭（所有人可连接）', 'Off')]),
			E('option', { value: 'deny' }, [T('黑名单（名单内禁止连接）', 'Blacklist')]),
			E('option', { value: 'allow' }, [T('白名单（仅名单内可连接）', 'Whitelist')])
		]);
		mode.value = data.mode;

		const tbody = E('tbody', { id: 'acl-tbody' });
		/* 行数据模型：[{name, mac, draft}]；apply 时从 DOM 收集（程序赋值不触发事件也能保存）。
		 * 新增行一律为草稿：操作列竖排「确认+删除」，点「确认」固化后只剩「删除」。 */
		const entries = data.macs.map(m => ({ name: data.names[m] || '', mac: m }));
		this._ctx = { mode: mode, entries: entries };

		const rows = () => {
			tbody.innerHTML = '';
			const ents = this._ctx.entries;
			if (!ents.length)
				tbody.appendChild(E('tr', {}, [E('td', { colspan: '3', style: 'text-align:center;color:#888;padding:10px' },
					[T('名单为空，点击「添加设备」从在线设备选择，或「手动添加」输入。', 'List is empty.')])]));
			ents.forEach((ent, i) => {
				const nameIn = E('input', { 'class': 'net-i', value: ent.name || '', placeholder: T('设备名', 'Device name') });
				const macIn = E('input', { 'class': 'net-i', value: ent.mac || '', placeholder: 'AA:BB:CC:DD:EE:FF' });
				const tr = E('tr', { 'data-i': String(i) }, [
					E('td', {}, [nameIn]),
					E('td', {}, [macIn]),
					E('td', {}, (function () {
						/* 操作列：删除常驻；草稿行追加确认（null 不进 E() 子数组） */
						const act = [E('button', { 'class': 'btn small rt-del' }, [T('删除', 'Delete')])];
						if (ent.draft) act.push(E('button', { 'class': 'btn small primary rt-ok' }, [T('确认', 'Confirm')]));
						return [E('div', { 'class': 'pc-act' }, act)];
					})())
				]);
				tr.querySelector('.rt-del').addEventListener('click', () => {
					this._ctx.entries.splice(i, 1); rows();
					/* 删除后该 MAC 重新回到「从无线用户添加」下拉候选中 */
					this._ctx.fillPick();
				});
				const ok = tr.querySelector('.rt-ok');
				if (ok) ok.addEventListener('click', () => {
					/* 确认：设备名可空，MAC 必填且格式合法，否则 toast 拦截 */
					const ins = tr.querySelectorAll('input');
					const mac = (ins[1].value || '').trim().toLowerCase();
					if (!mac) { td.toast(T('MAC 地址不能为空', 'MAC address is required')); return; }
					if (!MACRE.test(mac)) { td.toast(T('MAC 格式不正确：', 'Invalid MAC: ') + mac); return; }
					ent.name = (ins[0].value || '').trim();
					ent.mac = mac;
					delete ent.draft;
					rows();
				});
				tbody.appendChild(tr);
			});
		};
		this._ctx.rows = rows;
		rows();

		/* 从无线用户列表添加：下拉列出 DHCP 租约 + 在线无线用户，未入名单的才可选 */
		const pick = E('select', { id: 'acl-pick', 'class': 'net-i' }, []);
		const fillPick = () => {
			const listed = {};
			for (const e of this._ctx.entries) listed[e.mac.toLowerCase()] = 1;
			const opts = [E('option', { value: '' }, [T('请选择设备…', 'Select a device…')])];
			for (const d of data.devs) {
				if (listed[d.mac]) continue;
				const label = (d.name || T('未命名设备', 'Unnamed')) + ' (' + d.mac.toUpperCase() + ')';
				opts.push(E('option', { value: d.mac + '|' + (d.name || '') }, [label]));
			}
			pick.innerHTML = '';
			for (const o of opts) pick.appendChild(o);
		};
		fillPick();
		this._ctx.fillPick = fillPick;

		const pickBtn = E('button', { 'class': 'btn small' }, [T('＋ 添加设备', '＋ Add device')]);
		pickBtn.addEventListener('click', () => {
			const v = pick.value || '';
			if (!v) { td.toast(T('请先在下拉中选择设备', 'Select a device first')); return; }
			const p = v.split('|');
			/* 选中的设备信息自动带入草稿行（设备名+MAC 同步进名单），点「确认」固化 */
			this._ctx.entries.push({ name: p[1] || '', mac: p[0].toLowerCase(), draft: 1 });
			rows(); fillPick();
		});

		const manBtn = E('button', { 'class': 'btn small' }, [T('＋ 手动添加', '＋ Manual add')]);
		manBtn.addEventListener('click', () => {
			this._ctx.entries.push({ name: '', mac: '', draft: 1 });
			rows();
			/* 滚到新行，焦点落在设备名输入框 */
			const trs = tbody.querySelectorAll('tr');
			const last = trs[trs.length - 1];
			if (last) {
				const inp = last.querySelector('input');
				if (inp) inp.focus();
			}
		});

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' }, [T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));

		/* 58r：被管态全站配置锁 */
		td.managedLock();

		return E('div', { 'class': 'td-acl' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('无线黑白名单', 'MAC Filter')]),
				E('small', {}, [T('黑名单：名单内设备无法连接 Wi-Fi；白名单：仅名单内设备可连接。名单对 2.4G 和 5G 同时生效。', 'Blacklist blocks listed devices; whitelist allows only listed ones. Applies to both bands.')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('过滤模式', 'Filter mode')])]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'acl-mode' }, [T('模式', 'Mode')]), mode])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('设备名单', 'Device list')])]),
				E('table', { id: 'acl-tbl' }, [
					E('thead', {}, [E('tr', {}, [
						E('th', { style: 'width:40%' }, [T('设备名', 'Device name')]),
						E('th', { style: 'width:40%' }, [T('MAC 地址', 'MAC address')]),
						E('th', { style: 'width:20%' }, [T('操作', 'Action')])
					])]),
					tbody
				]),
				E('div', { 'class': 'net-f', style: 'margin-top:10px' }, [
					E('label', { 'for': 'acl-pick' }, [T('从无线用户添加', 'From Wi-Fi users')]),
					pick,
					pickBtn,
					manBtn
				])
			]),
			applyBtn,
			E('div', { id: 'acl-result' })
		]);
	},

	apply() {
		const mode = this._ctx.mode.value;
		const ents = [];
		/* apply 时从 DOM 收集，不依赖 change/input 事件 */
		document.querySelectorAll('#acl-tbody tr').forEach(tr => {
			if (tr.children.length < 3) return;
			const ins = tr.querySelectorAll('input');
			if (ins.length < 2) return;
			const name = (ins[0].value || '').trim();
			const mac = (ins[1].value || '').trim().toLowerCase();
			if (!name && !mac) return;
			ents.push({ name: name, mac: mac });
		});
		for (const e of ents)
			if (!e.mac) { td.toast(T('MAC 地址不能为空（设备名可为空）', 'MAC address is required')); return; }
			else if (!MACRE.test(e.mac)) { td.toast(T('MAC 格式不正确：', 'Invalid MAC: ') + e.mac); return; }
		const macs = [];
		for (const e of ents) {
			if (macs.indexOf(e.mac) >= 0) { td.toast(T('MAC 重复：', 'Duplicate MAC: ') + e.mac); return; }
			macs.push(e.mac);
		}
		if (mode != 'disable') {
			if (!macs.length) { td.toast(T('名单为空，请先添加设备 MAC', 'List is empty')); return; }
		}
		return uci.load(['wireless', 'bingo']).then(() => {
			/* hostapd.sh 只从 wifi-iface(bss) 段读 macfilter —— 写到每个 radio 下的所有 iface */
			const want = {};
			for (const r of uci.sections('wireless', 'wifi-device')) want[r['.name']] = true;
			for (const i of uci.sections('wireless', 'wifi-iface')) {
				if (!want[i.device]) continue;
				if (mode == 'disable') {
					uci.unset('wireless', i['.name'], 'macfilter');
					uci.unset('wireless', i['.name'], 'maclist');
				} else {
					uci.set('wireless', i['.name'], 'macfilter', mode);
					uci.set('wireless', i['.name'], 'maclist', macs);
				}
			}
			/* 设备名同步：幂等重建 bingo.acldev 段（名字为空的 MAC 不建段，只过滤） */
			for (const s of uci.sections('bingo', 'acldev'))
				uci.remove('bingo', s['.name']);
			for (const e of ents) {
				if (!e.name) continue;
				const sid = uci.add('bingo', 'acldev');
				if (sid) {
					uci.set('bingo', sid, 'name', e.name);
					uci.set('bingo', sid, 'mac', e.mac);
				}
			}
			return uci.save().then(() => uci.apply(120, false)).then(() => {
				document.getElementById('acl-result').innerHTML = '<div class="alert-message info"><h4>' + esc(T('已保存并应用。', 'Saved and applied.')) + '</h4></div>';
			}).catch(e => {
				const msg = (e && (e.message || e.error || e.stderr)) ? String(e.message || e.error || e.stderr) : JSON.stringify(e);
				document.getElementById('acl-result').innerHTML =
					'<div class="alert-message error"><h4>' + esc(T('应用失败：', 'Apply failed: ') + msg) + '</h4></div>';
			});
		});
	}
});
