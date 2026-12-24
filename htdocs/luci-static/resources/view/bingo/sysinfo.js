/* 设备信息：型号 / 固件版本 / 运行时长 / CPU利用率 / 内存 / 存储 / 处理器温度 / WiFi温度（只读展示，无保存按钮）。
 * 数据面：ubus system board/info + td.temperature()（SoC）+ td.wifiTemp()（iwpriv CurrentTemperature，60s 缓存）
 * + /proc/stat 两次采样差值算 CPU 利用率（ACL read.file 已放行）。
 * 内存/存储标称容量（20261218 用户定案：根据 DTS 自动适配）= td.boardSpec() 读 devicetree
 * （flash 节点 nand-chip-size 属性 / memory 节点 reg size 段），DT 缺属性时显示「—」，不猜测；
 * 已用 = 标称 − 可自由写入空闲（差额=kernel 保留/坏块保留区，计为已用）。ubus root/tmp 单位 KB、memory 单位字节。
 * 10s 轮询只刷文本节点（渲染期红线：不覆盖输入）。 */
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

return view.extend({
	load() {
		/* 58r：被管态全站配置锁 */
		td.managedLock();
		return Promise.all([
			L.resolveDefault(callInfo(), {}),
			L.resolveDefault(callBoard(), {}),
			td.temperature(),
			td.readFile('/proc/stat'),
			td.wifiTemp(),
			td.boardSpec()
		]);
	},

	render([ info, board, temp, stat, wtemp, spec ]) {
		const mem = info.memory || {};
		const fmtMB = b => b ? (b / 1048576).toFixed(1) + ' MB' : '—';
		const rt = info.root || {};
		spec = spec || {};
		/* 硬件标称容量 = td.boardSpec()（DTS 数据源），已用 = 标称 − 可写空闲（保留区计入已用） */
		const fmtUse = (specB, free) => specB > 0 && free != null
			? tr('%s / 共 %s', '%s of %s').format(fmtMB(specB - free), fmtMB(specB))
			: (specB > 0 ? tr('已用 — / 共 %s', 'used — of %s').format(fmtMB(specB)) : '—');
		/* CPU 利用率基线：首次无前值显示「—」，10s 轮询起两次采样差值计算（与总览页 CPU 环同源） */
		this.cpuPrev = td.cpuStat(stat);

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
			[ tr('CPU', 'CPU'), '—' ],
			[ tr('内存', 'Memory'), fmtUse(spec.mem, mem.free != null ? mem.free : null) ],
			[ tr('存储', 'Storage'), fmtUse(spec.flash, rt.free != null ? rt.free * 1024 : null) ],
			[ tr('处理器温度', 'Temperature'), temp != null ? temp.toFixed(1) + ' °C' : '—' ],
			[ tr('WiFi 温度', 'Wi-Fi temperature'), wtemp != null ? wtemp.toFixed(1) + ' °C' : '—' ]
		].forEach(([ k, v ]) => card.appendChild(row(k, v)));

		/* 动态行（运行时长/CPU/内存/存储/温度/WiFi温度）10s 轮询刷新，只刷文本节点 */
		const rows = card.querySelectorAll('.td-row .net-i');
		poll.add(L.bind(() => {
			return Promise.all([
				L.resolveDefault(callInfo(), {}),
				td.temperature(),
				td.readFile('/proc/stat'),
				td.wifiTemp(),
				td.boardSpec()
			]).then(([ i, t, stat, wt, spec ]) => {
				const m = i.memory || {};
				const r = i.root || {};
				spec = spec || {};
				const c = td.cpuStat(stat);
				let cpu = '—';
				if (c && this.cpuPrev && c.total > this.cpuPrev.total) {
					cpu = Math.round(100 * (1 - (c.idle - this.cpuPrev.idle) / (c.total - this.cpuPrev.total))) + '%';
					this.cpuPrev = c;
				}
				const set = (n, v) => { if (n) n.textContent = String(v); };
				set(rows[2], i.uptime ? td.duration(i.uptime) : '—');
				set(rows[3], cpu);
				set(rows[4], fmtUse(spec.mem, m.free != null ? m.free : null));
				set(rows[5], fmtUse(spec.flash, r.free != null ? r.free * 1024 : null));
				set(rows[6], t != null ? t.toFixed(1) + ' °C' : '—');
				set(rows[7], wt != null ? wt.toFixed(1) + ' °C' : '—');
			});
		}, this), 10);
		poll.start();

		return root;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
