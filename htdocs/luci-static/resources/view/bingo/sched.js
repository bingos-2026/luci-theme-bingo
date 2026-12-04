/* 定时与启动：crontab 只读列表 + 启动项开关（关键服务锁保护）。数据面 /usr/libexec/bingo-sched.sh */
'use strict';
'require fs';
'require dom';
'require view';

var HELPER = '/usr/libexec/bingo-sched.sh';

function callExec(params) {
	return L.resolveDefault(fs.exec(HELPER, params), { code: -1, stdout: '', stderr: 'helper exec failed' });
}

function tr(s, en) { return _('' + s, en); }

return view.extend({
	load: function() {
		return callExec(['list']);
	},

	parse: function(out) {
		var res = { startup: [], cron: [], reboot: [0, 3, 0] }, sec = '';
		(out.stdout || '').split('\n').forEach(function(line) {
			if (line === '===STARTUP===') { sec = 'startup'; return; }
			if (line === '===REBOOT===') { sec = 'reboot'; return; }
			if (!line) return;
			if (sec == 'startup') {
				var p = line.trim().split(/\s+/);
				if (p.length >= 3) res.startup.push({ name: p[0], on: p[1] == 'on', locked: p[2] == '1' });
			}
			else if (sec == 'reboot') {
				var q = line.trim().split(/\s+/);
				if (q.length >= 3) res.reboot = [q[0] == '1', parseInt(q[1], 10), parseInt(q[2], 10)];
			}
			else res.cron.push(line);
		});
		return res;
	},

	render: function(raw) {
		var self = this, data = this.parse(raw), root = E('div', { 'class': 'td-look' });
		var cr = E('div', { 'class': 'td-hint', 'id': 'sched-cron' });

		/* 定时任务列表（只读，标注 bingo-reboot 由重启页管理） */
		if (!data.cron.length)
			cr.textContent = tr('当前没有自定义定时任务。', 'No custom scheduled tasks.');
		else {
			data.cron.forEach(function(line) {
				cr.appendChild(E('div', { 'class': 'net-f mono' }, [line]));
			});
		}

		/* 启动项开关表 */
		var DESC = {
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
		var tbl = E('table', { 'class': 'table', 'id': 'sched-tbl' });
		tbl.appendChild(E('tr', { 'class': 'tr-head' }, [
			E('th', {}, [tr('服务', 'Service')]), E('th', {}, [tr('说明', 'Description')]), E('th', {}, [tr('开机自启', 'Autostart')]), E('th', {}, [tr('操作', 'Action')])
		]));
		data.startup.forEach(function(s) {
			var op;
			if (s.locked)
				op = E('span', { 'style': 'color:var(--ink-3)' }, [tr('系统组件', 'System')]);
			else {
				op = E('button', { 'class': 'btn small', 'data-name': s.name }, [s.on ? tr('禁用', 'Disable') : tr('启用', 'Enable')]);
				op.addEventListener('click', function() {
					var want = s.on ? 'off' : 'on';
					var row = op.closest('tr');
					var cells = row ? row.querySelectorAll('td') : [];
					callExec(['toggle', s.name, want]).then(function(r) {
						if ((r.code || 0) != 0) {
							alert(tr('操作失败：', 'Failed: ') + String(r.stdout || r.stderr || ''));
							return;
						}
						/* 行内就地更新，避免整页重渲染 */
						s.on = (want == 'on');
						if (cells[2]) cells[2].textContent = s.on ? tr('已启用', 'On') : tr('已禁用', 'Off');
						op.textContent = s.on ? tr('禁用', 'Disable') : tr('启用', 'Enable');
					});
				});
			}
			tbl.appendChild(E('tr', {}, [
				E('td', {}, [s.name]),
				E('td', { 'style': 'color:var(--ink-2)' }, [
					(DESC[s.name] || tr('应用启动项', 'Application service'))
					+ (s.locked ? ' · ' + tr('系统组件，不可关闭', 'system, locked') : '')
				]),
				E('td', {}, [s.on ? tr('已启用', 'On') : tr('已禁用', 'Off')]),
				E('td', {}, [op])
			]));
		});

		root.appendChild(E('div', { 'class': 'td-head' }, [
			E('div', {}, [
				E('h1', { 'class': 'td-serif' }, [tr('定时/启动', 'Schedules / Startup')]),
				E('p', { 'class': 'td-sub' }, [tr('定时重启请前往「重启」子页。系统关键服务的自启不可关闭。', 'For scheduled reboots use the Reboot sub-page. Critical services cannot be disabled.')])
			])
		]));
		root.appendChild(E('div', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [tr('定时任务（只读）', 'Scheduled tasks (read-only)')]),
			cr
		]));
		root.appendChild(E('div', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [tr('开机自启', 'Startup services')]),
			tbl
		]));
		return root;
	}
});
