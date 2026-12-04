'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 访客网络页 —— Wi-Fi 组第三个子页。
 * 开启时创建：双频访客 AP（wifi_guest2g/wifi_guest5g，默认 Openwrt-Guest）+ 独立网段
 * network.guest 192.168.9.1/24 + DHCP(guest) + firewall zone guest
 * （input=reject, forward=reject → 仅可上外网，禁访内网）。关闭整段还原。
 * 与 Wi-Fi 页 default_* 段、物联网页 wifi_iot 段互不影响。 */

const T = td.T, esc = td.esc;
const SEC2 = 'wifi_guest2g', SEC5 = 'wifi_guest5g';
const callWlStatus = rpc.declare({ object: 'network.wireless', method: 'status', expect: { '': {} } });
const callExec = rpc.declare({ object: 'file', method: 'exec', params: ['command', 'params'], expect: {} });

function guest_on() { return !!(uci.get('wireless', SEC2) || uci.get('wireless', SEC5)); }

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load('wireless'), null),
			L.resolveDefault(uci.load('network'), null),
			L.resolveDefault(uci.load('dhcp'), null),
			L.resolveDefault(uci.load('firewall'), null)
		]).then(() => {
			const s = uci.get('wireless', SEC2) || uci.get('wireless', SEC5) || {};
			return { on: guest_on(), ssid: s.ssid || 'Openwrt-Guest', key: s.key || '9876543210', hidden: s.hidden == '1' };
		});
	},

	render(data) {
		/* 开关：td-switch 点一下开/关（与中继/物联网页一致） */
		const en = (() => {
			const btn = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'aria-checked': data.on ? 'true' : 'false' });
			const paint = () => btn.setAttribute('aria-checked', btn.classList.contains('on') ? 'true' : 'false');
			btn.addEventListener('click', () => { btn.classList.toggle('on'); paint(); sync(); });
			if (data.on) btn.classList.add('on');
			paint();
			return { btn: btn, get: () => btn.classList.contains('on') };
		})();
		const fld = (id, label, value) =>
			E('div', { 'class': 'net-f' }, [
				E('label', { 'for': id }, [label]),
				E('input', { id: id, 'class': 'net-i', value: value || '' })
			]);
		/* SSID 广播：td-switch 点一下开/关（广播=开） */
		const hid = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'id': 'guest-hidden', 'aria-checked': data.hidden ? 'false' : 'true' });
		if (!data.hidden) hid.classList.add('on');

		const gkey = E('input', { id: 'guest-key', 'class': 'net-i', type: 'password', value: data.key });
		td.pwdEye(gkey);
		/* 合并为单卡：开关一行 + 参数（开启时显示） */
		const paramBox = E('div', {}, [
			fld('guest-ssid', T('访客 Wi-Fi 名称', 'Guest SSID'), data.ssid),
			E('div', { 'class': 'net-f' }, [
				E('label', { 'for': 'guest-key' }, [T('访客 Wi-Fi 密码（8–63 位）', 'Guest key')]),
				gkey
			]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'guest-hidden' }, [T('SSID 广播', 'Broadcast')]), hid])
		]);
		const sync = () => { paramBox.style.display = en.get() ? '' : 'none'; };
		this._ctx = { en: en };
		sync();

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' }, [T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));

		return E('div', { 'class': 'td-guest' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('访客网络', 'Guest Network')]),
				E('small', {}, [T('为访客提供独立 Wi-Fi：可上外网，与您的内网（含共享文件/摄像头）完全隔离。', 'Guests can access the Internet only; your LAN is isolated.')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('访客网络开关', 'Guest switch')]), en.btn]),
				paramBox
				]),
				applyBtn,
				E('div', { id: 'guest-result' })
		]);
	},

	apply() {
		const on = this._ctx.en.get();
		const ssid = document.getElementById('guest-ssid').value.trim();
		const key = document.getElementById('guest-key').value;
		const hidden = document.getElementById('guest-hidden').classList.contains('on') ? '0' : '1';
		if (on) {
			if (!ssid) { td.toast(T('请填写访客 Wi-Fi 名称')); return; }
			if (key.length < 8 || key.length > 63) { td.toast(T('密码须为 8–63 位')); return; }
		}
		return uci.load(['wireless','network','dhcp','firewall']).then(() => {
			const mk = (sec, radio, band) => {
				if (!on) { uci.remove('wireless', sec); return; }
				if (!uci.get('wireless', sec)) uci.add('wireless', 'wifi-iface', sec);
				uci.set('wireless', sec, 'device', radio);
				uci.set('wireless', sec, 'network', 'guest');
				uci.set('wireless', sec, 'mode', 'ap');
				uci.set('wireless', sec, 'ssid', ssid);
				uci.set('wireless', sec, 'encryption', 'psk2');
				uci.set('wireless', sec, 'key', key);
				uci.set('wireless', sec, 'hidden', hidden);
				uci.set('wireless', sec, 'disabled', '0');
				uci.set('wireless', sec, 'isolate', '1');
			};
			let r24 = null, r5 = null;
			for (const r of uci.sections('wireless', 'wifi-device')) {
				if (r.band == '2g') r24 = r['.name'];
				if (r.band == '5g') r5 = r['.name'];
			}
			if (r24) mk(SEC2, r24, '2g');
			if (r5) mk(SEC5, r5, '5g');

			const net = uci.get('network', 'guest');
			if (on) {
				if (!net) uci.add('network', 'interface', 'guest');
				/* 独立 bridge 设备：无线重启/teardown 不影响 L3 接口（解决 guest up→down 循环） */
				if (!uci.get('network', 'brguest')) uci.add('network', 'device', 'brguest');
				uci.set('network', 'brguest', 'name', 'br-guest');
				uci.set('network', 'brguest', 'type', 'bridge');
				uci.set('network', 'guest', 'device', 'br-guest');
				uci.set('network', 'guest', 'proto', 'static');
				uci.set('network', 'guest', 'ipaddr', '192.168.9.1');
				uci.set('network', 'guest', 'netmask', '255.255.255.0');
				if (!uci.get('dhcp', 'guest')) uci.add('dhcp', 'dhcp', 'guest');
				uci.set('dhcp', 'guest', 'interface', 'guest');
				uci.set('dhcp', 'guest', 'start', '100');
				uci.set('dhcp', 'guest', 'limit', '100');
				uci.set('dhcp', 'guest', 'leasetime', '2h');
				if (!uci.get('firewall', 'guest')) uci.add('firewall', 'zone', 'guest');
				uci.set('firewall', 'guest', 'name', 'guest');
				uci.set('firewall', 'guest', 'input', 'reject');
				uci.set('firewall', 'guest', 'forward', 'reject');
				uci.set('firewall', 'guest', 'output', 'accept');
				uci.set('firewall', 'guest', 'network', 'guest');
				if (!uci.get('firewall', 'fwd_guest')) uci.add('firewall', 'forwarding', 'fwd_guest');
				uci.set('firewall', 'fwd_guest', 'src', 'guest');
				uci.set('firewall', 'fwd_guest', 'dest', 'wan');
			} else {
				if (net) uci.remove('network', 'guest');
				uci.remove('network', 'brguest');
				uci.remove('dhcp', 'guest');
				uci.remove('firewall', 'guest');
				uci.remove('firewall', 'fwd_guest');
			}
			return uci.save().then(() => uci.apply(120, false)).then(() => {
				/* fw4 reload 不回收已删 zone 的 nft 链：15s 后 restart 清理运行态 */
				window.setTimeout(() => { L.resolveDefault(callExec('/etc/init.d/firewall', ['restart']), null); }, 15000);
				/* netifd 同批 apply 时 guest 接口可能被无线重启禁掉：15s/40s 两次 ifup 兜底 */
				window.setTimeout(() => { L.resolveDefault(callExec('/sbin/ifup', ['guest']), null); }, 15000);
				window.setTimeout(() => { L.resolveDefault(callExec('/sbin/ifup', ['guest']), null); }, 40000);
				document.getElementById('guest-result').innerHTML =
					'<div class="alert-message info"><h4>' + esc(T('已保存，正在应用…', 'Saved, applying…')) + '</h4></div>';
				return this._report(on);
			}).catch(e => td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e)));
		});
	}
});
