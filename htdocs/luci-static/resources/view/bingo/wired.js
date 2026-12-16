'use strict';
'require view';
'require poll';
'require rpc';
'require fs';
'require bingo.common as td';

/* 有线接口：WAN 与各 LAN 口的连接状态、协商速率与流量统计。
 * 从状态页「网络」区块迁移而来（状态页已整体移除网络区块），默认全部展开不收起。 */

const T = td.T, esc = td.esc;

/* /tmp/bingo-port-link 状态文件解析：port=epoch 行 → {port: link-up 秒}（后台守护 bingo-port-link 轮询 carrier 维护） */
const parseLink = txt => {
	const m = {};
	String(txt || '').split('\n').forEach(line => {
		const kv = line.split('=');
		if (kv.length == 2 && kv[0] && /^\d+$/.test(kv[1].trim())) m[kv[0]] = +kv[1].trim();
	});
	return m;
};

const callIf = rpc.declare({ object: 'network.interface', method: 'dump', expect: { '': {} } });
const callBuiltin = rpc.declare({ object: 'luci', method: 'getBuiltinEthernetPorts', expect: { '': {} } });
const callDevStatus = rpc.declare({ object: 'network.device', method: 'status', params: ['name'], expect: { '': {} } });

/* 端口名 → 展示名（WAN / LAN 1 / LAN 2 …） */
const portTitle = n => /^wan$/i.test(n) ? 'WAN' : /^lan(\d+)$/i.test(n) ? 'LAN ' + n.replace(/^lan/i, '') : n.toUpperCase();
/* 字节 GiB/MiB/KiB */
const fmtBytes = n => {
	n = +n || 0;
	if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GiB';
	if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MiB';
	if (n >= 1024) return (n / 1024).toFixed(0) + ' KiB';
	return n + ' B';
};
/* 数据包 G/M/K */
const fmtPkts = n => {
	n = +n || 0;
	if (n >= 1e9) return (n / 1e9).toFixed(1) + ' G';
	if (n >= 1e6) return (n / 1e6).toFixed(1) + ' M';
	if (n >= 1e3) return (n / 1e3).toFixed(1) + ' K';
	return String(n);
};
/* 连接时长：秒 → 「X天 X小时 X分钟」 */
const fmtUptime = s => {
	s = +s || 0;
	if (s <= 0) return '';
	const d = Math.floor(s / 86400);
	const h = Math.floor((s % 86400) / 3600);
	const m = Math.floor((s % 3600) / 60);
	if (d) return `${d}${T('天', 'd')} ${h}${T('小时', 'h')} ${m}${T('分钟', 'min')}`;
	if (h) return `${h}${T('小时', 'h')} ${m}${T('分钟', 'min')}`;
	return `${m}${T('分钟', 'min')}`;
};
/* 协商速率：Mbps + 全/半双工 */
const fmtRate = sp => {
	if (!sp) return '';
	const m = /^(\d+)\s*([MHG]?)[FH]?$/i.exec(String(sp).trim());
	if (!m) return String(sp);
	const n = m[1] + ' Mbps';
	const dup = /F$/i.test(sp) ? T('全双工', 'full duplex') : /H$/i.test(sp) ? T('半双工', 'half duplex') : '';
	return dup ? `${n} ${dup}` : n;
};
/* 数字掩码 → 点分十进制 */
const mask2dot = m => {
	if (m == null || m === '') return '';
	const s = String(m);
	if (s.includes('.')) return s;
	const n = +s;
	if (isNaN(n) || n < 0 || n > 32) return s;
	const bits = (~0 << (32 - n)) >>> 0;
	return [24, 16, 8, 0].map(sh => (bits >>> sh) & 255).join('.');
};
/* 协商速度分色：千兆绿 / 百兆橙 / 十兆红 */
const speedCls = p => {
	const m = p && p.speed ? /^(\d+)/.exec(String(p.speed)) : null;
	const n = m ? +m[1] : 0;
	return n >= 1000 ? 'td-speed-hi' : n >= 100 ? 'td-speed-mid' : n > 0 ? 'td-speed-lo' : '';
};

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(callIf(), {}),
			L.resolveDefault(callBuiltin(), {}),
			L.resolveDefault(callDevStatus('br-lan'), {}),
			L.resolveDefault(fs.read('/tmp/bingo-port-link'), '')
		]).then(([r, b, brlan, linkTxt]) => {
			const linkMap = parseLink(linkTxt);
			const ifs = (r.interface || []).map(i => {
				const v4 = i['ipv4-address'] || [];
				const a = v4[0] || {};
				const gw = ((i.route || []).find(rt => rt.target == '0.0.0.0') || {}).nexthop;
				return {
					interface: i.interface, up: i.up, proto: i.proto,
					device: i.device, l3_device: i.l3_device,
					addr: a.address || '', mask: a.mask,
					gw: gw || '', dns: i['dns-server'] || [],
					uptime: i.uptime
				};
			});
			const builtinPorts = ((b && b.result) || [])
				.map(p => ({ name: p.device, role: p.role }))
				.filter(p => p.name && /^(lan\d+|wan)$/i.test(p.name));
			if (!builtinPorts.length) return { ifs: ifs, ports: [], brlan: brlan };
			return Promise.all(builtinPorts.map(p => L.resolveDefault(callDevStatus(p.name), {}).then(s => ({
				name: p.name, role: p.role, title: portTitle(p.name),
				carrier: !!s.carrier, speed: s.speed || '',
				rx: (s.statistics || {}).rx_bytes, tx: (s.statistics || {}).tx_bytes,
				rxp: (s.statistics || {}).rx_packets, txp: (s.statistics || {}).tx_packets,
				linkUp: linkMap[p.name] || 0
			})))).then(ports => ({ ifs: ifs, ports: ports, brlan: brlan, linkMap: linkMap }));
		});
	},

	render(data) {
		const root = td.html(`<div class="td-wired">
			<div class="td-head"><div>
				<h1 class="td-serif">${esc(T('有线接口', 'Wired Interfaces'))}</h1>
				<p class="td-sub">${esc(T('WAN 与各 LAN 口的连接状态、协商速率与流量统计。', 'Connection status, link rate and traffic of WAN and LAN ports.'))}</p>
			</div></div>
			<section class="td-card" id="td-wired-card"></section>
		</div>`);
		this.root = root;
		this.card = root.querySelector('#td-wired-card');
		this._wrap = null;
		this._key = '';
		this.apply(data);
		/* 2s 轻量刷新收发统计/端口；10s 全量刷新接口信息（结构变化才重建） */
		poll.add(() => this.refresh(), 2);
		poll.add(() => this.load().then(d => this.apply(d)), 10);
		return root;
	},

	/* 结构键：端口名 + 接口名；变了才重建，否则只 patch */
	apply(data) {
		this._linkMap = (data && data.linkMap) || {};
		const key = [...(data.ports || []).map(p => p.name), ...(data.ifs || []).map(i => i.interface)].sort().join('|');
		if (key !== this._key) {
			this.build(data);
			this._key = key;
		} else {
			this.patch(data);
		}
	},

	/* 全量构建：端口瓦片 + 字段列表（互联网 + 每个 LAN 口一个局域网组） */
	build(data) {
		const ifs = data.ifs || [], ports = data.ports || [], brlan = data.brlan || {};
		const card = this.card;
		card.innerHTML = '';

		const CONN = { dhcp: T('自动获取地址', 'Automatic (DHCP)'), static: T('静态 IP', 'Static IP'), pppoe: T('宽带拨号', 'PPPoE'), none: T('未配置', 'Not configured') };
		const isLan = i => /^br-/.test(i.l3_device || i.device || '') || /^(lan|guest|iot)/i.test(i.interface);
		const wan = ifs.filter(i => i.interface != 'loopback' && !isLan(i));
		const lan = ifs.filter(isLan);
		const wanPorts = ports.filter(p => p.role == 'wan' || /^wan/i.test(p.name));
		const lanPorts = ports.filter(p => (p.role == 'lan' || /^lan\d+/i.test(p.name)) && p.role != 'wan');

		const field = (label, val, key) => (val != null && val !== '') ? E('div', { class: 'td-net-f' }, [
			E('dt', {}, [label]), E('dd', key ? { 'data-stat': key } : {}, [val])
		]) : null;
		const tileEl = p => E('button', {
			type: 'button', class: 'td-porttile' + (p.carrier ? ' up' : ' off'),
			'data-k': p.name, 'aria-expanded': 'true'
		}, [
			E('img', { src: `/luci-static/resources/icons/port_${p.carrier ? 'up' : 'down'}.svg`, alt: '' }),
			E('span', { class: 'td-portname' }, [p.title]),
			E('span', { class: 'td-portspeed' + (p.carrier && p.speed ? ' ' + speedCls(p) : '') }, [p.carrier && p.speed ? fmtRate(p.speed) : ''])
		]);
		const fieldsOf = (i, p, opts) => {
			const pre = (opts && opts.pre) || 'wan';
			const gw = (opts && opts.gw) || (i && i.gw) || '';
			const dns1 = (opts && opts.dns1) || (i && i.dns && i.dns[0]) || '';
			const dns2 = (opts && opts.dns2) || (i && i.dns && i.dns[1]) || '';
			const conn = (opts && opts.conn) || (i ? (CONN[i.proto] || i.proto) : '');
			const dash = (opts && opts.unplugged) ? T('--', '--') : '';
			/* 连接时长：WAN 用接口 uptime；LAN 口用物理 link 时长（每口独立统计） */
			const linkUp = (p && p.linkUp) || 0;
			const upVal = (/^wan/i.test(pre))
				? (i && i.uptime != null ? fmtUptime(i.uptime) : '')
				: (linkUp ? fmtUptime(Math.floor(Date.now() / 1000) - linkUp) : (i && i.uptime != null ? fmtUptime(i.uptime) : ''));
			return [
				field(T('连接类型', 'Connection type'), conn),
				field(T('连接时长', 'Uptime'), (opts && opts.unplugged) ? dash : upVal, pre + '-up'),
				field(T('IP地址', 'IP address'), i && i.addr ? i.addr : ''),
				field(T('子网掩码', 'Subnet mask'), i ? mask2dot(i.mask) : ''),
				field(T('网关', 'Gateway'), gw),
				field(T('主 DNS 服务器', 'Primary DNS'), dns1),
				field(T('次 DNS 服务器', 'Secondary DNS'), dns2),
				field(T('接收数据包', 'RX packets'), p && p.rxp != null ? `${fmtPkts(p.rxp)} ${T('包', 'pkts')}` : dash, pre + '-rxp'),
				field(T('发送数据包', 'TX packets'), p && p.txp != null ? `${fmtPkts(p.txp)} ${T('包', 'pkts')}` : dash, pre + '-txp'),
				field(T('接收流量', 'RX bytes'), p && p.rx != null ? fmtBytes(p.rx) : dash, pre + '-rx'),
				field(T('发送流量', 'TX bytes'), p && p.tx != null ? fmtBytes(p.tx) : dash, pre + '-tx')
			];
		};
		const group = (title, items, connected) => {
			const list = items.filter(Boolean);
			if (!list.length) return null;
			const g = E('div', { class: 'td-net-grp' + (connected ? '' : ' off') }, [E('h4', { class: 'td-net-h' }, [title])]);
			list.forEach(f => g.appendChild(f));
			return g;
		};

		const allTiles = [...wanPorts, ...lanPorts];
		const wrap = E('div', { class: 'td-net' }, []);
		if (allTiles.length)
			wrap.appendChild(E('div', { class: 'td-portstrip' }, allTiles.map(tileEl)));

		const wanIf = wan.find(i => i.interface == 'wan') || wan[0];
		const lanIf = lan.find(i => i.interface == 'lan') || lan[0];
		const wanPort = wanPorts[0];
		const lanStats = brlan && brlan.statistics;
		const lanPort = {
			speed: (lanPorts.find(p => p.carrier && p.speed) || {}).speed || '',
			rx: lanStats && lanStats.rx_bytes, tx: lanStats && lanStats.tx_bytes,
			rxp: lanStats && lanStats.rx_packets, txp: lanStats && lanStats.tx_packets
		};
		/* 默认全部展开：字段容器不加 .td-x */
		const fieldsHost = E('div', { class: 'td-net-fields' }, []);
		const wanUp = wanPort ? !!wanPort.carrier : !!(wanIf && wanIf.up);
		const lanUp = lanPorts.some(p => p.carrier) || !!(lanIf && lanIf.up);
		const wanGrp = wanIf ? group(T('互联网', 'Internet'), fieldsOf(wanIf, wanPort), wanUp) : null;
		/* 局域网网关=接口地址；DNS 跟随 LAN 配置，未配置回退 WAN 口 DNS */
		const lanDns1 = (lanIf && lanIf.dns && lanIf.dns[0]) || (wanIf && wanIf.dns && wanIf.dns[0]) || '';
		const lanDns2 = (lanIf && lanIf.dns && lanIf.dns[1]) || (wanIf && wanIf.dns && wanIf.dns[1]) || '';
		let lanGrps;
		if (lanPorts.length && lanIf) {
			lanGrps = lanPorts.map(p => {
				const connected = !!p.carrier;
				const grp = group(
					`${T('局域网', 'LAN')} · ${p.title || portTitle(p.name)}`,
					fieldsOf(lanIf, connected ? p : null, { pre: p.name, gw: lanIf.addr, dns1: lanDns1, dns2: lanDns2, conn: connected ? '' : T('未连接', 'Not connected'), unplugged: !connected }),
					connected
				);
				if (grp) grp.style.gridColumn = 'span 1';
				return grp;
			}).filter(Boolean);
		} else if (lanIf) {
			const grp = group(T('局域网', 'LAN'), fieldsOf(lanIf, lanPort, { pre: 'lan', gw: lanIf.addr, dns1: lanDns1, dns2: lanDns2 }), lanUp);
			if (grp) grp.style.gridColumn = `span ${lanPorts.length || 1}`;
			lanGrps = grp ? [grp] : [];
		} else {
			lanGrps = [];
		}
		wrap.style.setProperty('--td-n', wanPorts.length + lanPorts.length);
		if (wanGrp) { wanGrp.style.gridColumn = `1 / span ${wanPorts.length || 1}`; fieldsHost.appendChild(wanGrp); }
		lanGrps.forEach(g => fieldsHost.appendChild(g));
		wrap.appendChild(fieldsHost);

		card.appendChild(wrap);
		this._wrap = wrap;
	},

	/* 增量 patch：端口瓦片 + 收发统计（不重建 DOM） */
	patch(data) {
		const wrap = this._wrap;
		if (!wrap || !wrap.isConnected) return;
		const ports = data.ports || [];
		const wanPorts = ports.filter(p => p.role == 'wan' || /^wan/i.test(p.name));
		const lanPorts = ports.filter(p => (p.role == 'lan' || /^lan\d+/i.test(p.name)) && p.role != 'wan');
		const allTiles = [...wanPorts, ...lanPorts];
		const setStat = (key, val) => {
			const dd = wrap.querySelector(`dd[data-stat="${key}"]`);
			if (dd && dd.textContent !== String(val)) dd.textContent = String(val);
		};
		wrap.querySelectorAll('.td-porttile').forEach(tile => {
			const p = allTiles.find(x => x.name == tile.getAttribute('data-k'));
			if (p) this.patchTile(tile, p);
		});
		const wanPort = wanPorts[0];
		setStat('wan-rxp', wanPort && wanPort.rxp != null ? `${fmtPkts(wanPort.rxp)} ${T('包', 'pkts')}` : '');
		setStat('wan-txp', wanPort && wanPort.txp != null ? `${fmtPkts(wanPort.txp)} ${T('包', 'pkts')}` : '');
		setStat('wan-rx', wanPort && wanPort.rx != null ? fmtBytes(wanPort.rx) : '');
		setStat('wan-tx', wanPort && wanPort.tx != null ? fmtBytes(wanPort.tx) : '');
		lanPorts.forEach(p => {
			const dash = p.carrier ? '' : T('--', '--');
			setStat(p.name + '-rxp', p.carrier && p.rxp != null ? `${fmtPkts(p.rxp)} ${T('包', 'pkts')}` : dash);
			setStat(p.name + '-txp', p.carrier && p.txp != null ? `${fmtPkts(p.txp)} ${T('包', 'pkts')}` : dash);
			setStat(p.name + '-rx', p.carrier && p.rx != null ? fmtBytes(p.rx) : dash);
			setStat(p.name + '-tx', p.carrier && p.tx != null ? fmtBytes(p.tx) : dash);
		});
	},

	/* 单个端口瓦片 patch（carrier/速率/标题） */
	patchTile(tile, p) {
		tile.classList.toggle('up', !!p.carrier);
		tile.classList.toggle('off', !p.carrier);
		const spEl = tile.querySelector('.td-portspeed');
		if (spEl) {
			const v = p.carrier && p.speed ? fmtRate(p.speed) : '';
			if (spEl.textContent !== v) spEl.textContent = v;
			spEl.className = 'td-portspeed' + (p.carrier && p.speed ? ' ' + speedCls(p) : '');
		}
	},

	/* 2s 轻量刷新：端口瓦片 + 收发统计（只查端口状态，不查接口） */
	refresh() {
		const wrap = this._wrap;
		if (!wrap || !wrap.isConnected) return;
		const names = [...wrap.querySelectorAll('.td-porttile')].map(t => t.getAttribute('data-k')).filter(Boolean);
		if (!names.length) return;
		Promise.all(names.map(n => L.resolveDefault(callDevStatus(n), {}))).then(stats => {
			if (!wrap.isConnected) return;
			stats.forEach((s, idx) => {
				const k = names[idx], st = s.statistics || {}, carrier = !!s.carrier;
				const tile = wrap.querySelector(`.td-porttile[data-k="${k}"]`);
				if (tile) this.patchTile(tile, { carrier: carrier, speed: s.speed || '', rx: st.rx_bytes, tx: st.tx_bytes, rxp: st.rx_packets, txp: st.tx_packets });
				const dash = carrier ? '' : T('--', '--');
				const setStat = (key, val) => { const dd = wrap.querySelector(`dd[data-stat="${key}"]`); if (dd && dd.textContent !== String(val)) dd.textContent = String(val); };
				setStat(k + '-rxp', carrier && st.rx_packets != null ? `${fmtPkts(st.rx_packets)} ${T('包', 'pkts')}` : dash);
				setStat(k + '-txp', carrier && st.tx_packets != null ? `${fmtPkts(st.tx_packets)} ${T('包', 'pkts')}` : dash);
				setStat(k + '-rx', carrier && st.rx_bytes != null ? fmtBytes(st.rx_bytes) : dash);
				setStat(k + '-tx', carrier && st.tx_bytes != null ? fmtBytes(st.tx_bytes) : dash);
				/* LAN 口连接时长实时增长（WAN 口沿用接口 uptime，随 10s 全量刷新更新） */
				const lu = (this._linkMap || {})[k];
				if (lu && !/^wan/i.test(k)) setStat(k + '-up', fmtUptime(Math.floor(Date.now() / 1000) - lu));
			});
		});
	},

	handleSave: null, handleSaveApply: null, handleReset: null
});