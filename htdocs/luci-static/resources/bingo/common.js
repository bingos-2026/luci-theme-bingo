'use strict';
'require baseclass';
'require rpc';
'require fs';
'require uci';
'require ui';

/*
 * Shared helpers for the Bingo theme: menu grouping, settings storage,
 * formatting and the device list used by the home and devices pages.
 */

const ZH = /^zh/i.test(document.documentElement.getAttribute('lang') || '');
const T = (zh, en) => ZH ? zh : en;
const SPRITE = '/luci-static/bingo/icons.svg?v=20261238ui';
/* 主题打包版本（Bingo_V<yyyyMMddHHMM>）：bingo-pack.sh 打包时 sed 注入、打包后还原为 Bingo_V0 模板 */
const BUILD = 'Bingo_V0';
/* 主题版本号 <产品线>-V<pkgver>-r<release>，产品线前缀随分支：Bingo_WR / Bingo_WAC / Bingo_WAP。
 * 随 PKG_RELEASE bump 同步改（luci.mk 空 Build/Compile 会覆盖 Makefile 注入，故源文件直写，
 * r100 用户定案 -V1.0.21-rXX 格式总览展示，分支前缀沿用该格式） */
const THEME_VER = 'BingOS_WAP-V1.0.21-r163';
const ACTIVE = /\/bingo$/.test(L.env.media || '');

const callUciGet = rpc.declare({ object: 'uci', method: 'get', params: [ 'config', 'section' ], expect: { values: {} } });
const callUciGetType = rpc.declare({ object: 'uci', method: 'get', params: [ 'config', 'type' ], expect: { values: {} } });
const callUciSet = rpc.declare({ object: 'uci', method: 'set', params: [ 'config', 'section', 'values' ] });
const callUciAdd = rpc.declare({ object: 'uci', method: 'add', params: [ 'config', 'type', 'name', 'values' ] });
const callUciDelete = rpc.declare({ object: 'uci', method: 'delete', params: [ 'config', 'section', 'options' ] });
const callUciCommit = rpc.declare({ object: 'uci', method: 'commit', params: [ 'config' ] });
const callUciChanges = rpc.declare({ object: 'uci', method: 'changes', expect: { changes: {} } });

/* 未保存指示器自动刷新：ui.js 的指示器只在页面加载时渲染一次，bingo 页保存即 commit，
 * 暂存清零后须重算 uci.changes() 并 setIndicator(n)，n=0 时 hideIndicator 自动关闭（用户定案）。 */
const refreshChangesIndicator = () => callUciChanges().then((changes) => {
	const n = Object.keys(changes || {}).reduce((s, c) => s + (changes[c] || []).length, 0);
	return L.require('ui').then(ui => ui.changes.setIndicator(n));
}).catch(() => {});
const callFileRead64 = rpc.declare({ object: 'file', method: 'read', params: [ 'path', 'base64' ], expect: { data: '' } });
const callLeases = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases', expect: { '': {} } });
const callHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });
const callWireless = rpc.declare({ object: 'luci-rpc', method: 'getWirelessDevices', expect: { '': {} } });
const callAssoc = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: [ 'device' ], expect: { results: [] } });
const callDevices = rpc.declare({ object: 'luci-rpc', method: 'getNetworkDevices', expect: { '': {} } });
const callIfDump = rpc.declare({ object: 'network.interface', method: 'dump', expect: { interface: [] } });
/* 多WAN：wan（有线）与 wwan（无线中继）两个接口的状态分开查，任一失败都 resolveDefault 兜底 */
const callWanStatus = rpc.declare({ object: 'network.interface.wan', method: 'status', expect: { '': {} } });
const callWwanStatus = rpc.declare({ object: 'network.interface.wwan', method: 'status', expect: { '': {} } });
const callWacStatus = rpc.declare({ object: 'wac-agent', method: 'status' });  // 58r：被管态全站配置锁判定
const callBoard = rpc.declare({ object: 'system', method: 'board' });
const callInfo = rpc.declare({ object: 'system', method: 'info' });
const callServices = rpc.declare({ object: 'service', method: 'list', expect: { '': {} } });
const callMounts = rpc.declare({ object: 'luci', method: 'getMountPoints', expect: { result: [] } });

const DEFAULTS = { palette: 'indigo', mode: 'light', hidden_cards: '', shown_cards: '', rate_unit: 'bit' };
const OPT_IN = [ 'apps' ];   // cards that are off until switched on (they show plugin information)

const words = s => String(s || '').split(/[\s,]+/).filter(Boolean);

/* Whether a home card is on: normal cards unless hidden, opt-in cards only when shown. */
function cardOn(conf, key) {
	return OPT_IN.indexOf(key) > -1 ? words(conf.shown_cards).indexOf(key) > -1 : words(conf.hidden_cards).indexOf(key) < 0;
}

const PALETTES = [
	[ 'indigo',   T('星蓝', 'Indigo') ],
	[ 'clay',     T('陶土', 'Clay') ],
	[ 'celadon',  T('青瓷', 'Celadon') ],
	[ 'mist',     T('雾蓝', 'Mist') ],
	[ 'dusk',     T('暮紫', 'Dusk') ],
	[ 'graphite', T('石墨', 'Graphite') ]
];

/* 菜单标题翻译：menu.d 的 title 是服务端静态字符串（浏览器标签页标题/导航/搜索共用），
 *LuCI 目录表不含主题自定义页标题，英文界面下需按语言取词；已属英文的标题原样通过 */
const MENUTITLES = {
	'设备信息':      [ '设备信息', 'Device information' ],
	'外观':        [ '外观', 'Appearance' ],
	'时间':        [ '时间', 'Time' ],
	'备份与升级':    [ '备份与升级', 'Backup & upgrade' ],
	'重启':        [ '重启', 'Reboot' ],
	'日志管理':      [ '日志管理', 'Logs' ],
	'指示灯':       [ '指示灯', 'LED' ],
	'系统中心':      [ '系统中心', 'System Center' ],
	'定时任务与开机自启': [ '定时任务与开机自启', 'Scheduled tasks & startup' ],
	'系统状态':      [ '系统状态', 'System status' ],
	'有线接口':      [ '有线接口', 'Wired Interfaces' ],
	'无线接口':      [ '无线接口', 'Wireless Interfaces' ],
	'DHCP列表':     [ 'DHCP列表', 'DHCP Leases' ],
	'在线用户':     [ '在线用户', 'Online Devices' ],
	'无线用户':     [ '无线用户', 'Wireless Clients' ],
	'活动连接':     [ '活动连接', 'Active Connections' ],
	'静态IP':      [ '静态IP', 'Static IP' ],
	'ARP表':       [ 'ARP表', 'ARP Table' ],
	'黑名单':       [ '黑名单', 'Blacklist' ],
	'工作模式':      [ '工作模式', 'Mode' ],
	'Internet':     [ 'Internet', 'WAN' ],
	'路由表':       [ '路由表', 'Routing Table' ],
	'网络诊断':      [ '网络诊断', 'Network Diagnostics' ],
	'物联网':       [ '物联网', 'IoT Devices' ],
	'访客网络':      [ '访客网络', 'Guest Network' ],
	'家长控制':      [ '家长控制', 'Parental Controls' ],
	'中继':        [ '中继', 'Repeater' ],
	'无线黑白名单':   [ '无线黑白名单', 'Wi-Fi Access Control' ],
	'频谱分析':      [ '频谱分析', 'Spectrum Analysis' ],
	'DMZ 主机':     [ 'DMZ 主机', 'DMZ Host' ],
	'动态域名':      [ '动态域名', 'DDNS' ],
	'设备限速':      [ '设备限速', 'Rate Limit' ],
	'端口转发':      [ '端口转发', 'Port Forwarding' ],
	'管理安全':      [ '管理安全', 'Admin Security' ],
	'DNS 安全':     [ 'DNS 安全', 'DNS Security' ],
	'IP/MAC 过滤':  [ 'IP/MAC 过滤', 'IP/MAC Filter' ],
	'防火墙':       [ '防火墙', 'Firewall' ]
};
const mt = t => { const m = MENUTITLES[String(t)]; return m ? (ZH ? m[0] : m[1]) : t; };

/* Menu regrouping: native LuCI pages -> seven plain-language sections. `pages` are the everyday
 * ones, shown as pills; `more` and anything matched by `prefix` sit behind the group's "More" pill.
 * Plugins also put themselves under System or Status (other themes' settings, file transfer, disk
 * tools ...); those are apps. So System's prefixes only take LuCI's own pages, told apart by the
 * view they open (`own`), which also covers native pages added in newer LuCI versions. */
