/* 系统中心（System Center）：设备信息 / 固件升级 / 备份恢复 / 时间 / 定时重启 / 外观 / 指示灯 七卡。
 * 20261217 第二轮已拆分为系统组独立页（sysinfo/general/time/backup/reboot/logs，指示灯入高级组），
 * 本聚合页退役：导航隐藏（HIDDEN），URL 直达仍可用。
 * 定时任务与开机自启独立成页（bingo/sched）；底部统一「保存并应用」按钮收集各卡改动一次落盘。
 * 数据面：uci + /usr/libexec/bingo-{sched,led}.sh + sysupgrade/firstboot。
 * 红线：渲染期禁 getElementById（用 root.querySelector/元素引用）；轮询只刷只读状态、不覆盖未保存输入。 */
'use strict';
'require fs';
'require poll';
'require rpc';
'require ui';
'require view';
'require bingo.common as td';

const T = td.T, esc = td.esc;
const tr = (s, en) => T(s, en);

/* ---------- RPC / helper ---------- */
const SCHED = '/usr/libexec/bingo-sched.sh';
const LED = '/usr/libexec/bingo-led.sh';
const LED_RESULT = '/tmp/bingo-led.result';
const LED_DEF_ADDR = [ '223.5.5.5', '119.29.29.29', 'www.jd.com' ];

const callExec = (cmd, params) =>
	L.resolveDefault(fs.exec(cmd, params), { code: -1, stdout: '', stderr: 'exec failed' });

const callTimezones = rpc.declare({ object: 'luci', method: 'getTimezones', expect: { '': {} } });
const callInfo = rpc.declare({ object: 'system', method: 'info', expect: { '': {} } });
const callBoard = rpc.declare({ object: 'system', method: 'board', expect: { '': {} } });
const callSetLocaltime = rpc.declare({ object: 'luci', method: 'setLocaltime', params: [ 'localtime' ], expect: { result: 0 } });
const callUciAdd = rpc.declare({ object: 'uci', method: 'add', params: [ 'config', 'type', 'name', 'values' ] });
const callValidateImage = rpc.declare({ object: 'system', method: 'validate_firmware_image', params: [ 'path' ], expect: { '': { valid: false, forcable: true } } });

const X = (cmd, args) => L.resolveDefault(fs.exec(cmd, args), { code: -1, stdout: '', stderr: 'exec failed' });

const pad = n => (n < 10 ? '0' : '') + n;

/* ---------- 时间 ---------- */
const CN_SERVERS = [ 'ntp.tencent.com', 'ntp1.aliyun.com', 'ntp.ntsc.ac.cn', 'cn.ntp.org.cn' ];
const GLOBAL_SERVERS = [ '0.openwrt.pool.ntp.org', '1.openwrt.pool.ntp.org', '2.openwrt.pool.ntp.org', '3.openwrt.pool.ntp.org' ];
const isChinaZone = z => /Asia\/(Shanghai|Urumqi|Hong_Kong|Macau|Taipei)/.test(z);
const defaultServers = z => (isChinaZone(z) ? CN_SERVERS : GLOBAL_SERVERS).join('\n');

/* ubus system.info 的 localtime 已含内核预加的时区偏移，必须用 UTC 取值器还原 */
const fmtTime = epoch => {
	const d = new Date(epoch * 1000);
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
};

/* ---------- LED ---------- */
const readLed = () => L.resolveDefault(fs.read(LED_RESULT), '').then(txt => {
	const res = { enabled: '1', state: 'off', led: 'blue', addrs: LED_DEF_ADDR.slice() };
	(txt || '').split('\n').forEach(line => {
		let m;
		if ((m = line.match(/^enabled=(\d+)$/))) res.enabled = m[1];
		else if ((m = line.match(/^state=(\S+)$/))) res.state = m[1];
		else if ((m = line.match(/^led=(\S+)$/))) res.led = m[1];
		else if ((m = line.match(/^addr([123])=(\S+)$/))) res.addrs[+m[1] - 1] = m[2];
	});
	return res;
});

/* ---------- 定时重启（数据面 bingo-sched.sh） ---------- */
function parseSched(out) {
	const res = { reboot: null };
	let sec = '';
	(out || '').split('\n').forEach(line => {
		if (line === '===REBOOT===') { sec = 'reboot'; return; }
		if (sec == 'reboot') {
			const q = line.trim().split(/\s+/);
			if (q.length >= 4) {
				const mode = (q[1] == 'week' || q[1] == 'month') ? q[1] : 'day';
				let day = parseInt(q[4], 10) || 1;
				if (mode == 'week') day = (day >= 1 && day <= 7) ? day : 1;
				else if (mode == 'month') day = (day >= 1 && day <= 28) ? day : 1;
				else day = 1;
				res.reboot = { en: (q[0] == '1') ? '1' : '0', mode: mode, h: parseInt(q[2], 10) || 0, m: parseInt(q[3], 10) || 0, day: day };
			}
		}
	});
	return res;
}

/* seg 分段按钮组：点击互斥选中 */
function seg(values, id) {
	const box = E('div', { 'class': 'td-seg', 'id': id });
	values.forEach(v => box.appendChild(E('button', { 'type': 'button', 'data-v': String(v[0]) }, [v[1]])));
	box.addEventListener('click', ev => {
		const b = ev.target.closest('button[data-v]');
		if (!b) return;
		[].forEach.call(box.querySelectorAll('button'), x => x.classList.toggle('on', x === b));
	});
	box.pick = v => [].forEach.call(box.querySelectorAll('button'), x => x.classList.toggle('on', x.getAttribute('data-v') == v));
	box.get = () => { const on = box.querySelector('button.on'); return on ? on.getAttribute('data-v') : null; };
	return box;
}

