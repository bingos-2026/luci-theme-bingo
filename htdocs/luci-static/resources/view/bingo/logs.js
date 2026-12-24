/* 日志（融合页）：配置 / 系统 / 内核 三个内部页签。
 * 配置 = 原生系统页「日志配置」：logd 缓冲区/落盘文件/外发服务器（system.@system[0] + /etc/init.d/log restart）。
 * 系统 = ubus luci getSyslog；内核 = ubus luci getDmesg。 */
'use strict';
'require fs';
'require rpc';
'require ui';
'require view';
'require bingo.common as td';

const T = td.T, icon = td.icon, esc = td.esc;
const tr = (s, en) => T(s, en);

/* 本版固件 rpcd 无 luci.getSyslog/getDmesg，与原生日志页同源：
 * 系统 = /usr/libexec/syslog-wrapper（缺省回退 /bin/logread），内核 = /bin/dmesg -r。 */
const callCommit = rpc.declare({ object: 'uci', method: 'commit', params: [ 'config' ] });
const callUciDelete = rpc.declare({ object: 'uci', method: 'delete', params: [ 'config', 'section', 'options' ] });

const SYSLOG_WRAPPER = '/usr/libexec/syslog-wrapper';
const FALLBACK_LOGREAD = '/bin/logread';

const fetchLog = (path, args) => L.resolveDefault(fs.exec_direct(path, args), '');

const fetchSyslog = () => L.resolveDefault(fs.stat(SYSLOG_WRAPPER), null)
	.then(st => fetchLog(st && st.path ? SYSLOG_WRAPPER : FALLBACK_LOGREAD));

const fetchKernlog = () => fetchLog('/bin/dmesg', [ '-r' ]);

const TABS = [
	[ 'conf', tr('配置', 'Settings') ],
	[ 'sys', tr('系统', 'System log') ],
	[ 'kern', tr('内核', 'Kernel log') ]
];

