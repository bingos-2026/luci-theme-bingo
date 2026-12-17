/* BingoOS WPS 页 —— Wi-Fi 组子页（访客网络之后，家长控制之前）。
 *
 * mtwifi 栈（WR3000K_V2 等）：helper /usr/libexec/bingo-wps.sh 双写
 *   dat（持久，开机生效）+ iwpriv set WscConfMode（运行时立即生效），PBC 触发。
 *   侦察定案（20261217）：uci wireless 无 WSC 通路；dat 为静态文件驱动开机加载；
 *   get_wsc_status 未编入 priv 表 → 无运行态查询，页面读 dat 即权威态（页面是唯一写入口）。
 * mac80211 栈（WR1811KJ 等）：即点即用，ubus hostapd.<phy>-ap0 wps_start，无持久开关。
 *   待 WR1811KJ 树实机验证。
 */

'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

const T = td.T, esc = td.esc;
const callExec = rpc.declare({ object: 'file', method: 'exec', params: ['command', 'params'], expect: {} });

/* 开关控件（与 Wi-Fi 页同款） */
function mkSwitch(initial) {
	const btn = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'aria-checked': initial ? 'true' : 'false' });
	const paint = () => btn.setAttribute('aria-checked', btn.classList.contains('on') ? 'true' : 'false');
	btn.addEventListener('click', () => { btn.classList.toggle('on'); paint(); });
	if (initial) btn.classList.add('on');
	paint();
	return {
		btn: btn,
		get: () => btn.classList.contains('on'),
		set: v => { btn.classList.toggle('on', !!v); paint(); }
	};
}

/* 栈判据：任一 wifi-device.type == 'mtwifi' → mtwifi 分支 */
function mtwifiStack() {
	return uci.sections('wireless', 'wifi-device').some(d => d.type == 'mtwifi');
}

/* mtwifi 频段 → helper band 参数（映射在 helper 内） */
const MTW_BANDS = [
	{ key: '2g', label: T('2.4GHz', '2.4GHz') },
	{ key: '5g', label: T('5GHz', '5GHz') }
];

/* mac80211 频段 → hostapd ubus 对象（WR1811KJ 实机命名） */
const MAC_BANDS = [
	{ key: '2g', obj: 'hostapd.phy0-ap0', label: T('2.4GHz', '2.4GHz') },
	{ key: '5g', obj: 'hostapd.phy1-ap0', label: T('5GHz', '5GHz') }
];

/* 运行时 declare（对象名动态） */
const callWpsStart = obj => rpc.declare({ object: obj, method: 'wps_start', expect: {} });

function parseStatus(out) {
	const st = { '2g': '0', '5g': '0' };
	if (out && out.stdout)
		String(out.stdout).split('\n').forEach(l => {
			const m = l.match(/^(2g|5g)=(\d+)/);
			if (m) st[m[1]] = m[2];
		});
	return st;
}

