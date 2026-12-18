/* 系统状态：替代原生 系统-状态 页（menu.d 覆写 admin/status/system → bingo/status）。
 * 数据源 ubus system board + system info（主题 ACL read 已放行）；5 秒轮询自动刷新。
 * 版式：系统信息 td-kv / 运行负载 td-rings（复用总览页环形图） / 存储空间 td-meter。 */
'use strict';
'require rpc';
'require view';
'require bingo.common as td';

const T = td.T, esc = td.esc;

const callBoard = rpc.declare({ object: 'system', method: 'board', expect: { '.': {} } });
const callInfo = rpc.declare({ object: 'system', method: 'info', expect: { '.': {} } });

const RING = 2 * Math.PI * 24;

/* KB 口径容量格式化：ubus system.info 的 root/tmp 单位是 KB（df -k 对照实证，非字节） */
const fmtKB = function(n) {
	if (!n || n <= 0) return '0';
	if (n >= 1048576) return (n / 1048576).toFixed(2) + ' GB';
	if (n >= 1024) return (n / 1024).toFixed(1) + ' MB';
	return n.toFixed(0) + ' KB';
};

const fmtUptime = function(sec, zh) {
	const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
	if (zh) return (d ? d + ' 天 ' : '') + h + ' 小时 ' + m + ' 分';
	return (d ? d + 'd ' : '') + h + 'h ' + m + 'm';
};

const meter = function(id, label) {
	return `<div class="td-meter"><p><b>${esc(label)}</b><span id="st-${id}-txt">—</span></p><div class="td-bar"><i id="st-${id}-bar" style="width:0%"></i></div></div>`;
};