const WEEKS = [ [1, tr('周一', 'Mon')], [2, tr('周二', 'Tue')], [3, tr('周三', 'Wed')], [4, tr('周四', 'Thu')],
	[5, tr('周五', 'Fri')], [6, tr('周六', 'Sat')], [7, tr('周日', 'Sun')] ];

/* 首页卡片清单 */
const CARDS = [
	[ 'rate', tr('实时速率', 'Live traffic'), tr('上传和下载速度曲线', 'Upload and download chart') ],
	[ 'dev', tr('在线设备', 'Online devices'), tr('正在使用网络的设备', 'Devices currently online') ],
	[ 'wifi', 'Wi‑Fi', tr('名称、频段和连接数', 'Name, bands and clients'), t => td.menuHas(t, 'network/wireless'), tr('这台设备没有无线网卡', 'This device has no wireless hardware') ],
	[ 'sys', tr('路由器状态', 'Router status'), tr('处理器、内存、温度', 'CPU, memory, temperature') ],
	[ 'ports', tr('网口', 'Ports'), tr('哪些网口接了网线、速率多少', 'Which ports are plugged in, and how fast') ],
	[ 'actions', tr('常用操作', 'Quick actions'), tr('备份、软件包、诊断、日志', 'Backup, software, diagnostics, logs') ],
	[ 'apps', tr('应用', 'Apps'), tr('正在运行的插件', 'Plugins that are running'), t => td.flatten(t).some(p => p.group == 'apps' && p.path != 'admin/apps'), tr('还没有安装插件', 'No plugins installed yet') ]
];