return view.extend({
	load() {
		return L.resolveDefault(uci.load('wireless'), null).then(() => {
			if (mtwifiStack())
				return L.resolveDefault(callExec('/usr/libexec/bingo-wps.sh', ['status']), null)
					.then(out => ({ mtwifi: true, st: parseStatus(out) }));
			return { mtwifi: false, st: null };
		});
	},

	render(data) {
		const self = this;
		const head = E('div', { 'class': 'td-head' }, [
			E('h1', {}, [T('WPS', 'WPS')]),
			E('small', {}, [T('一键配对：终端按下 WPS 即自动接入本机 Wi-Fi，无需手动输入密码。', 'Push-button pairing: press WPS on your device to join automatically, no password typing.')])
		]);

		const cards = [];
		self._ctx = {};

		const mkPbcRow = (b, sw) => {
			const pbc = E('button', { 'class': 'btn', 'type': 'button', 'aria-disabled': sw.get() ? 'false' : 'true' }, [T('PBC 一键配对', 'PBC pairing')]);
			const hint = E('div', { 'class': 'md-hint' });
			return { pbc: pbc, hint: hint };
		};

		if (data.mtwifi) {
			for (const b of MTW_BANDS) {
				const on0 = data.st[b.key] != '0';
				const sw = mkSwitch(on0);
				const row = mkPbcRow(b, sw);
				const pbc = row.pbc, hint = row.hint;

				/* 开关：helper 双写（dat 持久 + iwpriv 运行时），无需 wifi reload */
				sw.btn.addEventListener('click', () => {
					const on = sw.get();
					L.resolveDefault(callExec('/usr/libexec/bingo-wps.sh', [on ? 'on' : 'off', b.key]), null).then(out => {
						if (out && out.code == 0) {
							pbc.setAttribute('aria-disabled', on ? 'false' : 'true');
							hint.textContent = '';
							td.toast(on ? T(b.label + ' WPS 已开启', b.label + ' WPS enabled') : T(b.label + ' WPS 已关闭', b.label + ' WPS disabled'));
						} else
							td.toast(T('操作失败', 'Operation failed'));
					});
				});

				/* PBC：前置校验（关态拦截）→ 触发 → 提示 2 分钟窗口 */
				pbc.addEventListener('click', () => {
					if (!sw.get()) { td.toast(T('请先开启该频段的 WPS', 'Enable WPS for this band first')); return; }
					L.resolveDefault(callExec('/usr/libexec/bingo-wps.sh', ['pbc', b.key]), null).then(out => {
						if (out && out.code == 0)
							hint.textContent = T('已下发配对请求：约 2 分钟内按下终端上的 WPS 按钮完成配对。', 'Pairing request sent: press WPS on your device within about 2 minutes.');
						else
							hint.textContent = '';
					});
				});

				cards.push(E('section', { 'class': 'td-card td-sect' }, [
					E('div', { 'class': 'td-head' }, [E('h2', {}, [b.label + ' WPS'])]),
					E('div', { 'class': 'net-f' }, [E('label', {}, [T('WPS 开关', 'WPS')]), sw.btn]),
					E('div', { 'class': 'net-f' }, [E('label', {}, [T('配对', 'Pairing')]), pbc]),
					hint
				]));
			}
		} else {
			/* mac80211 分支：即点即用（hostapd wps_start），无持久开关 */
			for (const b of MAC_BANDS) {
				const pbc = E('button', { 'class': 'btn', 'type': 'button' }, [T('PBC 一键配对', 'PBC pairing')]);
				const hint = E('div', { 'class': 'md-hint' });
				pbc.addEventListener('click', () => {
					L.resolveDefault(callWpsStart(b.obj)(), null).then(res => {
						if (res)
							hint.textContent = T('已下发配对请求：约 2 分钟内按下终端上的 WPS 按钮完成配对。', 'Pairing request sent: press WPS on your device within about 2 minutes.');
						else
							td.toast(T('该频段不支持 WPS 或固件未启用', 'WPS not supported or not enabled on this band'));
					});
				});
				cards.push(E('section', { 'class': 'td-card td-sect' }, [
					E('div', { 'class': 'td-head' }, [E('h2', {}, [b.label + ' WPS'])]),
					E('div', { 'class': 'net-f' }, [E('label', {}, [T('配对', 'Pairing')]), pbc]),
					hint
				]));
			}
		}

		/* 页面唯一注（一页一注） */
		const np = E('div', { 'class': 'md-note' });
		td.note(np, [
			T('PBC——点「PBC 一键配对」后约 2 分钟内，在终端上按 WPS（或选「WPS 快速连接」），终端将自动获取 Wi-Fi 名称与密码完成连接。', 'PBC - tap "PBC pairing", then press WPS on your device within about 2 minutes; it will join automatically with the Wi-Fi name and password.'),
			T('配对成功后建议关闭 WPS，降低陌生终端接入的风险。', 'After successful pairing, turn WPS off to reduce the risk of unauthorized devices joining.'),
			T('「PBC 一键配对」仅在本频段 WPS 开启时可用；WPS 开关即时生效并持久保存，无需重启。', 'The PBC button is available only when WPS is enabled for that band; the switch applies immediately and persists across reboots.')
		]);

		return E('div', { 'class': 'td-page' }, [head].concat(cards, [np]));
	}
});
