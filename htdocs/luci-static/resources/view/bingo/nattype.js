/* NAT 类型：对称 / 全锥 / 全锥+IPv6（firewall @defaults fullcone(_6)）。数据面 /usr/libexec/bingo-fw.sh */
'use strict';
'require fs';
'require dom';
'require view';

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
		var cur = 'fullcone';
		var line = (res.stdout || '').trim().split(/\s+/);
		if (line.length >= 2) cur = line[1];

		var NOTES = {
			sym: T('对称 NAT：每个目标使用独立端口映射，安全性最高；联机（NAT 透传）体验最差。', 'Symmetric NAT: per-destination mapping, most secure, worst for online gaming.'),
			fullcone: T('全锥 NAT（IPv4）：内网主机对外的端口对任意来源开放，联机/NAT 类型检测最好，游戏、视频通话推荐。', 'Full-cone NAT (IPv4): best NAT type for gaming and calls, recommended.'),
			fullcone6: T('全锥 NAT（IPv4 + IPv6）：在 IPv4 全锥基础上对 IPv6 同样生效。', 'Full-cone NAT (IPv4 + IPv6): also applies full-cone to IPv6.')
		};

		var sel = E('select', { 'class': 'net-i', 'id': 'nt-sel' });
		[['sym', T('对称 NAT', 'Symmetric')], ['fullcone', T('全锥 NAT', 'Full cone')], ['fullcone6', T('全锥 NAT（含 IPv6）', 'Full cone + IPv6')]].forEach(function(p) {
			sel.appendChild(E('option', { 'value': p[0] }, [p[1]]));
		});
		sel.value = cur;

		var note = E('div', { 'class': 'td-hint' }, [NOTES[cur]]);
		var out = E('div', { 'class': 'td-hint', 'id': 'nt-out' });
		sel.addEventListener('change', function() { note.textContent = NOTES[sel.value]; });

		var save = E('button', { 'class': 'btn primary large' }, [T('保存并应用', 'Save & apply')]);
		save.addEventListener('click', function() {
			if (save.disabled) return;
			save.disabled = true;
			out.textContent = T('正在应用并重载防火墙（fw4 reload），约需数秒…', 'Applying, reloading firewall…');
			callExec(['nattype', sel.value]).then(function(r) {
				out.textContent = (r.code || 0) != 0
					? T('应用失败：', 'Failed: ') + String(r.stdout || r.stderr || '')
					: (cur = sel.value, T('已切换为：', 'Switched to: ') + sel.options[sel.selectedIndex].text);
			}).catch(function(e) {
				out.textContent = String(e.message || e);
			}).finally(function() { save.disabled = false; });
		});

		root.appendChild(E('div', { 'class': 'td-head' }, [
			E('div', {}, [
				E('p', { 'class': 'td-eyebrow' }, [T('安全', 'Security')]),
				E('h1', { 'class': 'td-serif' }, [T('NAT 类型', 'NAT Type')]),
				E('p', { 'class': 'td-sub' }, [T('切换 NAT 会话类型。默认全锥 NAT，联机体验最好。', 'Switch NAT session type. Full-cone by default, best for online play.')])
			])
		]));
		root.appendChild(E('div', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [T('NAT 类型', 'NAT Type')]),
			E('div', { 'class': 'net-grp', 'style': 'display:flex;gap:8px;align-items:center' }, [sel, save]),
			note,
			out
		]));
		return root;
	}
});
