'use strict';
'require baseclass';
'require ui';
'require poll';
'require bingo.common as td';
'require bingo.tidy as tidy';

/*
 * Navigation for the Bingo theme.
 * Native LuCI pages are regrouped into seven plain-language sections;
 * anything unknown falls back to "Apps" so third-party plugins always show up.
 */

const T = td.T, icon = td.icon, esc = td.esc;
const mqPhone = window.matchMedia('(max-width:760px)');

return baseclass.extend({
	__init__() {
		td.loadMenu().then(L.bind(this.render, this));
		this.bindKeys();
		/* bindMode 已随显示模式下线移除（固定浅色） */
		this.bindVisibility();
	},

	/* Every LuCI page refreshes through one shared poll loop; stop it while the tab is hidden so a
	 * forgotten tab costs the router nothing. Coming back restarts it, which refreshes at once. */
	bindVisibility() {
		let paused = false;
		document.addEventListener('visibilitychange', () => {
			if (document.hidden) {
				if (poll.active()) { poll.stop(); paused = true; }
			}
			else if (paused) {
				paused = false;
				poll.start();
			}
		});
	},

	render(tree) {
		const pages = td.flatten(tree);
		const groups = td.grouped(pages);
		const here = L.env.dispatchpath.join('/');
		let current = null;

		pages.forEach(p => {
			if ((here == p.path || here.indexOf(p.path + '/') == 0) && (!current || p.path.length > current.path.length))
				current = p;
		});

		this.pages = pages;
		this.groups = groups;
		this.current = current;

		/* 浏览器标签页标题：menu.d 的 title 是服务端静态中文/英文字符串，按界面语言重写 */
		if (current && document.title.indexOf('·') > -1)
			document.title = document.title.replace(/ · .*$/, ' · ' + td.mt(current.title));

		this.renderNav(groups, current);
		this.renderPills(groups, current);
		this.bindGlobalSave();

		if (current)
			this.renderTabs(current.node, current.path, current.path.split('/').length);

		const btn = document.getElementById('td-search');
		if (btn) btn.addEventListener('click', () => this.openSearch());
	},

	href(group) {
		const first = group.list[0];
		return L.url(first.path);
	},

	renderNav(groups, current) {
		const nav = document.getElementById('td-nav');
		if (!nav) return;

		nav.innerHTML = groups.map((g, i) => {
			const on = current && current.group == g.id;
			const short = g.short ? `<span class="lbl has-short">${esc(g.label)}</span><span class="short">${esc(g.short)}</span>`
			                      : `<span class="lbl">${esc(g.label)}</span>`;
			return `<a href="${this.href(g)}" data-g="${g.id}" title="${esc(g.label)}" class="${on ? 'on' : ''}${g.mob === false ? ' mob-hide' : ''}" style="animation-delay:${i * 25}ms">${icon(g.icon)}${short}</a>`;
		}).join('');

		const sys = nav.querySelector('[data-g="system"]');
		if (sys)
			sys.addEventListener('click', ev => {
				if (!mqPhone.matches) return;
				ev.preventDefault();
				this.openSheet();
			});
	},

	/* 实时监控：接口名翻译成普通用户能懂的话（双语，按界面语言取词）+ 防溢出 */
	beautifyRealtime() {
		if (!/\/status\/realtime/.test(location.pathname)) return;
		/* [中文, 英文] 对照；键为接口名（dataset.orig 记录键，排序按键不按译文） */
		const MAP = { 'br-lan': ['局域网', 'LAN'], 'wan': ['外网口', 'WAN'], 'eth0': ['总流量', 'Total'],
			'eth1': ['扩展口', 'Extension'],
			'lan1': ['LAN1', 'LAN1'], 'lan2': ['LAN2', 'LAN2'], 'lan3': ['LAN3', 'LAN3'], 'lan4': ['LAN4', 'LAN4'],
			'phy0-ap0': ['无线 2.4G', '2.4G Wi-Fi'], 'phy1-ap0': ['无线 5G', '5G Wi-Fi'], 'phy2-ap0': ['无线 6G', '6G Wi-Fi'],
			'pppoe-wan': ['拨号外网', 'PPPoE WAN'], 'wwan': ['无线中继', 'Wireless Repeater'] };
		/* 接口标签固定顺序（按接口键） */
		const ORDER = ['eth0', 'wan', 'br-lan', 'lan1', 'lan2', 'lan3', 'lan4', 'phy0-ap0', 'phy1-ap0', 'phy2-ap0'];
		document.querySelectorAll('#view a').forEach(a => {
			const t = a.textContent.trim().replace(/\s+Openwrt-\S+$/, '');
			if (MAP[t] && a.dataset.rt !== '1') {
				a.dataset.orig = t;
				a.textContent = a.textContent.replace(t, T(MAP[t][0], MAP[t][1])).replace(/\s*Openwrt-\S+$/, '');
				a.dataset.rt = '1';
			}
		});
		/* 按固定顺序重排接口标签（翻译完成后执行，未匹配项保持在末尾原顺序） */
		const menu = [...document.querySelectorAll('#view .cbi-tabmenu')].find(m => [...m.querySelectorAll('a')].some(a => a.dataset.orig === 'eth0'));
		if (menu) {
			const idx = li => {
				const a = li.querySelector('a');
				if (!a) return 999;
				const i = ORDER.indexOf(a.dataset.orig);
				return i >= 0 ? i : 999;
			};
			[...menu.children].sort((p, q) => idx(p) - idx(q)).forEach(li => menu.appendChild(li));
		}
		/* 图表文字坐标取整：消除小数像素导致的发虚（图表每 3s 重绘，靠 MutationObserver 反复修正） */
		document.querySelectorAll('#view svg:not([viewBox]) text').forEach(tx => {
			const x = parseFloat(tx.getAttribute('x')), y = parseFloat(tx.getAttribute('y'));
			if (isNaN(x) || isNaN(y)) return;
			if (x % 1 !== 0) tx.setAttribute('x', Math.round(x));
			if (y % 1 !== 0) tx.setAttribute('y', Math.round(y));
		});
		/* 无线页空态提示：所有曲线均为 0（无客户端连接）时，在图表下方显示说明 */
		document.querySelectorAll('#view svg:not([viewBox])').forEach(s => {
			const r = s.getBoundingClientRect();
			if (!r.width || !r.height) return;
			const polys = [...s.querySelectorAll('polyline')];
			const flat = polys.length > 0 && polys.every(p => {
				const ys = (p.getAttribute('points') || '').split(' ').filter(Boolean).map(pt => parseFloat(pt.split(',')[1]));
				return ys.length > 0 && Math.max.apply(null, ys) === Math.min.apply(null, ys);
			});
			const par = s.parentElement;
			let hint = par.querySelector('.rt-empty');
			if (flat && !hint) {
				hint = document.createElement('div');
				hint.className = 'rt-empty';
				hint.textContent = T('暂无数据：当前没有无线客户端连接，信号/速率均为 0',
					'No data yet: no wireless clients are connected, so signal and rate are all 0');
				par.insertBefore(hint, s.nextSibling);
			} else if (!flat && hint) {
				hint.remove();
			}
		});
	},

	/* 全局按钮统一 v2：原生页动作条整卡移除，原地保留一个 bingo 风格「保存并应用」主按钮，
	   点击转发原生 apply；弹窗行编辑不受影响。cbi 内容异步渲染，用 MutationObserver 兜底 */
	bindGlobalSave() {
		const inject = () => {
			this.autocloseAlerts();
			this.beautifyRealtime();
			this.responsiveTables();
			/* 定时与启动页（开关实时生效）与安全组页（页面自带保存按钮）不放全局保存按钮：直接移除原生动作条 */
			if (/\/bingo\/(sched|sec[a-z]*)(\/|$|\?)/.test(location.pathname)) {
				document.querySelectorAll('.cbi-page-actions').forEach(bar => { bar.remove(); });
				return;
			}
			/* 页面自带保存按钮（bingo 自定义页统一 .btn.primary.large，20261201）：
			 * 移除原生动作条与已注入的全局按钮，不再注入——覆盖向导/Wi-Fi/工作模式/网络各子页等所有自定义页 */
			if (document.querySelector('#view .btn.primary.large')) {
				document.querySelectorAll('.cbi-page-actions').forEach(bar => { bar.remove(); });
				/* 只移除游离的注入按钮；makePage 骨架(.td-adv)自带的保存按钮是页面本体，不得误删
				 * （其类名同为 .bingo-global-save，曾整类被清导致 connlmt 等全部 makePage 页无保存按钮 P1） */
				document.querySelectorAll('.bingo-global-save').forEach(b => { if (!b.closest('.td-adv')) b.remove(); });
				return;
			}
			/* makePage 自定义页（.td-adv 骨架）已自带保存按钮：移除原生动作条，不再重复注入 */
			if (document.querySelector('.td-adv .bingo-global-save')) {
				document.querySelectorAll('.cbi-page-actions').forEach(bar => { bar.remove(); });
				return;
			}
			/* 去重：同屏只保留一个保存按钮 */
			[...document.querySelectorAll('.bingo-global-save')].slice(1).forEach(b => { b.remove(); });
			document.querySelectorAll('.cbi-page-actions').forEach(bar => {
				if (bar.querySelector('.bingo-global-save')) return;
				const apply = bar.querySelector('.cbi-button-apply');
				if (!apply) return;
				const b = document.createElement('button');
				b.type = 'button';
				b.className = 'btn primary large bingo-global-save';
				b.textContent = T('保存并应用', 'Save & apply');
				b.addEventListener('click', () => apply.click());
				bar.parentNode.insertBefore(b, bar);
				bar.remove();
			});
		};
		if (!this._gsObs) {
			this._gsObs = new MutationObserver(() => {
				clearTimeout(this._gsT);
				this._gsT = setTimeout(inject, 100);
			});
			this._gsObs.observe(document.body, { childList: true, subtree: true });
		}
		inject();
	},

	/* 保存结果提示自动关闭（全局）：各页面写入的 .alert-message 提示在 6 秒后淡出移除，
	   应用完毕不留常驻横幅。弹窗内与带操作按钮（.right）的提示不自动关。 */
	autocloseAlerts() {
		document.querySelectorAll('.alert-message').forEach(el => {
			if (el.closest('.modal') || el.querySelector('.right') || el.dataset.tdAuto) return;
			if (!/info|success|notice/.test(el.className)) return;
			el.dataset.tdAuto = '1';
			setTimeout(() => {
				el.style.transition = 'opacity .4s';
				el.style.opacity = '0';
				setTimeout(() => el.remove(), 420);
			}, 6000);
		});
	},

	renderPills(groups, current) {
		const box = document.getElementById('td-pills');
		if (!box || !current) return;
		const g = groups.find(x => x.id == current.group);
		let items = [];

		/* 应用组与其它组一致：宫格页（应用）固定第一子页，其后是软件包与已装应用（grouped 已排序） */
		items = g.list;
		if (items.length < 2) return;

		/* everyday pages first; the rest wait behind "More" unless one of them is open */
		const pill = (p, cls) => `<a href="${L.url(p.path)}" ${p === current ? 'class="on" aria-current="page"' : `class="${cls || ''}"`}>${esc(td.mt(p.title))}</a>`;
		/* 20261218 用户定案：每组最多显示 6 个页面，超出折叠进「更多」；点开后记忆在 localStorage，
		 * 当前页在折叠区时自动展开（导航定位不能藏） */
		const MAXPILLS = 6;
		const rest = items.slice(MAXPILLS);
		const LSKEY = 'bingo.pills.expanded.' + g.id;
		const fold = rest.length > 0 && rest.indexOf(current) < 0 && !localStorage.getItem(LSKEY);
		box.innerHTML = (fold ? items.slice(0, MAXPILLS) : items).map(p => pill(p)).join('')
			+ (fold ? `<a href="#" role="button" class="fold">${esc(T('更多', 'More'))}${icon('chev')}</a>` : '');
		if (fold)
			box.lastChild.addEventListener('click', ev => {
				ev.preventDefault();
				try { localStorage.setItem(LSKEY, '1'); } catch (e) {}
				ev.currentTarget.outerHTML = rest.map(p => pill(p, 'td-in')).join('');
				edge();
			});
		const on = box.querySelector('.on');
		if (on && on.scrollIntoView) box.scrollLeft = Math.max(0, on.offsetLeft - 40);

		const edge = () => {
			box.classList.toggle('scrolls', box.scrollWidth > box.clientWidth + 2);
			box.classList.toggle('end', box.scrollLeft + box.clientWidth >= box.scrollWidth - 2);
		};
		box.addEventListener('scroll', edge, { passive: true });
		window.addEventListener('resize', edge);
		edge();
	},

	/* 手机端：纯展示表格（无输入/操作控件）加 data-label，供 CSS 转卡片；
	   编辑表格（含 input/select/button）保持原布局不受影响 */
	responsiveTables() {
		document.querySelectorAll('table').forEach(t => {
			if (t.dataset.resp === '1') return;
			if (t.querySelector('tbody input, tbody select, tbody button, tbody .cbi-dropdown, tbody .cbi-input')) return;
			const ths = [...t.querySelectorAll('thead th')].map(th => th.textContent.trim());
			if (!ths.length) return;
			t.querySelectorAll('tbody tr').forEach(tr => {
				[...tr.children].forEach((td, i) => {
					if (ths[i] && !td.dataset.label) td.dataset.label = ths[i];
				});
			});
			t.classList.add('td-resp');
			t.dataset.resp = '1';
		});
	},

	renderTabs(node, url, level) {
		const container = document.getElementById('tabmenu');
		const children = ui.menu.getChildren(node);

		if (!container || !children.length) return;

		const ul = E('ul', { 'class': 'tabs' });
		let active = null;

		children.forEach(child => {
			const isActive = (L.env.dispatchpath[level] == child.name);
			ul.appendChild(E('li', { 'class': 'tabmenu-item-%s%s'.format(child.name, isActive ? ' active' : '') }, [
				E('a', { 'href': L.url(url, child.name) }, [ _(child.title) ])
			]));
			if (isActive) active = child;
		});

		container.appendChild(ul);
		container.style.display = '';

		if (active)
			this.renderTabs(td.realNode(node, active), url + '/' + active.name, level + 1);
	},

	/* ---------- search (⌘K) ---------- */

	entries() {
		if (this._entries) return this._entries;
		const out = [];
		(this.groups || []).forEach(g => g.list.forEach(p => {
			out.push({ path: p.path, title: td.mt(p.title), group: g.label, icon: g.icon, en: p.node.title || '' });
			ui.menu.getChildren(p.node).forEach(c => out.push({
				path: p.path + '/' + c.name, title: td.mt(p.title) + ' · ' + _(c.title), group: g.label, icon: g.icon, en: c.title || ''
			}));
		}));
		return (this._entries = out);
	},

	openSearch() {
		if (document.querySelector('.td-pop:not(.td-out)')) return;

		const from = document.activeElement;
		const pop = td.html(`<div class="td-pop" role="dialog" aria-modal="true" aria-label="${esc(T('搜索', 'Search'))}">
			<div class="td-pop-box">
				<label class="td-pop-in">${icon('search')}<input type="search" aria-label="${esc(T('搜索功能或设置', 'Search pages and settings'))}" placeholder="${esc(T('搜索功能或设置，例如“端口转发”', 'Search pages and settings'))}" autocomplete="off"><kbd>Esc</kbd></label>
				<div class="td-pop-list"></div>
			</div></div>`);
		document.body.appendChild(pop);

		const input = pop.querySelector('input'), list = pop.querySelector('.td-pop-list');
		const all = this.entries();
		let sel = 0, shown = [];

		const draw = () => {
			const q = input.value.trim().toLowerCase();
			shown = !q ? all.filter(e => e.path.split('/').length <= 3).slice(0, 40)
			           : all.filter(e => (e.title + ' ' + e.en + ' ' + e.group + ' ' + e.path).toLowerCase().indexOf(q) > -1).slice(0, 40);
			sel = Math.min(sel, Math.max(0, shown.length - 1));
			list.innerHTML = shown.length ? shown.map((e, i) =>
				`<a href="${L.url(e.path)}" class="${i == sel ? 'on' : ''}" data-i="${i}">${icon(e.icon)}<span>${esc(e.title)}</span><small>${esc(e.group)}</small></a>`).join('')
				: `<div class="td-pop-empty">${esc(T('没有找到相关功能', 'Nothing found'))}</div>`;
			const on = list.querySelector('.on');
			if (on) on.scrollIntoView({ block: 'nearest' });
		};

		/* closing hands the keyboard back to whatever opened the search */
		const close = pop._close = () => { td.leave(pop); if (from && from.focus) from.focus() };

		input.addEventListener('input', () => { sel = 0; draw() });
		input.addEventListener('keydown', ev => {
			if (ev.key == 'ArrowDown') { sel = Math.min(sel + 1, shown.length - 1); draw(); ev.preventDefault() }
			else if (ev.key == 'ArrowUp') { sel = Math.max(sel - 1, 0); draw(); ev.preventDefault() }
			else if (ev.key == 'Enter' && shown[sel]) { location.href = L.url(shown[sel].path) }
			else if (ev.key == 'Tab') ev.preventDefault();   // the arrows move through the results; Tab must not wander to the page behind
		});
		list.addEventListener('mousemove', ev => {
			const a = ev.target.closest('a[data-i]');
			if (a && +a.dataset.i != sel) { sel = +a.dataset.i; list.querySelectorAll('a').forEach(x => x.classList.toggle('on', x === a)) }
		});
		pop.addEventListener('click', ev => { if (ev.target === pop) close() });

		draw();
		input.focus();
	},

	/* ---------- phone: "More" sheet ---------- */

	openSheet() {
		if (document.querySelector('.td-pop:not(.td-out)')) return;

		const rest = (this.groups || []).filter(g => g.mob === false || g.id == 'system');
		const body = rest.map(g => `<div class="grp">${esc(g.label)}</div>` +
			g.list.map(p => `<a href="${L.url(p.path)}"${this.current === p ? ' class="on" aria-current="page"' : ''}>${icon(g.id == 'apps' ? td.appIcon(p.path) : g.icon)}<span>${esc(td.mt(p.title))}</span></a>`).join('')).join('');

		const pop = td.html(`<div class="td-pop" role="dialog" aria-modal="true" aria-label="${esc(T('更多', 'More'))}"><div class="td-pop-box">
			<div class="td-pop-list">${body}</div>
			<div class="td-sheet-tools">
				<button class="btn" type="button" data-act="search">${icon('search')}${esc(T('搜索', 'Search'))}</button>
				<a class="btn" href="${L.url('admin/logout')}">${icon('logout')}${esc(T('退出', 'Log out'))}</a>
			</div></div></div>`);

		document.body.appendChild(pop);
		pop.addEventListener('click', ev => {
			const b = ev.target.closest('[data-act]');
			if (ev.target === pop) td.leave(pop);
			else if (b && b.dataset.act == 'search') { pop.remove(); this.openSearch() }
		});
	},

	/* ---------- keyboard & dark mode ---------- */

	bindKeys() {
		const kbd = document.querySelector('.td-search kbd');
		if (kbd && !/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) kbd.textContent = 'Ctrl K';

		document.addEventListener('keydown', ev => {
			const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((ev.target || {}).tagName || '') || (ev.target || {}).isContentEditable;
			if ((ev.key == 'k' || ev.key == 'K') && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); this.openSearch() }
			else if (ev.key == '/' && !typing && !document.body.classList.contains('modal-overlay-active')) { ev.preventDefault(); this.openSearch() }
			else if (ev.key == 'Escape') {   // closes the search or the phone sheet, whichever is open
				const pop = document.querySelector('.td-pop:not(.td-out)');
				if (pop) (pop._close || (() => td.leave(pop)))();
			}
		});
	/* 显示模式已下线（固定浅色）：原 bindMode/toggleMode/深浅色切换入口一并移除 */
	}
});
