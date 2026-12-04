/* 重启：立即重启 + 定时重启（每天/每周/每月，uci bingo.reboot + crontab bingo-reboot 标记行）。数据面 /usr/libexec/bingo-sched.sh */
'use strict';
'require fs';
'require dom';
'require ui';
'require view';
'require bingo.common as td';

var HELPER = '/usr/libexec/bingo-sched.sh';

function callExec(params) {
	return L.resolveDefault(fs.exec(HELPER, params), { code: -1, stdout: '', stderr: 'helper exec failed' });
}

const T = (zh, en) => (/^zh/i.test(document.documentElement.getAttribute('lang') || '') ? zh : en);
function pad(n) { return (n < 10 ? '0' : '') + n; }

/* 星期文案：cron 1-7 = 周一~周日 */
var WEEKS = [ [1, T('周一', 'Mon')], [2, T('周二', 'Tue')], [3, T('周三', 'Wed')], [4, T('周四', 'Thu')],
	[5, T('周五', 'Fri')], [6, T('周六', 'Sat')], [7, T('周日', 'Sun')] ];

/* seg 分段按钮组：点击互斥选中（点一下即切换，非下拉） */
function seg(values, id) {
	var box = E('div', { 'class': 'td-seg', 'id': id });
	values.forEach(function(v) {
		box.appendChild(E('button', { 'type': 'button', 'data-v': String(v[0]) }, [v[1]]));
	});
	box.addEventListener('click', function(ev) {
		var b = ev.target.closest('button[data-v]');
		if (!b) return;
		[].forEach.call(box.querySelectorAll('button'), function(x) { x.classList.toggle('on', x === b); });
	});
	box.pick = function(v) {
		[].forEach.call(box.querySelectorAll('button'), function(x) { x.classList.toggle('on', x.getAttribute('data-v') == v); });
	};
	box.get = function() {
		var on = box.querySelector('button.on');
		return on ? on.getAttribute('data-v') : null;
	};
	return box;
}