return view.extend({
	load() {
		return Promise.all([
			callExec(SCHED, [ 'list' ]),
			readLed(),
			td.uciSection('system', '@system[0]'),
			td.uciSection('system', 'ntp'),
			td.uciSection('luci', 'main'),
			td.uciSection('luci', 'languages'),
			td.uciSection('luci', 'themes'),
			td.loadSettings(),
			L.resolveDefault(callTimezones(), {}),
			L.resolveDefault(callInfo(), {}),
			L.resolveDefault(callBoard(), {}),
			td.temperature(),
			L.resolveDefault(fs.stat('/lib/upgrade/platform.sh'), {}),
			L.resolveDefault(fs.trimmed('/proc/mtd'), ''),
			L.resolveDefault(fs.trimmed('/proc/mounts'), ''),
			td.loadMenu()
		]);
	},

	render([ schedRaw, led0, sys, ntp, luci, langs, themes, conf, tzs, info, board, temp, platform, procmtd, procmounts, tree ]) {
		const sched = parseSched(schedRaw.stdout);
		const led = Object.assign({}, led0);
		const hasSysupgrade = platform && platform.type == 'file';
		const hasRootfsData = /"rootfs_data"/.test(procmtd) || /overlayfs:\/overlay \//.test(procmounts);
		const self = this;

		const root = td.html(`<div class="td-look">
			<div class="td-head"><div>
				<h1 class="td-serif">${esc(tr('系统中心', 'System Center'))}</h1>
				<p class="td-sub">${esc(tr('设备信息、固件升级、备份恢复、时间、定时重启、外观与指示灯。', 'Device info, firmware, backup, time, scheduled reboot, appearance and LED.'))}</p>
			</div></div>
			<div class="td-hint"><span style="display:block">${esc(tr('注：本页包含设备信息、固件升级、备份恢复、时间、定时重启、外观、指示灯七张卡片；各卡修改完成后，点底部「保存并应用」一次性生效。', 'Note: this page has seven cards (device info, firmware, backup, time, scheduled reboot, appearance, LED). After editing, press "Save & apply" at the bottom once.'))}</span></div>
		</div>`);

		this.root = root;
		const card = title => { const s = document.createElement('section'); s.className = 'td-card td-sect'; s.appendChild(E('h3', { 'class': 'td-sect-t' }, [title])); return s; };
		const row = (label, ctrl, hint) => {
			const lb = E('div', { 'class': 'lb' }, [ E('b', {}, [ label ]) ]);
			if (hint) lb.appendChild(E('small', {}, [ hint ]));
			return E('div', { 'class': 'td-row' }, [ lb, ctrl ]);
		};

		/* 统一保存：各卡注册「变更检查」函数——返回 null 表示无变更，返回 () => Promise 表示有变更待落盘 */
		const saveFns = [];
		this.registerSave = fn => saveFns.push(fn);

		/* ========== 卡 1：设备信息 ========== */
		{
			const mem = info.memory || {};
			const load = (info.load || [0, 0, 0])[0] / 65536;
			const fmtMB = b => b ? (b / 1048576).toFixed(1) + ' MB' : '—';
			const c = card(tr('设备信息', 'Device information'));
			[
				[ tr('型号', 'Model'), board.model || '—' ],
				[ tr('固件版本', 'Firmware version'), (board.release || {}).description || '—' ],
				[ tr('运行时长', 'Uptime'), info.uptime ? td.duration(info.uptime) : '—' ],
				[ tr('平均负载', 'Load average'), info.load ? load.toFixed(2) : '—' ],
				[ tr('内存', 'Memory'), mem.total ? tr('%s / 共 %s', '%s of %s').format(fmtMB(mem.total - (mem.free || 0)), fmtMB(mem.total)) : '—' ],
				[ tr('处理器温度', 'Temperature'), temp != null ? temp.toFixed(1) + ' °C' : '—' ],
				[ tr('设备时间', 'Device time'), info.localtime ? fmtTime(info.localtime) : '—' ]
			].forEach(([ k, v ]) => c.appendChild(row(k, E('span', { 'class': 'net-i', 'style': 'background:none;border:none' }, [ String(v) ]))));
			root.appendChild(c);
			/* 时间行每 10s 轮询刷新（只刷文本节点） */
			const timeRow = c.querySelector('.td-row:last-child .net-i');
			poll.add(L.bind(() => L.resolveDefault(callInfo(), {})
				.then(v => { if (v && v.localtime) timeRow.textContent = fmtTime(v.localtime); }), this), 10);
		}

		/* ========== 卡 2：固件升级 ========== */
		{
			const c = card(tr('固件升级', 'Firmware upgrade'));
			if (hasSysupgrade) {
				c.appendChild(row(tr('保留配置', 'Keep settings'),
					E('label', { 'class': 'btn', 'style': 'gap:6px' }, [
						E('input', { 'type': 'checkbox', 'id': 'sc-keep', 'checked': 'checked' }), ' ',
						tr('保留当前配置（取消勾选则复位升级）', 'Keep settings (uncheck for factory-default upgrade)')
					])));
				c.appendChild(row(tr('固件文件', 'Firmware image'),
					E('div', {}, [
						E('input', { 'type': 'file', 'id': 'sc-fwfile', 'accept': '.bin', 'style': 'display:none' }),
						E('button', { 'type': 'button', 'class': 'btn primary', 'id': 'sc-flash' }, [ tr('选择固件并升级', 'Flash image…') ])
					])));

				const fwBtn = c.querySelector('#sc-flash');
				let fwBusy = false;
				fwBtn.addEventListener('click', () => {
					if (fwBusy) return;
					fwBusy = true;
					fwBtn.disabled = true;
					fwBtn.textContent = tr('上传固件中…', 'Uploading image…');
					ui.uploadFile('/tmp/firmware.bin')
						.then(() => {
							fwBtn.textContent = tr('校验固件…', 'Checking image…');
							return X('/sbin/sysupgrade', [ '--test', '/tmp/firmware.bin' ]).then(test =>
								callValidateImage('/tmp/firmware.bin').then(v => [ test, v ]));
						})
						.then(([ test, val ]) => {
							fwBtn.textContent = tr('选择固件并升级', 'Flash image…');
							self.flashModal(c, test, val);
						})
						.catch(e => {
							if (e && !/cancel/i.test(String(e.message || e)))
								ui.addNotification(null, E('p', String(e.message || e)));
						})
						.finally(() => { fwBusy = false; fwBtn.disabled = false; fwBtn.textContent = tr('选择固件并升级', 'Flash image…'); });
				});
			} else {
				c.appendChild(E('p', { 'class': 'td-sect-d' }, [ tr('本机不支持在线升级（无 sysupgrade）。', 'This device has no sysupgrade support.') ]));
			}
			root.appendChild(c);
		}

		/* ========== 卡 3：备份与恢复 ========== */
		{
			const c = card(tr('备份与恢复', 'Backup & restore'));
			c.appendChild(row(tr('配置备份', 'Configuration backup'), E('button', { 'type': 'button', 'class': 'btn primary', 'id': 'sc-dl' }, [ tr('生成备份', 'Generate archive') ])));
			if (hasRootfsData)
				c.appendChild(row(tr('恢复出厂', 'Reset to defaults'), E('button', { 'type': 'button', 'class': 'btn', 'id': 'sc-reset' }, [ tr('恢复出厂', 'Perform reset') ]), tr('抹掉全部配置并重启', 'Erase all settings and reboot')));
			c.appendChild(row(tr('恢复备份', 'Restore backup'),
				E('div', {}, [
					E('input', { 'type': 'file', 'id': 'sc-bkfile', 'accept': '.tar.gz,.tgz', 'style': 'display:none' }),
					E('button', { 'type': 'button', 'class': 'btn primary', 'id': 'sc-restore' }, [ tr('上传归档…', 'Upload archive…') ])
				]), tr('上传之前生成的备份归档，校验通过后恢复并重启', 'Upload an archive; it is checked before restoring')));

			/* 生成备份：POST /cgi-backup（带 sessionid）触发归档下载 */
			c.querySelector('#sc-dl').addEventListener('click', ev => {
				const form = E('form', { 'method': 'post', 'action': L.env.cgi_base + '/cgi-backup', 'enctype': 'application/x-www-form-urlencoded' },
					E('input', { 'type': 'hidden', 'name': 'sessionid', 'value': rpc.getSessionID() }));
				ev.currentTarget.parentNode.appendChild(form);
				form.submit();
				form.parentNode.removeChild(form);
			});

			/* 恢复出厂：firstboot -r -y，断开后自动等待重连 */
			const resetBtn = c.querySelector('#sc-reset');
			if (resetBtn) resetBtn.addEventListener('click', () => {
				if (!confirm(tr('确定抹掉全部设置并恢复出厂？设备会自动重启。', 'Really erase all settings and reset to defaults? The device will reboot.')))
					return;
				ui.showModal(tr('正在擦除…', 'Erasing…'), [ E('p', { 'class': 'spinning' }, [ tr('正在擦除配置分区，完成后设备将自动重启。', 'Erasing the configuration partition. The device will reboot when finished.') ]) ]);
				X('/sbin/firstboot', [ '-r', '-y' ]);
				ui.awaitReconnect('192.168.1.1', 'immortalwrt.lan');
			});

			/* 恢复备份：上传 → tar 校验 → 确认 → sysupgrade --restore-backup → 重启 */
			const restoreBtn = c.querySelector('#sc-restore');
			let bkBusy = false;
			restoreBtn.addEventListener('click', () => {
				if (bkBusy) return;
				bkBusy = true;
				restoreBtn.disabled = true;
				restoreBtn.textContent = tr('上传归档中…', 'Uploading archive…');
				ui.uploadFile('/tmp/backup.tar.gz')
					.then(() => {
						restoreBtn.textContent = tr('校验归档…', 'Checking archive…');
						return X('/bin/tar', [ '-tzf', '/tmp/backup.tar.gz' ]);
					})
					.then(res => {
						if (res.code != 0) {
							ui.addNotification(null, E('p', tr('上传的备份归档无法读取', 'The uploaded backup archive is not readable')));
							return fs.remove('/tmp/backup.tar.gz');
						}
						ui.showModal(tr('应用备份？', 'Apply backup?'), [
							E('p', [ tr('归档校验通过，包含以下文件。点「继续」恢复备份并重启，点「取消」放弃。', 'The archive looks valid. Press "Continue" to restore and reboot, or "Cancel" to abort.') ]),
							E('pre', {}, [ res.stdout ]),
							E('div', { 'class': 'right' }, [
								E('button', { 'class': 'btn', 'click': ui.createHandlerFn(self, () => fs.remove('/tmp/backup.tar.gz').finally(ui.hideModal)) }, [ tr('取消', 'Cancel') ]), ' ',
								E('button', { 'class': 'btn cbi-button-action important', 'click': ui.createHandlerFn(self, 'restoreConfirm', restoreBtn) }, [ tr('继续', 'Continue') ])
							])
						]);
					})
					.catch(e => { if (e && !/cancel/i.test(String(e.message || e))) ui.addNotification(null, E('p', String(e.message || e))); })
					.finally(() => { bkBusy = false; restoreBtn.disabled = false; restoreBtn.textContent = tr('上传归档…', 'Upload archive…'); });
			});
			root.appendChild(c);
		}

		/* ========== 卡 4：时间 ========== */
		const zones = Object.keys(tzs || {}).sort()
			.map(name => ({ name: name, tz: String((tzs[name] || {}).tzstring || '') }))
			.filter(z => z.tz);
		const curZone = String(sys.zonename || '');
		const ntpOn = (ntp && ntp.enabled != null) ? String(ntp.enabled) : '1';
		const servers = (ntp && ntp.server != null && (Array.isArray(ntp.server) ? ntp.server.length : String(ntp.server).trim()))
			? (Array.isArray(ntp.server) ? ntp.server.join('\n') : String(ntp.server))
			: defaultServers(curZone);
		let hostSaved = String(sys.hostname || '');
		let hostInput = null;
		{
			const c = card(tr('时间', 'Time'));

			c.appendChild(row(tr('设备时区', 'Device timezone'),
				E('select', { 'class': 'net-i', 'id': 'sc-tz' },
					zones.map(z => E('option', { 'value': z.name }, [ z.name ])))));
			const tzSel = c.querySelector('#sc-tz');
			tzSel.value = curZone;
			if (tzSel.value !== curZone) tzSel.selectedIndex = 0;

			c.appendChild(row(tr('本地时间', 'Local time'),
				E('span', { 'class': 'tm-btns' }, [
					E('button', { 'type': 'button', 'class': 'btn primary', 'id': 'sc-sync' }, [ tr('同步浏览器时间', 'Sync browser time') ]), ' ',
					E('button', { 'type': 'button', 'class': 'btn', 'id': 'sc-ntpsync' }, [ tr('网络时间同步', 'Sync network time') ])
				])));

			c.appendChild(row(tr('NTP 客户端', 'NTP client'),
				E('select', { 'class': 'net-i', 'id': 'sc-nen' }, [
					E('option', { 'value': '1' }, [ tr('开启', 'On') ]), E('option', { 'value': '0' }, [ tr('关闭', 'Off') ])
				])));
			c.appendChild(row(tr('NTP 服务器', 'NTP servers'),
				E('textarea', { 'class': 'net-i', 'id': 'sc-nsrv', 'rows': '4', 'spellcheck': 'false' }, [ servers ])));
			c.appendChild(E('p', { 'class': 'td-sect-d' }, [ tr('每行一台服务器，按顺序依次使用。', 'One server per line, used in order.') ]));

			const enSel = c.querySelector('#sc-nen');
			const srvTa = c.querySelector('#sc-nsrv');
			enSel.value = ntpOn == '0' ? '0' : '1';
			let tz0 = tzSel.value;
			let srv0 = srvTa.value.split(/\n+/).map(s => s.trim()).filter(Boolean).join('\n');
			let en0 = enSel.value;

			tzSel.addEventListener('change', () => {
				const cur = srvTa.value.split(/\n+/).map(s => s.trim()).filter(Boolean).join('\n');
				if (cur == CN_SERVERS.join('\n') || cur == GLOBAL_SERVERS.join('\n')) {
					srvTa.value = defaultServers(tzSel.value);
					td.toast(tr('已按新时区切换默认 NTP 服务器，保存后生效', 'Default NTP servers switched for the new timezone; save to apply'));
				}
			});

			/* 同步浏览器时间 / 触发网络对时（即时操作，不走统一保存） */
			c.querySelector('#sc-sync').addEventListener('click', () => {
				L.resolveDefault(callSetLocaltime(Math.floor(Date.now() / 1000)), null)
					.then(() => td.toast(tr('已同步', 'Synced')))
					.catch(e => ui.addNotification(null, E('p', String(e.message || e)), 'error'));
			});
			const ntpBtn = c.querySelector('#sc-ntpsync');
			ntpBtn.addEventListener('click', () => {
				if (ntpBtn.disabled) return;
				ntpBtn.disabled = true;
				L.resolveDefault(fs.exec('/etc/init.d/sysntpd', [ 'restart' ]), null)
					.then(() => td.toast(tr('已触发网络对时，约一分钟内完成校准', 'Network sync started, takes up to a minute')))
					.catch(e => ui.addNotification(null, E('p', String(e.message || e)), 'error'))
					.finally(() => { ntpBtn.disabled = false; });
			});

			/* 注册统一保存：时区 + NTP */
			this.registerSave(() => {
				const list = srvTa.value.split(/\n+/).map(s => s.trim()).filter(Boolean);
				if (!list.length) { td.toast(tr('请至少填写一台服务器', 'Add at least one server')); return null; }
				const list0 = list.join('\n');
				const tzChanged = tzSel.value != tz0;
				const ntpChanged = enSel.value != en0 || list0 != srv0;
				if (!tzChanged && !ntpChanged) return null;
				return () => {
					let step = Promise.resolve();
					if (tzChanged) {
						const z = zones.find(x => x.name == tzSel.value) || {};
						step = step.then(() => td.uciSet('system', '@system[0]', { zonename: z.name, timezone: z.tz }))
							.then(() => L.resolveDefault(fs.exec('/etc/init.d/system', [ 'reload' ]), null));
					}
					if (ntpChanged) {
						const vals = { enabled: enSel.value, server: list };
						step = step.then(() => (ntp && ntp['.type']) ? td.uciSet('system', 'ntp', vals) : callUciAdd('system', 'timeserver', 'ntp', vals))
							.then(() => L.resolveDefault(fs.exec('/etc/init.d/sysntpd', [ 'restart' ]), null));
					}
					return step.then(() => { tz0 = tzSel.value; srv0 = list0; en0 = enSel.value; });
				};
			});
			root.appendChild(c);
		}

		/* ========== 卡 5：定时重启 ========== */
		let rb0;
		{
			const c = card(tr('定时重启', 'Scheduled reboot'));
			const rb = sched.reboot || { en: '0', mode: 'day', h: 3, m: 0, day: 1 };
			const enSeg = seg([ ['0', tr('关', 'Off')], ['1', tr('开', 'On')] ], 'sc-rben');
			enSeg.pick(rb.en);
			const modeSeg = seg([ ['day', tr('每天', 'Daily')], ['week', tr('每周', 'Weekly')], ['month', tr('每月', 'Monthly')] ], 'sc-rbmode');
			modeSeg.pick(rb.mode);
			const weekSeg = seg(WEEKS, 'sc-rbweek');
			weekSeg.pick(rb.day);
			const mdaySel = E('select', { 'class': 'net-i', 'id': 'sc-rbmday' });
			for (let di = 1; di <= 28; di++) mdaySel.appendChild(E('option', { 'value': di }, [ di + T(' 号', '') ]));
			mdaySel.value = rb.day;
			const hSel = E('select', { 'class': 'net-i', 'id': 'sc-rbh' });
			const mSel = E('select', { 'class': 'net-i', 'id': 'sc-rbm' });
			for (let i = 0; i < 24; i++) hSel.appendChild(E('option', { 'value': i }, [ pad(i) ]));
			for (let j = 0; j < 60; j++) mSel.appendChild(E('option', { 'value': j }, [ pad(j) ]));
			hSel.value = rb.h; mSel.value = rb.m;

			c.appendChild(row(tr('定时重启', 'Scheduled reboot'), enSeg));
			c.appendChild(row(tr('周期', 'Repeat'), modeSeg));
			c.appendChild(row(tr('星期', 'Weekday'), weekSeg));
			c.appendChild(row(tr('日期', 'Day of month'), mdaySel));
			c.appendChild(row(tr('时刻', 'Time'), (function() {
				const g = E('div', { 'class': 'net-grp', 'style': 'display:flex;gap:8px;align-items:center' });
				g.appendChild(hSel); g.appendChild(E('span', {}, [ ':' ])); g.appendChild(mSel);
				return g;
			})()));
			const rbOut = E('div', { 'class': 'td-hint', 'id': 'sc-rbout' });
			c.appendChild(rbOut);

			const syncMode = () => {
				const md = modeSeg.get();
				weekSeg.parentNode.style.display = (md == 'week') ? '' : 'none';
				mdaySel.parentNode.style.display = (md == 'month') ? '' : 'none';
			};
			modeSeg.addEventListener('click', syncMode);
			syncMode();

			rb0 = JSON.stringify([ rb.en, rb.mode, rb.h, rb.m, rb.day ]);
			const curRb = () => JSON.stringify([ enSeg.get(), modeSeg.get(), hSel.value, mSel.value,
				(modeSeg.get() == 'week') ? weekSeg.get() : (modeSeg.get() == 'month') ? mdaySel.value : '0' ]);

			/* 注册统一保存：定时重启 */
			this.registerSave(() => {
				const rbW = curRb();
				if (rbW == rb0) return null;
				if (JSON.parse(rbW)[0] == '1' && !confirm(tr('确认应用定时重启设置？', 'Apply the scheduled reboot settings?')))
					return null;
				return () => callExec(SCHED, [ 'rebootset', ...JSON.parse(rbW) ])
					.then(r => { if ((r.code || 0) != 0) L.raise('Error', String(r.stdout || r.stderr || 'rebootset failed')); rb0 = rbW; });
			});
			root.appendChild(c);
		}

		/* ========== 卡 6：外观 ========== */
		{
			const c = card(tr('外观', 'Appearance'));
			c.appendChild(row(tr('设备名称', 'Device name'),
				E('input', { 'type': 'text', 'class': 'net-i', 'id': 'sc-host', 'value': hostSaved }),
				tr('显示在局域网内，字母、数字、- 和 _', 'Shown on your LAN; letters, digits, - and _')));
			hostInput = c.querySelector('#sc-host');

			/* 语言与主题下拉（onchange 立即生效并刷新页面，不走统一保存） */
			const langOpts = [ E('option', { 'value': 'en' }, [ tr('English', 'English') ]), E('option', { 'value': 'auto' }, [ tr('自动', 'Auto') ]) ].concat(
				Object.keys(langs || {}).filter(k => k.charAt(0) != '.').sort()
					.map(k => E('option', { 'value': k }, [ String(langs[k] || k) ])));
			const themeOpts = Object.keys(themes || {}).filter(k => k.charAt(0) != '.')
				.sort((a, b) => String(themes[a]).localeCompare(String(themes[b])))
				.map(k => E('option', { 'value': String(themes[k]) }, [ k ]));
			c.appendChild(row(tr('语言', 'Language'), E('select', { 'class': 'net-i', 'id': 'sc-lang' }, langOpts)));
			c.appendChild(row(tr('主题', 'Design'), E('select', { 'class': 'net-i', 'id': 'sc-theme' }, themeOpts)));
			const langSel = c.querySelector('#sc-lang');
			const themeSel = c.querySelector('#sc-theme');
			langSel.value = String((luci || {}).lang || 'auto');
			if ([ ...themeSel.options ].some(o => o.value == (luci || {}).mediaurlbase))
				themeSel.value = luci.mediaurlbase;
			const switchMain = patch => td.uciSet('luci', 'main', patch)
				.then(() => location.reload())
				.catch(e => ui.addNotification(null, E('p', tr('保存失败：', 'Could not save: ') + (e.message || e)), 'error'));
			langSel.addEventListener('change', () => switchMain({ lang: langSel.value }));
			themeSel.addEventListener('change', () => switchMain({ mediaurlbase: themeSel.value }));

			/* 首页卡片开关 */
			c.appendChild(E('p', { 'class': 'td-sect-d' }, [ tr('首页卡片显示开关：', 'Home cards:') ]));
			const cardsBox = E('div', { 'class': 'td-rows' });
			CARDS.forEach(([ k, n, d, need, why ]) => {
				const missing = need && !need(tree);
				const b = missing
					? E('button', { 'type': 'button', 'class': 'td-switch', 'disabled': 'disabled' })
					: E('button', { 'type': 'button', 'class': 'td-switch', 'data-card': k, 'aria-label': n });
				cardsBox.appendChild(E('div', { 'class': 'td-row' + (missing ? ' off' : '') }, [
					E('div', { 'class': 'lb' }, [ E('b', {}, [ n ]), E('small', {}, [ missing ? why : d ]) ]),
					b
				]));
			});
			c.appendChild(cardsBox);
			c.appendChild(row(tr('速率单位', 'Speed unit'),
				(function() {
					const u = E('div', { 'class': 'td-seg', 'id': 'sc-units' });
					[ ['bit', 'Mbps'], ['byte', 'MB/s'] ].forEach(m => u.appendChild(E('button', { 'type': 'button', 'data-m': m[0] }, [ m[1] ])));
					u.addEventListener('click', ev => {
						const b = ev.target.closest('button[data-m]');
						if (b) self.lookDirty({ rate_unit: b.dataset.m });
					});
					return u;
				})()));
			root.appendChild(c);

			this._dirty = {};
			this.lookDirty = patch => {
				Object.assign(conf, patch);
				this._dirty = Object.assign({}, this._dirty, patch);
				this.syncLook();
				if (td.active && 'palette' in patch) td.applyLook(conf);
			};
			this.syncLook = () => {
				[ ...c.querySelectorAll('[data-card]') ].forEach(b => td.press(b, td.cardOn(conf, b.dataset.card)));
				[ ...c.querySelectorAll('#sc-units button') ].forEach(b => td.press(b, b.dataset.m == conf.rate_unit));
			};
			this.syncLook();

			cardsBox.addEventListener('click', ev => {
				const b = ev.target.closest('[data-card]');
				if (!b || b.disabled) return;
				const k = b.dataset.card;
				const field = td.OPT_IN.indexOf(k) > -1 ? 'shown_cards' : 'hidden_cards';
				const list = td.words(conf[field]);
				const i = list.indexOf(k);
				i > -1 ? list.splice(i, 1) : list.push(k);
				this.lookDirty({ [field]: list.join(' ') });
			});

			/* 注册统一保存：外观暂存（首页卡片/速率单位）+ 主机名 */
			this.registerSave(() => {
				const dirty = this._dirty || {};
				const host = hostInput.value.trim();
				const hostChanged = host != hostSaved;
				if (!hostChanged && !Object.keys(dirty).length) return null;
				if (hostChanged && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(host)) {
					td.toast(tr('主机名只能包含字母、数字、- 和 _', 'Use letters, digits, - and _ only'));
					return null;
				}
				return () => {
					let step = Promise.resolve();
					if (Object.keys(dirty).length)
						step = step.then(() => td.saveSettings(dirty));
					if (hostChanged)
						step = step.then(() => td.uciSet('system', '@system[0]', { hostname: host }))
							.then(() => L.resolveDefault(fs.exec('/etc/init.d/system', [ 'reload' ]), null));
					return step.then(() => { this._dirty = {}; if (hostChanged) hostSaved = host; });
				};
			});
		}

		/* ========== 卡 7：指示灯 ========== */
		const led0enabled = led.enabled;  /* 初始开关状态：保存时判断是否需要下发 helper */
		{
			const c = card(tr('指示灯', 'LED'));
			c.appendChild(E('p', { 'class': 'td-sect-d' }, [ tr('状态指示灯：绿=网络正常，红=网络异常（双色机型蓝=正常）。', 'LED: green = network OK, red = FAIL (blue on two-color models).') ]));

			const ledStatus = E('div', { 'style': 'display:flex;gap:14px;align-items:center;margin:6px 0' }, [
				E('span', { 'id': 'sc-led-dot', 'class': 'led-dot' }),
				E('span', { 'id': 'sc-led-txt' })
			]);
			const ledDot = ledStatus.querySelector('#sc-led-dot');  /* 直接引用，渲染期不依赖 root 树查找 */
			const ledTxt = ledStatus.querySelector('#sc-led-txt');
			c.appendChild(ledStatus);

			c.appendChild(row(tr('指示灯开关', 'LED switch'),
				E('button', { 'type': 'button', 'class': 'td-switch', 'id': 'sc-ledsw', 'aria-label': tr('指示灯开关', 'LED switch') })));
			const ledSw = c.querySelector('#sc-ledsw');
			const ledInputs = [0, 1, 2].map(i =>
				E('input', { 'type': 'text', 'class': 'net-i led-addr', 'id': 'sc-ledaddr' + (i + 1), 'spellcheck': 'false', 'placeholder': LED_DEF_ADDR[i], 'value': led.addrs[i] || '' }));
			ledInputs.forEach((inp, i) => c.appendChild(row(tr('检测地址 %d'.format(i + 1), 'Probe address %d'.format(i + 1)), inp)));

			const paintSw = () => ledSw.classList.toggle('on', led.enabled == '1');
			ledSw.addEventListener('click', () => { led.enabled = (led.enabled == '1') ? '0' : '1'; paintSw(); });
			paintSw();

			const paintLedStatus = () => {
				ledDot.className = 'led-dot' + (led.state == 'ok' ? ' led-ok' : led.state == 'fail' ? ' led-fail' : '');
				ledTxt.textContent = led.enabled != '1' ? tr('已关闭：指示灯熄灭，网络检测停止', 'Off: LED dimmed, probing stopped')
					: led.state == 'ok' ? (led.led == 'green' ? tr('网络正常（绿灯）', 'Network OK (green)') : tr('网络正常（蓝灯）', 'Network OK (blue)'))
					: led.state == 'fail' ? tr('网络异常（红灯）：检测地址均无法连通', 'Network FAIL (red): probes unreachable')
					: tr('检测中…', 'Probing…');
			};
			paintLedStatus();
			/* LED 状态 5s 轮询：只刷状态点与文本，不覆盖未保存的开关选择与地址输入 */
			poll.add(() => readLed().then(p => { led.state = p.state; led.led = p.led; paintLedStatus(); }), 5);

			/* 注册统一保存：LED 开关 + 检测地址 */
			this.registerSave(() => {
				const ledChanged = led.enabled != led0enabled
					|| ledInputs.some((inp, i) => (inp.value.trim() || LED_DEF_ADDR[i]) != led.addrs[i]);
				if (!ledChanged) return null;
				return () => callExec(LED, [ 'set', led.enabled, ledInputs[0].value.trim(), ledInputs[1].value.trim(), ledInputs[2].value.trim() ])
					.then(() => readLed())
					.then(res => { if (res && res.addrs) { led.addrs = res.addrs; ledInputs.forEach((inp, i) => inp.value = led.addrs[i] || LED_DEF_ADDR[i]); } });
			});
			root.appendChild(c);
		}

		/* ========== 底部动作条：保存并应用（统一） + 立即重启 + 查看日志 ========== */
		{
			const applyBtn = E('button', { 'type': 'button', 'class': 'btn primary large', 'id': 'sc-apply' }, [ tr('保存并应用', 'Save & apply') ]);
			const actions = E('div', { 'class': 'td-actions' }, [
				applyBtn, ' ',
				E('button', { 'type': 'button', 'class': 'btn large', 'id': 'sc-reboot' }, [ tr('立即重启', 'Reboot now') ]), ' ',
				E('button', { 'type': 'button', 'class': 'btn large', 'id': 'sc-logs' }, [ tr('查看日志', 'Logs') ])
			]);

			applyBtn.addEventListener('click', () => {
				if (applyBtn.disabled) return;
				const steps = saveFns.map(fn => fn()).filter(Boolean);
				if (!steps.length) { td.toast(tr('没有需要保存的修改', 'Nothing to save')); return; }
				applyBtn.disabled = true;
				steps.reduce((p, f) => p.then(f), Promise.resolve())
					.then(() => {
						td.toast(tr('已保存并应用', 'Saved and applied'));
						try { td.refreshChangesIndicator(); window.setTimeout(() => td.refreshChangesIndicator(), 1500); } catch (e) {}
					})
					.catch(e => ui.addNotification(null, E('p', tr('保存失败：', 'Could not save: ') + String(e.message || e)), 'error'))
					.finally(() => { applyBtn.disabled = false; });
			});

			actions.addEventListener('click', ev => {
				if (ev.target.id == 'sc-reboot') {
					if (!confirm(tr('确定立即重启设备？重启期间网络会中断约 1-2 分钟。', 'Reboot now? The network will be down for 1-2 minutes.')))
						return;
					ev.target.disabled = true;
					td.toast(tr('重启指令已下发，设备正在重启，请稍后重新登录…', 'Rebooting… please log in again in a minute.'));
					callExec(SCHED, [ 'rebootnow' ]).catch(() => { /* 重启会断开 rpcd，属预期 */ });
				}
				else if (ev.target.id == 'sc-logs') {
					location.href = L.url('admin', 'bingo', 'logs');
				}
			});
			root.appendChild(actions);
		}

		poll.start();
		return root;
	},

	/* 固件校验确认弹窗 */
	flashModal(cardEl, test, val) {
		const force = E('input', { 'type': 'checkbox' });
		const keep = cardEl.querySelector('#sc-keep');
		const items = [];
		if (test.size) items.push(E('li', {}, [ '%s: %1024.2mB'.format(tr('大小', 'Size'), test.size) ]));
		if (test.checksum) items.push(E('li', {}, [ '%s: %s'.format('MD5', test.checksum) ]));
		const body = [
			E('p', [ tr('固件已上传，请核对下方校验信息后点「继续」开始刷写。', 'The image was uploaded. Compare the checksums below, then press "Continue" to flash.') ]),
			E('ul', {}, items),
			E('p', {}, [ keep && keep.checked
				? tr('将以「保留配置」方式升级，当前设置会保留。', 'Upgrading while keeping settings.')
				: tr('将以「复位升级」方式刷写，配置会恢复出厂默认！', 'RESET upgrade: settings will be wiped to factory defaults!') ])
		];

		let block = false;
		if (test.code != 0 || !val.valid) {
			block = true;
			body.push(E('p', { 'class': 'alert-message danger' }, [
				test.stderr || tr('固件校验未通过：文件格式不受支持或不匹配本设备。', 'Image check failed: unsupported format or wrong device.')
			]));
			if (val.forcable)
				body.push(E('p', {}, [ E('label', { 'class': 'btn' }, [ force, ' ', tr('强制升级（仅确认固件无误时使用）', 'Force upgrade (only if you are sure)') ]) ]));
		}

		const cnt = E('button', { 'class': 'btn cbi-button-action important', 'click': ui.createHandlerFn(this, 'flashConfirm', keep, force) }, [ tr('继续', 'Continue') ]);
		if (block && val.forcable) { cnt.disabled = true; force.addEventListener('change', ev => { cnt.disabled = !ev.target.checked; }); }
		if (block && !val.forcable) { cnt.disabled = true; }

		body.push(E('div', { 'class': 'right' }, [
			E('button', { 'class': 'btn', 'click': ui.createHandlerFn(this, () => fs.remove('/tmp/firmware.bin').finally(ui.hideModal)) }, [ tr('取消', 'Cancel') ]), ' ', cnt
		]));

		ui.showModal(tr('刷写固件？', 'Flash image?'), body);
	},

	flashConfirm(keep, force) {
		ui.showModal(tr('正在刷写…', 'Flashing…'), [
			E('p', { 'class': 'spinning' }, [ tr('正在刷写固件，请勿断电！约 2-3 分钟后重新连接。', 'Flashing. DO NOT POWER OFF! Reconnect in about 2-3 minutes.') ])
		]);
		const args = [];
		if (!keep.checked) args.push('-n');  /* 未勾选保留配置 → 复位升级 */
		if (force.checked) args.push('--force');
		args.push('/tmp/firmware.bin');
		fs.exec('/sbin/sysupgrade', args);
		if (keep.checked) ui.awaitReconnect(window.location.host);
		else ui.awaitReconnect('192.168.1.1', 'immortalwrt.lan');
	},

	restoreConfirm(btn) {
		btn.textContent = tr('正在恢复…', 'Restoring…');
		return X('/sbin/sysupgrade', [ '--restore-backup', '/tmp/backup.tar.gz' ])
			.then(res => {
				if (res.code != 0)
					L.raise('Error', tr('恢复命令失败，代码 %d：%s', 'Restore failed, code %d: %s').format(res.code, res.stderr || ''));
				btn.textContent = tr('正在重启…', 'Rebooting…');
				return X('/sbin/reboot');
			})
			.then(res => {
				if (res.code != 0)
					L.raise('Error', tr('重启命令失败，代码 %d', 'Reboot failed, code %d').format(res.code));
				ui.hideModal();
				ui.showModal(tr('正在重启…', 'Rebooting…'), [
					E('p', { 'class': 'spinning' }, [ tr('设备正在重启。如果恢复了不同的 LAN 配置，可能需要重新连接。', 'The system is rebooting. If the restored configuration changed the LAN, you might need to reconnect manually.') ])
				]);
				ui.awaitReconnect(window.location.host, '192.168.1.1', 'immortalwrt.lan');
			})
			.catch(e => { ui.hideModal(); ui.addNotification(null, E('p', String(e.message || e)), 'error'); })
			.finally(() => { btn.textContent = tr('上传归档…', 'Upload archive…'); });
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