return view.extend({
	load() {
		return Promise.all([callBoard(), callInfo()]).then(([board, info]) => ({ board, info }));
	},

	render(data) {
		const zh = td.ZH;
		const board = data.board || {}, info = data.info || {};

		const ring = function(key, label) {
			return `<div class="td-ring"><svg viewBox="0 0 58 58"><circle class="bg" cx="29" cy="29" r="24"/><circle class="fg" id="st-ring-${key}" cx="29" cy="29" r="24" style="stroke-dasharray:${RING};stroke-dashoffset:${RING}"/></svg><div><b id="st-ring-${key}-v">—</b><small>${esc(label)}</small></div></div>`;
		};

		const kv = E('dl', { 'class': 'td-kv', 'id': 'st-kv' });

		const root = E('div', { 'class': 'td-look' });
		root.appendChild(E('div', { 'class': 'td-head' }, [
			E('div', {}, [
				E('p', { 'class': 'td-eyebrow' }, [T('系统', 'System')]),
				E('h1', { 'class': 'td-serif' }, [T('系统状态', 'System status')]),
				E('p', { 'class': 'td-sub' }, [T('设备基本信息与运行负载。', 'Device information and runtime status.')])
			])
		]));

		root.appendChild(E('section', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [T('系统信息', 'System information')]),
			kv
		]));

		/* 原生 HTML 片段插入助手（r107）：此前误用不存在的 E.HTML 导致页面 TypeError
		 * "E.HTML is not a function"（20261209 用户报障）。LuCI E() 会转义字符串节点， */
		/* 需要原始 HTML 时建容器后赋 innerHTML。 */
		const html = (cls, s) => { const d = E('div', cls ? { 'class': cls } : {}); d.innerHTML = s; return d; };

		root.appendChild(E('section', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [T('运行负载', 'Runtime load')]),
			html('td-rings', ring('cpu', T('处理器', 'CPU')) + ring('mem', T('内存', 'Memory'))),
			E('dl', { 'class': 'td-kv', 'id': 'st-load' })
		]));

		root.appendChild(E('section', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [T('存储空间', 'Storage')]),
			html('', meter('root', T('系统存储（root）', 'System (root)')) + meter('tmp', T('临时存储（/tmp，内存盘）', 'Temporary (/tmp, RAM)'))),
			E('div', { 'class': 'md-note', 'id': 'st-note' })
		]));

		/* ---------- 渲染函数：paint(data)，5s 轮询 ---------- */
		const ringSet = function(key, pct, text) {
			const c = root.querySelector('#st-ring-' + key);
			if (c) c.style.strokeDashoffset = RING * (1 - Math.max(0, Math.min(100, pct || 0)) / 100);
			const v = root.querySelector('#st-ring-' + key + '-v');
			if (v) v.textContent = text;
		};

		const paint = function(d) {
			const b = d.board || {}, i = d.info || {}, m = i.memory || {};

			/* 系统信息 kv */
			const rel = b.release || {};
			const rows = [
				[T('主机名', 'Hostname'), b.hostname || '—'],
				[T('设备型号', 'Model'), b.model || '—'],
				[T('固件版本', 'Firmware version'), rel.description || '—'],
				[T('内核版本', 'Kernel version'), b.kernel || '—'],
				[T('本地时间', 'Local time'), i.localtime ? new Date(i.localtime * 1000).toLocaleString() : '—'],
				[T('运行时长', 'Uptime'), i.uptime ? fmtUptime(i.uptime, zh) : '—']
			];
			kv.replaceChildren.apply(kv, rows.map(function(r) {
				return E('div', {}, [E('dt', {}, [r[0]]), E('dd', {}, [r[1]])]);
			}));

			/* 运行负载 rings：CPU=load[0]/65536 归一化到核数（MT7621 双线程 → /2），内存=占用百分比 */
			if (i.load && i.load.length) {
				const cpuPct = Math.min(100, i.load[0] / 65536 * 50);
				ringSet('cpu', cpuPct, Math.round(cpuPct) + '%');
			}
			if (m.total) {
				const usedB = m.total - (m.available || (m.free + (m.buffered || 0) + (m.cached || 0)));
				const pct = usedB / m.total * 100;
				ringSet('mem', pct, Math.round(pct) + '%');
			}

			/* 平均负载 kv 行 */
			const loadEl = root.querySelector('#st-load');
			if (loadEl && i.load) {
				const l = i.load.map(function(x) { return (x / 65536).toFixed(2); });
				loadEl.replaceChildren(E('div', {}, [
					E('dt', {}, [T('平均负载', 'Load average')]),
					E('dd', {}, [T(`1/5/15 分钟：${l[0]} / ${l[1]} / ${l[2]}`, `1/5/15 min: ${l[0]} / ${l[1]} / ${l[2]}`)])
				]));
			}

			/* 存储空间 bars：root（rootfs/overlay）与 /tmp（内存盘） */
			[['root', 'root'], ['tmp', 'tmp']].forEach(function(p) {
				const s = i[p[1]] || {};
				const bar = root.querySelector('#st-' + p[0] + '-bar'), txt = root.querySelector('#st-' + p[0] + '-txt');
				if (!bar || !txt || !s.total) return;
				const pct = s.used / s.total * 100;
				bar.style.width = Math.min(100, pct) + '%';
				bar.parentElement.classList.toggle('full', pct >= 90);
				txt.textContent = `${fmtKB(s.used)} / ${fmtKB(s.total)}（${Math.round(pct)}%）`.replace('（', ' (').replace('）', ')');
			});

			/* 本地时间直接换算，避免重复格式化误差 */
		};
		paint(data);

		td.note(root.querySelector('#st-note'), [
			T('系统状态——设备基本信息与运行负载，每 5 秒自动刷新。', 'System status — device info and load, refreshed every 5 seconds.'),
			T('1、处理器/内存环形图为实时占用比例；', '1. CPU/Memory rings show live usage;'),
			T('2、系统存储为 rootfs 可写层（overlay）占用，装固件包/应用占这里；', '2. System storage is the rootfs overlay — firmware packages and apps consume it;'),
			T('3、临时存储 /tmp 位于内存，断电即清空。', '3. /tmp is RAM-backed and cleared on reboot.')
		]);

		/* 5s 轮询：离开页面（DOM 摘除）自动停 */
		const timer = setInterval(function() {
			if (!root.isConnected) { clearInterval(timer); return; }
			Promise.all([callBoard(), callInfo()]).then(function(rs) { paint({ board: rs[0], info: rs[1] }); })
				.catch(function() {});
		}, 5000);

		return root;
	}
});
