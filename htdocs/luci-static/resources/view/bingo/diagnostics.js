'use strict';
'require view';
'require ui';
'require rpc';
'require dom';
'require bingo.common as td';

/* 网络诊断页 —— 网络 → 网络诊断。
 * 版式参照 TP-Link/小米诊断工具：三工具切换（Ping/路由追踪/域名解析）+ 目标输入
 * + 执行按钮 + 终端风格输出框，执行期间按钮转圈防重复提交。
 * 后端走 fs.exec（acl 白名单 /bin/ping、/bin/traceroute、/usr/bin/nslookup），流式回读。 */

const T = td.T, esc = td.esc;

const callExec = rpc.declare({
	object: 'file', method: 'exec',
	params: [ 'command', 'params' ],
	expect: { '': {} }
});
const callRead = rpc.declare({
	object: 'fs', method: 'read',
	params: [ 'path' ],
	expect: { '': {} }
});

		/* 工具定义：命令、参数模板（%s=目标）、结果标题 */
		const TOOLS = {
			ping:   { label: T('Ping', 'Ping'), cmd: '/bin/ping', args: (t, hops) => ['-c', '4', '-W', '2', t], unit: T('次', 'times') },
			trace:  { label: T('路由追踪', 'Traceroute'), cmd: '/bin/traceroute', args: (t, hops) => ['-n', '-m', String(hops), '-w', '1', t], unit: '' },
			nslookup: { label: T('域名解析', 'NSLookup'), cmd: '/usr/bin/nslookup', args: t => [t], unit: '' }
		};

return view.extend({
	render() {
		/* 58r：被管态全站配置锁 */
		td.managedLock();
		const host = E('input', { id: 'diag-host', 'class': 'net-i', type: 'text',
			placeholder: T('如 192.168.1.1 或 www.baidu.com', 'e.g. 192.168.1.1 or www.baidu.com') });
		/* 默认目标随界面语言：中文=baidu（国内可达），非中文=google（国际可达） */
		host.value = /^zh/i.test(document.documentElement.getAttribute('lang') || '') ? 'www.baidu.com' : 'www.google.com';
		/* 跳数：仅路由追踪用（默认 10，限 1–30），控制整页等待时长 */
		const hops = E('input', { id: 'diag-hops', 'class': 'net-i', type: 'number', min: '1', max: '30', value: '10', style: 'max-width:110px' });
		const out = E('pre', { 'class': 'diag-out' }, [T('选择工具，输入目标地址后点「开始诊断」。', 'Pick a tool, enter a target and click Start.')]);
		const stat = E('span', { 'class': 'diag-stat' }, ['']);

		/* 工具切换：TP-Link 式页签按钮 */
		const tabs = {};
		let cur = 'ping';
		const bar = E('div', { 'class': 'diag-tabs' },
			Object.keys(TOOLS).map(k => {
				const b = E('button', { 'class': 'btn diag-tab' }, [TOOLS[k].label]);
				b.addEventListener('click', () => {
					cur = k;
					for (const j in tabs) tabs[j].classList.toggle('active', j == k);
					/* 跳数行仅路由追踪显示 */
					const hr = document.getElementById('diag-hops-row');
					if (hr) hr.style.display = (k == 'trace') ? '' : 'none';
				});
				tabs[k] = b;
				return b;
			}));
		tabs.ping.classList.add('active');

		const runBtn = E('button', { 'class': 'btn primary large' }, [T('开始诊断', 'Start')]);
		runBtn.addEventListener('click', ui.createHandlerFn(this, () => {
			const t = host.value.trim();
			if (!t) { td.toast(T('请输入目标地址', 'Enter a target address')); return; }
			if (!/^[A-Za-z0-9.\-_:]+$/.test(t)) { td.toast(T('目标地址含非法字符', 'Target contains invalid characters')); return; }
			const tool = TOOLS[cur];
			let hopsV = 10;
			if (cur == 'trace') {
				const hv = Number(String(hops.value).trim());
				if (!(hv >= 1 && hv <= 30 && hv === Math.floor(hv))) { td.toast(T('跳数须为 1–30 的整数', 'Hops must be an integer 1-30')); return; }
				hopsV = hv;
			}
			out.textContent = '';
			stat.textContent = T('诊断中…（路由追踪约 %s 秒）', 'Running… (traceroute may take ~%s s)').replace('%s', String(hopsV * 3));
			return callExec(tool.cmd, tool.args(t, hopsV)).then(res => {
				out.textContent = (res.stdout || '') + (res.stderr || '');
				stat.textContent = T('完成（退出码 %s）', 'Done (exit %s)').replace('%s', String(res.code));
			}).catch(e => {
				stat.textContent = '';
				td.toast(T('执行失败：', 'Failed: ') + (e && e.message ? e.message : e));
			});
		}));

		return E('div', { 'class': 'td-diag' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('网络诊断', 'Diagnostics')]),
				E('small', {}, [T('Ping / 路由追踪 / 域名解析。', 'Ping / traceroute / DNS lookup.')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				bar,
				E('div', { 'class': 'net-f' }, [
					E('label', { 'for': 'diag-host' }, [T('目标地址', 'Target')]), host
				]),
				E('div', { 'class': 'net-f', id: 'diag-hops-row', style: 'display:none' }, [
					E('label', { 'for': 'diag-hops' }, [T('最大跳数', 'Max hops')]), hops
				]),
				E('div', { 'class': 'diag-actions' }, [
					runBtn,
					stat
				])
			]),
			E('section', { 'class': 'td-card td-sect' }, [out])
		]);
	}
});
