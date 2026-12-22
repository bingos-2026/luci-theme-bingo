'use strict';
'require baseclass';
'require uci';
'require bingo.common as td';

/*
 * Plain status by default. Native LuCI status blocks (interfaces, Wi-Fi, overview) list every
 * field they know; this marks the engineering ones (MAC, BSSID, packet counts, MCS, noise, ...)
 * as .td-x and gives their section a "Details" button. Nothing is removed: one click shows all.
 * Labels are matched through LuCI's own translations, so it works in every language.
 * Runs in the browser only, after each re-render of #view; the router does no extra work.
 */

const T = td.T, icon = td.icon;
/* 频段口径跟 common.js 的 bandFull 一致（独立出现时带「频段」）；
 * 真实频率（如「信道 13 · 2.472 GHz」）里的 GHz 是单位，保留。 */
const BAND = {
	'2g': T('2.4G 频段', '2.4 GHz'), '5g': T('5G 频段', '5 GHz'),
	'6g': T('6G 频段', '6 GHz'), '60g': T('60G 频段', '60 GHz'),
};
let W;

function words(list) { return new Set(list.map(s => _(s))); }

function dict() {
	return W ??= {
		item: words([ 'MAC', 'MAC address', 'BSSID', 'Mode', 'RX', 'TX', 'Gateway', 'DNS', 'Expires', 'Device', 'Type',
		              'Tx-Power', 'Noise', 'Country', 'Prefix Delegated' ]),
		drop: words([ 'Associations' ]),   // 彻底移除：无线卡片「在线无线终端 / 关联数」不显示
		v6: words([ 'IPv6', 'IPv6-PD' ]),          // hidden only when the same list already has an IPv4 address
		v4: words([ 'IPv4', 'Address' ]),
		row: words([ 'Architecture', 'Target Platform', 'Kernel Version', 'Load Average', 'Buffered', 'Cached' ]),
		col: words([ 'MAC address', 'DUID' ]),
		host: words([ 'Host', 'Hostname' ]),
		fw: _('Firmware Version'),
		temp: words([ 'Temperature' ]),
		noise: new RegExp(`\\s*/\\s*${_('Noise')}\\s*$`)   // the "Signal / Noise" header
	};
}

/* Wrap the part of a direct text child that matches re (or its first group) in .td-x. */
function fold(el, re) {
	for (const n of el.childNodes) {
		const m = n.nodeType == 3 && re.exec(n.data);
		if (!m) continue;
		const part = m[1] ?? m[0];
		const mid = n.splitText(m.index + m[0].indexOf(part));
		mid.splitText(part.length);
		const s = E('span', { class: 'td-x' });
		mid.replaceWith(s);
		s.append(mid);
		return s;
	}
}

function hide(el) {
	el.classList.add('td-x');
	return el;
}

const shown = n => n.nodeType == 1 && n.matches('span.nowrap') && !n.classList.contains('td-x');

/* L.itemlist() output: <span.nowrap><strong>Label: </strong>value</span>, separated by " | " or <br>. */
function list(box, w) {
	const nodes = [ ...box.childNodes ];
	const items = nodes.filter(n => n.nodeType == 1 && n.matches('span.nowrap'));
	const label = e => e.firstChild?.nodeName == 'STRONG' ? e.firstChild.textContent.replace(/:\s*$/, '') : '';
	const has4 = items.some(e => w.v4.has(label(e)));

	items.forEach(e => {
		const l = label(e);
		const val = l ? e.textContent.trim().slice(l.length).replace(/^[:：]\s*/, '') : '';
		if (l && w.drop.has(l)) {
			const b = e.closest('.ifacebadge');
			if (b && /^\d+$/.test(val)) b.dataset.assoc = val;   /* 关联数先记下，供无线卡片「N 在线」徽章 */
			e.remove();                                          /* 彻底移除：在线无线终端 / 关联数不显示 */
		}
		else if (l && /^[-–—]$/.test(val)) hide(e);       /* 「关联数: -」这类空值不占行 */
		else if (w.item.has(l) || (has4 && w.v6.has(l))) hide(e);
		else if (l) fold(e, /\s+\([^()]*\)\s*$/);   // "149 (5.745 GHz)", "WPA2 PSK (CCMP)"
	});

	/* A separator goes with the item before it, and also when nothing visible follows. */
	let prev = null;
	nodes.forEach((n, i) => {
		if (items.includes(n)) return void (prev = n);
		if (!prev || (shown(prev) && nodes.slice(i + 1).some(shown))) return;
		if (n.nodeType == 3) { const s = E('span', { class: 'td-x' }); n.replaceWith(s); s.append(n); }
		else if (n.nodeType == 1) hide(n);
	});

	const badge = box.closest('.ifacebadge');
	if (badge && items.length && !items.some(shown)) hide(badge);
}

