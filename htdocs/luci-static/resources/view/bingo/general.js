/* 通用：主机名 + 语言 + 主题（原「系统设置」）融合原「外观与首页」的配色/显示模式/首页卡片/速率单位。
 * 外观设置存 /etc/config/bingo，立即生效；主机名/语言/主题写 uci（system/luci），保存后按需生效。 */
'use strict';
'require fs';
'require ui';
'require view';
'require bingo.common as td';

const T = td.T, icon = td.icon, esc = td.esc;

const CARDS = [
	[ 'rate', T('实时速率', 'Live traffic'), T('上传和下载速度曲线', 'Upload and download chart') ],
	[ 'dev', T('在线设备', 'Online devices'), T('正在使用网络的设备', 'Devices currently online') ],
	[ 'wifi', 'Wi‑Fi', T('名称、频段和连接数', 'Name, bands and clients'), t => td.menuHas(t, 'network/wireless'), T('这台设备没有无线网卡', 'This device has no wireless hardware') ],
	[ 'sys', T('路由器状态', 'Router status'), T('处理器、内存、温度', 'CPU, memory, temperature') ],
	[ 'ports', T('网口', 'Ports'), T('哪些网口接了网线、速率多少', 'Which ports are plugged in, and how fast') ],
	[ 'actions', T('常用操作', 'Quick actions'), T('备份、软件包、诊断、日志', 'Backup, software, diagnostics, logs') ],
	[ 'apps', T('应用', 'Apps'), T('正在运行的插件', 'Plugins that are running'), t => td.flatten(t).some(p => p.group == 'apps' && p.path != 'admin/apps'), T('还没有安装插件', 'No plugins installed yet') ]
];

