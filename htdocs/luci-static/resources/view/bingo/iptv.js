'use strict';
'require view';
'require ui';
'require uci';
'require bingo.common as td';

/* IPTV：总开关 + 机顶盒端口 + VLAN 设置页 —— 网络 → IPTV。
 * 参照 TP-Link（机顶盒端口 + 模式选择）与 ASUS（Enable IPTV + STB Port + 自定义 VID）的页面结构：
 * - 顶部总开关：关闭后 WAN 口还原独立绑定，LAN 口全部回归普通口；
 * - 机顶盒接口：从 LAN 物理口中选择（排除已作第二 WAN 等用途占用的口）；
 * - 工作模式：机顶盒专用口（该口只出 IPTV）／上网+IPTV 复用口（保留 LAN，另加 tagged IPTV VLAN）；
 * - IPTV VLAN ID：默认 43（电信 ITMS 单线复用常用值），可自定义 2-4094；
 * - 底层机制（DSA）：br-lan 加入 wan 口，bridge-vlan 三段——
 *     vid1 = LAN 数据面（LAN 口 untag，复用模式含 STB 口）；
 *     vid2 = WAN 数据面（wan untag，PVID 2，对应接口 br-lan.2）；
 *     vid<TV> = IPTV 透传面（wan tagged → STB 口）；
 *   同时打开 igmp_snooping + multicast_querier，防止组播表项老化断流。
 * 应用走 LuCI 原生 uci 模块管道：uci.add/set/unset → save → apply(120, false)。 */

const T = td.T, esc = td.esc;

const LAN_DEV = 'br-lan';
/* WAN 数据面固定占用 vid2（IPTV VLAN 不得与之冲突） */
const WAN_VID = 2;
/* 具名段前缀：应用时幂等重建，关闭时整段删除 */
const SEC_LAN = 'bingo_iptv_lan', SEC_WAN = 'bingo_iptv_wan', SEC_TV = 'bingo_iptv_tv';

/* uci list 选项可能是数组也可能是空格分隔字符串，读之前归一 */
function asList(v) {
	if (Array.isArray(v)) return v.slice();
	return String(v || '').trim() ? String(v).trim().split(/\s+/) : [];
}

function findDevSid() {
	const secs = uci.sections('network', 'device');
	for (let i = 0; i < secs.length; i++)
		if (secs[i].name == LAN_DEV) return secs[i]['.name'];
	return null;
}

/* 当前 IPTV 是否已启用：存在 bingo_iptv_tv 段即启用 */
function iptvOn() {
	return uci.get('network', SEC_TV, 'vlan') != null;
}