return view.extend({
	load() {
		/* 58r：被管态全站配置锁 */
		td.managedLock();
		return Promise.all([
			td.uciSection('system', '@system[0]'),
			fetchSyslog(),
			fetchKernlog()
		]);
	},

	render([ sys, syslog, dmesg ]) {
		const seg = TABS.map(([ k, n ], i) =>
			`<button type="button" data-tab="${k}"${i == 0 ? ' data-def="1"' : ''}>${esc(n)}</button>`).join('');

		const root = td.html(`<div class="td-look td-log">
			<div class="td-head"><div>
				<h1 class="td-serif">${esc(tr('日志管理', 'Logs'))}</h1>
				<p class="td-sub">${esc(tr('日志设置，以及系统与内核日志的查看与导出。', 'Log settings plus system and kernel log viewing and export.'))}</p>
			</div></div>

			<div class="td-seg" id="lg-tabs">${seg}</div>

			<section class="td-card td-sect" data-pane="conf">
				<h3 class="td-sect-t">${esc(tr('日志配置', 'Log settings'))}</h3>
				<div class="td-row"><div class="lb"><b>${esc(tr('内存缓冲区大小 (KB)', 'Ring buffer size (KB)'))}</b><small>${esc(tr('留空 = 默认 64 KB。', 'Empty = default 64 KB.'))}</small></div>
					<input type="text" class="net-i" id="lg-size" placeholder="64" value="${esc(String(sys.log_size || ''))}"></div>
				<div class="td-row"><div class="lb"><b>${esc(tr('记录到文件', 'Log to file'))}</b><small>${esc(tr('留空 = 只存内存，重启即清空。填写路径（如 /tmp/log.log）则落盘。', 'Empty = memory only (cleared on reboot). A path like /tmp/log.log keeps logs on flash.'))}</small></div>
					<input type="text" class="net-i" id="lg-file" placeholder="${esc(tr('例如 /tmp/log.log', 'e.g. /tmp/log.log'))}" value="${esc(String(sys.log_file || ''))}"></div>
				<div class="td-row"><div class="lb"><b>${esc(tr('外发日志服务器', 'Remote log server'))}</b><small>${esc(tr('把日志实时发到这台服务器，留空 = 不外发。', 'Stream logs to this server. Empty = off.'))}</small></div>
					<input type="text" class="net-i" id="lg-ip" placeholder="${esc(tr('IP 或主机名', 'IP or hostname'))}" value="${esc(String(sys.log_ip || ''))}"></div>
				<div class="td-row"><div class="lb"><b>${esc(tr('端口 / 协议', 'Port / protocol'))}</b></div>
					<input type="text" class="net-i" id="lg-port" placeholder="514" value="${esc(String(sys.log_port || ''))}" style="width:110px">
					<select class="net-i" id="lg-proto" style="width:110px"><option value="udp">UDP</option><option value="tcp">TCP</option></select></div>
				<div class="td-hint" id="lg-out">${icon('info')}<span>${esc(tr('修改后点底部「保存并应用」，logd 会重启，内存中的旧日志会被清空。', 'After editing, press "Save & apply" at the bottom; logd restarts, clearing the in-memory log.'))}</span></div>
			</section>

			<section class="td-card td-sect" data-pane="sys">
				<h3 class="td-sect-t">${esc(tr('系统日志', 'System log'))}
					<button type="button" class="btn small" id="lg-exp-sys">${esc(tr('导出', 'Export'))}</button>
					<button type="button" class="btn small" id="lg-ref-sys">${esc(tr('刷新', 'Refresh'))}</button></h3>
				<pre class="diag-out" id="lg-out-sys">${esc(String(syslog || tr('（空）', '(empty)')))}</pre>
			</section>

			<section class="td-card td-sect" data-pane="kern">
				<h3 class="td-sect-t">${esc(tr('内核日志', 'Kernel log'))}
					<button type="button" class="btn small" id="lg-exp-kern">${esc(tr('导出', 'Export'))}</button>
					<button type="button" class="btn small" id="lg-ref-kern">${esc(tr('刷新', 'Refresh'))}</button></h3>
				<pre class="diag-out" id="lg-out-kern">${esc(String(dmesg || tr('（空）', '(empty)')))}</pre>
			</section>

			<div class="td-actions"><button type="button" class="btn primary large" id="lg-save">${esc(tr('保存并应用', 'Save & apply'))}</button></div>
		</div>`);

		this.root = root;

		/* 页签切换（内部子页面，无路由） */
		const tabs = root.querySelector('#lg-tabs');
		const panes = root.querySelectorAll('[data-pane]');
		const press = td.press;
		const show = k => {
			tabs.querySelectorAll('button').forEach(b => press(b, b.dataset.tab == k));
			panes.forEach(p => { p.style.display = p.dataset.pane == k ? '' : 'none'; });
		};
		tabs.querySelectorAll('button').forEach(b => b.addEventListener('click', () => show(b.dataset.tab)));
		show('conf');

		/* 配置保存 */
		const g = id => root.querySelector(id);
		const proto = g('#lg-proto');
		proto.value = String(sys.log_protocol || 'udp');
		if (proto.value != 'tcp' && proto.value != 'udp') proto.value = 'udp';

		g('#lg-save').addEventListener('click', () => {
			const btn = g('#lg-save'), out = g('#lg-out');
			if (btn.disabled) return;
			const size = g('#lg-size').value.trim();
			const file = g('#lg-file').value.trim();
			const ip = g('#lg-ip').value.trim();
			const port = g('#lg-port').value.trim();

			if (size && (!/^\d+$/.test(size) || +size < 0 || +size > 10240)) {
				td.toast(tr('缓冲区大小须为 0-10240 的整数 (KB)', 'Buffer size must be 0-10240 (KB)'));
				return;
			}
			if (port && (!/^\d+$/.test(port) || +port < 1 || +port > 65535)) {
				td.toast(tr('端口须为 1-65535 的整数', 'Port must be 1-65535'));
				return;
			}

			btn.disabled = true;
			const setVals = {}, delOpts = [];
			setVals.log_size = size || '64';
			if (file) setVals.log_file = file; else delOpts.push('log_file');
			if (ip) {
				setVals.log_ip = ip;
				setVals.log_port = port || '514';
				setVals.log_protocol = proto.value;
			}
			else delOpts.push('log_ip', 'log_port', 'log_protocol');

			const steps = [ td.uciSet('system', '@system[0]', setVals) ];
			if (delOpts.length)
				steps.push(L.resolveDefault(callUciDelete('system', '@system[0]', delOpts), null).then(() => callCommit('system')));

			Promise.all(steps)
				.then(() => L.resolveDefault(fs.exec('/etc/init.d/log', [ 'restart' ]), null))
				.then(() => td.toast(tr('已保存并应用', 'Saved and applied')))
				.catch(e => ui.addNotification(null, E('p', tr('保存失败：', 'Could not save: ') + String(e.message || e)), 'error'))
				.finally(() => { btn.disabled = false; });
		});

		/* 日志刷新 */
		const refresh = (el, call) => call()
			.then(v => { el.textContent = String(v || tr('（空）', '(empty)')); td.toast(tr('已刷新', 'Refreshed')); });
		g('#lg-ref-sys').addEventListener('click', () => refresh(g('#lg-out-sys'), fetchSyslog));
		g('#lg-ref-kern').addEventListener('click', () => refresh(g('#lg-out-kern'), fetchKernlog));

		/* 日志导出：拉最新内容 → Blob 下载（文件名带日期时间） */
		const stamp = () => {
			const d = new Date();
			const p = n => (n < 10 ? '0' : '') + n;
			return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
		};
		const exportLog = (base, call) => call()
			.then(txt => {
				const blob = new Blob([ String(txt || '') ], { 'type': 'text/plain;charset=utf-8' });
				const a = E('a', { 'href': URL.createObjectURL(blob), 'download': `${base}-${stamp()}.log` });
				document.body.appendChild(a);
				a.click();
				document.body.removeChild(a);
				URL.revokeObjectURL(a.href);
				td.toast(tr('已导出', 'Exported'));
			});
		g('#lg-exp-sys').addEventListener('click', () => exportLog('syslog', fetchSyslog));
		g('#lg-exp-kern').addEventListener('click', () => exportLog('dmesg', fetchKernlog));

		return root;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