function scan(view) {
	const w = dict(), out = [];
	const mark = el => el && out.push(el);

	/* 增量刷新①：stock 轮询降频到 ≥15s（L.Poll 包装，标签页隐藏时 LuCI 自动暂停） */
	if (L.Poll && !L.Poll.__tdPatched) {
		const add = L.Poll.add;
		L.Poll.add = (fn, period) => add.call(L.Poll, fn, Math.max(Number(period) || 0, 15));
		L.Poll.__tdPatched = true;
	}

	new Set([ ...view.querySelectorAll('span.nowrap') ].map(e => e.parentNode)).forEach(box => box.closest('.cbi-tooltip') || list(box, w));
	view.querySelectorAll('span.nowrap.td-x, .ifacebadge.td-x').forEach(mark);

	/* two-column status tables (overview): fold whole rows */
	view.querySelectorAll('.tr').forEach(tr => {
		const c = tr.children;
		if (c.length != 2) return;
		const k = c[0].textContent.trim();
		if (w.row.has(k)) mark(hide(tr));
		else if (k == w.fw) {
			/* 版本串形如「BingOS_WR_V202612142124 / LuCI …」时第二个 token 是斜杠，
			 * 旧正则把它当版本号留在外面 → 折叠后行尾悬空一个「/」。 */
			const v = c[1].textContent;
			mark(fold(c[1], /\s+\/[\s\S]*$/.test(v) ? /\s+\/[\s\S]*$/ : /^\S+\s+\S+(\s.+)$/s));
		}
	});

	/* ---- 状态页：温度去重、时长中文化、无线 radio 名换成人话 ---- */

	/* 温度串由提供方拼装，形如「CPU: 68.0°C, WiFi: 56°C 56°C」：
	 * 两个 Wi-Fi 温度既没标频段、又重复了一次。这里重排成「CPU 68℃ · Wi-Fi 56℃」。 */
	view.querySelectorAll('.tr').forEach(tr => {
		const c = tr.children;
		if (c.length != 2 || !w.temp.has(c[0].textContent.trim())) return;
		const v = c[1].textContent;
		const cpu = /CPU\s*[: ]\s*([\d.]+)\s*°C/i.exec(v);
		const rest = [...v.matchAll(/([\d.]+)\s*°C/g)].map(m => m[1]).slice(cpu ? 1 : 0);
		const uniq = [ ...new Set(rest) ];
		const parts = [];
		if (cpu) parts.push(`CPU ${cpu[1]}℃`);
		if (uniq.length) parts.push(`Wi-Fi ${uniq.join(' / ')}℃`);
		if (parts.length) c[1].textContent = parts.join(' · ');
		/* 最高温度 ≥75℃：值标橙 + 一句提示（色 + 文字双重编码，不只靠颜色） */
		const maxT = Math.max(0, ...parts.join(' ').match(/[\d.]+/g)?.map(Number) || []);
		if (maxT >= 75) {
			c[1].classList.add('td-hot');
			c[1].title = T('温度偏高：检查散热与摆放位置', 'Running hot — check airflow and placement');
		}
	});

	/* 中文环境下把「13h 3m 29s」「2d 4h」换成人话；英文环境不动 */
	if ((document.documentElement.lang || '').startsWith('zh')) {
		const human = t => t.replace(/(?:(\d+)\s*d\s*)?(?:(\d+)\s*h\s*)?(?:(\d+)\s*m\s*)?(\d+)\s*s\b/g,
			(m, d, h, mi, sec) => {
				const p = [];
				if (d && d != '0') p.push(`${d} 天`);      /* 0 天 / 0 小时不写出来 */
				if (h && h != '0') p.push(`${h} 小时`);
				if (mi && mi != '0') p.push(`${mi} 分`);
				if (!p.length) p.push(`${sec} 秒`);
				return p.join(' ');
			});
		/* 走文本节点：「已连接: 13h 2m 49s」这种时长挂在带子元素的 span 里，
		 * 按元素处理会漏掉，而整串重写又会冲掉已折叠的 .td-x 结构 */
		const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT, {
			acceptNode: n => /\d\s*h\s*\d+\s*m/.test(n.data) && !n.parentElement.closest('script,style')
				? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
		});
		for (let n = walker.nextNode(); n; n = walker.nextNode()) n.data = human(n.data);
	}

	/* 区块标题与查找工具（网络卡片 / DHCP 租约 / 无线用途共用） */
	const titleOf = s => ((s.querySelector('h3,h2,legend') || {}).textContent || '').trim();
	const hasTitle = (s, list) => list.some(t => titleOf(s).startsWith(t));
	const secs = () => [ ...view.querySelectorAll('.cbi-section') ];

	/* 状态页「网络」区块：不再整体移除——由下方状态卡接管（概览四格 + 接口状态卡，
	 * 卡片挂在区块 .cbi-section 内、内容容器之前，stock 内容隐藏保留标题） */

	/* 已分配的 DHCP 租约：设备页有完整列表，状态页不再重复 */
	secs().filter(s => /租约|Lease/i.test(titleOf(s))).forEach(s => s.remove());
	/* 独立「端口状态」区块已并入「有线接口」页（端口图标条 + 详情行 + hover 统计），原区块删除 */
	secs().filter(s => /端口状态|Port status/i.test(titleOf(s))).forEach(s => s.remove());

	/* 状态页「无线」区块：保留，由下方「无线用途标注」块加用途小字（详情仍在「无线接口」页） */

	/* ---- 状态页：存储区块进度条颜色预警（>85% 黄、>95% 红）---- */
	{
		const storageSec = secs().find(s => hasTitle(s, [ ...words([ 'Storage' ]) ]));
		if (storageSec) {
			storageSec.querySelectorAll('.cbi-progressbar').forEach(pg => {
				const fill = pg.querySelector(':scope > div');
				if (!fill) return;
				const pct = parseFloat(fill.style.width);
				if (isNaN(pct)) return;
				if (pct >= 95) pg.classList.add('td-pc-crit');
				else if (pct >= 85) pg.classList.add('td-pc-warn');
			});
		}
	}

	/* ---- 状态页：设备 MAC 补到「系统」区块（从 br-lan device status 取）---- */
	{
		const devStatus = L.rpc.declare({ object: 'network.device', method: 'status', params: [ 'name' ] });
		L.resolveDefault(devStatus('br-lan'), {}).then(d => {
			if (!view.isConnected) return;
			const mac = d && d.macaddr;
			const sys = [ ...view.querySelectorAll('.cbi-section') ]
				.find(s => /^(系统|System)/.test((((s.querySelector('h3,h2') || {}).textContent) || '').trim()));
			const table = sys && sys.querySelector('.table');
			if (!mac || !table || table.querySelector('.td-mac-row')) return;
			table.appendChild(E('tr', { class: 'tr td-mac-row' }, [
				E('td', { class: 'td left', width: '33%' }, [ T('设备 MAC', 'MAC address') ]),
				E('td', { class: 'td left' }, [ mac ])
			]));
		});
	}

		/* ---- 状态页：设备概览四格 + 接口状态卡（挂进 stock「网络」区块，增量刷新） ----
	 * stock 轮询只替换每个 include 的内容容器（dom.content），#view 与 .cbi-section 都不重建。
	 * 卡片容器 #td-status 挂在「网络」区块 .cbi-section 内、内容容器 body 之前：
	 * 结构只在「端口/接口清单变化」时重建，其余只改变化的文字节点；轮询频率已由
	 * scan 顶部的 L.Poll 补丁抬到 ≥15s，页面不可见时 LuCI 自动暂停。 */
	{
		const netSec = secs().find(s => hasTitle(s, [ ...words([ 'Network' ]) ]));
		/* 注意：不能用 /^(网络)\b/ 这类正则匹配——标题是「网络详情」，\b 在两个 CJK 字符间不成立，永远匹配失败（真机实锤） */
		if (netSec) {
		const statOf = re => {
			const row = [ ...view.querySelectorAll('.tr') ]
				.find(tr => tr.children.length == 2 && re.test(tr.children[0].textContent.trim()));
			return row ? row.children[1].textContent.trim() : '';
		};
		const cpuTxt = statOf(/CPU\s*使用率|CPU usage/i);
		const memPb = view.querySelector('.cbi-progressbar[title]');
		const memUsed = memPb ? parseInt((/\((\d+)%\)/.exec(memPb.getAttribute('title')) || [])[1], 10) : NaN;
		const upTxt = statOf(/已运行时长|Uptime/i);

		const CONN = {
			dhcp: T('自动获取地址', 'Automatic (DHCP)'), static: T('静态 IP', 'Static IP'),
			pppoe: T('宽带拨号', 'PPPoE'), none: T('未配置', 'Not configured')
		};
		const title = n => /^wan$/i.test(n) ? 'WAN' : /^lan(\d+)$/i.test(n) ? 'LAN ' + n.replace(/^lan/i, '') : String(n).toUpperCase();
		const pretty = n => /^lan$/i.test(n) ? T('局域网', 'LAN')
			: /^guest$/i.test(n) ? T('访客网络', 'Guest')
				: /^iot/i.test(n) ? T('智能设备', 'IoT')
					: /^wan6$/i.test(n) ? 'IPv6' : String(n).toUpperCase();
		const dur = s => {
			s = Math.max(0, Math.floor(+s || 0));
			const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
			return [ d ? `${d} 天` : '', h ? `${h} 小时` : '', (m || (!d && !h)) ? `${m} 分` : '' ].filter(Boolean).join(' ');
		};
		const bytes = n => {
			n = +n || 0;
			if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GiB';
			if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MiB';
			if (n >= 1024) return (n / 1024).toFixed(0) + ' KiB';
			return n + ' B';
		};
		const rate = sp => {
			if (!sp) return '';
			const m = /^(\d+)\s*([MHG]?)[FH]?$/i.exec(String(sp).trim());
			if (!m) return String(sp);
			const dup = /F$/i.test(sp) ? T('全双工', 'full duplex') : /H$/i.test(sp) ? T('半双工', 'half duplex') : '';
			return m[1] + ' Mbps' + (dup ? ' ' + dup : '');
		};

		/* 已分配的 DHCP 租约：设备页有完整列表，状态页不再重复（按标题正则判定） */
		[ ...view.querySelectorAll('.cbi-section') ]
			.filter(s => /租约|Lease/i.test(((s.querySelector('h3,h2') || {}).textContent || '').trim()))
			.forEach(s => s.remove());

		/* 容器：挂在 stock「网络」区块的内容容器之前——stock 轮询只重建 body，#td-status 跨轮询存活。
		 * body 定位必须排除自己（重入扫描时 host 已是 netSec 的第一个 div，被误当 body 藏掉就「字段全有但页面空」）。 */
		let host = document.getElementById('td-status');
		const sbody = netSec.querySelector(':scope > div:not(#td-status)');
		if (!host) {
			host = E('div', { id: 'td-status' });
			if (sbody) netSec.insertBefore(host, sbody);
			else netSec.appendChild(host);
		}
		/* stock 轮询每次重建 body——隐藏必须每次扫描重做（幂等），只做一次会复活（真机实锤） */
		if (sbody) sbody.style.display = 'none';

		let builtKey = '', nodes = null;

		const build = data => {
			nodes = { ovw: [], rows: new Map(), tiles: new Map(), foot: null };
			const grid = E('div', { class: 'td-ovw' });
			data.ovw.forEach(o => {
				const cell = E('div', { class: 'td-ovw-i' }, [ E('b', {}, [ o.v ]), E('span', {}, [ o.k ]) ]);
				nodes.ovw.push(cell.querySelector('b'));
				grid.appendChild(cell);
			});

			const card = E('div', {});

			if (data.ports.length) {
				const legend = E('div', { class: 'td-net-legend' }, [
					E('i', { class: 'td-led ok' }), E('span', {}, [ T('已连接', 'Connected') ]),
					E('i', { class: 'td-led' }), E('span', {}, [ T('未连接', 'Not connected') ])
				]);
				const strip = E('div', { class: 'td-portstrip' });
				data.ports.forEach(p => {
					const b = E('button', { type: 'button', class: 'td-porttile' + (p.up ? ' up' : ' off'), 'data-k': p.name, 'aria-expanded': 'true' }, [
						E('img', { src: `/luci-static/resources/icons/port_${p.up ? 'up' : 'down'}.svg`, alt: '' }),
						E('span', {}, [ p.title ]), E('i', { class: 'td-led' })
					]);
					nodes.tiles.set(p.name, b);
					strip.appendChild(b);
				});
				card.appendChild(legend);
				card.appendChild(strip);
			}

			[ [ T('互联网', 'Internet'), data.wan ], [ T('局域网', 'LAN'), data.lan ] ].forEach(([ label, rows ]) => {
				if (!rows.length) return;
				card.appendChild(E('h4', { class: 'td-st-h' }, [ label ]));
				rows.forEach(r => {
					const row = E('div', { class: 'td-net-row' + (r.up ? ' up' : ' off') + ' open', 'data-k': r.key || '' }, [
						E('i', { class: 'td-led' }),
						E('div', {}, [ E('dt', {}, [ r.name, r.tag ? E('em', {}, [ r.tag ]) : '' ]), E('dd', {}, [ r.detail ]) ]),
						E('span', { class: 'td-io' }, [ r.io || '' ])
					]);
					nodes.rows.set(r.uid, {
						row, tag: row.querySelector('em'), dd: row.querySelector('dd'), io: row.querySelector('.td-io')
					});
					card.appendChild(row);
				});
			});

			if (data.conns) {
				nodes.foot = E('p', { class: 'td-st-foot' }, [ T('活动连接 ', 'Connections ') + data.conns ]);
				card.appendChild(nodes.foot);
			}

			host.replaceChildren(grid, card);
			host.title = upTxt ? T('已运行 ', 'Up ') + upTxt : '';
		};

		/* 只改有变化的文字（相同就跳过，避免布局抖动） */
		const patch = data => {
			const set = (el, v) => { if (el && el.textContent !== String(v)) el.textContent = String(v); };
			data.ovw.forEach((o, i) => set(nodes.ovw[i], o.v));
			data.ports.forEach(p => {
				const t = nodes.tiles.get(p.name);
				if (!t) return;
				t.classList.toggle('up', p.up);
				t.classList.toggle('off', !p.up);
				const img = t.querySelector('img');
				const src = `/luci-static/resources/icons/port_${p.up ? 'up' : 'down'}.svg`;
				if (img && !img.src.endsWith(src)) img.src = src;
			});
			[ ...data.wan, ...data.lan ].forEach(r => {
				const n = nodes.rows.get(r.uid);
				if (!n) return;
				n.row.classList.toggle('up', r.up);
				n.row.classList.toggle('off', !r.up);
				if (r.tag) { if (!n.tag) n.row.querySelector('dt').appendChild(E('em', {}, [ r.tag ])); else set(n.tag, r.tag); }
				else if (n.tag) n.tag.remove();
				set(n.dd, r.detail);
				set(n.io, r.io || '');
			});
			if (nodes.foot) set(nodes.foot, T('活动连接 ', 'Connections ') + (data.conns || ''));
			host.title = upTxt ? T('已运行 ', 'Up ') + upTxt : '';
		};

		const st = L.rpc.declare({ object: 'network.device', method: 'status', params: [ 'name' ] });
		const builtin = L.rpc.declare({ object: 'luci', method: 'getBuiltinEthernetPorts' });
		const ifDump = L.rpc.declare({ object: 'network.interface', method: 'dump' });
		const conntrack = L.rpc.declare({ object: 'luci', method: 'getConntrackList', expect: { result: [] } });

		const collect = () => {
			const domNames = [ ...view.querySelectorAll('.ifacebox') ]
				.map(b => ((b.querySelector('.ifacebox-head') || {}).textContent || '').trim().split(/\s+/)[0])
				.filter(n => /^(lan\d+|wan)$/i.test(n));

			return Promise.all([
				L.resolveDefault(ifDump(), {}),
				L.resolveDefault(builtin(), {}),
				L.resolveDefault(Promise.resolve().then(() => td.clients()), null),
				L.resolveDefault(conntrack(), null)
			]).then(([ ir, br, clients, cts ]) => {
				const list = (((br || {}).result) || []).map(p => ({ name: p.device, role: p.role }))
					.filter(p => p.name && /^(lan\d+|wan)$/i.test(p.name));
				const use = list.length ? list : domNames.map(n => ({ name: n, role: /^wan/i.test(n) ? 'wan' : 'lan' }));

				return Promise.all(use.map(p => L.resolveDefault(st(p.name), {}).then(s => ({
					name: p.name, role: p.role, title: title(p.name),
					carrier: !!s.carrier, speed: s.speed || '',
					rx: (s.statistics || {}).rx_bytes, tx: (s.statistics || {}).tx_bytes
				})))).then(ports => {
					const ifs = ((ir || {}).interface || []).map(i => ({
						interface: i.interface, up: i.up, proto: i.proto,
						device: i.device, l3_device: i.l3_device,
						addr: (i['ipv4-address'] || []).map(a => `${a.address}/${a.mask}`),
						uptime: i.uptime
					}));
					const portOf = i => ports.find(p => p.name == (i.l3_device || i.device) || p.name == i.device);
					const isLan = i => /^br-/.test(i.l3_device || i.device || '') || /^(lan|guest|iot)/i.test(i.interface);
					const wanIf = ifs.filter(i => i.interface != 'loopback' && !isLan(i));
					const lanIf = ifs.filter(isLan);
					const wanPorts = ports.filter(p => p.role == 'wan' || /^wan/i.test(p.name));
					const lanPorts = ports.filter(p => /^lan\d+/i.test(p.name) && p.role != 'wan');

					const ifaceRow = i => {
						const p = portOf(i);
						return {
							uid: 'if-' + i.interface, key: p ? p.name : '', name: pretty(i.interface), up: !!i.up,
							tag: p && p.speed ? rate(p.speed) : '',
							detail: [ i.up ? T('已连接', 'Connected') : T('未连接', 'Disconnected'),
								CONN[i.proto] || i.proto, (i.addr || [])[0] || '',
								i.up && i.uptime ? dur(i.uptime) : '' ].filter(Boolean).join(' · '),
							io: p && p.carrier && (p.rx || p.tx) ? `▲ ${bytes(p.rx)} ▼ ${bytes(p.tx)}` : ''
						};
					};
					const portRow = p => ({
						uid: 'pt-' + p.name, key: p.name, name: p.title, up: p.carrier,
						tag: p.speed ? rate(p.speed) : '',
						detail: p.carrier ? T('已连接', 'Connected') : T('未接网线', 'Unplugged'),
						io: p.carrier && (p.rx || p.tx) ? `▲ ${bytes(p.rx)} ▼ ${bytes(p.tx)}` : ''
					});

					const wan = wanIf.length ? wanIf.map(ifaceRow) : wanPorts.map(portRow);
					const lan = lanIf.map(ifaceRow).concat(lanPorts.map(portRow));

					const ctN = Array.isArray(cts) ? cts.length : 0;
					return {
						ovw: [
							{ k: T('CPU 使用率', 'CPU'), v: cpuTxt || '—' },
							{ k: T('剩余内存', 'Free memory'), v: isNaN(memUsed) ? '—' : (100 - memUsed) + '%' },
							{ k: T('当前连接数', 'Connections'), v: ctN || (String(statOf(/活动连接|Connections/i)).match(/^\d+/) || [ '—' ])[0] },
							{ k: T('在线设备', 'Online'), v: clients ? String(clients.length) : '—' }
						],
						ports, wan, lan, conns: ctN || (String(statOf(/活动连接|Connections/i)).match(/^\d+/) || [ '—' ])[0]
					};
				});
			});
		};

		collect().then(data => {
			if (!host.isConnected) return;
			const key = [ ...data.ports.map(p => p.name), ...data.wan.map(r => r.uid), ...data.lan.map(r => r.uid) ].join('|');
			if (key !== builtKey || !nodes) { build(data); builtKey = key; }
			else patch(data);
		});
		}
	}

	/* ---- 状态页：每个无线接口用小字标注用途（家庭用户看的是「这条 Wi-Fi 干什么用的」） ---- */
	{
		const wifiSec = secs().find(s => hasTitle(s, [ ...words([ 'Wireless' ]) ]));
		if (wifiSec) {
			/* 优先按 uci 里的段名认（用户改了 SSID 也能认对），读不到就按命名兜底 */
			const guest = new Set(), iot = new Set();
			try {
				[ 'wifi_guest2g', 'wifi_guest5g' ].forEach(k => { const v = uci.get('wireless', k, 'ssid'); if (v) guest.add(v); });
				[ 'wifi_iot', 'wifi_iot2g' ].forEach(k => { const v = uci.get('wireless', k, 'ssid'); if (v) iot.add(v); });
			} catch (e) { /* 状态页没有 uci 读权限时走命名兜底 */ }

			wifiSec.querySelectorAll('.ifacebadge').forEach(badge => {
				if (badge.querySelector('.td-iface-use')) return;
				/* 从「SSID: xxx」那一行取名字；整段 textContent 会连后面的「模式:」一起吃进来 */
				let ssid = '';
				badge.querySelectorAll('span.nowrap').forEach(sp => {
					const k = sp.querySelector('strong');
					if (k && /^SSID\b/i.test(k.textContent.trim())) ssid = sp.textContent.replace(k.textContent, '').trim();
				});
				const use = (guest.has(ssid) || /guest|访客/i.test(ssid))
					? T('访客网络 · 与家里网络隔离', 'Guest network · isolated')
					: (iot.has(ssid) || /iot|智能/i.test(ssid))
						? T('智能设备专用', 'IoT devices only')
						: T('主 Wi-Fi · 自家设备连接', 'Main Wi-Fi · your devices');
				/* 挂到内容列里、跟在「关联数」后面一行，别当 badge 的第二个 flex 子项——
				 * 那样会挤到右边把 SSID 和小字一起截断（375 实测） */
				const holder = badge.querySelector(':scope > span') || badge;
				holder.appendChild(E('span', { class: 'td-iface-use' }, [ use ]));
			});
		}
	}

	/* device tables (clients, leases): MAC / DUID columns, host suffixes and addresses, Wi-Fi rate details, noise.
	 * Tables without a host column (neighbours, device config) are about those addresses, so they stay. */
	const named = new Set([ ...view.querySelectorAll('.th') ].filter(th => w.host.has(th.textContent.trim())).map(th => th.closest('.table')));
	view.querySelectorAll('.th').forEach(th => named.has(th.closest('.table')) && w.col.has(th.textContent.trim()) ? mark(hide(th)) : mark(fold(th, w.noise)));
	view.querySelectorAll('.td[data-title]').forEach(c => {
		const t = c.getAttribute('data-title');
		if (w.col.has(t)) return named.has(c.closest('.table')) && mark(hide(c));
		if (w.noise.test(t)) c.setAttribute('data-title', t.replace(w.noise, ''));   // label of the phone layout
		if (!w.host.has(t)) return;
		c.querySelectorAll('.hide-xs').forEach(e => mark(hide(e)));
		mark(fold(c, /\s+\([^()]*\)\s*$/));
		mark(fold(c, /^[^\s.:]*[a-z][^\s.:]*(\.[a-z][\w.-]*)/i));   // "Pixel.lan" -> "Pixel"; IPs stay
	});
	view.querySelectorAll('.assoclist .td > span:not(.ifacebadge) > span').forEach(s => mark(fold(s, /,\s.*$/s)));
	view.querySelectorAll('[data-noise] > span').forEach(s => mark(fold(s, /\/-?\d+/)));
	view.querySelectorAll('.assoclist .ifacebadge[data-ssid]').forEach(mark);

	/* an empty secondary device table (e.g. no DHCPv6 leases) folds away with its title */
	view.querySelectorAll('.table .placeholder').forEach(p => {
		const t = p.closest('.table'), h = t.previousElementSibling;
		if (named.has(t) && h?.matches('h3') && h != head(t)[1]) { mark(hide(t)); hide(h); }
	});

	/* radio rows on the Wi-Fi page: "5 GHz" instead of the chipset name */
	view.querySelectorAll('[data-sid] [data-name=_stat] big > strong').forEach(s => {
		if (s.querySelector('.td-y')) return;
		const b = BAND[uci.get('wireless', s.closest('[data-sid]').getAttribute('data-sid'), 'band')];
		if (!b) return;
		s.replaceChildren(E('span', { class: 'td-x' }, s.textContent), E('span', { class: 'td-y' }, b));
		mark(s);
	});

	/* long section help (DHCP, firewall, ...) folds behind "说明" instead of a wall of text above the form */
	view.querySelectorAll('.cbi-section-descr').forEach(d => {
		if (d.parentNode.matches('details') || d.textContent.trim().length <= 160) return;
		const box = E('details', { class: 'td-desc' }, E('summary', {}, [ T('说明', 'Help'), td.html(icon('chev')) ]));
		d.replaceWith(box);
		box.append(d);
	});

	out.forEach(arm);
}