const GROUPS = [
	{ id: 'home', icon: 'home', label: T('总览', 'Overview'), pages: [ 'admin/home' ] },
	{ id: 'devices', icon: 'devices', label: T('设备', 'Devices'),
	/* 20261223 裁剪定案：去 DHCP 列表/在线用户/活动连接/静态 IP/ARP 表/黑名单/定时启动，只留有线接口/无线客户端 */
	  pages: [ 'admin/bingo/wired', 'admin/bingo/wireless' ],
	  more: [ ] },
	{ id: 'network', icon: 'globe', label: T('网络', 'Network'),
	/* WAP 线 20261223 裁剪定案：lan 重写为「网络」页（IPv4/IPv6 双卡片，参考 WAC 互联网页）；
	 * internet（AP 无 WAN）/iptv/vpn/ipv6（并入网络页卡片）/交换机/DNS/路由表删除，只留网络页+网络诊断 */
	  pages: [ 'admin/bingo/lan' ],
	  more: [ 'admin/bingo/diagnostics' ],
	  prefix: [ 'admin/network' ] },
	{ id: 'wifi', icon: 'wifi', label: 'Wi‑Fi',
	/* 20261223 裁剪：中继/物联网/访客网络/WPS/家长控制整页删除 */
	  pages: [ 'admin/bingo/wifi' ],
	  more: [ 'admin/bingo/acl', 'admin/bingo/spectrum' ] },
	/* 高级组整个删除（20261223 用户定案）：指示灯移至系统组 time/backup 中间，其余功能及页面均去掉 */
	{ id: 'security', icon: 'shield', label: T('安全', 'Security'),
	/* 20261223 裁剪：NAT 类型/DNS 安全/IP/MAC 过滤/网址过滤/连接数限制删除；secmgmt 去 WAN 访问与 SSH 监听范围；secfw 改造为桥模式防火墙 */
	  pages: [ 'admin/bingo/secmgmt', 'admin/bingo/secfw' ] },
	/* 应用组整个删除（20261223 用户定案）：去掉整个应用导航菜单及下面所有功能及页面 */
	{ id: 'system', icon: 'gear', label: T('系统', 'System'), short: T('更多', 'More'),
	/* 系统组：设备信息/外观/时间/指示灯（20261223 从高级组移入）/备份升级/重启/日志管理 */
	  pages: [ 'admin/bingo/sysinfo', 'admin/system/system', 'admin/bingo/time', 'admin/system/leds', 'admin/bingo/backup', 'admin/bingo/reboot', 'admin/bingo/logs' ],
	  more: [ ],
	  prefix: [ 'admin/system', 'admin/status' ], own: true }
];

/* A page LuCI itself ships: it opens one of LuCI's status/system views, or points into them.
 * (The patterns sit in constants: the buildroot's jsmin misreads a regex that follows `return`.) */
const OWN_VIEW = /^(status|system|admin_status)\//, OWN_ALIAS = /^admin\/(status|system)\//;

/* 已被主题简化页替代、从导航整体隐藏的原生页面（配置仍在，页面直达 URL 仍可访问）。
 * 网络接口 → 互联网/局域网页；DHCP/DNS → 局域网页；
 * mwan3 原生配置/状态页 → 多WAN 简化页（高级用户可直达 admin/network/mwan3）。 */
const HIDDEN = { 'admin/network/network': 1, 'admin/network/dhcp': 1, 'admin/network/mwan3': 1, 'admin/status/mwan3': 1,
	/* WireGuard 状态页（luci-proto-wireguard）：VPN 简化页已覆盖，导航隐藏（直达 URL 仍可访问，20261207 r85） */
	'admin/status/wireguard': 1,
	'admin/system/mounts': 1,
	'admin/network/routes': 1, 'admin/status/routes': 1, 'admin/status/routesj': 1, 'admin/network/wireless': 1, 'admin/status/channel_analysis': 1,
	'admin/network/diagnostics': 1,
	/* 原生防火墙/管理员页被安全组简化页替代（配置保留，URL 直达兜底） */
	'admin/network/firewall': 1, 'admin/system/admin': 1,
	/* 软件包页被应用组简化页（admin/bingo/pkg）替代 */
	'admin/system/package-manager': 1, 'admin/system/opkg': 1,
	/* 原生重启页被系统组重启子页（admin/bingo/reboot，含定时重启）替代 */
	'admin/system/reboot': 1, 'admin/system/appearance': 1, 'admin/system/flash': 1,
	'admin/status/logs': 1, 'admin/status/syslog': 1, 'admin/status/dmesg': 1,
	'admin/status/iptables': 1, 'admin/status/nftables': 1,
	/* 原生防火墙状态页（nftables/iptables 双版本）已由安全组防火墙页覆盖，导航隐藏（20261214） */
	/* 系统组收敛（20261217）：overview/管理组/启动项/定时任务/实时图表/进程 全部由系统组与管理安全页覆盖；
	 * admin/system/system（外观）20261217 第二轮恢复为系统组独立页 */
	'admin/status/overview': 1, 'admin/dashboard': 1,
	'admin/system/admin/dropbear': 1, 'admin/system/admin/password': 1, 'admin/system/admin/repokeys': 1, 'admin/system/admin/sshkeys': 1, 'admin/system/admin/uhttpd': 1,
	'admin/system/startup': 1, 'admin/system/crontab': 1, 'admin/status/processes': 1,
	'admin/status/realtime': 1, 'admin/status/realtime/load': 1, 'admin/status/realtime/connections': 1, 'admin/status/realtime/bandwidth': 1, 'admin/status/realtime/wireless': 1,
	/* bingo 系统组拆分（20261217 第二轮）：time/reboot/backup/general 恢复为系统组独立页；
	 * 指示灯（admin/system/leds）恢复为高级组末位独立页；系统中心聚合页退役，URL 直达仍可达 */
	'admin/bingo/syscenter':  1,
};

function own(node) {
	const a = (node && node.action) || {}, path = a.path || '';
	return OWN_VIEW.test(path) || (a.type == 'alias' && OWN_ALIAS.test(path));
}

const LABELS = {
	'admin/bingo/advanced': T('高级', 'Advanced'),
	'admin/home': T('总览', 'Overview'),
	'admin/dashboard': T('仪表盘', 'Dashboard'),
	'admin/clients': T('设备', 'Devices'),
	'admin/bingo/pkg': T('应用', 'Apps'),
	'admin/bingo/sched': T('定时/启动', 'Schedules'),
	'admin/bingo/reboot': T('重启', 'Reboot'),
	'admin/bingo/accel': T('快速转发', 'Flow offload'),
	'admin/bingo/nattype': T('NAT类型', 'NAT type'),
	'admin/network/wireless': T('无线网络', 'Wireless'),
	'admin/status/channel_analysis': T('信道分析', 'Channel analysis'),
	'admin/bingo/internet': T('互联网', 'Internet'),
	'admin/bingo/lan': T('网络', 'Network'),
	'admin/bingo/ipv6': T('IPv6', 'IPv6'),
	
	'admin/bingo/secmgmt': T('管理安全', 'Admin security'),
	'admin/bingo/secdns': T('DNS 安全', 'DNS security'),
	'admin/bingo/secipmac': T('IP/MAC 过滤', 'IP/MAC filter'),
	'admin/bingo/securl': T('网址过滤', 'URL filter'),
	'admin/bingo/connlmt': T('连接数限制', 'Connection limits'),
	'admin/bingo/secfw': T('防火墙', 'Firewall'),
	'admin/bingo/diagnostics': T('网络诊断', 'Diagnostics'),
	'admin/network/routes': T('静态路由', 'Static routes'),
	'admin/status/routes': T('路由表', 'Routing table'),
	'admin/status/routesj': T('路由表', 'Routing table'),
	'admin/network/switch': T('交换机', 'Switch'),
	'admin/network/firewall': T('防火墙', 'Firewall'),
	'admin/status/nftables': T('防火墙规则', 'Firewall status'),
	'admin/status/iptables': T('防火墙规则', 'Firewall status'),
	'admin/system/admin': T('管理员', 'Administration'),
	'admin/system/system': T('外观', 'Appearance'),
	'admin/bingo/time': T('时间', 'Time'),
	'admin/bingo/backup': T('备份/升级', 'Backup & upgrade'),
	'admin/bingo/logs': T('日志管理', 'Logs'),
	'admin/status/overview': T('状态', 'Status'),
	'admin/status/realtime/load': T('实时负载', 'Realtime load'),
	'admin/status/realtime/connections': T('实时连接', 'Realtime connections'),
	'admin/status/realtime/bandwidth': T('实时带宽', 'Realtime bandwidth'),
	'admin/status/realtime/wireless': T('无线监控', 'Realtime wireless'),
	'admin/status/logs': T('日志', 'Logs'),
	'admin/status/processes': T('进程', 'Processes'),
	'admin/system/package-manager': T('软件包', 'Software'),
	'admin/system/opkg': T('软件包', 'Software'),
	'admin/system/flash': T('备份与升级', 'Backup & upgrade'),
	'admin/system/startup': T('启动项', 'Startup'),
	'admin/system/crontab': T('计划任务', 'Scheduled tasks'),
	'admin/system/mounts': T('挂载点', 'Mount points'),
	'admin/system/leds': T('指示灯', 'LEDs'),
	'admin/system/reboot': T('重启', 'Reboot'),
	'admin/services/openclash': 'OpenClash',
	'admin/services/ksmbd': T('文件共享', 'File sharing')
};