return view.extend({
	load: function() {
		return callExec(['list']);
	},

	render: function(res) {
		var root = E('div', { 'class': 'td-look' });
		var en = '0', mode = 'day', h = 3, m = 0, day = 1;
		var out = (res.stdout || '').split('===REBOOT===');
		if (out.length > 1) {
			var q = out[1].trim().split(/\s+/);
			if (q.length >= 4) {
				en = (q[0] == '1') ? '1' : '0';
				mode = (q[1] == 'week' || q[1] == 'month') ? q[1] : 'day';
				h = parseInt(q[2], 10) || 0;
				m = parseInt(q[3], 10) || 0;
				day = parseInt(q[4], 10) || 1;
				if (mode == 'week') day = (day >= 1 && day <= 7) ? day : 1;
				else if (mode == 'month') day = (day >= 1 && day <= 28) ? day : 1;
				else day = 1;
			}
		}

		/* 开关：分段按钮点一下即切换（不用下拉） */
		var enSeg = seg([ ['0', T('关', 'Off')], ['1', T('开', 'On')] ], 'rb-en');
		enSeg.pick(en);
		/* 周期：每天 / 每周 / 每月 */
		var modeSeg = seg([ ['day', T('每天', 'Daily')], ['week', T('每周', 'Weekly')], ['month', T('每月', 'Monthly')] ], 'rb-mode');
		modeSeg.pick(mode);
		/* 每周：星期分段按钮 */
		var weekSeg = seg(WEEKS, 'rb-week');
		weekSeg.pick(day);
		/* 每月：几号下拉（1-28，避开月末缺号） */
		var mdaySel = E('select', { 'class': 'net-i', 'id': 'rb-mday' });
		for (var di = 1; di <= 28; di++) mdaySel.appendChild(E('option', { 'value': di }, [di + T(' 号', '')]));
		mdaySel.value = day;
		/* 时:分 */
		var hSel = E('select', { 'class': 'net-i', 'id': 'rb-h' });
		var mSel = E('select', { 'class': 'net-i', 'id': 'rb-m' });
		for (var i = 0; i < 24; i++) hSel.appendChild(E('option', { 'value': i }, [pad(i)]));
		for (var j = 0; j < 60; j++) mSel.appendChild(E('option', { 'value': j }, [pad(j)]));
		hSel.value = h; mSel.value = m;

		var rbOut = E('div', { 'class': 'td-hint', 'id': 'rb-out' });

		/* 周期切换联动：每周显示星期、每月显示几号，其余隐藏 */
		function syncMode() {
			var md = modeSeg.get();
			weekSeg.parentNode.style.display = (md == 'week') ? '' : 'none';
			mdaySel.parentNode.style.display = (md == 'month') ? '' : 'none';
		}
		modeSeg.addEventListener('click', syncMode);

		/* 定时重启：暂存选择，落盘统一走主题全局「保存并应用」按钮。
		   页内不再单独放按钮：有改动时注入隐藏的原生动作条，menu-bingo 的
		   MutationObserver 会把它替换成全局「保存并应用」；无改动则不出现。 */
		var state0 = JSON.stringify([en, mode, h, m, day]);
		var saveBar = null, saving = false;

		function curState() {
			return JSON.stringify([enSeg.get(), modeSeg.get(), hSel.value, mSel.value,
				(modeSeg.get() == 'week') ? weekSeg.get() : (modeSeg.get() == 'month') ? mdaySel.value : '0']);
		}

		function doSave() {
			if (saving) return;
			var wEn = enSeg.get(), wMode = modeSeg.get();
			var wH = hSel.value, wM = mSel.value;
			var wDay = (wMode == 'week') ? weekSeg.get() : (wMode == 'month') ? mdaySel.value : '0';
			var changed = JSON.stringify([wEn, wMode, wH, wM, wDay]) != state0;
			if (!changed) { td.toast(T('没有需要保存的修改', 'Nothing to save')); return; }
			var dayTxt = (wMode == 'week') ? (WEEKS[wDay - 1] || [])[1] : (wMode == 'month') ? T('每月 ' + wDay + ' 号', 'day ' + wDay) : T('每天', 'daily');
			var line = T(`设备将于${dayTxt} ${pad(wH)}:${pad(wM)} 自动重启，确认开启？`, `The device will reboot at ${pad(wH)}:${pad(wM)}. Confirm?`);
			if (wEn == '1' && !confirm(line))
				return;
			saving = true;
			rbOut.textContent = T('正在保存…', 'Saving…');
			callExec(['rebootset', wEn, wMode, wH, wM, wDay]).then(function(r) {
				if ((r.code || 0) != 0) {
					rbOut.textContent = T('保存失败：', 'Save failed: ') + String(r.stdout || r.stderr || '');
				}
				else {
					state0 = JSON.stringify([wEn, wMode, wH, wM, wDay]);
					rbOut.textContent = (wEn == '1')
						? T(`已开启：${dayTxt} ${pad(wH)}:${pad(wM)} 自动重启。`, `Enabled: reboot at ${pad(wH)}:${pad(wM)}.`)
						: T('已关闭定时重启。', 'Scheduled reboot disabled.');
				}
			}).catch(function(e) {
				rbOut.textContent = String(e.message || e);
			}).finally(function() {
				saving = false;
				armSave();  /* 已保存或改回原值：收掉全局按钮 */
			});
		}

		/* 有改动→出现全局按钮；无改动→收起 */
		function armSave() {
			var g = document.querySelector('.bingo-global-save');
			var changed = curState() != state0;
			if (changed && !saveBar) {
				if (g) g.remove();
				saveBar = E('div', { 'class': 'cbi-page-actions', 'style': 'display:none' },
					[E('button', { 'class': 'cbi-button cbi-button-apply' }, ['\u00a0'])]);
				root.appendChild(saveBar);
			}
			else if (!changed && saveBar) {
				saveBar.remove(); saveBar = null;
				if (g) g.remove();
			}
		}

		/* 全局按钮（或其转发的隐藏 apply）点击 → 走本页保存 */
		root.addEventListener('click', function(ev) {
			if (ev.target.closest('.bingo-global-save') || ev.target.closest('.cbi-button-apply'))
				doSave();
		});

		/* 立即重启 */
		var nowBtn = E('button', { 'class': 'btn large' }, [T('立即重启', 'Reboot now')]);
		nowBtn.addEventListener('click', function() {
			if (nowBtn.disabled) return;
			if (!confirm(T('确定立即重启设备？重启期间网络会中断约 1-2 分钟。', 'Reboot now? The network will be down for 1-2 minutes.')))
				return;
			nowBtn.disabled = true;
			rbOut.textContent = T('重启指令已下发，设备正在重启，请稍后重新登录…', 'Rebooting… please log in again in a minute.');
			callExec(['rebootnow']).catch(function() { /* 重启会断开 rpcd，属预期 */ });
		});

		var row = function(label, ctrl) {
			return E('div', { 'class': 'td-row' }, [
				E('div', { 'class': 'lb' }, [E('b', {}, [label])]), ctrl
			]);
		};

		root.appendChild(E('div', { 'class': 'td-head' }, [
			E('div', {}, [
				E('h1', { 'class': 'td-serif' }, [T('重启', 'Reboot')]),
				E('p', { 'class': 'td-sub' }, [T('立即重启设备，或配置定时重启。', 'Reboot now or configure a scheduled reboot.')])
			])
		]));
		root.appendChild(E('div', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [T('立即重启', 'Reboot now')]),
			E('div', { 'style': 'display:flex;gap:10px;align-items:center' }, [nowBtn])
		]));
		root.appendChild(E('div', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [T('定时重启', 'Scheduled reboot')]),
			row(T('开关', 'Enabled'), enSeg),
			row(T('周期', 'Repeat'), modeSeg),
			row(T('星期', 'Weekday'), weekSeg),
			row(T('日期', 'Day of month'), mdaySel),
			row(T('时刻', 'Time'), (function() {
				var g = E('div', { 'class': 'net-grp', 'style': 'display:flex;gap:8px;align-items:center' });
				g.appendChild(hSel); g.appendChild(E('span', {}, [':'])); g.appendChild(mSel);
				return g;
			})()),
			rbOut
		]));
		syncMode();  /* 初始按当前周期显示对应行：每周→星期，每月→日期，每天→两者皆隐 */
		/* 改动钩子：任一控件变化 → 决定全局保存按钮出现/收起 */
		[enSeg, modeSeg, weekSeg].forEach(function(sg) { sg.addEventListener('click', function() { setTimeout(armSave, 0); }); });
		[mdaySel, hSel, mSel].forEach(function(sl) { sl.addEventListener('change', armSave); });
		return root;
	}
});