/* The section an element belongs to, and the heading that carries its Details button. */
function head(el) {
	let sec = el.closest('.cbi-section');
	if (sec)
		return [ sec, sec.querySelector(':scope > h3') ?? sec.querySelector('h3') ];
	sec = el.closest('table');
	return [ sec, sec?.previousElementSibling?.matches('h3') ? sec.previousElementSibling : null ];
}

function arm(el) {
	const [ sec, h ] = head(el);
	if (!h) return;

	sec.classList.add('td-sec');
	if (h.querySelector('.td-detail')) return;

	const btn = E('button', { type: 'button', class: 'td-detail' });
	const paint = open => {
		btn.setAttribute('aria-expanded', open);
		btn.innerHTML = `${T(open ? '收起' : '详情', open ? 'Less' : 'Details')}${icon('chev')}`;
	};
	btn.addEventListener('click', () => paint(flip(sec)));
	paint(sec.classList.contains('td-open'));
	h.classList.add('td-sec-h');
	h.append(btn);
}

/* Open or close a section. Opening: the box eases to its new height while the details fade in.
 * Closing mirrors it: the details fade out first, then the box settles, so nothing jumps at the end.
 * Returns the new state. */
function flip(sec) {
	sec._end?.();
	const open = !sec.classList.contains('td-open'), ms = td.motion('base');
	if (!ms) return sec.classList.toggle('td-open', open);

	let timer, anim;
	const end = sec._end = () => {
		sec._end = null;
		clearTimeout(timer);
		anim?.cancel();
		sec.style.overflow = '';
		sec.classList.remove('td-showing', 'td-hiding');
		sec.classList.toggle('td-open', open);
	};
	/* Cells that stay, and whatever sits below the tables, glide from where they were instead of jumping
	 * when the lines and columns around them come or go. A cell is anchored where its content sits:
	 * left, and middle in a table row or top when stacked on phones. */
	const settle = () => {
		const easing = getComputedStyle(sec).getPropertyValue('--ease').trim(), from = sec.offsetHeight;
		const rows = [ ...sec.querySelectorAll('.th,.td'), ...[ ...sec.children ].filter(c => !c.querySelector('.td')) ];
		const at = r => { const b = r.getBoundingClientRect(); return b.height ? [ b.left, b.top + (getComputedStyle(r).display == 'table-cell' ? b.height / 2 : 0) ] : null };
		const was = rows.map(at);
		sec.classList.remove('td-hiding');
		sec.classList.toggle('td-open', open);
		sec.classList.add('td-showing');
		anim = sec.animate({ height: [ `${from}px`, `${sec.offsetHeight}px` ] }, { duration: ms, fill: 'forwards', easing });
		if (getComputedStyle(sec).display != 'table') sec.style.overflow = 'hidden';   // a table only ever shrinks: its rows ease shorter
		rows.forEach((r, i) => {
			const now = at(r), dx = was[i] && now && was[i][0] - now[0], dy = was[i] && now && was[i][1] - now[1];
			if (Math.abs(dx) + Math.abs(dy) > 1) r.animate({ transform: [ `translate(${dx}px,${dy}px)`, 'none' ] }, { duration: ms, easing });
		});
		timer = setTimeout(end, ms);
	};

	if (open) settle();
	else { sec.classList.add('td-hiding'); timer = setTimeout(settle, td.motion('fast')); }
	return open;
}

return baseclass.extend({
	__init__() {
		const view = document.getElementById('view');
		/* the theme's own pages are already plain; the home page repaints every 2 s and need not be rescanned */
		if (!view || /^admin-(home|clients|apps|system-appearance)$/.test(document.body.dataset.page || '')) return;
		let queued = false;
		const run = () => {
			queued = false;
			scan(view);
		};
		/* 合并但不丢弃：原去抖在 250ms 窗口内直接 return 会把最后一波 DOM 变化静默丢掉，
		 * include 分波渲染时恰好丢掉带「网络」区块的那波 → 状态卡永远不出（fix5 实锤）。
		 * 改为 300ms 定时合并，每波变化最终必有一次 scan。 */
		new MutationObserver(() => queued || (queued = true, setTimeout(run, 300)))
			.observe(view, { childList: true, subtree: true });
		run();
	}
});