const APP_ICONS = [
	[ /clash|passwall|homeproxy|ssr|v2ray|xray|sing|mihomo|proxy|nikki|daed/i, 'route' ],
	[ /smb|samba|ksmbd|nfs|ftp|disk|share|alist|aria|transmission|qbit|minidlna/i, 'folder' ],
	[ /vpn|wireguard|openvpn|zerotier|tailscale|frp|ipsec/i, 'vpn' ],
	[ /ddns|dns|adguard|mosdns|smartdns/i, 'globe' ],
	[ /docker|dockerman/i, 'box' ],
	[ /stat|nlbw|bandwidth|netdata/i, 'pulse' ],
	[ /upnp|qos|sqm|eqos/i, 'sliders' ],
	[ /wol|wake/i, 'power' ],
	[ /cron|sched|time/i, 'clock' ]
];

function esc(s) {
	return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function icon(id, cls) {
	return `<svg class="i${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="${SPRITE}#${id}"></use></svg>`;
}

function html(s) {
	const t = document.createElement('template');
	t.innerHTML = s.trim();
	return t.content.childNodes.length == 1 ? t.content.firstChild : t.content;
}

/* 密码框小眼睛：点一下显示明文，再点一下回到掩码。
 * 视图 render 阶段输入框还没挂进 DOM，用 rAF 循环兜底等挂载后插到输入框右侧。 */
function pwdEye(input) {
	const btn = document.createElement('button');
	btn.type = 'button';
	btn.className = 'btn-eye';
	btn.setAttribute('aria-label', T('显示密码', 'Show password'));
	btn.innerHTML = icon('eye');
	btn.addEventListener('click', () => {
		const show = input.type == 'password';
		input.type = show ? 'text' : 'password';
		btn.classList.toggle('on', show);
		btn.setAttribute('aria-label', T(show ? '隐藏密码' : '显示密码', show ? 'Hide password' : 'Show password'));
	});
	const ins = () => {
		if (input.isConnected && !btn.isConnected)
			input.parentNode.insertBefore(btn, input.nextSibling);
	};
	ins();
	if (!btn.isConnected) {
		let n = 0;
		const tick = () => { ins(); if (!btn.isConnected && ++n < 120) requestAnimationFrame(tick); };
		requestAnimationFrame(tick);
	}
	return btn;
}

function title(path, node) {
	if (LABELS[path])
		return LABELS[path];
	return node && node.title ? _(node.title) : path.split('/').pop();
}

/* ui.menu.getChildren() replaces alias nodes (e.g. Firewall → Zones) with a copy of
 * their target, which drops the alias's own sub-pages. Always keep the real node. */
function realNode(parent, child) {
	return (parent.children && parent.children[child.name]) || child;
}

/* True if the menu has this page. LuCI only lists pages whose dependencies are met, so this
 * doubles as a free feature check (e.g. Wireless needs a wifi-device, OpenClash needs the app). */
function menuHas(tree, path) {
	let n = tree;
	for (const k of ('admin/' + path).split('/')) n = n && n.children && n.children[k];
	return !!n;
}

/* The software page: 应用组内置简化页（软件包）。原生 package-manager/opkg 在场才显示入口，
 * 保证无这两个 app 的极简固件上不出现空入口。 */
function software(tree) {
	const has = [ 'system/package-manager', 'system/opkg' ].some(p => menuHas(tree, p));
	return has ? 'bingo/pkg' : null;
}

let menuPromise;

/* 纯 CLI 应用（Tailscale）未安装时，从菜单树摘掉入口——导航 pills/侧栏/手机抽屉/⌘K 搜索
 * 都消费 loadMenu() 的这棵树，单点摘除即全隐藏（页面直达 URL 仍可访问，页内自显「未安装」引导）。 */
function pruneApps(tree) {
	try {
		const bingo = tree && tree.children && tree.children.admin && tree.children.admin.children
			&& tree.children.admin.children.bingo;
		if (!bingo || !bingo.children || !bingo.children.tailscale)
			return tree;
		return L.resolveDefault(fs.exec('/usr/libexec/bingo-tailscale.sh', ['installed'])).then(r => {
			if (String(r.stdout || '').indexOf('yes') < 0)
				delete bingo.children.tailscale;
			return tree;
		});
	} catch (e) {
		return tree;
	}
}

/* A menu cached before switching themes can omit our home page. Refresh it once and share the
 * result between navigation and views; never invent entries that the server did not authorize. */
function loadMenu() {
	ui.menu.flushCache(); /* 装包/升级后旧菜单树可能滞留在 session 缓存，每页强制取一次（一次小 GET） */
	if (!menuPromise)
		menuPromise = ui.menu.load().then(tree => {
			const home = tree && tree.children && tree.children.admin && tree.children.admin.children && tree.children.admin.children.home;
			if (!ACTIVE || (home && home.satisfied && home.action && home.action.path == 'bingo/home'))
				return pruneApps(tree);

			ui.menu.flushCache();
			ui.menu.menu = null;
			return ui.menu.load().then(pruneApps);
		});

	return menuPromise;
}

function flatten(tree) {
	/* Returns [{ path, node, title, group }] for every navigable page. */
	const admin = tree && tree.children && tree.children.admin;
	const out = [];

	if (!admin)
		return out;

	ui.menu.getChildren(admin).forEach(t => {
		const top = realNode(admin, t);

		if (top.name == 'logout')
			return;

		const tpath = 'admin/' + top.name;
		const kids = ui.menu.getChildren(top);

		if (!kids.length)
			out.push({ path: tpath, node: top });
		else
			kids.forEach(k => out.push({ path: tpath + '/' + k.name, node: realNode(top, k) }));
	});

	out.forEach(p => {
		if (HIDDEN[p.path])
			return;
		p.title = title(p.path, p.node);
		p.group = groupOf(p.path, p.node);
	});

	return out;
}

function groupOf(path, node) {
	for (const g of GROUPS)
		if (g.pages.concat(g.more || []).indexOf(path) > -1)
			return g.id;

	for (const g of GROUPS)
		for (const pre of (g.prefix || []))
			if ((path == pre || path.indexOf(pre + '/') == 0) && (!g.own || own(node)))
				return g.id;

	return 'apps';
}

function grouped(pages) {
	return GROUPS.map(g => {
		const order = g.pages.concat(g.more || []), list = pages.filter(p => p.group == g.id);
		list.sort((a, b) => {
			const ia = order.indexOf(a.path), ib = order.indexOf(b.path);
			return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
		});
		return Object.assign({}, g, { list: list });
	}).filter(g => g.list.length);
}

function appIcon(path) {
	for (const [ re, id ] of APP_ICONS)
		if (re.test(path))
			return id;
	return 'grid';
}

/* The procd service behind an app page, matched by name (services/openclash ↔ openclash,
 * nas/ksmbd ↔ ksmbd, services/upnp ↔ miniupnpd): { name, running }, or null if none fits. */
function service(services, path) {
	const leaf = path.split('/').pop().toLowerCase().replace(/[^a-z0-9]/g, '');
	const name = Object.keys(services || {}).find(k => {
		const s = k.toLowerCase().replace(/[^a-z0-9]/g, '');
		return s == leaf || (leaf.length > 3 && s.indexOf(leaf) > -1) || (s.length > 3 && leaf.indexOf(s) > -1);
	});
	if (!name) return null;
	const inst = services[name].instances || {};
	return { name: name, running: Object.keys(inst).some(k => inst[k].running) };
}

/* ---------------- settings (stored in /etc/config/bingo) ---------------- */

function loadSettings() {
	return L.resolveDefault(callUciGet('bingo', 'main'), {}).then(v => {
		v = Object.assign({}, DEFAULTS, v || {});
		/* 配色选择与显示模式已下线，固定星蓝 + 浅色（旧配置里存的其它值一律忽略） */
		v.palette = 'indigo';
		v.mode = 'light';
		return v;
	});
}

function saveSettings(values) {
	const set = {}, del = [];

	for (const k in values) {
		if (values[k] === '' || values[k] == null)
			del.push(k);
		else
			set[k] = String(values[k]);
	}

	return L.resolveDefault(callUciGet('bingo', 'main'), null).then(exists => {
		const steps = [];

		if (exists == null || !Object.keys(exists).length)
			steps.push(() => callUciAdd('bingo', 'theme', 'main', set));
		else if (Object.keys(set).length)
			steps.push(() => callUciSet('bingo', 'main', set));

		if (del.length)
			steps.push(() => L.resolveDefault(callUciDelete('bingo', 'main', del), null));

		steps.push(() => callUciCommit('bingo').then(() => refreshChangesIndicator()));

		return steps.reduce((p, fn) => p.then(fn), Promise.resolve());
	});
}

/* ---------------- motion ---------------- */

/* Durations live in cascade.css (--fast / --base / --slow); scripts read them so CSS and JS move alike. */
const calm = matchMedia('(prefers-reduced-motion: reduce)');
function motion(name) {
	return calm.matches ? 0 : parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--${name}`)) * 1000 || 0;
}

/* Exits mirror entrances: fade (and sink) out, then go. */
/* A toggle button's state, for the eye (class) and for screen readers (aria-pressed) alike. */
function press(el, on) {
	el.classList.toggle('on', on);
	el.setAttribute('aria-pressed', on);
}

function leave(el) {
	if (el.classList.contains('td-out')) return;
	el.classList.add('td-out');
	setTimeout(() => el.remove(), motion('fast'));
}

function applyLook(s) {
	const r = document.documentElement;
	const dark = s.mode == 'auto' ? matchMedia('(prefers-color-scheme: dark)').matches : s.mode == 'dark';
	const paint = () => {
		r.setAttribute('data-palette', s.palette);
		r.setAttribute('data-mode', s.mode);
		r.setAttribute('data-theme', dark ? 'dark' : 'light');
		r.setAttribute('data-darkmode', dark ? 'true' : 'false');
		document.dispatchEvent(new CustomEvent('td-look', { detail: s }));
	};
	/* one cross-fade of the whole page instead of every colour easing on its own */
	if (document.startViewTransition && motion('base')) document.startViewTransition(paint);
	else paint();
}

let toastTimer;
function toast(msg) {
	let t = document.querySelector('.td-toast:not(.td-out)');
	if (!t) document.body.appendChild(t = E('div', { 'class': 'td-toast', 'role': 'status' }));
	t.textContent = msg;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => leave(t), 1800);
}

	/* ---------------- 注格式（用户定稿，版式与 Wi-Fi-中继页一致） ---------------- */

	/* 注说明规范：「注：」单独一行 + 「1、2、…」序号分行（span display:block）；
	 * 首条带「主题-概要：」前缀，其余条目直接说明。单项说明保持原句不拆。
	 * el 为注容器元素（.md-note/.td-hint 等），items 为已翻译的说明数组。 */
	function noteLines(el, items) {
		if (!el) return;
		const spans = [E('span', { style: 'display:block' }, T('注：', 'Note:'))];
		for (let i = 0; i < items.length; i++)
			spans.push(E('span', { style: 'display:block' }, ['%d、'.format(i + 1), items[i]]));
		el.replaceChildren.apply(el, spans);
	}

/* ---------------- formatting ---------------- */

/* Live speed as [ number, unit ]: bits per second like broadband plans (Mbps), or bytes per
 * second like download tools (MB/s) when the user picked that. */
function rate(bytesPerSec, inBytes) {
	if (inBytes) {
		const n = Math.max(0, bytesPerSec);
		if (n >= 1073741824) return [ (n / 1073741824).toFixed(2), 'GB/s' ];
		if (n >= 1048576) return [ (n / 1048576).toFixed(n >= 104857600 ? 0 : 1), 'MB/s' ];
		if (n >= 1024) return [ (n / 1024).toFixed(0), 'KB/s' ];
		return [ n.toFixed(0), 'B/s' ];
	}

	const bits = Math.max(0, bytesPerSec * 8);
	if (bits >= 1e9) return [ (bits / 1e9).toFixed(2), 'Gbps' ];
	if (bits >= 1e6) return [ (bits / 1e6).toFixed(bits >= 1e8 ? 0 : 1), 'Mbps' ];
	if (bits >= 1e3) return [ (bits / 1e3).toFixed(0), 'Kbps' ];
	return [ bits.toFixed(0), 'bps' ];
}

function bytes(n) {
	n = +n || 0;
	if (n >= 1099511627776) return (n / 1099511627776).toFixed(1) + ' TB';
	if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
	if (n >= 1048576) return (n / 1048576).toFixed(0) + ' MB';
	if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
	return n + ' B';
}

function duration(sec) {
	sec = Math.max(0, Math.floor(sec || 0));
	const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
	if (ZH) {
		if (d) return `${d} 天 ${h} 小时`;
		if (h) return `${h} 小时 ${m} 分钟`;
		return `${Math.max(m, 1)} 分钟`;
	}
	if (d) return `${d}d ${h}h`;
	if (h) return `${h}h ${m}m`;
	return `${Math.max(m, 1)}m`;
}

function signal(dbm) {
	if (dbm == null || dbm == 0) return [ T('未知', 'Unknown'), 0 ];
	if (dbm >= -55) return [ T('信号很好', 'Excellent'), 4 ];
	if (dbm >= -65) return [ T('信号良好', 'Good'), 3 ];
	if (dbm >= -75) return [ T('信号一般', 'Fair'), 2 ];
	return [ T('信号较弱', 'Weak'), 1 ];
}

function quality(dbm) {
	if (!dbm) return 0;
	return Math.max(4, Math.min(100, Math.round((dbm + 92) / 50 * 100)));
}

function bandName(b) {
	return ({ '2g': '2.4G', '5g': '5G', '6g': '6G', '60g': '60G' })[b] || b || 'Wi‑Fi';
}

/* 独立出现的频段名（卡片标题、下拉选项、页签）：带上「频段」，
 * 免得家里长辈把 Wi-Fi 的 5G 当成手机 5G 问「这路由器能连 5G 网吗」。
 * 已经有 Wi-Fi / 无线前缀的位置用 bandName，不重复。 */
function bandFull(b) {
	return ({ '2g': T('2.4G 频段', '2.4 GHz'), '5g': T('5G 频段', '5 GHz'),
		'6g': T('6G 频段', '6 GHz'), '60g': T('60G 频段', '60 GHz') })[b] || bandName(b);
}

function kind(name) {
	name = name || '';
	if (/watch/i.test(name)) return 'watch';
	if (/ipad|pad|tab|kindle/i.test(name)) return 'tablet';
	if (/book\d*\b|laptop|thinkpad|surface/i.test(name)) return 'laptop';   // MacBook, MateBook, Vivobook, Galaxy Book3
	if (/iphone|pixel|android|phone|oppo|vivo|xiaomi|redmi|huawei|honor|galaxy|oneplus|realme|meizu|nokia|mi-/i.test(name)) return 'phone';
	if (/tv\b|roku|chromecast|fire-?stick|\bshield\b|x?box\b/i.test(name)) return 'tv';
	if (/\b(mac|imac|mini|pc|desktop|win|ubuntu|linux|nas|server)\b/i.test(name)) return 'desktop';
	return 'devices';
}

function pretty(name) {
	if (!name) return '';
	return name.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/* ---------------- data ---------------- */

function readFile(path) {
	return L.resolveDefault(fs.read(path), null);
}

/* MACs a bridge has heard from in the last few minutes: its forwarding table forgets a port after
 * 300 s of silence, while an ARP entry can outlive a device by hours. Entries are 16 bytes
 * (6 of MAC) in the binary brforward file. null when none of the devices is a bridge. */
function heard(bridges) {
	return Promise.all(bridges.map(b => L.resolveDefault(callFileRead64(`/sys/class/net/${b}/brforward`, true), null))).then(datas => {
		let macs = null;
		datas.forEach(d => {
			if (d == null) return;
			const bin = atob(d);
			macs = macs || {};
			for (let i = 0; i + 16 <= bin.length; i += 16)
				macs[Array.from(bin.slice(i, i + 6), c => ('0' + c.charCodeAt(0).toString(16)).slice(-2)).join(':').toUpperCase()] = true;
		});
		return macs;
	});
}

/* CPU temperature lives in different places per platform (thermal_zone0 on most SoCs,
 * coretemp/k10temp hwmon on x86). Pick the best sensor once; later reads cost one file. */
const TEMP_PREF = [ /^coretemp/, /^k10temp/, /^zenpower/, /^x86_pkg_temp/, /^cpu[-_]?thermal/, /^soc[-_]?thermal/, /^acpitz/ ];
let tempPath;

function tempSensor() {
	if (tempPath !== undefined)
		return Promise.resolve(tempPath);

	const list = dir => L.resolveDefault(fs.list(dir), []).then(l => l.map(e => dir + '/' + e.name));
	const rank = name => { const i = TEMP_PREF.findIndex(r => r.test(name)); return i < 0 ? TEMP_PREF.length : i };

	return Promise.all([ list('/sys/class/thermal'), list('/sys/class/hwmon') ]).then(([ zones, hwmons ]) => Promise.all([].concat(
		zones.filter(d => /thermal_zone\d+$/.test(d)).map(d => readFile(d + '/type').then(n => ({ name: n, path: d + '/temp' }))),
		hwmons.map(d => readFile(d + '/name').then(n => ({ name: n, path: d + '/temp1_input' })))
	))).then(found => {
	/* Known CPU sensors first, then any thermal zone; never radio/PHY/disk sensors.
	 * Fallback (20261201): 无 SoC 温度传感器的平台（如 MT7621）回退取 hwmon 芯片最高温（WiFi radio），保证温度环始终可见。 */
	let cands = found.filter(c => c.name).map(c => ({ path: c.path, r: rank(c.name.trim()) }))
		.filter(c => c.r < TEMP_PREF.length || /thermal_zone/.test(c.path))
		.sort((a, b) => a.r - b.r || (a.path < b.path ? -1 : 1));
	if (!cands.length)
		cands = found.filter(c => c.path && /temp1_input$/.test(c.path)).sort((a, b) => a.path < b.path ? -1 : 1);

		const next = i => i >= cands.length ? null
			: readFile(cands[i].path).then(v => +v > 0 ? cands[i].path : next(i + 1));
		return next(0);
	}).then(p => (tempPath = p));
}

function temperature() {
	return tempSensor().then(p => p ? readFile(p) : null).then(v => +v > 0 ? +v / 1000 : null);
}

/* WiFi 温度：helper iwpriv <AP iface> stat 的 CurrentTemperature（°C 整数），取所有 AP 最高温；
 * 无输出（mac80211 栈/驱动不支持）回 null，调用方显示「—」。结果 60s 缓存——iwpriv stat 开销大，
 * 且温度变化平缓，不值得每次轮询都执行。 */
let wifiTempCache = { t: 0, v: null };
function wifiTemp() {
	const callExec = rpc.declare({ object: 'file', method: 'exec', params: [ 'command', 'params' ] });
	if (Date.now() - wifiTempCache.t < 60000)
		return Promise.resolve(wifiTempCache.v);
	return L.resolveDefault(callExec('/usr/libexec/bingo-wifi-temp.sh', []), null)
		.then(r => {
			const v = r && r.code == 0 ? +String(r.stdout || '').trim() : 0;
			wifiTempCache = { t: Date.now(), v: v > 0 ? v : null };
			return wifiTempCache.v;
		});
}

/* 硬件标称容量：helper 读 devicetree（flash 节点 nand-chip-size 属性 / memory 节点 reg size 段），
 * 返回 { flash, mem } 字节数；DT 缺属性时对应值为 0（调用方显示「—」，绝不猜测）。结果长期缓存（DTS 运行期不变）。 */
let boardSpecCache = null;
function boardSpec() {
	const callExec = rpc.declare({ object: 'file', method: 'exec', params: [ 'command', 'params' ] });
	if (boardSpecCache)
		return Promise.resolve(boardSpecCache);
	return L.resolveDefault(callExec('/usr/libexec/bingo-board-info.sh', []), null)
		.then(r => {
			const out = String((r && r.code == 0 && r.stdout) || '');
			const get = k => { const m = out.match(new RegExp('^' + k + ' (\\d+)$', 'm')); return m ? +m[1] : 0; };
			boardSpecCache = { flash: get('flash'), mem: get('mem') };
			return boardSpecCache;
		});
}

function wifiInfo() {
	return L.resolveDefault(callWireless(), {}).then(radios => {
		const aps = [];

		Object.keys(radios || {}).sort().forEach(rname => {
			const r = radios[rname] || {};
			(r.interfaces || []).forEach(i => {
				if ((i.config || {}).mode == 'ap' && i.ifname)
					aps.push({ radio: rname, band: (r.config || {}).band, ifname: i.ifname, ssid: (i.iwinfo || {}).ssid || (i.config || {}).ssid,
					           /* 首页 Wi-Fi 卡要展示名称与密码：key/encryption 取自 uci（network.wireless status 已带 config） */
					           key: (i.config || {}).key || '', encryption: (i.config || {}).encryption || '',
					           network: (i.config || {}).network || [], up: !!r.up && !(i.config || {}).disabled });
			});
		});

		return Promise.all(aps.map(ap => ap.up ? L.resolveDefault(callAssoc(ap.ifname), []) : Promise.resolve([])))
			.then(lists => {
				aps.forEach((ap, i) => ap.stations = lists[i] || []);
				return { radios: radios || {}, aps: aps };
			});
	});
}

function clients(wifi, uplink) {
	return Promise.all([
		L.resolveDefault(callLeases(), {}),
		L.resolveDefault(callHints(), {}),
		wifi ? Promise.resolve(wifi) : wifiInfo(),
		readFile('/proc/net/arp'),
		uplink !== undefined ? uplink : wan()
	]).then(([ leases, hints, wi, arp, up ]) => {
		up = up || {};
		/* neighbours on the uplink side (a main router's WAN port, a repeater's Wi-Fi link) are not
		 * our devices; a side router's uplink is the LAN itself, so there only the gateway is skipped.
		 * What a side router sees on its LAN port may well be a phone on the main router's Wi-Fi,
		 * so those count as "lan" rather than "wired". The same goes for a box with no Wi-Fi of its
		 * own (x86, radios off): its Wi-Fi devices arrive through an access point on a LAN port. */
		const side = up.mode == 'side', skip = side ? [] : [ up.device, up.port ];
		const lan = side || !(wi.aps || []).some(ap => ap.up);
		const byMac = {};
		const get = mac => {
			mac = String(mac).toUpperCase();
			return byMac[mac] || (byMac[mac] = { mac: mac, online: false });
		};

		(leases.dhcp_leases || []).forEach(l => {
			if (!l.macaddr) return;
			const c = get(l.macaddr);
			c.name = c.name || l.hostname;
			c.ip = l.ipaddr;
			c.expires = l.expires;
			c.lease = true;
		});

		const wifiMacs = {};

		(wi.aps || []).forEach(ap => ap.stations.forEach(s => {
			const c = get(s.mac);
			const h = (hints || {})[c.mac] || {};
			c.online = true;
			c.conn = 'wifi';
			c.band = ap.band;
			c.ssid = ap.ssid;
			c.signal = s.signal;
			c.tx_rate = ((s.tx || {}).rate || 0) / 1000;   /* AP 发送速率 = 终端下行协商 Mbps */
			c.rx_rate = ((s.rx || {}).rate || 0) / 1000;   /* AP 接收速率 = 终端上行协商 Mbps */
			c.link = Math.max((s.tx || {}).rate || 0, (s.rx || {}).rate || 0) / 1000;
			c.since = s.connected_time;
			c.name = c.name || h.name;
			c.ip = c.ip || (h.ipaddrs || [])[0];
			wifiMacs[c.mac] = true;
		}));

		/* Wired devices are whatever answers ARP on our side, leased or not (static IPs, or a side
		 * router whose DHCP is off), whatever the LAN is called (br-lan, eth0, br-lan.10 ...).
		 * The gateway is the upstream router; containers and loopback are not devices either.
		 * The bridge's own table then drops whoever has gone quiet (a Wi-Fi device that left). */
		const rows = String(arp || '').split('\n').slice(1).map(line => line.trim().split(/\s+/)).filter(f =>
			f.length >= 6 && f[2] == '0x2' && f[0] != up.gw && !skip.includes(f[5]) && !/^(lo|docker|veth)|^br-[0-9a-f]{12}$/.test(f[5]) && !wifiMacs[f[3].toUpperCase()]);
		const bridges = [ ...new Set(rows.map(f => f[5].replace(/\.\d+$/, ''))) ];

		return heard(bridges).then(macs => {
			rows.forEach(f => {
				if (macs && !macs[f[3].toUpperCase()]) return;
				const c = get(f[3]);
				c.online = true;
				c.conn = lan ? 'lan' : 'wired';
				c.ip = c.ip || f[0];
			});

			for (const mac in (hints || {})) {
				const h = hints[mac], c = byMac[mac.toUpperCase()];
				if (c) {
					c.name = c.name || h.name;
					c.ip = c.ip || (h.ipaddrs || h.ipv4 || [])[0];
				}
			}

			const list = Object.values(byMac).map(c => {
				c.display = pretty(c.name) || c.ip || c.mac;
				c.kind = kind(c.name);
				return c;
			});

			list.sort((a, b) => (b.online - a.online) || ((b.link || 0) - (a.link || 0)) || a.display.localeCompare(b.display));

			return list;
		});
	});
}

/* The uplink is whichever device carries the kernel's default route. Asking the kernel instead of
 * netifd covers every layout (main router, bypass/side router, routes added by scripts). */
function defaultRoute(text) {
	let best = null;
	String(text || '').split('\n').slice(1).forEach(line => {
		const f = line.trim().split(/\s+/);
		if (f[1] != '00000000' || f[7] != '00000000' || !(parseInt(f[3], 16) & 1)) return;
		if (!best || +f[6] < best.metric)
			best = { dev: f[0], metric: +f[6], gw: f[2].match(/../g).reverse().map(h => parseInt(h, 16)).join('.') };
	});
	return best;
}

/* 多WAN 上行数据：并行查 wan（有线）与 wwan（无线中继）两个接口状态 + wireless STA 段，
 * 返回 { wan:{...原有 wan() 字段...}, relay:{ exists, up, ssid, signal, ip, proto } }。
 * 所有 ubus/文件读取都 L.resolveDefault 兜底，任何一个查询失败都不会卡住页面渲染。
 * wan() 保留为本函数的兼容封装（只取 wan 部分），旧调用点不用改。 */
/* 双栈频段→wifi-device 段名映射（mac80211 radio0/radio1 与 mtwifi MT7981_1_1/MT7981_1_2 通用）。
 * 以 wifi-device 的 band 字段为准（两栈都带 band='2g'/'5g'）。要求调用方已 uci.load('wireless')。 */
function bandRadios() {
	const out = { g2: null, g5: null };
	uci.sections('wireless', 'wifi-device').forEach(r => {
		if (r.band == '2g' && !out.g2) out.g2 = r['.name'];
		if (r.band == '5g' && !out.g5) out.g5 = r['.name'];
	});
	return out;
}

function uplinks() {
	/* WISP/中继判定：查 wireless 配置里的 STA 段（比 ubus status 的接口对象结构更稳定） */
	const wlP = L.resolveDefault(uci.load('wireless'), null);
	return Promise.all([
		L.resolveDefault(callWanStatus(), null),
		L.resolveDefault(callWwanStatus(), null),
		L.resolveDefault(callIfDump(), []),
		readFile('/proc/net/route'),
		wlP,
		L.resolveDefault(callWireless(), {})   /* wireless status：STA 的 ifname/iwinfo（万能中继桥 lan、旧绑 wan 的 STA 没有 wwan 接口） */
	]).then(([ wanSt, wwSt, ifs, rt, _wl, wlSt ]) => {
		const def = defaultRoute(rt);
		const dev = i => i.l3_device || i.device;
		const list = ifs || [];
		const lan = list.find(i => i.interface == 'lan');
		const v4 = i => ((i['ipv4-address'] || [])[0] || {}).address;
		const v6 = i => ((i['ipv6-address'] || []).find(a => !/^fe80:/i.test(a.address)) || {}).address;   // never the link-local one
		const nets = s => Array.isArray(s.network) ? s.network : String(s.network || '').split(' ');

		/* ---- 中继（STA）侧：network 可为 wwan（经典中继）/ wan（旧热点放大）/ lan（万能中继桥接）----
		 * 三种形态都没有独立 wwan 接口时，连接态与信号以 iwinfo assoclist 为准，地址/网关/DNS 取宿主接口。
		 * STA 段改从 wlSt（ubus wireless status）取：uplinks 与页面 load 并发 uci.load 时缓存互相替换（LuCI uci.load 竞态），
		 * uci.sections 会读到空（20261211 上级 SSID 显示占位报障根因）。 */
		const stas = [];
		Object.keys(wlSt || {}).forEach(rn => {
			(wlSt[rn] && wlSt[rn].interfaces || []).forEach(i => {
				const c = (i && i.config) || {};
				if (c.mode == 'sta' && !c.disabled)
					stas.push({ '.name': i.section, device: rn, mode: 'sta', network: Array.isArray(c.network) ? c.network : nets(c.network), ssid: c.ssid, key: c.key, wds: c.wds, disabled: c.disabled });
			});
		});
		const staSec = stas.find(s => nets(s).some(n => n == 'wwan' || n == 'wan' || n == 'lan')) || null;
		const wwIf = list.find(i => i.interface == 'wwan');
		const wanIf = list.find(i => i.interface == 'wan');
		const bridgedLan = !!(staSec && nets(staSec).indexOf('lan') > -1);
		const wdsSta = !!(staSec && staSec.wds == '1');   /* WDS 真桥标记：万能中继（wisp）无 wds */
		const bindWan = !!(staSec && nets(staSec).indexOf('wan') > -1);
		const staIface = (() => {
			if (!staSec) return null;
			const rd = wlSt[staSec.device] || {};
			return (rd.interfaces || []).find(i => (i.config || {}).mode == 'sta' && !(i.config || {}).disabled) || null;
		})();
		const staIfname = wwIf ? dev(wwIf) : (staIface && staIface.ifname) || null;
		/* 中继网关：wwan 默认路由 nexthop；桥接 lan / 绑 wan 时取宿主接口的默认路由 */
		const rt4 = ((wwSt && wwSt.route) || []).find(x => x.target == '0.0.0.0' && x.mask == 0);
		const hostRt = i => (((i && i.route) || []).find(x => x.target == '0.0.0.0' && x.mask == 0) || {}).nexthop || null;
		const firstDns = i => ((i && i['dns-server']) || [])[0] || null;
		const relay = {
			exists: !!(wwIf || staSec),
			wds: wdsSta,   /* 总览区分 WDS 中继/万能中继（20261213 用户定案） */
			/* 连接态：wwan 接口在线，或 STA 已关联（assoclist 非空，sigP 异步回填） */
			up: !!(wwSt && (wwSt.up || (wwSt['ipv4-address'] || []).length)) || !!(wwIf && wwIf.up),
			ssid: (staIface && staIface.iwinfo && staIface.iwinfo.ssid) || (staSec && staSec.ssid) || null,
			proto: wwIf ? wwIf.proto : (bridgedLan ? (lan && lan.proto) : (bindWan ? (wanIf && wanIf.proto) : null)),
			ip: wwIf ? v4(wwIf) : bridgedLan ? v4(lan) : bindWan ? v4(wanIf) : null,
			device: wwIf ? dev(wwIf) : staIfname,   /* STA 的 l3_device/无线 ifname，速率采样/信号查询都要用 */
			gw: (rt4 && rt4.nexthop && rt4.nexthop != '0.0.0.0') ? rt4.nexthop
				: bridgedLan ? (hostRt(lan) != '0.0.0.0' ? hostRt(lan) : null)
				: bindWan ? hostRt(wanIf) : null,
			/* DNS：wwan status 的 dns-server 第一个；桥接/绑 wan 时取宿主接口 */
			dns: wwSt && (wwSt['dns-server'] || []).length ? wwSt['dns-server'][0]
				: bridgedLan ? firstDns(lan) : bindWan ? firstDns(wanIf) : null,
			uptime: (wwSt && wwSt.uptime) || (wwIf && wwIf.uptime) || (bridgedLan && lan && lan.uptime) || (bindWan && wanIf && wanIf.uptime) || null,
			signal: null
			};

		/* ---- 有线（wan）侧：沿用"内核默认路由"判定 ---- */
		const build = signal => {
			relay.signal = signal;

			let w;
			if (bridgedLan) {
				/* 万能中继：默认路由落在 br-lan（STA 桥入 lan），不能按 side 处理；
				 * 有线行只反映 wan 口状态（wan/wan6 已停用 → 离线）。 */
				w = { up: !!(wanIf && wanIf.up), mode: 'wan', proto: wanIf && wanIf.proto,
					device: wanIf && dev(wanIf), port: wanIf && dev(wanIf),
					ip: wanIf && v4(wanIf), ip6: null, gw: null,
					dns: (wanIf && wanIf['dns-server']) || [], uptime: wanIf && wanIf.uptime, more: [] };
			} else if (!def) {
				const wanIf = list.find(i => i.interface == 'wan');
				w = wanIf ? { up: false, mode: 'wan', proto: wanIf.proto, device: dev(wanIf) } : null;
			} else {
				const i = list.filter(i => i.up && dev(i) == def.dev)
					.sort((a, b) => !!(b['ipv4-address'] || []).length - !!(a['ipv4-address'] || []).length)[0] || {};

				/* Any other interface with a default route of its own (IPTV, a backup WAN) is another line.
				 * The IPv6 half of the WAN (wan6) is not: it rides on the WAN's device or port with no IPv4 route.
				 * wwan 是中继兜底线，由 relay 单独展示，不再重复算进 more。 */
				const deflt = (x, re) => (x.route || []).some(r => r.mask == 0 && re.test(r.target));
				const port = n => String(n || '').split('.')[0];
				const seen = new Set([ def.dev, lan && dev(lan) ]);
				const more = list.filter(x => x.up && x.interface != 'loopback' && x.interface != 'wwan' && deflt(x, /^(0\.0\.0\.0|::)$/) && !seen.has(dev(x))
				                         && (deflt(x, /^0\.0\.0\.0$/) || port(x.device) != port(i.device)) && seen.add(dev(x)))
					.map(x => ({ name: x.interface.toUpperCase(), proto: x.proto, device: dev(x), port: x.device, ip: v4(x) || v6(x), uptime: x.uptime }));

				const legacySta = staSec && nets(staSec).indexOf('wan') > -1;
				w = {
					up: true,
					/* side: uplink shares the LAN (bypass router / AP); sta: Wi-Fi uplink (repeater) */
					mode: lan && dev(lan) == def.dev ? 'side' : (legacySta || /-sta\d+$/.test(def.dev)) ? 'sta' : 'wan',
					sta: legacySta ? { ssid: staSec.ssid, ifname: null } : null,
					proto: i.proto,
					device: def.dev,
					port: i.device,
					ip: v4(i),
					ip6: v6(i),
					gw: def.gw != '0.0.0.0' ? def.gw : null,
					dns: i['dns-server'] || [],
					uptime: i.uptime,
					more: more
				};
			}

			/* 主用上行标记：内核默认路由落在 relay.device（如 WISP 的 apcli0）时中继为主用，
			 * 否则维持有线优先（20261211 用户报障：wan 口插线时总览误显有线，实际走 2G 万能中继） */
			return { wan: w, relay: relay, active: (def && relay.up && relay.device && def.dev == relay.device) ? 'relay' : 'wan' };
		};

		/* 信号/连接态：STA 接口的关联列表（iwinfo assoclist）。桥接 lan / 绑 wan 的 STA 没有独立
		 * wwan 接口，关联非空即视为在线（回填 relay.up）；有 quality 值则换算成百分比信号。 */
		const sigP = staIfname
			? L.resolveDefault(callAssoc(staIfname), []).then(l => {
				const a = (l || []).find(x => x.quality_max > 0) || {};
				if ((l || []).length) relay.up = true;
				return a.quality_max > 0 ? Math.round(a.quality / a.quality_max * 100) : null;
			})
			: Promise.resolve(null);

		return sigP.then(build).then(u => {
			/* 有线口物理链路（carrier）：区分「有线口真有链路」与「wan 接口靠 STA 拉起」（WISP/旧绑
			 * wan 形态）。network.device status 的 link.carrier 为准；home 据此做「有线优先」单上行选择。 */
			const wb = String((u.wan && (u.wan.port || u.wan.device)) || '').split('.')[0];
			const cp = wb ? L.resolveDefault(callDevices(), {}).then(devs => {
				const d = Object.values(devs || {}).find(x => x.name == wb);
				/* 无线 STA 设备（phy*-sta*）也有 link.carrier，但不能算「有线口物理链路」，
				 * 否则万能中继活动时总览卡会误显示有线图标与「有线网络」（20261208 用户报障） */
				return !!(d && d.link && d.link.carrier && !d.wireless);
			}) : Promise.resolve(false);
			return cp.then(wired => { if (u.wan) u.wan.wired = wired; return u; });
		});
	});
}

/* 兼容封装：只取有线 wan 部分（旧调用点不变） */
function wan() {
	return uplinks().then(u => u.wan);
}

/* Physical Ethernet ports in use: the uplink ports, named after their line (WAN, IPTV, ...), then
 * whatever sits in a bridge (lan1…lan4, eth1, …). Switch ports are "dsa" devices, a plain NIC is
 * "ethernet". A VLAN on top (eth0.7, wan.10) counts as its port. Empty on swconfig boxes, where
 * the kernel only sees the CPU port. */
function ports(up) {
	const base = n => String(n || '').split('.')[0];
	const line = new Map();
	const tag = (n, name) => (n = base(n)) && !line.has(n) && line.set(n, name);
	/* AP 模式（mode=side）同样标注 WAN 物理口（20261223 用户定案：总览网口卡按 WAN~LAN1~LAN4 物理标识排序） */
	if (up) { tag(up.port, 'WAN'); tag(up.device, 'WAN'); }
	((up && up.more) || []).forEach(u => { tag(u.port, u.name); tag(u.device, u.name); });
	const order = [ ...line.keys() ], rank = n => { const k = order.indexOf(n); return k < 0 ? order.length : k };
	return L.resolveDefault(callDevices(), {}).then(devs => {
		const ds = Object.values(devs || {});
		/* 物理面板序（20261223 用户定案，总览+有线接口统一）：lanN 编号降序在前、wan 殿后（LAN3-LAN2-LAN1-WAN） */
		const po = n => /^wan$/i.test(n) ? 0 : -parseInt(String(n).replace(/^lan/i, ''), 10);
		/* wan 物理口兜底标注（r106）：上行探测没标到、又没入桥（master 空）时固定显示 WAN，
		 * 否则它会掉进 LAN 编号循环显示成 LAN 3（20261209 用户报障：本机 LAN1/LAN2 + WAN） */
		ds.forEach(d => { if (d.name == 'wan' && !line.has('wan') && !d.master) line.set('wan', 'WAN'); });
		/* 面板口白名单（r106，20261209 报障）：getNetworkDevices 是扁平 netdev 汇总，会混入
		 * lo/gre0/gretap0/erspan0 及 DSA CPU 上联口 eth0。BingOS 机型均为 MT7621 DSA，面板口
		 * 就是 lanN（switch port）与 wan（gmac1），只收 devtype=dsa 与 lanN/wan 命名，其余排除。 */
		return ds.filter(d => (d.devtype == 'dsa' || /^(lan\d+|wan)$/.test(d.name)) && !d.wireless && d.name.indexOf('.') < 0)
			.map(d => ({ name: d.name, line: line.get(d.name), up: !!(d.link || {}).carrier, speed: +(d.link || {}).speed || 0 }))
			.sort((a, b) => (po(a.name) - po(b.name)) || a.name.localeCompare(b.name, 'en', { numeric: true }));
	});
}

function connName(c) {
	return c.conn == 'lan' ? T('局域网', 'LAN') : T('有线连接', 'Wired');
}

const DNS_NAMES = {}; /* 已废弃：DNS 行只显示 IP/上级路由名，不再映射厂商别名 */

function dnsName(list, gw, gwName) {
	/* 只显示第一个 DNS（IP 或上级路由名），不再追加厂商别名（如"· 阿里"） */
	const ip = (list || [])[0];
	if (!ip) return '—';
	if (ip == gw) return gwName || T('上级路由', 'Upstream');
	return ip;
}

function netdev(text) {
	const out = {};
	String(text || '').split('\n').slice(2).forEach(line => {
		const m = line.match(/^\s*([^:]+):\s*(.*)$/);
		if (!m) return;
		const f = m[2].trim().split(/\s+/).map(Number);
		out[m[1]] = { rx: f[0], tx: f[8] };
	});
	return out;
}

function cpuStat(text) {
	const f = String(text || '').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
	if (f.length < 4) return null;
	const idle = f[3] + (f[4] || 0);
	return { idle: idle, total: f.reduce((a, b) => a + b, 0) };
}

const uciType = (config, type) => L.resolveDefault(callUciGetType(config, type), {});
const uciSection = (config, section) => L.resolveDefault(callUciGet(config, section), {});


/* 高级组子页统一页面骨架（严格对齐 relay/guest/iot 版式：td-head 大标题+small 说明 →
 * section.td-card.td-sect 单卡 → btn primary large 保存 → 结果框 plain div）。
 * apply: 返回 Promise<string>（成功提示文案），失败 throw 字符串/错误对象。 */
function makePage(view, opts) {
	const result = E('div', { 'class': 'td-hint' });
	const saveBtn = E('button', { 'class': 'btn primary large bingo-global-save', 'style': 'margin-top:14px' }, [T('保存并应用', 'Save and apply')]);
	saveBtn.addEventListener('click', () => {
		if (saveBtn.disabled) return;
		saveBtn.disabled = true;
		result.textContent = T('正在保存…', 'Saving…');
		Promise.resolve().then(() => opts.apply.call(view)).then(msg => {
			result.textContent = msg || T('应用完成。', 'Done.');
			/* 应用成功后刷新顶部「未保存的配置」徽标：以服务端 uci.changes() 为准（用户定案：保存并应用后应自动关闭）。
			 * 注意不能用 L.uci.changes()——那是客户端内存 delta，uci.save() 后不清空，会把徽标钉死在旧数；
			 * apply 提交可能有短暂延迟，刷新两次（立即 + 1.5s 兜底） */
			try { refreshChangesIndicator(); window.setTimeout(refreshChangesIndicator, 1500); } catch (e) {}
			saveBtn.disabled = false;
		}).catch(e => {
			result.textContent = T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e);
			saveBtn.disabled = false;
		});
	});
	return E('div', { 'class': 'td-adv' }, [
		E('div', { 'class': 'td-head' }, [
			E('h1', {}, [opts.title]),
			E('small', {}, [opts.desc || ''])
		]),
		E('section', { 'class': 'td-card td-sect' }, opts.body || []),
		saveBtn,
		result
	]);
}

/* 表格分页公共控件（20261218 用户定案：全站表格统一——每页条数默认 10，可选 10/50/100/全部；
 * 分页条显示区间+上一页/下一页；轮询刷新保持页码，超界自动回落。接入方：
 *  const pager = td.makePager({ onChange: () => repaint() });
 *  pager.perSelect(toolbarEl);          // 表格上方「每页」下拉
 *  pager.bindPager(pagerEl);            // 表格下方分页条容器（render 后绑定一次）
 *  const r = pager.slice(list);         // 切片：r.view 渲染行
 *  pager.render(pagerEl, r);            // 渲染分页条 */
function makePager(opts) {
	opts = opts || {};
	const st = { per: (opts.per !== undefined) ? opts.per : 10, page: 1, onChange: opts.onChange || null };
	return {
		get per() { return st.per; },
		get page() { return st.page; },
		onChange(fn) { st.onChange = fn; },
		/* 切片并归位页码；返回 view/start/end/total/pages 供渲染 */
		slice(arr) {
			const n = (arr || []).length;
			const pages = st.per > 0 ? Math.max(1, Math.ceil(n / st.per)) : 1;
			if (st.page > pages) st.page = pages;
			if (st.page < 1) st.page = 1;
			const start = st.per > 0 ? (st.page - 1) * st.per : 0;
			return {
				view: st.per > 0 ? arr.slice(start, start + st.per) : arr,
				start: start,
				end: Math.min(start + (st.per > 0 ? st.per : n), n),
				total: n, page: st.page, pages: pages
			};
		},
		/* 「每页」下拉（插到 host 末尾；不传 host 由调用方自行挂载） */
		perSelect(host) {
			const sel = document.createElement('select');
			sel.className = 'td-per';
			sel.innerHTML = '<option value="10">10</option><option value="50">50</option><option value="100">100</option>'
				+ '<option value="0">' + esc(T('全部', 'All')) + '</option>';
			sel.value = String(st.per);
			sel.addEventListener('change', () => { st.per = +sel.value; st.page = 1; if (st.onChange) st.onChange(); });
			if (host) host.appendChild(sel);
			return sel;
		},
		/* 分页条（幂等重画；r=slice() 结果）。右下角顺序（20261218 用户定案修正）：
		 * 区间 → 上一页 → 第 [页码可手动输入] / 共 y 页 → 下一页 → 每页 [10▾] */
		render(host, r) {
			if (!host) return;
			let h = '';
			if (r && r.total > 0) {
				/* 页码输入框：手动输入页数直接跳页（Enter 或失焦生效） */
				const pageInp = `<label>${esc(T('第', 'Page'))} `
					+ `<input type="number" class="td-pinp" data-pinp min="1" max="${r.pages}" value="${st.page}">`
					+ `${esc(T(' 页 / 共 ', ''))}${r.pages}${esc(T(' 页', ''))}</label>`;
				/* 尾部内联「每页 [10▾]」：当前每页条数，数值可直接更改 */
				const perPart = `<label>${esc(T('每页', 'Per page'))} `
					+ `<select class="td-per" data-per>`
					+ '<option value="10">10</option><option value="50">50</option><option value="100">100</option>'
					+ `<option value="0">${esc(T('全部', 'All'))}</option></select></label>`;
				h = `<span>${esc(T(`第 ${r.start + 1}–${r.end} 条，共 ${r.total} 条`, `${r.start + 1}–${r.end} of ${r.total}`))}</span>`
					+ `<button type="button" data-p="${st.page - 1}"${st.page <= 1 ? ' disabled' : ''}>${esc(T('上一页', 'Prev'))}</button>`
					+ pageInp
					+ `<button type="button" data-p="${st.page + 1}"${st.page >= r.pages ? ' disabled' : ''}>${esc(T('下一页', 'Next'))}</button>`
					+ perPart;
			}
			if (host._html !== h) host.innerHTML = host._html = h;
			/* 重画后恢复每页下拉选中值（innerHTML 会重置 select） */
			const sel = host.querySelector('select[data-per]');
			if (sel) sel.value = String(st.per);
		},
		/* 分页条事件（委托；容器 render 后绑定一次）：
		 * 翻页按钮 / 每页下拉更改 / 页码输入跳页（Enter 触发 blur→change） */
		bindPager(host) {
			if (!host) return;
			host.addEventListener('click', e => {
				const b = e.target.closest('button[data-p]');
				if (b && !b.disabled) { st.page = +b.dataset.p; if (st.onChange) st.onChange(); }
			});
			host.addEventListener('change', e => {
				const s = e.target.closest('select[data-per]');
				if (s) { st.per = +s.value; st.page = 1; if (st.onChange) st.onChange(); return; }
				const p = e.target.closest('input[data-pinp]');
				if (p) {
					const v = parseInt(p.value, 10);
					if (v >= 1 && v != st.page) { st.page = v; if (st.onChange) st.onChange(); }
					else p.value = st.page;   /* 无效输入回显当前页 */
				}
			});
			host.addEventListener('keydown', e => {
				const p = e.target.closest && e.target.closest('input[data-pinp]');
				if (p && e.key == 'Enter') p.blur();   /* Enter → blur 触发 change 跳页 */
			});
		}
	};
}

return baseclass.extend({
	ZH: ZH, T: T,
	active: ACTIVE,
	PALETTES: PALETTES, OPT_IN: OPT_IN, words: words, cardOn: cardOn,
	esc: esc, icon: icon, html: html, pwdEye: pwdEye, makePage: makePage,
	makePager: makePager,
	loadMenu: loadMenu, flatten: flatten, realNode: realNode, menuHas: menuHas, software: software, grouped: grouped, appIcon: appIcon, service: service,
	loadSettings: loadSettings, saveSettings: saveSettings, applyLook: applyLook, toast: toast, motion: motion, leave: leave, press: press,
	mt: mt,
	rate: rate, bytes: bytes, duration: duration, signal: signal, quality: quality, bandName: bandName, bandFull: bandFull, connName: connName,
	readFile: readFile, temperature: temperature, wifiTemp: wifiTemp, boardSpec: boardSpec, wifiInfo: wifiInfo, clients: clients, uplinks: uplinks, wan: wan, ports: ports, dnsName: dnsName, netdev: netdev, cpuStat: cpuStat, bandRadios: bandRadios,
	board: () => L.resolveDefault(callBoard(), {}),
	sysinfo: () => L.resolveDefault(callInfo(), {}),
	services: () => L.resolveDefault(callServices(), {}), mounts: () => L.resolveDefault(callMounts(), []),
	uciType: uciType, uciSection: uciSection,
	uciSet: (config, section, values) =>
		callUciSet(config, section, values)
			.then(() => callUciCommit(config))
			.then(() => refreshChangesIndicator()),
	/* 未保存指示器自动刷新（用户定案：保存并应用后暂存清零，右上角「未保存的配置」应随之关闭；
	 * ui.js 的指示器只在页面加载时渲染一次，保存后须重算 uci.changes() 并 setIndicator） */
	refreshChangesIndicator: refreshChangesIndicator,
	note: noteLines,
	/* 主题资源版本（icons.svg?v=xxx 三处同步的 ver），供 home 主题版本行展示 */
	SPRITE: SPRITE,
	THEME_VER: THEME_VER,
	/* 58r：被 AC 托管时全站配置锁——ubus wac-agent status.managed=true 时禁用页面全部保存/应用按钮
	 * 并显示托管横幅；配置唯一来源=WAC 下发，本地修改会在同步时被覆盖。配置页 render 里调 td.managedLock() */
	managedLock: function() {
		L.resolveDefault(callWacStatus(), null).then(function(s) {
			if (!s || !s.managed) return;
			var tries = 0;
			var t = setInterval(function() {
				var page = document.querySelector('.bingo-page') || document.querySelector('#maincontent .container');
				if (!page && ++tries < 20) return;  /* 等 render 落 DOM（200ms×20=4s 上限） */
				clearInterval(t);
				if (!page) page = document.body;
				if (page.querySelector('.managed-lock-banner')) return;  /* 幂等 */
				var lock = document.createElement('div');
				lock.className = 'alert-message warning managed-lock-banner';
				lock.style.margin = '10px 0';
				lock.innerHTML = '<h4>' + T('本设备已由 AC 统一管理', 'Managed by AC') + '</h4>' +
					T('所有配置由 AC 下发，本地修改已锁定；请到 AC 的「AP 管理」页修改。', 'All settings are pushed from the AC. Local editing is locked — use the AC AP management page.');
				page.insertBefore(lock, page.firstChild);
				document.querySelectorAll('button, input[type=button], input[type=submit], select, input[type=text], input[type=password]').forEach(function(el) {
					if (el.closest('nav') || el.closest('.alert-message')) return;
					if (el.tagName === 'BUTTON' || el.type === 'button' || el.type === 'submit') el.disabled = true;
				});
			}, 200);
		});
	},
	BUILD: BUILD
});