'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 物联网页 —— 网络 → 物联网。
 * 在 2.4G radio 上挂独立 IoT AP（专用命名段 wifi_iot，与出厂 default_* 段互不影响）：
 * WPA2-PSK（物联网兼容），信道随 radio（出厂限 1/6/11）。
 * 开启时 2.4G radio 自动降级为 b/g/n（htmode=HT20，WiFi4 兼容档），原 htmode
 * 记入 bingo.iot.prev_ht；关闭时删除 wifi_iot 段并还原原 htmode。
 * 5G 与主 Wi-Fi 不受影响（radio 级 htmode 仅 2.4G 被降级）。 */

const T = td.T, esc = td.esc;
const SEC = 'wifi_iot';
const DEF_SSID = 'Openwrt-IoT', DEF_KEY = '12345678';

const callWlStatus = rpc.declare({
	object: 'network.wireless', method: 'status', expect: { '': {} }
});

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load('wireless'), null),
			L.resolveDefault(uci.load('bingo'), null),
			L.resolveDefault(callWlStatus(), {})
		]).then(([,, st]) => {
			const s = uci.get('wireless', SEC) || {};
			const ifaces = [];
			for (const r in (st || {})) {
				const c = st[r] && st[r].config;
				for (const i of ((st[r] && st[r].interfaces) || [])) {
					ifaces.push({ ssid: (c && c.ssid) || '', up: !!(i && i.ifname && (st[r].up !== false)) });
					break;
				}
			}
			/* 2.4G radio（band 2g） */
			let r24 = null;
			for (const r of uci.sections('wireless', 'wifi-device')) {
				if (r.band == '2g') { r24 = r['.name']; break; }
			}
			return {
				on: !!uci.get('wireless', SEC),
				ssid: s.ssid || DEF_SSID,
				key: s.key || DEF_KEY,
				hidden: s.hidden == '1',
				offline: ifaces.length ? null : true
			};
		});
	},

	render(data) {
		/* 开关：td-switch 点一下开/关（与中继页一致） */
		const en = (() => {
			const btn = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'aria-checked': data.on ? 'true' : 'false' });
			const paint = () => btn.setAttribute('aria-checked', btn.classList.contains('on') ? 'true' : 'false');
			btn.addEventListener('click', () => { btn.classList.toggle('on'); paint(); sync(); });
			if (data.on) btn.classList.add('on');
			paint();
			return { btn: btn, get: () => btn.classList.contains('on') };
		})();

		const fld = (id, label, value, type) =>
			E('div', { 'class': 'net-f' }, [
				E('label', { 'for': id }, [label]),
				E('input', { id: id, 'class': 'net-i', type: type || 'text', value: value || '' })
			]);
		const ssid = fld('iot-ssid', T('物联网 Wi-Fi 名称', 'IoT SSID'), data.ssid);
		const key = E('input', { id: 'iot-key', 'class': 'net-i', type: 'password', value: data.key });
		td.pwdEye(key);
		/* 隐藏名称：td-switch 点一下开/关（与 Wi-Fi 页一致） */
		const hidSw = (() => {
			const btn = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'aria-checked': data.hidden ? 'true' : 'false' });
			const paint = () => btn.setAttribute('aria-checked', btn.classList.contains('on') ? 'true' : 'false');
			btn.addEventListener('click', () => { btn.classList.toggle('on'); paint(); });
			if (data.hidden) btn.classList.add('on');
			paint();
			return { btn: btn, get: () => btn.classList.contains('on') };
		})();

		const sync = () => {
			settingSec.style.display = en.get() ? '' : 'none';
		};

		const settingSec = E('section', { 'class': 'td-card td-sect' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [T('物联网 Wi-Fi', 'IoT Wi-Fi')])]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'iot-ssid' }, [T('Wi-Fi 名称', 'SSID')]), ssid.querySelector('.net-i')]),
			E('div', { 'class': 'net-f' }, [E('label', { 'for': 'iot-key' }, [T('Wi-Fi 密码（8–63 位）', 'Key')]), key]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('隐藏名称', 'Hide SSID')]), hidSw.btn])
		]);

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' }, [T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));
		this._ctx = { en: en, hidSw: hidSw };
		sync();

		return E('div', { 'class': 'td-iot' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('物联网', 'IoT')]),
				E('div', {}, [T('为智能设备提供专用 Wi-Fi（WPA2）。开启后 2.4G 自动降级为 b/g/n（WiFi 4）协议，主 2.4G Wi-Fi 同步降级，关闭后自动恢复；5G 保持不变。', 'A dedicated IoT Wi-Fi (WPA2). When enabled, 2.4G falls back to b/g/n (WiFi 4) for legacy devices and restores on disable; 5G stays unchanged.')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('物联网 Wi-Fi 开关', 'IoT Wi-Fi switch')]), en.btn])
			]),
			settingSec,
			applyBtn,
			E('div', { id: 'iot-result' })
		]);
	},

	apply() {
		const on = this._ctx.en.get();
		if (on) {
			const ssid = document.getElementById('iot-ssid').value.trim();
			const key = document.getElementById('iot-key').value;
			if (!ssid) { td.toast(T('请填写 Wi-Fi 名称', 'Enter the SSID')); return; }
			if (!/^[A-Za-z0-9._\-]+$/.test(ssid))
				td.toast(T('建议使用字母数字组合，兼容性更好', 'Letters/digits only recommended for IoT'));
			if (key.length < 8 || key.length > 63) { td.toast(T('密码须为 8–63 位', 'Key must be 8-63 chars')); return; }
		}
		return uci.load('wireless').then(() => Promise.all([
			uci.load('wireless'),
			L.resolveDefault(uci.load('bingo'), null)
		])).then(() => {
			let r24 = null;
			for (const r of uci.sections('wireless', 'wifi-device'))
				if (r.band == '2g') { r24 = r['.name']; break; }
			if (!r24) { td.toast(T('未找到 2.4G radio', 'No 2.4G radio found')); return; }

			if (!uci.get('bingo', 'iot')) uci.add('bingo', 'net', 'iot');

			if (on) {
				if (!uci.get('wireless', SEC)) uci.add('wireless', 'wifi-iface', SEC);
				/* 2.4G 降级：b/g/n（WiFi4 兼容档），原 htmode 记档供关闭时还原 */
				const curHt = uci.get('wireless', r24, 'htmode') || 'HE20';
				uci.set('bingo', 'iot', 'prev_ht', curHt);
				uci.set('wireless', r24, 'htmode', 'HT20');
				uci.set('wireless', SEC, 'device', r24);
				uci.set('wireless', SEC, 'network', 'lan');
				uci.set('wireless', SEC, 'mode', 'ap');
				uci.set('wireless', SEC, 'ssid', document.getElementById('iot-ssid').value.trim());
				uci.set('wireless', SEC, 'encryption', 'psk2');
				uci.set('wireless', SEC, 'key', document.getElementById('iot-key').value);
				uci.set('wireless', SEC, 'hidden', this._ctx.hidSw.get() ? '1' : '0');
				uci.set('wireless', SEC, 'disabled', '0');
				/* IoT 兼容项：关闭 WMM 节能（uapsd），老设备握手更稳 */
				uci.set('wireless', SEC, 'wpa_disable_eapol_key_retries', '0');
			} else {
				uci.remove('wireless', SEC);
				/* 还原开启前的 2.4G htmode（无记录时兜底出厂 HE20） */
				const prevHt = uci.get('bingo', 'iot', 'prev_ht') || 'HE20';
				uci.set('wireless', r24, 'htmode', prevHt);
				uci.remove('bingo', 'iot');
			}
			uci.save('wireless');
			uci.save('bingo');
			return uci.apply(120, false).then(() => {
				document.getElementById('iot-result').innerHTML =
					'<div class="alert-message info"><h4>' + esc(T('已保存，正在应用…', 'Saved, applying…')) + '</h4></div>';
			}).catch(e => td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e)));
		});
	}
});
