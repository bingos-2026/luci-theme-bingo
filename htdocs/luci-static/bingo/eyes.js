/* Bingo — 全局密码框小眼睛：
 * LuCI 24.10 密码控件自带「∗」显示/隐藏按钮，将其替换为小眼睛图标；
 * 若目标密码框没有任何切换按钮，则注入一个。
 * 眼睛一律放在密码输入框内部右端（与登录页一致）：input 连同按钮包进相对定位容器。 */
'use strict';
(function () {
	/* 与登录页同款眼睛：复用主题 sprite 的 #eye 符号（更美观） */
	var script = document.querySelector('script[src*="eyes.js"]');
	var media = script ? script.getAttribute('src').replace(/\/eyes\.js.*$/, '') : '/luci-static/bingo';

	var EYE_ON = 'icons.svg#eye';
	var EYE_OFF = 'icons.svg#eye-off';

	function syncIcon(btn, input) {
		var use = btn.querySelector('use');
		/* 用户规则：明文可见=睁眼；密码隐藏=闭眼 */
		if (use) use.setAttribute('href', media + '/' + (input.type == 'text' ? EYE_ON : EYE_OFF));
		btn.title = input.type == 'text' ? '隐藏密码 / Hide password' : '显示密码 / Show password';
	}

	function fixWidth(wrap, input) {
		/* input 保留原类与全部样式；wrap 只做定位壳。
		 * 用克隆探针在原父节点位置量真实样式宽高（直接子代选择器仍命中），
		 * 对隐藏字段同样有效。 */
		var probe = input.cloneNode(false);
		probe.removeAttribute('id');
		probe.style.cssText = 'position:absolute!important;visibility:hidden;';
		var parent = wrap.parentNode;
		parent.insertBefore(probe, wrap);
		var pw = probe.offsetWidth, ph = probe.offsetHeight;
		parent.removeChild(probe);
		if (pw > 0) wrap.style.width = pw + 'px';
		if (ph > 0) wrap.style.height = ph + 'px';
		/* input 填满 wrap：宽高 100%，右侧留眼睛位 */
		input.style.width = '100%';
		input.style.height = '100%';
		input.style.boxSizing = 'border-box';
		input.style.paddingRight = '34px';
	}

	function ensureWrap(input) {
		var p = input.parentNode;
		if (p && p.classList && p.classList.contains('td-eye-wrap')) return p;
		var wrap = document.createElement('span');
		wrap.className = 'td-eye-wrap';
		wrap.style.cssText = 'position:relative;display:inline-flex;align-items:center;flex:0 0 auto;';
		p.insertBefore(wrap, input);
		wrap.appendChild(input);
		fixWidth(wrap, input);
		return wrap;
	}

	function wire(input) {
		if (input.dataset.tdEye) return;
		/* 登录页 td-field 自带完整眼睛布局，不处理 */
		if (input.closest('.td-field')) return;
		var orig = input.parentNode;
		var wrap = ensureWrap(input);
		/* 找原生切换按钮（∗）：可能还在旧父节点（control-group）里 */
		var btn = wrap.querySelector(':scope > button');
		if (!btn && orig !== wrap && orig) {
			var nat = orig.querySelector(':scope > button');
			if (nat) { wrap.appendChild(nat); btn = nat; }
		}
		input.dataset.tdEye = '1';
		input.style.paddingRight = '34px';
		if (!btn) {
			/* 无原生按钮（如自定义表单）：注入一个，直接切换 input.type */
			btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'eye td-eye-auto';
			btn.title = '显示密码 / Show password';
			btn.setAttribute('aria-label', btn.title);
			btn.innerHTML = '<svg class="i" aria-hidden="true"><use href="' + media + '/' + EYE_ON + '"></use></svg>';
			btn.addEventListener('click', function (ev) {
				ev.preventDefault();
				input.type = (input.type == 'password') ? 'text' : 'password';
				syncIcon(btn, input);
				btn.style.color = input.type == 'text' ? 'var(--accent)' : '';
				input.focus();
			});
			wrap.appendChild(btn);
		} else {
			/* 原生按钮美化成眼睛：保留 LuCI 自己的点击行为 */
			btn.classList.add('td-eye-auto');
			btn.innerHTML = '<svg class="i" aria-hidden="true"><use href="' + media + '/' + EYE_ON + '"></use></svg>';
		}
		btn.style.cssText += 'position:absolute;top:50%;transform:translateY(-50%);right:' + ((parseFloat(getComputedStyle(wrap).paddingRight) || 0) + 8) + 'px;';
		/* LuCI 自己切换 type：监听变化同步睁眼/闭眼图标 */
		watchType(btn, input);
	}

	function watchType(btn, input) {
		syncIcon(btn, input);
		var tmo = new MutationObserver(function () { syncIcon(btn, input); });
		tmo.observe(input, { attributes: true, attributeFilter: ['type'] });
	}

	function scan() {
		document.querySelectorAll('input[type=password]').forEach(wire);
		/* 未量到宽度（wrap 无锁宽）的框：重新 fixWidth */
		document.querySelectorAll('.td-eye-wrap').forEach(function (w) {
			var i = w.querySelector('input');
			if (i && (!w.style.width || parseInt(w.style.width, 10) < 10)) fixWidth(w, i);
		});
	}

	var pending = null;
	var mo = new MutationObserver(function () {
		if (pending) return;
		pending = setTimeout(function () { pending = null; scan(); }, 120);
	});
	mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
	scan();
})();
