'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 安全 → DNS 安全：
 * 1) 加密 DNS（DoH）：https-dns-proxy 具名段 bingo_doh（5053），开启=启用所选服务商实例、
 *    其余实例（含包默认）disabled、dhcp.lan server 指向 127.0.0.1#5053；关闭=全实例停用并还原 server 列表。
 * 2) DNS 防劫持：firewall 具名段 bingo_dnshijack（wan 出方向 53/853 REJECT），防内网设备绕过本机直连外部 DNS。 */

const T = td.T;
const callExec = rpc.declare({
	object: 'file', method: 'exec',
	params: [ 'command', 'params' ],
	expect: { code: 0 }
});

const PROVIDERS = [
	[ 'aliyun',    T('阿里 DNS（推荐）', 'Aliyun DNS (recommended)'),  'https://dns.alidns.com/dns-query',   '223.5.5.5,223.6.6.6' ],
	[ 'tencent',   T('腾讯 DNSPod', 'Tencent DNSPod'),       'https://doh.pub/dns-query',          '1.12.12.12,120.53.53.53' ],
	[ 'cloudflare','Cloudflare',        'https://cloudflare-dns.com/dns-query','1.1.1.1,1.0.0.1' ],
	[ 'google',    'Google',            'https://dns.google/dns-query',       '8.8.8.8,8.8.4.4' ]
];
const DOH_PORT = '5053';

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load([ 'https-dns-proxy', 'dhcp', 'firewall' ]), null)
		]);
	},

	render() {
		const self = this;
		const instances = () => uci.sections('https-dns-proxy', 'https-dns-proxy');

		/* 当前状态：本页管理的 bingo_doh 段是否启用 */
		const doh = instances().find(s => (s['.name'] || '') == 'bingo_doh');
		const dohOn = !!doh && doh.enabled != '0' && !doh.disabled;
		let curProv = 'aliyun';
		if (doh && doh.resolver_url) {
			const p = PROVIDERS.find(x => x[2] == doh.resolver_url);
			if (p) curProv = p[0];
		}

		const provSel = E('select', { id: 'sec-doh-prov', 'class': 'net-i' },
			PROVIDERS.map(p => E('option', { value: p[0] }, [p[1]])));
		provSel.value = curProv;

		const dohSw = (() => {
			const btn = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch' });
			btn.addEventListener('click', () => { btn.classList.toggle('on'); paint(); });
			const paint = () => btn.setAttribute('aria-checked', btn.classList.contains('on') ? 'true' : 'false');
			if (dohOn) btn.classList.add('on');
			paint();
			return { btn: btn, get: () => btn.classList.contains('on') };
		})();

		/* 防劫持开关 */
		const hij = uci.sections('firewall', 'rule')
			.find(s => (s['.name'] || '') == 'bingo_dnshijack');
		const hijSw = (() => {
			const btn = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch' });
			btn.addEventListener('click', () => { btn.classList.toggle('on'); paint(); });
			const paint = () => btn.setAttribute('aria-checked', btn.classList.contains('on') ? 'true' : 'false');
			if (hij && hij.enabled != '0') btn.classList.add('on');
			paint();
			return { btn: btn, get: () => btn.classList.contains('on') };
		})();

		const mkRow = (label, ctrl, hint) => {
			const r = E('div', { 'class': 'net-f' }, [ E('label', {}, [label]), ctrl ]);
			if (hint) r.appendChild(E('div', { 'class': 'md-hint' }, [hint]));
			return r;
		};

		this.apply = function() {
			/* ---- 加密 DNS ---- */
			if (!dohSw.get()) {
				/* 关闭：bingo_doh 删除，全部实例停用，还原 dnsmasq 上游 */
				if (doh) uci.remove('https-dns-proxy', 'bingo_doh');
				for (const s of instances())
					uci.set('https-dns-proxy', s['.name'], 'disabled', '1');
				/* 还原 dhcp.lan server 列表：剔除指向本机代理的项，保留其它自定义项 */
				const cur = uci.get('dhcp', 'lan', 'server') || [];
				const list = (Array.isArray(cur) ? cur : String(cur).split(/\s+/))
					.filter(x => String(x).indexOf('#' + DOH_PORT) < 0);
				if (list.length) uci.set('dhcp', 'lan', 'server', list);
				else uci.unset('dhcp', 'lan', 'server');
			} else {
				const p = PROVIDERS.find(x => x[0] == provSel.value) || PROVIDERS[0];
				if (!uci.get('https-dns-proxy', 'bingo_doh'))
					uci.add('https-dns-proxy', 'https-dns-proxy', 'bingo_doh');
				uci.set('https-dns-proxy', 'bingo_doh', 'resolver_url', p[2]);
				uci.set('https-dns-proxy', 'bingo_doh', 'bootstrap_dns', p[3]);
				uci.set('https-dns-proxy', 'bingo_doh', 'listen_port', DOH_PORT);
				uci.set('https-dns-proxy', 'bingo_doh', 'listen_addr', '127.0.0.1');
				uci.unset('https-dns-proxy', 'bingo_doh', 'disabled');
				/* 其余实例（含包自带默认）停用，避免多上游并存 */
				for (const s of instances())
					if (s['.name'] != 'bingo_doh')
						uci.set('https-dns-proxy', s['.name'], 'disabled', '1');
				/* dnsmasq 上游指向加密代理 */
				const cur = uci.get('dhcp', 'lan', 'server') || [];
				let list = (Array.isArray(cur) ? cur : String(cur).split(/\s+/))
					.filter(x => String(x).indexOf('#' + DOH_PORT) < 0);
				list.push('127.0.0.1#' + DOH_PORT);
				uci.set('dhcp', 'lan', 'server', list);
			}

			/* ---- 防劫持 ---- */
			if (hijSw.get()) {
				if (!uci.get('firewall', 'bingo_dnshijack')) {
					uci.add('firewall', 'rule', 'bingo_dnshijack');
					uci.set('firewall', 'bingo_dnshijack', 'name', 'Block-WAN-DNS');
					uci.set('firewall', 'bingo_dnshijack', 'src', 'wan');
					uci.set('firewall', 'bingo_dnshijack', 'proto', 'tcp udp');
					uci.set('firewall', 'bingo_dnshijack', 'dest_port', '53 853');
					uci.set('firewall', 'bingo_dnshijack', 'target', 'REJECT');
				}
				uci.set('firewall', 'bingo_dnshijack', 'enabled', '1');
			} else if (hij) {
				uci.remove('firewall', 'bingo_dnshijack');
			}

			return uci.save()
				.then(() => uci.apply(120, false))
				.then(() => L.resolveDefault(callExec('/etc/init.d/https-dns-proxy', [ 'restart' ]), null))
				.then(() => {
					let msg = T('设置已应用', 'Settings applied');
					if (dohSw.get()) {
						const p = PROVIDERS.find(x => x[0] == provSel.value) || PROVIDERS[0];
						msg += T('；加密 DNS 已启用（', '; DoH enabled (') + p[1] + ')';
					} else
						msg += T('；加密 DNS 已关闭，解析恢复运营商默认', '; DoH disabled, default resolver restored');
					msg += hijSw.get()
						? T('；防劫持已开启', '; DNS hijack protection on')
						: T('；防劫持已关闭', '; DNS hijack protection off');
					return msg;
				});
		};

		return td.makePage(this, {
			title: T('DNS 安全', 'DNS security'),
			desc: T('加密 DNS 与防劫持设置，防止 DNS 查询被窃听或被运营商改包。', 'Encrypted DNS (DoH) and hijack protection.'),
			body: [
				E('h2', {}, [T('加密 DNS（DoH）', 'Encrypted DNS (DoH)')]),
				mkRow(T('加密 DNS 服务', 'Encrypted DNS'), dohSw.btn,
					T('开启后所有 DNS 查询经 HTTPS 加密转发到所选服务商，运营商无法查看或篡改解析结果。', 'All DNS queries are forwarded over HTTPS to the selected provider.')),
				mkRow(T('服务商', 'Provider'), provSel),

				E('h2', {}, [T('DNS 防劫持', 'DNS hijack protection')]),
				mkRow(T('阻止内网设备直连外部 DNS', 'Block direct external DNS'), hijSw.btn,
					T('拦截内网设备绕过路由器直发的 53/853 端口 DNS 请求，防止个别应用私设 DNS 规避管控。默认开启。', 'Blocks direct DNS (53/853) from LAN to the internet so devices cannot bypass the router\'s DNS.'))
			],
			apply: this.apply
		});
	}
});
