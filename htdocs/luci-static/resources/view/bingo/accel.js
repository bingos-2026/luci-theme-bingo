/* 快速转发：无 / 软件转发 / 硬件转发（firewall @defaults flow_offloading(_hw)）。数据面 /usr/libexec/bingo-fw.sh */
'use strict';
'require fs';
'require dom';
'require view';

/* 修正（20261207 r75）：const T 原先夹在 require 指令块之前，
   LuCI 加载器只解析文件开头连续的 'require xxx' 指令，语句一中断
   view/fs/dom 均未导入，页面报 TypeError: view.extend is not a function */
const T = (zh, en) => (/^zh/i.test(document.documentElement.getAttribute('lang') || '') ? zh : en);

var HELPER = '/usr/libexec/bingo-fw.sh';

function callExec(params) {
	return L.resolveDefault(fs.exec(HELPER, params), { code: -1, stdout: '', stderr: 'helper exec failed' });
}


return view.extend({
	load: function() {
		return callExec(['get']);
	},

	render: function(res) {
		var root = E('div', { 'class': 'td-look' });
		var cur = 'hw';
		var line = (res.stdout || '').trim().split(/\s+/);
		if (line.length >= 1) cur = line[0];

		var NOTES = {
			none: T('转发完全由内核 netfilter 逐包处理，规则兼容性最好，吞吐最低。', 'No offload: full netfilter processing, best compatibility, lowest throughput.'),
			soft: T('软件转发：建立连接后由内核快速转发，CPU 占用低，吞吐中等。', 'Software offload: kernel fast path, lower CPU, medium throughput.'),
			hw: T('硬件转发（HWNAT）：由 SoC 转发引擎直通转发，吞吐最高。个别复杂规则（如深度端口映射）场景若异常，可切回软件转发。', 'Hardware offload: SoC forwarding engine, highest throughput. Switch back to software offload if a complex rule misbehaves.')
		};

		var sel = E('select', { 'class': 'net-i', 'id': 'ac-sel' });
		[['none', T('无', 'Disabled')], ['soft', T('软件转发', 'Software offload')], ['hw', T('硬件转发', 'Hardware offload')]].forEach(function(p) {
			sel.appendChild(E('option', { 'value': p[0] }, [p[1]]));
		});
		sel.value = cur;

		var note = E('div', { 'class': 'td-hint' }, [NOTES[cur]]);
		var out = E('div', { 'class': 'td-hint', 'id': 'ac-out', 'hidden': '' });
		sel.addEventListener('change', function() { note.textContent = NOTES[sel.value]; });

		var save = E('button', { 'class': 'btn primary large' }, [T('保存并应用', 'Save & apply')]);
		save.addEventListener('click', function() {
			if (save.disabled) return;
			save.disabled = true;
			out.hidden = false;
			out.textContent = T('正在应用并重载防火墙（fw4 reload），约需数秒…', 'Applying, reloading firewall…');
			callExec(['offload', sel.value]).then(function(r) {
				out.textContent = (r.code || 0) != 0
					? T('应用失败：', 'Failed: ') + String(r.stdout || r.stderr || '')
					: T('已切换为：', 'Switched to: ') + sel.options[sel.selectedIndex].text;
			}).catch(function(e) {
				out.textContent = String(e.message || e);
			}).finally(function() { save.disabled = false; });
		});

		root.appendChild(E('div', { 'class': 'td-head' }, [
			E('div', {}, [
				E('h1', { 'class': 'td-serif' }, [T('快速转发', 'Hardware/Software Offload')]),
				E('p', { 'class': 'td-sub' }, [T('控制流量转发加速方式，默认硬件转发。', 'Controls packet forwarding acceleration. Hardware offload by default.')])
			])
		]));
		root.appendChild(E('div', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [T('转发模式', 'Mode')]),
			E('div', { 'class': 'net-grp', 'style': 'display:flex;gap:8px;align-items:center' }, [sel, save]),
			note,
			out
		]));
		return root;
	}
});
