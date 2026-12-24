/* 指示灯：网络检测状态 + 检测地址 + 开关（双色状态灯 blue:status / red:status）。
   原生 LED 自定义配置功能已移除；数据面 /usr/libexec/bingo-led.sh
   架构：后台 loop 持续检测互联网 → 结果写 /tmp/bingo-led.result → 页面直接 fs.read 读取（读路径不依赖 fs.exec）。 */
'use strict';
'require fs';
'require dom';
'require view';
'require poll';

var HELPER = '/usr/libexec/bingo-led.sh';
var RESULT = '/tmp/bingo-led.result';
var DEF_ADDR = ['223.5.5.5', '119.29.29.29', 'www.jd.com'];

function callExec(params) {
	/* 58r：被管态全站配置锁 */
	td.managedLock();

	return L.resolveDefault(fs.exec(HELPER, params), { code: -1, stdout: '', stderr: 'helper exec failed' });
}

function readResult() {
	/* fs.read 返回结果文件字符串；文件不存在/读失败兜底空串，parse 会用默认值 */
	return L.resolveDefault(fs.read(RESULT), '').catch(function() { return ''; });
}

const T = (zh, en) => (/^zh/i.test(document.documentElement.getAttribute('lang') || '') ? zh : en);

return view.extend({
	load: function() {
		/* 直接读后台 loop 写的结果文件，返回解析后的状态对象 */
		return readResult().then(this.parse.bind(this));
	},

	parse: function(txt) {
		var res = { enabled: '1', state: 'off', led: 'blue', addrs: DEF_ADDR.slice() };
		(txt || '').split('\n').forEach(function(line) {
			var m;
			if ((m = line.match(/^enabled=(\d+)$/))) res.enabled = m[1];
			else if ((m = line.match(/^state=(\S+)$/))) res.state = m[1];
			else if ((m = line.match(/^led=(\S+)$/))) res.led = m[1];
			else if ((m = line.match(/^addr([123])=(\S+)$/))) res.addrs[+m[1] - 1] = m[2];
		});
		return res;
	},

	render: function(data) {
		var self = this, root = E('div', { 'class': 'td-look' });

		root.appendChild(E('div', { 'class': 'td-head' }, [
			E('div', {}, [
				E('h1', { 'class': 'td-serif' }, [T('指示灯', 'LED')]),
				E('p', { 'class': 'td-sub' }, [T('状态灯自动变色：绿=网络正常，红=网络异常（检测地址均不通；双色机型为蓝=正常）', 'LED: green = network OK, red = network FAIL (all probes unreachable; blue on two-color models)')])
			])
		]));

		var wrap = function() { return E('div', { 'class': 'td-card td-sect' }); };

		/* 状态卡 */
		var dot = E('span', { 'id': 'led-dot', 'class': 'led-dot' });
		var txt = E('span', { 'id': 'led-txt' });
		var statusCard = wrap();
		statusCard.style.display = 'flex';
		statusCard.style.alignItems = 'center';
		statusCard.style.gap = '14px';
		statusCard.appendChild(dot);
		statusCard.appendChild(txt);

		/* 检测地址卡 */
		var addrCard = wrap();
		addrCard.appendChild(E('div', { 'class': 'led-lb' }, [T('检测地址（最多 3 个，任一可连通即判定网络正常）', 'Probe addresses (up to 3)')]));
		var inputs = [0, 1, 2].map(function(i) {
			var inp = E('input', { 'type': 'text', 'class': 'cbi-input-text led-addr', 'id': 'led-addr' + (i + 1),
				'spellcheck': 'false', 'placeholder': DEF_ADDR[i] });
			return inp;
		});
		inputs.forEach(function(inp, i) {
			inp.value = data.addrs[i];
			addrCard.appendChild(inp);
		});

		/* 开关卡（滑动开关，与主题其它开关样式一致；点击后需保存） */
		var swCard = wrap();
		swCard.style.display = 'flex';
		swCard.style.alignItems = 'center';
		swCard.style.justifyContent = 'space-between';
		swCard.appendChild(E('div', { 'class': 'led-lb', 'style': 'margin:0' }, [T('指示灯开关（关闭后指示灯熄灭、网络检测停止）', 'LED switch (off = dim, stop probing)')]));
		var sw = E('button', { 'type': 'button', 'class': 'td-switch', 'id': 'led-sw', 'aria-label': T('指示灯开关', 'LED switch') });
		swCard.appendChild(sw);

		/* 保存并应用 */
		var save = E('button', { 'type': 'button', 'class': 'btn primary large', 'id': 'led-save' }, [T('保存并应用', 'Save & apply')]);

		root.appendChild(statusCard);
		root.appendChild(addrCard);
		root.appendChild(swCard);
		root.appendChild(E('div', { 'class': 'led-actions' }, [save]));

		function paintSw() {
			sw.classList.toggle('on', data.enabled == '1');
		}

		function paintStatus() {
			dot.className = 'led-dot' + (data.state == 'ok' ? ' led-ok' : data.state == 'fail' ? ' led-fail' : '');
			txt.textContent = data.enabled != '1' ? T('已关闭：指示灯熄灭，网络检测停止', 'Off: LED dimmed, probing stopped')
				: data.state == 'ok' ? (data.led == 'green' ? T('网络正常（绿灯）', 'Network OK (green)') : T('网络正常（蓝灯）', 'Network OK (blue)'))
				: data.state == 'fail' ? T('网络异常（红灯）：检测地址均无法连通', 'Network FAIL (red): probes unreachable')
				: T('检测中…', 'Probing…');
		}

		sw.addEventListener('click', function() {
			data.enabled = (data.enabled == '1') ? '0' : '1';
			paintSw();
		});

		save.addEventListener('click', function() {
			save.disabled = true;
			var args = ['set', data.enabled, inputs[0].value.trim(), inputs[1].value.trim(), inputs[2].value.trim()];
			/* 保存配置仍走 helper set（写 uci + 重启守护）；保存后读结果文件刷新回显 */
			callExec(args).then(function() {
				return readResult().then(function(txt) {
					data = self.parse(txt);
					inputs.forEach(function(inp, i) { inp.value = data.addrs[i]; });
					paintSw();
					paintStatus();
					save.disabled = false;
					save.textContent = T('已应用 ✓', 'Applied ✓');
					setTimeout(function() { save.textContent = T('保存并应用', 'Save & apply'); }, 2000);
				});
			});
		});

		paintSw();
		paintStatus();
		poll.add(function() {
			return readResult().then(function(txt) {
				/* 只刷新检测状态，不覆盖用户未保存的开关选择与地址输入 */
				var p = self.parse(txt); data.state = p.state; data.led = p.led;
				paintStatus();
			});
		}, 5);
		poll.start();

		return root;
	},

	handleSaveApply: null,
	handleSave: null
});
