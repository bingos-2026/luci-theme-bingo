/* 设备信息：型号 / 固件版本 / 运行时长 / 负载 / 内存 / 温度 / 设备时间（只读展示，无保存按钮）。
 * 数据面：ubus system board/info + td.temperature()；10s 轮询只刷文本节点（渲染期红线：不覆盖输入）。 */
'use strict';
'require poll';
'require rpc';
'require ui';
'require view';
'require bingo.common as td';

const T = td.T, esc = td.esc;
const tr = (s, en) => T(s, en);

const callInfo = rpc.declare({ object: 'system', method: 'info', expect: { '': {} } });
const callBoard = rpc.declare({ object: 'system', method: 'board', expect: { '': {} } });

const pad = n => (n < 10 ? '0' : '') + n;
const fmtTime = epoch => {
	/* ubus system.info 的 localtime 已含时区偏移（内核预加），必须用 UTC 取值器还原，
	   否则浏览器时区会二次叠加（CST 下正好快 8 小时） */
	const d = new Date(epoch * 1000);
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
};

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(callInfo(), {}),
			L.resolveDefault(callBoard(), {}),
			td.temperature()
		]);
	},

	render([ info, board, temp ]) {
		const mem = info.memory || {};
		const load = (info.load || [0, 0, 0])[0] / 65536;
		const fmtMB = b => b ? (b / 1048576).toFixed(1) + ' MB' : '—';

		const root = td.html(`<div class="td-look">
			<div class="td-head"><div>
				<h1 class="td-serif">${esc(tr('设备信息', 'Device information'))}</h1>
				<p class="td-sub">${esc(tr('查看设备型号、固件版本与运行状态。', 'View model, firmware version and runtime status.'))}</p>
			</div></div>

			<section class="td-card td-sect" id="si-card">
				<h3 class="td-sect-t">${esc(tr('设备信息', 'Device information'))}</h3>
			</section>
		</div>`);

		this.root = root;
		const card = root.querySelector('#si-card');
		const row = (label, value) => E('div', { 'class': 'td-row' }, [
			E('div', { 'class': 'lb' }, [ E('b', {}, [ label ]) ]),
			E('span', { 'class': 'net-i', 'style': 'background:none;border:none' }, [ String(value) ])
		]);

		[
			[ tr('型号', 'Model'), board.model || '—' ],
			[ tr('固件版本', 'Firmware version'), (board.release || {}).description || '—' ],
			[ tr('运行时长', 'Uptime'), info.uptime ? td.duration(info.uptime) : '—' ],
			[ tr('平均负载', 'Load average'), info.load ? load.toFixed(2) : '—' ],
			[ tr('内存', 'Memory'), mem.total ? tr('%s / 共 %s', '%s of %s').format(fmtMB(mem.total - (mem.free || 0)), fmtMB(mem.total)) : '—' ],
			[ tr('处理器温度', 'Temperature'), temp != null ? temp.toFixed(1) + ' °C' : '—' ],
			[ tr('设备时间', 'Device time'), info.localtime ? fmtTime(info.localtime) : '—' ]
		].forEach(([ k, v ]) => card.appendChild(row(k, v)));

		/* 动态行（运行时长/负载/内存/温度/时间）10s 轮询刷新，只刷文本节点 */
		const rows = card.querySelectorAll('.td-row .net-i');
		poll.add(L.bind(() => {
			return Promise.all([
				L.resolveDefault(callInfo(), {}),
				td.temperature()
			]).then(([ i, t ]) => {
				const m = i.memory || {};
				const l = (i.load || [0, 0, 0])[0] / 65536;
				const set = (n, v) => { if (n) n.textContent = String(v); };
				set(rows[2], i.uptime ? td.duration(i.uptime) : '—');
				set(rows[3], i.load ? l.toFixed(2) : '—');
				set(rows[4], m.total ? tr('%s / 共 %s', '%s of %s').format(fmtMB(m.total - (m.free || 0)), fmtMB(m.total)) : '—');
				set(rows[5], t != null ? t.toFixed(1) + ' °C' : '—');
				set(rows[6], i.localtime ? fmtTime(i.localtime) : '—');
			});
		}, this), 10);
		poll.start();

		return root;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
