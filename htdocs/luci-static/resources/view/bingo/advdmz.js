'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 高级 → DMZ 主机：firewall redirect 具名段 bingo_dmz（proto=any 全端口 DNAT）。默认关。 */

const T = td.T;
const callLeases = rpc.declare({
	object: 'luci-rpc', method: 'getDHCPLeases',
	expect: { dhcp_leases: [] }
});

function validIP(v) {
	if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return false;
	return v.split('.').every(o => +o >= 0 && +o <= 255);
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load(['firewall']), null),
			L.resolveDefault(callLeases(), [])
		]).then(([, leases]) => {
			const s = uci.get('firewall', 'bingo_dmz');
			return {
				on: !!s && s.enabled != '0',
				ip: s ? (s.dest_ip || '') : '',
				leases: leases || []
			};
		});
	},

	render(data) {
		const swBtn = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'aria-checked': data.on ? 'true' : 'false' });
		const paint = () => swBtn.setAttribute('aria-checked', swBtn.classList.contains('on') ? 'true' : 'false');
		swBtn.addEventListener('click', () => { swBtn.classList.toggle('on'); paint(); });
		if (data.on) swBtn.classList.add('on');
		paint();

		/* 目标主机：net-i 下拉选 DHCP 设备（自动带出 IP）+「手动输入」文本框 */
		const ip = E('input', { id: 'adv-dmz-ip', 'class': 'net-i', type: 'text', value: data.ip || '', placeholder: '192.168.1.100', autocomplete: 'off', style: 'display:none' });
		const ipWrap = E('div', { 'class': 'adv-ipwrap' });
		const ipSel = E('select', { 'class': 'net-i' }, [
			E('option', { value: '' }, [T('— 从 DHCP 设备选择 —', '— Pick a DHCP device —')]),
			E('option', { value: '__manual__' }, [T('手动输入 IP', 'Manual IP')])
		]);
		for (const l of data.leases)
			ipSel.appendChild(E('option', { value: l.ipaddr }, [(l.hostname || T('未知设备', 'Unknown')) + (l.ipaddr ? ' (' + l.ipaddr + ')' : '')]));
		/* 选中主机后只显示纯 IP；重新展开下拉时恢复「主机名 (IP)」便于辨认 */
		const restoreNames = () => {
			for (const o of ipSel.options) {
				const ipv = o.getAttribute('value');
				if (!ipv || ipv === '__manual__') continue;
				const l = (data.leases || []).find(x => x.ipaddr === ipv);
				o.textContent = (l ? (l.hostname || T('未知设备', 'Unknown')) : ipv) + ' (' + ipv + ')';
			}
		};
		ipSel.addEventListener('mousedown', restoreNames);
		ipSel.addEventListener('focus', restoreNames);
		ipSel.addEventListener('change', () => {
			if (ipSel.value === '__manual__') {
				restoreNames();
				ip.style.display = '';
				ip.focus();
			} else if (ipSel.value) {
				ip.value = ipSel.value;
				ip.style.display = 'none';
				ipSel.options[ipSel.selectedIndex].textContent = ipSel.value;  /* 显示纯 IP */
			}
		});
		if (data.ip) {
			let known = false;
			for (const o of ipSel.options) if (o.value === data.ip) known = true;
			if (known) { ipSel.value = data.ip; ipSel.options[ipSel.selectedIndex].textContent = ipSel.value; }
			else { ipSel.value = '__manual__'; ip.style.display = ''; }
		}
		ipWrap.appendChild(ipSel);
		ipWrap.appendChild(ip);

		/* 锁定/编辑（与端口转发规则一致）：已有配置默认锁定，点「修改」解锁，改完「完成」再锁 */
		const editBtn = E('button', { 'class': 'btn small', type: 'button' }, [T('修改', 'Edit')]);
		const doneBtn = E('button', { 'class': 'btn small primary', type: 'button' }, [T('完成', 'Done')]);
		const setLock = (lk) => {
			editBtn.style.display = lk ? '' : 'none';
			doneBtn.style.display = (!lk && hasCfg) ? '' : 'none';
			swBtn.disabled = lk;
			ipSel.disabled = lk;
			ip.disabled = lk;
		};
		const hasCfg = !!uci.get('firewall', 'bingo_dmz');
		editBtn.addEventListener('click', () => setLock(false));
		doneBtn.addEventListener('click', () => setLock(true));
		setLock(hasCfg);

		this.apply = function() {
			const on = swBtn.classList.contains('on');
			if (uci.get('firewall', 'bingo_dmz')) uci.remove('firewall', 'bingo_dmz');
			if (on) {
				const host = String(ip.value || '').trim();
				if (!validIP(host)) throw T('请选择或填写合法的 DMZ 主机 IP', 'Invalid DMZ host IP');
				uci.add('firewall', 'redirect', 'bingo_dmz');
				uci.set('firewall', 'bingo_dmz', 'name', 'dmz');
				uci.set('firewall', 'bingo_dmz', 'src', 'wan');
				uci.set('firewall', 'bingo_dmz', 'target', 'DNAT');
				uci.set('firewall', 'bingo_dmz', 'proto', 'any');
				uci.set('firewall', 'bingo_dmz', 'dest_ip', host);
			}
			const st = uci.state || {};
				const has = k => st[k] && st[k].firewall && Object.keys(st[k].firewall).length;
				if (!has('creates') && !has('changes') && !has('deletes')) return T('没有需要应用的改动。', 'Nothing to apply.');
				return uci.save()
				.then(() => uci.apply(120, false))
				.then(() => setLock(on))
				.then(() => T('应用完成，DMZ 已', 'Done, DMZ ') + (on ? T('开启。', 'on.') : T('关闭。', 'off.')));
		};

		return td.makePage(this, {
			title: T('DMZ 主机', 'DMZ host'),
			desc: T('开启后该主机所有端口直接暴露到公网，防火墙不再保护此设备。仅在不确定应用需要哪些端口时临时使用，用完请及时关闭。', 'DMZ exposes all ports of the host to WAN.'),
			body: [
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('DMZ 开关', 'DMZ switch')]), swBtn]),
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('目标主机', 'Host')]), ipWrap]),
				E('div', { 'class': 'net-f' }, [E('span', {}, [editBtn, doneBtn])])
			],
			apply: this.apply
		});
	}
});