return view.extend({
	load() {
		return Promise.all([
			td.loadSettings(), td.loadMenu(), td.uciSection('luci', 'main'),
			td.uciSection('luci', 'languages'), td.uciSection('luci', 'themes'),
			td.uciSection('system', '@system[0]')
		]);
	},

	render([ conf, tree, luci, langs, themes, sys ]) {
		this.conf = conf;
		const usingUs = /\/bingo$/.test((luci || {}).mediaurlbase || L.env.media || '');

		const pal = td.PALETTES.map(([ id, name ]) => `<button type="button" class="td-pal" data-palette="${id}" data-pick="${id}">
			<div class="pv"><div class="sb"><i></i><i></i><i></i><i></i></div><div class="cd"><i></i><i></i><i style="width:70%"></i><u></u></div></div>
			<div class="nm"><span>${esc(name)}</span><span class="ck">${icon('tick')}</span></div></button>`).join('');

		const cards = CARDS.map(([ k, n, d, need, why ]) => need && !need(tree)
			? `<div class="td-row off"><div class="lb"><b>${esc(n)} <span class="td-chip mute">${esc(T('未检测到', 'Not found'))}</span></b><small>${esc(why)}</small></div><button type="button" class="td-switch" disabled aria-label="${esc(n)}"></button></div>`
			: `<div class="td-row"><div class="lb"><b>${esc(n)}</b><small>${esc(d)}</small></div><button type="button" class="td-switch" data-card="${k}" aria-label="${esc(n)}"></button></div>`).join('');

		/* 语言与主题下拉：语言取 luci.languages（已安装语言包），主题取 luci.themes（名 → 路径） */
		const langOpts = [ `<option value="auto">${esc(T('自动', 'Auto'))}</option>` ].concat(
			Object.keys(langs || {}).filter(k => k.charAt(0) != '.').sort()
				.map(k => `<option value="${esc(k)}">${esc(String(langs[k] || k))}</option>`)).join('');

		const themeOpts = Object.keys(themes || {}).filter(k => k.charAt(0) != '.')
			.sort((a, b) => String(themes[a]).localeCompare(String(themes[b])))
			.map(k => `<option value="${esc(String(themes[k]))}">${esc(k)}</option>`).join('');

		const root = td.html(`<div class="td-look">
			<div class="td-head"><div>
				<h1 class="td-serif">${esc(T('通用', 'General'))}</h1>
				<p class="td-sub">${esc(T('主机名、语言、主题与界面显示。外观修改即时预览，点击页面底部「保存并应用」后保存。', 'Hostname, language and interface style. Style edits preview instantly and are saved via Save & Apply below.'))}</p>
			</div></div>

			${usingUs ? '' : `<div class="alert-message info"><h4>${esc(T('当前没有使用 Bingo 主题', 'Bingo is not the active theme'))}</h4><p>${esc(T('下面的外观设置只在 Bingo 主题下生效。', 'The style settings below only apply to the Bingo theme.'))}</p><div class="right"><button type="button" class="btn primary" id="td-use">${esc(T('切换到 Bingo', 'Use Bingo'))}</button></div></div>`}

			<section class="td-card td-sect">
				<h3 class="td-sect-t">${esc(T('主机名', 'Hostname'))}</h3>
				<div class="td-row"><div class="lb"><b>${esc(T('设备名称', 'Device name'))}</b><small>${esc(T('显示在局域网内，字母、数字、- 和 _', 'Shown on your LAN; letters, digits, - and _'))}</small></div>
					<input type="text" class="net-i" id="gd-host" value="${esc(String(sys.hostname || ''))}"></div>
			</section>

			<section class="td-card td-sect">
				<h3 class="td-sect-t">${esc(T('语言和界面', 'Language and Style'))}</h3>
				<div class="td-row"><div class="lb"><b>${esc(T('语言', 'Language'))}</b></div>
					<select class="net-i" id="gd-lang">${langOpts}</select></div>
				<div class="td-row"><div class="lb"><b>${esc(T('主题', 'Design'))}</b></div>
					<select class="net-i" id="gd-theme">${themeOpts}</select></div>
			</section>

			<section class="td-card td-sect">
				<h3 class="td-sect-t">${esc(T('配色', 'Palette'))}</h3>
				<div class="td-palettes">${pal}</div>
				<div class="td-row"><div class="lb"><b>${esc(T('显示模式', 'Mode'))}</b></div>
					<div class="td-seg" id="td-modes"><button type="button" data-m="light">${esc(T('浅色', 'Light'))}</button><button type="button" data-m="dark">${esc(T('深色', 'Dark'))}</button><button type="button" data-m="auto">${esc(T('跟随系统', 'Auto'))}</button></div></div>
			</section>

			<section class="td-card td-sect">
				<h3 class="td-sect-t">${esc(T('首页卡片', 'Home cards'))}</h3>
				<p class="td-sect-d">${esc(T('“网络连接”卡片始终显示。', 'The Connection card is always shown.'))}</p>
				<div class="td-rows">${cards}</div>
				<div class="td-row"><div class="lb"><b>${esc(T('速率单位', 'Speed unit'))}</b></div>
					<div class="td-seg" id="td-units"><button type="button" data-m="bit">Mbps</button><button type="button" data-m="byte">MB/s</button></div></div>
			</section>

			<div class="td-hint">${icon('info')}<span>${esc(T('注：保存方式——语言和主题切换后页面会自动刷新；外观与主机名修改后请点击下方按钮保存。', 'Note: How to save — switching language or design reloads the page; save hostname and style edits with the button below.'))}</span></div>

			<div class="td-actions"><button type="button" class="btn primary large" id="gd-apply">${esc(T('保存并应用', 'Save & apply'))}</button></div>
		</div>`);

		this.root = root;

		const langSel = root.querySelector('#gd-lang');
		const themeSel = root.querySelector('#gd-theme');
		langSel.value = String((luci || {}).lang || 'auto');
		if ([ ...themeSel.options ].some(o => o.value == (luci || {}).mediaurlbase))
			themeSel.value = luci.mediaurlbase;

		/* 底部统一「保存并应用」：外观暂存改动与主机名一起提交 */
		const hostInput = root.querySelector('#gd-host');
		let host0 = String(sys.hostname || '');
		const applyBtn = root.querySelector('#gd-apply');
		applyBtn.addEventListener('click', () => {
			const host = hostInput.value.trim();
			if (!host || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(host)) {
				td.toast(T('主机名只能包含字母、数字、- 和 _', 'Use letters, digits, - and _ only'));
				return;
			}
			const dirty = this._dirty || {};
			const hostChanged = host != host0;
			if (!hostChanged && !Object.keys(dirty).length) {
				td.toast(T('没有需要保存的修改', 'Nothing to save'));
				return;
			}
			applyBtn.disabled = true;
			let step = Promise.resolve();
			if (Object.keys(dirty).length)
				step = step.then(() => td.saveSettings(dirty));
			if (hostChanged)
				step = step.then(() => td.uciSet('system', '@system[0]', { hostname: host }))
					.then(() => L.resolveDefault(fs.exec('/etc/init.d/system', [ 'reload' ]), null));
			step.then(() => {
					this._dirty = {};
					if (hostChanged) host0 = host;
					td.toast(T('已保存并应用', 'Saved and applied'));
				})
				.catch(e => ui.addNotification(null, E('p', T('保存失败：', 'Could not save: ') + (e.message || e)), 'error'))
				.finally(() => { applyBtn.disabled = false; });
		});

		/* 语言/主题：写 luci.main 后整页刷新生效 */
		const switchMain = patch => td.uciSet('luci', 'main', patch)
			.then(() => location.reload())
			.catch(e => ui.addNotification(null, E('p', T('保存失败：', 'Could not save: ') + (e.message || e)), 'error'));
		langSel.addEventListener('change', () => switchMain({ lang: langSel.value }));
		themeSel.addEventListener('change', () => switchMain({ mediaurlbase: themeSel.value }));

		/* 非主题态一键切回 Bingo */
		const use = root.querySelector('#td-use');
		if (use) use.addEventListener('click', () => {
			use.disabled = true;
			td.uciSet('luci', 'main', { mediaurlbase: '/luci-static/bingo' }).then(() => location.reload())
				.catch(e => { use.disabled = false; ui.addNotification(null, E('p', e.message)) });
		});

		/* 外观即时保存（与原外观页一致） */
		root.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => this.update({ palette: b.dataset.pick })));
		root.querySelectorAll('#td-modes button').forEach(b => b.addEventListener('click', () => this.update({ mode: b.dataset.m })));
		root.querySelectorAll('#td-units button').forEach(b => b.addEventListener('click', () => this.update({ rate_unit: b.dataset.m })));
		root.querySelectorAll('[data-card]').forEach(b => b.addEventListener('click', () => {
			const k = b.dataset.card, field = td.OPT_IN.indexOf(k) > -1 ? 'shown_cards' : 'hidden_cards';
			const list = td.words(this.conf[field]), i = list.indexOf(k);
			i > -1 ? list.splice(i, 1) : list.push(k);
			this.update({ [field]: list.join(' ') });
		}));

		this.sync();
		return root;
	},

	sync() {
		const c = this.conf;
		this.root.querySelectorAll('.td-pal').forEach(b => td.press(b, b.dataset.pick == c.palette));
		this.root.querySelectorAll('#td-modes button').forEach(b => td.press(b, b.dataset.m == c.mode));
		this.root.querySelectorAll('#td-units button').forEach(b => td.press(b, b.dataset.m == c.rate_unit));
		this.root.querySelectorAll('[data-card]').forEach(b => td.press(b, td.cardOn(c, b.dataset.card)));
	},

	update(patch) {
		/* 暂存改动，落盘统一走底部「保存并应用」；配色/显示模式仍即时预览 */
		Object.assign(this.conf, patch);
		this._dirty = Object.assign({}, this._dirty, patch);
		this.sync();
		if (td.active && ('palette' in patch || 'mode' in patch))
			td.applyLook(this.conf);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
