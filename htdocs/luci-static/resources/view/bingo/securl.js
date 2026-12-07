'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 安全 → 网址过滤（DNS 域名黑名单，dnsmasq address=/域名/ 实现）：
 * 条目支持通配符「*」开头：*.example.com → address=/example.com/（dnsmasq
 * 本身即后缀匹配，等效于拦截该域名及其全部子域名）。条目中间的 * 不支持。
 * 落盘：uci bingo.urlfilter.list domain（持久化）+ dhcp.@dnsmasq[0].address（生效）。
 * 提示：客户端自定义 DNS / DoH 可绕过，需配合 DNS 安全页的防劫持开关。 */

const T = td.T;
const callExec = rpc.declare({
	object: 'file', method: 'exec',
	params: [ 'command', 'params' ],
	expect: { code: 0 }
});

/* 归一化一行输入：去空白/首尾点、剥掉开头的 *.；返回 null=非法 */
function normalizeEntry(line) {
	let s = String(line || '').trim().toLowerCase().replace(/\.$/, '');
	if (!s) return null;
	const wild = s.indexOf('*.') === 0;
	s = s.replace(/^\*\./, '');
	/* 通配符只允许出现在开头（*. 前缀语义），中间的 * 拒绝并明确提示 */
	if (s.indexOf('*') !== -1)
		return { error: s };
	if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(s))
		return { error: s };
	return { value: s, wild: wild };
}

return view.extend({
	load() {
		return L.resolveDefault(uci.load([ 'bingo', 'dhcp' ]), null);
	},

	render() {
		/* ---- 卡片：网址过滤 ---- */
		const sec = uci.get('bingo', 'urlfilter');
		const enabled = sec && (uci.get('bingo', 'urlfilter', 'enabled') || '0') == '1';
		const sw = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch' });
		const paint = () => sw.setAttribute('aria-checked', sw.classList.contains('on') ? 'true' : 'false');
		sw.addEventListener('click', () => { sw.classList.toggle('on'); paint(); });
		if (enabled) sw.classList.add('on');
		paint();

		const curDomains = (sec && uci.get('bingo', 'urlfilter', 'domain')) || [];
		const ta = E('textarea', {
			id: 'sec-url-list', 'class': 'net-i',
			rows: Math.max(6, curDomains.length + 2),
			placeholder: T('每行一条，例如：\nads.example.com\n*.tracking.net', 'One per line, e.g.: ads.example.com'),
			spellcheck: 'false'
		});
		ta.value = curDomains.join('\n');

		const card = E('section', { 'class': 'td-card td-sect' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [T('网址过滤', 'URL filter')])]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('启用网址过滤', 'Enable')]), sw]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('过滤列表', 'Blocked sites')]), ta]),
			(() => {
				const np = E('div', { 'class': 'md-note' });
				/* 页面唯一注：过滤列表通配符 + DNS 拦截说明合并（一页一注） */
				td.note(np, [
					T('过滤列表-每行一条域名：支持通配符 *.example.com（拦截该域名及其全部子域名）；直接写 example.com 同样拦截主域与子域。', 'Filter list - one domain per line: wildcard *.example.com blocks the domain and all sub-domains (writing example.com alone has the same effect).'),
					T('拦截原理-经 DNS 解析：设备若手动指定外部 DNS 或使用加密 DNS 可绕过，请开启「DNS 安全」页的防劫持开关。', 'Blocking via DNS: devices with custom or encrypted DNS can bypass it — enable DNS hijack protection on the DNS Security page.')
				]);
				return np;
			})()
		]);

		this.apply = function() {
			const on = sw.classList.contains('on');
			/* 解析与校验（禁用态也校验，避免写进坏条目） */
			const lines = ta.value.split('\n').map(x => x.trim()).filter(Boolean);
			const out = [];
			let err = null;
			for (const l of lines) {
				const n = normalizeEntry(l);
				if (n && n.error) { err = T('「', '"') + n.error + T('」不合法：通配符只能写在开头（*.域名）', '" is invalid: wildcard only allowed as a leading "*."'); break; }
				if (n && n.value) {
					if (out.indexOf(n.value) === -1) out.push(n.value);
				}
			}
			if (err) throw err;

			/* uci 持久化（bingo.urlfilter：开段落必须先 add）。
			 * 空 list 不能 set（rpcd 对 values:{x:[]} 报「无效参数」），须改走 delete */
			if (!uci.get('bingo', 'urlfilter'))
				uci.add('bingo', 'urlfilter', 'urlfilter');
			uci.set('bingo', 'urlfilter', 'enabled', on ? '1' : '0');
			if (out.length)
				uci.set('bingo', 'urlfilter', 'domain', out);
			else
				uci.unset('bingo', 'urlfilter', 'domain');

			/* dnsmasq 生效：address 列表整体归我们管理（覆盖写） */
			if (on && out.length) {
				uci.set('dhcp', '@dnsmasq[0]', 'address', out.map(d => '/' + d + '/'));
			} else {
				uci.unset('dhcp', '@dnsmasq[0]', 'address');
			}

			const st = uci.state || {};
			const cnt = k => (st[k] ? Object.keys(st[k].bingo || {}).length + Object.keys(st[k].dhcp || {}).length : 0);
			const changed = (cnt('creates') + cnt('changes') + cnt('deletes')) > 0;

			return uci.save()
				.then(() => uci.apply(120, false))
				.then(() => (changed
					? L.resolveDefault(callExec('/bin/sh', [ '-c', 'sleep 1; /etc/init.d/dnsmasq restart' ]), null)
					: Promise.resolve(null)))
				.then(() => {
					let msg = T('设置已应用', 'Settings applied');
					if (on) msg += T('；已拦截 ', '; blocking ') + out.length + T(' 个域名（含子域名）', ' domain(s) incl. sub-domains');
					else msg += T('；网址过滤已关闭', '; URL filter disabled');
					if (changed) msg += T('；DNS 服务已重启生效', '; DNS restarted');
					return msg;
				});
		};

		const result = E('div', { 'class': 'td-hint' });
		const saveBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' }, [T('保存并应用', 'Save and apply')]);
		saveBtn.addEventListener('click', () => {
			if (saveBtn.disabled) return;
			saveBtn.disabled = true;
			result.textContent = T('正在保存…', 'Saving…');
			Promise.resolve().then(() => this.apply()).then(msg => {
				result.textContent = msg;
				/* 应用成功后刷新「未保存的配置」徽标：以服务端 uci.changes() 为准（用户定案） */
				try { td.refreshChangesIndicator(); window.setTimeout(() => td.refreshChangesIndicator(), 1500); } catch (e) {}
				saveBtn.disabled = false;
			}).catch(e => {
				result.textContent = T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e);
				saveBtn.disabled = false;
			});
		});

		return E('div', { 'class': 'td-adv' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('网址过滤', 'URL filter')]),
				E('small', {}, [T('按域名拦截访问请求，支持通配符匹配子域名。', 'Block sites by domain, with wildcard sub-domain matching.')])
			]),
			card,
			saveBtn,
			result
		]);
	}
});