return view.extend({
	load() {
		return L.resolveDefault(uci.load('network'), null).then(() => {
			const devSid = findDevSid();
			const ports = asList(devSid ? uci.get('network', devSid, 'ports') : []);
			const lanPorts = ports.filter(p => /^lan/.test(p));

			/* 已被其它接口占用的 LAN 口（如第二 WAN）：从机顶盒口候选中剔除 */
			const usedBy = {};
			const ifaces = uci.sections('network', 'interface');
			for (let i = 0; i < ifaces.length; i++) {
				const f = ifaces[i];
				if (f['.name'] == 'lan' || f['.name'] == 'wan' || f['.name'] == 'wan6') continue;
				const d = String(f.device || '');
				if (lanPorts.indexOf(d) > -1) usedBy[d] = f['.name'];
			}

			const tvPorts = asList(uci.get('network', SEC_TV, 'ports'));
			const stbEntry = tvPorts.find(p => p.indexOf('lan') === 0) || '';
			return {
				devSid: devSid,
				ports: ports,
				lanPorts: lanPorts,
				usedBy: usedBy,
				on: iptvOn(),
				stb: stbEntry.replace(/:.*$/, ''),
				vid: uci.get('network', SEC_TV, 'vlan') || '43',
				reuse: uci.get('network', SEC_LAN, 'reuse') == '1'
			};
		});
	},

	render(data) {
		const mkSel = (id, cur, items) => {
			const s = E('select', { id: id, 'class': 'net-i' },
				items.map(it => E('option', { value: it[0] }, [it[1]])));
			s.value = cur;
			return s;
		};
		const kv = (label, value) =>
			E('div', { 'class': 'net-f' }, [
				E('label', {}, [label]),
				E('span', { 'class': 'td-v6-val' }, [value || '—'])
			]);

		/* ---- 总开关：td-switch 点一下开/关 ---- */
		const enSel = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'id': 'iptv-en', 'aria-checked': data.on ? 'true' : 'false' });
		if (data.on) enSel.classList.add('on');

		/* ---- 机顶盒端口 ---- */
		const portItems = data.lanPorts.map(p => [p, data.usedBy[p]
			? T('%s（已作 %s 上行，不可选）', '%s (used by %s)').replace('%s', p).replace('%s', data.usedBy[p].toUpperCase())
			: p ]).filter(it => !data.usedBy[it[0]]);
		const stbSel = mkSel('iptv-stb', data.stb && portItems.some(it => it[0] == data.stb)
			? data.stb : (portItems[0] ? portItems[0][0] : ''), portItems.length ? portItems : [['', T('无可用 LAN 口', 'No LAN port available')]]);

		const modeSel = mkSel('iptv-mode', data.reuse ? 'reuse' : 'dedicated', [
			[ 'dedicated', T('机顶盒专用口（该口仅走 IPTV）', 'STB port (IPTV only)') ],
			[ 'reuse', T('上网+IPTV 复用口（保留局域网）', 'LAN + IPTV shared port') ]
		]);
		const vidIn = E('input', { id: 'iptv-vid', 'class': 'net-i', type: 'text',
			value: data.vid, placeholder: '43' });

		const modeHint = E('p', { 'class': 'td-hint' }, []);

		const settingSec = E('section', { 'class': 'td-card td-sect' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [T('机顶盒设置', 'Set-top box')])]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'iptv-stb' }, [T('机顶盒接口', 'STB port')]), stbSel]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'iptv-mode' }, [T('工作模式', 'Mode')]), modeSel]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'iptv-vid' }, [T('IPTV VLAN ID', 'IPTV VLAN ID')]), vidIn]),
			modeHint
		]);

		/* ---- 条件显隐 + 说明文字 ---- */
		const sync = () => {
			const on = enSel.classList.contains('on');
			settingSec.style.display = on ? '' : 'none';
			if (on) modeHint.textContent = modeSel.value == 'reuse'
				? T('复用口：该口保留普通局域网（untag），同时透传带 VLAN 标签的 IPTV 流量，适合接支持 VLAN 的机顶盒或下游光猫。', 'Shared port: keeps the regular LAN (untagged) and also passes tagged IPTV traffic — for VLAN-aware STBs or a downstream ONT.')
				: T('专用口：该口从局域网中移出，仅转发 IPTV 组播/单播流量，适合接普通机顶盒。', 'Dedicated port: removed from the LAN and carries IPTV traffic only — for a regular STB.');
		};
		enSel.addEventListener('click', () => { enSel.classList.toggle('on'); sync(); enSel.setAttribute('aria-checked', enSel.classList.contains('on') ? 'true' : 'false'); });
		modeSel.addEventListener('change', sync);
		sync();

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' },
			[T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));
		this._ctx = { enSel: enSel };

		return E('div', { 'class': 'td-iptv' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('IPTV', 'IPTV')]),
				E('small', {}, [T('IPTV 开关与机顶盒端口设置（光猫接 WAN 口，单线复用）。', 'IPTV switch and STB port (upstream on the WAN port).')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('IPTV 功能', 'IPTV support')])]),
				E('div', { 'class': 'net-f' }, [E('label', { 'for': 'iptv-en' }, [T('IPTV 开关', 'IPTV switch')]), enSel])
			]),
			settingSec,
			applyBtn,
			E('div', { id: 'iptv-result' })
		]);
	},

	apply() {
		const on = (this._ctx.enSel.classList.contains('on'));
		const stb = document.getElementById('iptv-stb').value;
		const reuse = document.getElementById('iptv-mode').value == 'reuse';
		const vid = String(document.getElementById('iptv-vid').value.trim());

		if (on) {
			if (!stb) {
				td.toast(T('请选择机顶盒接口', 'Select the STB port'));
				return;
			}
			if (!/^\d+$/.test(vid) || +vid < 2 || +vid > 4094) {
				td.toast(T('VLAN ID 须为 2-4094 的整数', 'VLAN ID must be 2-4094'));
				return;
			}
			if (+vid == WAN_VID) {
				td.toast(T('该 VLAN ID 与 WAN 数据面冲突，请换一个（如 43、85）', 'This VLAN ID conflicts with the WAN data plane — use another (e.g. 43, 85)'));
				return;
			}
		}

		return uci.load('network').then(() => {
			const devSid = findDevSid();
			if (!devSid) {
				td.toast(T('未找到 br-lan 设备段，无法配置', 'br-lan device section not found'));
				return;
			}

			if (on) {
				/* 具名段不存在时先建段（uci.set 对不存在的段落空且不报错） */
				for (const sec of [ SEC_LAN, SEC_WAN, SEC_TV ])
					if (!uci.get('network', sec)) uci.add('network', 'bridge-vlan', sec);

				/* br-lan 加入 wan 口（幂等） */
				const ports = asList(uci.get('network', devSid, 'ports'));
				if (ports.indexOf('wan') < 0) ports.push('wan');
				uci.set('network', devSid, 'ports', ports);

				/* LAN 数据面 vid1：LAN 口 untag（复用模式含 STB 口，专用口移出） */
				const lanVid = asList(uci.get('network', SEC_LAN, 'ports'));
				const lanPorts = ports.filter(p => /^lan/.test(p));
				uci.set('network', SEC_LAN, 'device', LAN_DEV);
				uci.set('network', SEC_LAN, 'vlan', '1');
				uci.set('network', SEC_LAN, 'reuse', reuse ? '1' : '0');
				uci.set('network', SEC_LAN, 'ports', lanPorts
					.filter(p => reuse || p != stb)
					.map(p => p + ':u*'));

				/* WAN 数据面 vid2：wan untag（PVID 归属 vid2） */
				uci.set('network', SEC_WAN, 'device', LAN_DEV);
				uci.set('network', SEC_WAN, 'vlan', String(WAN_VID));
				uci.set('network', SEC_WAN, 'ports', [ 'wan:u*' ]);

				/* IPTV 透传面：wan tagged → STB 口 */
				uci.set('network', SEC_TV, 'device', LAN_DEV);
				uci.set('network', SEC_TV, 'vlan', vid);
				uci.set('network', SEC_TV, 'ports', [ 'wan:t', stb + (reuse ? ':t' : ':u*') ]);

				/* 组播防老化：snooping + querier 常开 */
				uci.set('network', devSid, 'igmp_snooping', '1');
				uci.set('network', devSid, 'multicast_querier', '1');

				/* WAN 接口改绑 VLAN 子设备；lan 接口也必须挂 br-lan.1——
				 * bridge-vlan 启用过滤后，裸 br-lan 上的 lan 接口发出的帧无 VLAN 归属，
				 * 从 lan 口出不去（实机踩坑：ARP 收到但回不去，LAN 全断） */
				uci.set('network', 'lan', 'device', LAN_DEV + '.1');
				uci.set('network', 'wan', 'device', LAN_DEV + '.' + WAN_VID);
				uci.set('network', 'wan6', 'device', LAN_DEV + '.' + WAN_VID);
			} else {
				/* 关闭：整段还原（LuCI JS uci 模块删段用 remove，没有 delete） */
				uci.remove('network', SEC_LAN);
				uci.remove('network', SEC_WAN);
				uci.remove('network', SEC_TV);
				const ports = asList(uci.get('network', devSid, 'ports')).filter(p => p != 'wan');
				uci.set('network', devSid, 'ports', ports);
				uci.unset('network', devSid, 'igmp_snooping');
				uci.unset('network', devSid, 'multicast_querier');
				uci.set('network', 'lan', 'device', LAN_DEV);
				uci.set('network', 'wan', 'device', 'wan');
				uci.set('network', 'wan6', 'device', 'wan');
			}

			return uci.save().then(() => uci.apply(120, false)).then(() => {
				const box = document.getElementById('iptv-result');
				box.innerHTML = '<div class="alert-message info"><h4>' +
					esc(on
						? T('已保存，正在应用…应用会短暂中断 WAN 口重连；若 WAN 迟迟无法上网，可关闭 IPTV 开关恢复原绑定。', 'Saved, applying… the WAN port reconnects briefly; if WAN stays down, turn IPTV off to restore the original binding.')
						: T('已保存，正在应用…WAN 口将还原为独立绑定。', 'Saved, applying… the WAN port is restored to its own device.')) +
					'</h4></div>';
			}).catch(e => {
				td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e));
			});
		});
	}
});
