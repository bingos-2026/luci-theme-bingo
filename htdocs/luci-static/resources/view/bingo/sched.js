/* 定时任务与开机自启：crontab 只读列表 + 启动项开关（关键服务锁保护）。
 * 数据面 /usr/libexec/bingo-sched.sh（list / toggle）；定时重启在系统中心页设置。 */
'use strict';
'require fs';
'require dom';
'require view';
'require bingo.common as td';

const T = td.T, esc = td.esc;
const tr = (s, en) => T(s, en);

const SCHED = '/usr/libexec/bingo-sched.sh';

const callExec = (cmd, params) =>
	L.resolveDefault(fs.exec(cmd, params), { code: -1, stdout: '', stderr: 'helper exec failed' });

function parseSched(out) {
	const res = { startup: [], cron: [] };
	let sec = '';
	(out || '').split('\n').forEach(line => {
		if (line === '===STARTUP===') { sec = 'startup'; return; }
		if (line === '===REBOOT===') { sec = 'reboot'; return; }
		if (!line) return;
		if (sec == 'startup') {
			const p = line.trim().split(/\s+/);
			if (p.length >= 3) res.startup.push({ name: p[0], on: p[1] == 'on', locked: p[2] == '1' });
		}
		else if (sec == '') res.cron.push(line);
	});
	return res;
}

/* 开机自启服务说明 */
const SVC_DESC = {
	'firewall': tr('防火墙与 NAT 规则', 'Firewall & NAT rules'),
	'network': tr('网络接口与连接管理', 'Network interfaces & connectivity'),
	'dnsmasq': tr('DHCP 与 DNS 解析', 'DHCP & DNS resolution'),
	'odhcpd': tr('IPv6 DHCP/RA 服务', 'IPv6 DHCP/RA'),
	'uhttpd': tr('Web 管理界面', 'Web admin UI'),
	'dropbear': tr('SSH 远程登录', 'SSH remote login'),
	'rpcd': tr('LuCI 后端服务', 'LuCI backend service'),
	'ubus': tr('系统进程通信总线', 'System IPC bus'),
	'system': tr('系统时钟与日志', 'System clock & logging'),
	'log': tr('系统日志服务', 'System log service'),
	'boot': tr('开机初始化流程', 'Boot initialization'),
	'urandom_seed': tr('随机数种子保存', 'Random seed persistence'),
	'cron': tr('定时任务调度', 'Cron scheduler'),
	'sysntpd': tr('NTP 网络对时', 'NTP time sync'),
	'sysfixtime': tr('开机时间兜底修复', 'Boot time fallback fix'),
	'telnet': tr('Telnet 远程登录（不安全，建议禁用）', 'Telnet login (insecure)'),
	'xl2tpd': tr('L2TP VPN 服务', 'L2TP VPN'),
	'openclash': tr('OpenClash 代理客户端', 'OpenClash proxy client'),
	'passwall': tr('PassWall 代理客户端', 'PassWall proxy client')
};

return view.extend({
	load() {
		return callExec(SCHED, [ 'list' ]);
	},

	render(res) {
		const sched = parseSched(res.stdout);
		const root = td.html(`<div class="td-look">
			<div class="td-head"><div>
				<h1 class="td-serif">${esc(tr('定时任务与开机自启', 'Scheduled tasks & startup'))}</h1>
				<p class="td-sub">${esc(tr('系统定时任务，以及各服务是否随开机自动启动。', 'System scheduled tasks and which services start on boot.'))}</p>
			</div></div>
			<div class="td-hint"><span style="display:block">${esc(tr('注：开机自启开关点击即生效；定时重启在「系统中心」页设置。', 'Note: startup toggles apply instantly; the scheduled reboot lives in System Center.'))}</span></div>
		</div>`);

		const card = title => { const s = document.createElement('section'); s.className = 'td-card td-sect'; s.appendChild(E('h3', { 'class': 'td-sect-t' }, [title])); return s; };

		/* 定时任务（只读） */
		{
			const c = card(tr('定时任务', 'Scheduled tasks'));
			const cr = E('div', { 'class': 'td-hint' });
			if (!sched.cron.length)
				cr.textContent = tr('当前没有自定义定时任务。', 'No custom scheduled tasks.');
			else
				sched.cron.forEach(line => cr.appendChild(E('div', { 'class': 'net-f mono' }, [ line ])));
			c.appendChild(cr);
			root.appendChild(c);
		}

		/* 开机自启 */
		{
			const c = card(tr('开机自启', 'Startup services'));
			const tbl = E('table', { 'class': 'table' });
			tbl.appendChild(E('tr', { 'class': 'tr-head' }, [
				E('th', {}, [ tr('服务', 'Service') ]), E('th', {}, [ tr('说明', 'Description') ]),
				E('th', {}, [ tr('开机自启', 'Autostart') ]), E('th', {}, [ tr('操作', 'Action') ])
			]));
			sched.startup.forEach(s => {
				let op;
				if (s.locked)
					op = E('span', { 'style': 'color:var(--ink-3)' }, [ tr('系统组件', 'System') ]);
				else {
					op = E('button', { 'class': 'btn small', 'data-name': s.name }, [ s.on ? tr('禁用', 'Disable') : tr('启用', 'Enable') ]);
					op.addEventListener('click', () => {
						const want = s.on ? 'off' : 'on';
						const cells = op.closest('tr').querySelectorAll('td');
						callExec(SCHED, [ 'toggle', s.name, want ]).then(r => {
							if ((r.code || 0) != 0) { alert(tr('操作失败：', 'Failed: ') + String(r.stdout || r.stderr || '')); return; }
							s.on = (want == 'on');  /* 行内就地更新，避免整页重渲染 */
							if (cells[2]) cells[2].textContent = s.on ? tr('已启用', 'On') : tr('已禁用', 'Off');
							op.textContent = s.on ? tr('禁用', 'Disable') : tr('启用', 'Enable');
						});
					});
				}
				tbl.appendChild(E('tr', {}, [
					E('td', {}, [ s.name ]),
					E('td', { 'style': 'color:var(--ink-2)' }, [ (SVC_DESC[s.name] || tr('应用启动项', 'Application service')) + (s.locked ? ' · ' + tr('系统组件，不可关闭', 'system, locked') : '') ]),
					E('td', {}, [ s.on ? tr('已启用', 'On') : tr('已禁用', 'Off') ]),
					E('td', {}, [ op ])
				]));
			});
			c.appendChild(tbl);
			root.appendChild(c);
		}

		return root;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
