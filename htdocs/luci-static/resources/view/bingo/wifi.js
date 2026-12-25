'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* Wi-Fi 模板页（20261225 改版定稿）——网络 → Wi-Fi。
 * 将主人网络 / 访客网络 / 物联网 / 射频设置四页合并为一页：
 *   页内卡片切换（默认主人网络），底部唯一「保存并应用」统一落盘。
 * 主人网络 = 全局卡（双频合一开关 + 国家码）+ 每频段基本配置卡（2.4G / 5G 分卡）；
 * 射频设置 = 每频段协议/带宽/信道/功率（唯一写入点，主人卡不再写射频参数）；
 * 访客网络 = 双频访客 AP + 独立网段（192.168.9.1/24，仅上外网），默认关闭；
 * 物联网   = 2.4G 独立 IoT AP（WPA2，开启时 2.4G 降级 b/g/n），默认关闭。
 * htmode 合成规则（mtwifi 栈实测）：2.4G 11ax→HE20/40、11n→HT20/40、11b/g→NOHT；
 *   5G 11ax→HE20/40/80/160、11ac→VHT80/40/20、11n→HT20/40、11a→NOHT。
 * 物联网开启时 2.4G htmode 由物联网逻辑接管（HT20），射频卡的 2.4G 协议/带宽禁用。 */

const T = td.T, esc = td.esc;
const callWlStatus = rpc.declare({ object: 'network.wireless', method: 'status', expect: { '': {} } });
const callExec = rpc.declare({ object: 'file', method: 'exec', params: ['command', 'params'], expect: {} });
/* 58q10：模板即时同步——保存成功后主动触发 wacd sync（绕过 selfheal 300s/600s 周期） */
const callSync = rpc.declare({ object: 'wacd', method: 'sync', params: ['force'], expect: { '': {} } });

const SEC2 = 'wifi_guest2g', SEC5 = 'wifi_guest5g', IOT = 'wifi_iot';
const GUEST_DEF = { ssid: 'Openwrt-Guest', key: '9876543210' };
const IOT_DEF = { ssid: 'Openwrt-IoT', key: '12345678' };

/* 功率档位双栈：mac80211 txpower=dBm；mtwifi txpower=百分比（100=满功率） */
const PW_MAC80211 = { eco: 13, bal: 20, wall: 23 };
const PW_MTWIFI = { eco: 40, bal: 70, wall: 100 };

const BANDS = [
	{
		key: '2g', title: T('2.4G 频段', '2.4 GHz'), rfTitle: T('2.4G 射频', '2.4 GHz radio'),
		chans: ['auto', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13'], defChan: 'auto', defBw: 'HE40',
		protos: [
			{ v: 'HE',  label: '11ax', bws: ['20', '40'] },
			{ v: 'HT',  label: '11n',  bws: ['20', '40'] },
			{ v: 'NOHT', label: '11b/g', bws: ['20'] }
		]
	},
	{
		key: '5g', title: T('5G 频段', '5 GHz'), rfTitle: T('5G 射频', '5 GHz radio'),
		chans: ['auto', '36', '40', '44', '48', '52', '56', '60', '64', '149', '153', '157', '161', '165'], defChan: 'auto', defBw: 'HE80',
		protos: [
			{ v: 'HE',  label: '11ax',  bws: ['20', '40', '80', '160'] },
			{ v: 'VHT', label: '11ac',  bws: ['20', '40', '80', '160'] },
			{ v: 'HT',  label: '11n',   bws: ['20', '40'] },
			{ v: 'NOHT', label: '11a',  bws: ['20'] }
		]
	}
];

const ENC_METHODS = [
	{ v: 'psk2',       label: { cn: 'WPA2-PSK',       en: 'WPA2-PSK' } },
	{ v: 'psk-mixed',  label: { cn: 'WPA/WPA2 混合',   en: 'WPA/WPA2 mixed' } },
	{ v: 'sae-mixed',  label: { cn: 'WPA2/WPA3 混合',  en: 'WPA2/WPA3 mixed' } },
	{ v: 'sae',        label: { cn: 'WPA3-SAE',       en: 'WPA3-SAE' } },
	{ v: 'none',       label: { cn: '开放（不加密）',   en: 'Open (no encryption)' } }
];
const ENC_CIPHERS = [
	{ v: 'ccmp',      label: { cn: 'AES (CCMP)',  en: 'AES (CCMP)' } },
	{ v: 'tkip+ccmp', label: { cn: 'TKIP+AES',    en: 'TKIP+AES' } },
	{ v: 'tkip',      label: { cn: 'TKIP',        en: 'TKIP' } }
];
const COUNTRIES = ['CN', 'US', 'JP', 'KR', 'DE', 'GB', 'FR', 'CA', 'AU', 'RU', 'SG', 'TW', 'HK'];

function parseHt(ht, band) {
	const b = (band == '2g') ? BANDS[0] : BANDS[1];
	const up = String(ht || '').toUpperCase();
	let proto = 'HE', bw = '80';
	if (up.indexOf('HE') == 0)      { proto = 'HE';  bw = up.slice(2); }
	else if (up.indexOf('VHT') == 0){ proto = 'VHT'; bw = up.slice(3); }
	else if (up.indexOf('HT') == 0) { proto = 'HT';  bw = up.slice(2); }
	else if (up.indexOf('NOHT') == 0){ proto = 'NOHT'; bw = '20'; }
	if (!b.protos.find(p => p.v == proto)) proto = 'NOHT';
	const pb = b.protos.find(p => p.v == proto);
	if (pb.bws.indexOf(bw) < 0) bw = pb.bws[pb.bws.length - 1];
	return { proto: proto, bw: bw };
}

/* 开关控件：td-switch 按钮，点一下切换，返回 {btn, get, set} */
function mkSwitch(initial) {
	const btn = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'aria-checked': initial ? 'true' : 'false' });
	const paint = () => {
		const on = btn.classList.contains('on');
		btn.classList.toggle('on', on);
		btn.setAttribute('aria-checked', on ? 'true' : 'false');
	};
	btn.addEventListener('click', () => { btn.classList.toggle('on'); paint(); });
	if (initial) btn.classList.add('on');
	paint();
	return {
		btn: btn,
		get: () => btn.classList.contains('on'),
		set: v => { btn.classList.toggle('on', !!v); paint(); }
	};
}

function mkSel(opts, val) {
	const s = E('select', { 'class': 'net-i' },
		opts.map(o => E('option', { value: o.v }, [o.label])));
	s.value = val;
	return s;
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load('wireless'), null),
			L.resolveDefault(uci.load('network'), null),
			L.resolveDefault(uci.load('dhcp'), null),
			L.resolveDefault(uci.load('firewall'), null),
			L.resolveDefault(uci.load('bingo'), null),
			L.resolveDefault(callWlStatus(), {})
		]).then(([, , , , , st]) => {
			const bands = [];
			for (const b of BANDS) {
				let radio = null;
				for (const r of uci.sections('wireless', 'wifi-device'))
					if (r.band == b.key) { radio = r; break; }
				if (!radio) continue;
				const rn = radio['.name'];
				let iface = null;
				for (const i of uci.sections('wireless', 'wifi-iface'))
					if (i.device == rn && i.mode != 'sta' && i['.name'] != SEC2 && i['.name'] != SEC5 && i['.name'] != IOT) { iface = i; break; }
				const cfg = (st[rn] && st[rn].config) || {};
				const ht = parseHt(radio.htmode || b.defBw, b.key);
				const enc = String((iface && iface.encryption) || 'psk2');
				const parts = enc.split('+');
				let method = parts[0];
				if (!ENC_METHODS.find(m => m.v == method)) method = 'psk2';
				let cipher = (method == 'none') ? 'ccmp' : (parts.slice(1).join('+') || 'ccmp');
				if (!ENC_CIPHERS.find(c => c.v == cipher)) cipher = 'ccmp';
				bands.push({
					b: b, radio: rn, iface: iface ? iface['.name'] : null,
					on: !((st[rn] && st[rn].config && st[rn].config.disabled == '1') || (radio.disabled == '1')),
					ssid: (iface && iface.ssid) || (cfg.ssid || ''),
					key: (iface && iface.key) || (cfg.key || ''),
					hidden: !!(iface && iface.hidden == '1'),
					method: method, cipher: cipher,
					rf: { proto: ht.proto, bw: ht.bw, chan: (radio.channel != null) ? String(radio.channel) : b.defChan, pw: radio.txpower || '' }
				});
			}
			const sid2 = bands.find(x => x.b.key == '2g');
			const sid5 = bands.find(x => x.b.key == '5g');
			const r0 = uci.sections('wireless', 'wifi-device')[0];
			const gs = uci.get('wireless', SEC2) || uci.get('wireless', SEC5) || {};
			const is = uci.get('wireless', IOT) || {};
			return {
				mt: uci.sections('wireless', 'wifi-device').some(r => r.type == 'mtwifi'),
				bands: bands,
				country: (r0 && r0.country) || 'CN',
				iotOn: !!uci.get('wireless', IOT),
				merge: !!(sid2 && sid5 && sid5.on && sid2.on && sid2.ssid && sid2.ssid === sid5.ssid && sid2.key === sid5.key),
				guest: { on: !!(uci.get('wireless', SEC2) || uci.get('wireless', SEC5)), ssid: gs.ssid || GUEST_DEF.ssid, key: gs.key || GUEST_DEF.key, hidden: gs.hidden == '1' },
				iot: { on: !!uci.get('wireless', IOT), ssid: is.ssid || IOT_DEF.ssid, key: is.key || IOT_DEF.key, hidden: is.hidden == '1' }
			};
		});
	},

	render(data) {
		const self = this;

		/* ================= 主人网络卡（全局卡仅双频合一；国家码移至射频设置） ================= */
		const mergeSw = mkSwitch(data.merge);
		const gCard = E('section', { 'class': 'td-card td-sect' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [T('双频合一', 'Band merging')])]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('双频合一', 'Band merging')]), mergeSw.btn])
		]);

		const cards = [];
		self._ctx = { mergeSw: mergeSw, bands: [] };
		for (const d of data.bands) {
			const b = d.b;
			const onSw = mkSwitch(d.on);
			const ssidI = E('input', { 'class': 'net-i', value: d.ssid });
			const keyI = E('input', { 'class': 'net-i', type: 'password', value: d.key });
			td.pwdEye(keyI);
			const hidSw = mkSwitch(d.hidden);
			const metS = mkSel(ENC_METHODS.map(m => ({ v: m.v, label: T(m.label.cn, m.label.en) })), d.method);
			const cipS = mkSel(ENC_CIPHERS.map(c => ({ v: c.v, label: T(c.label.cn, c.label.en) })), d.cipher);

			const basic = E('div', { 'class': 'wifi-basic' }, [
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('Wi-Fi 名称', 'SSID')]), ssidI]),
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('Wi-Fi 密码', 'Key')]), keyI]),
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('隐藏名称', 'Hide SSID')]), hidSw.btn]),
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('加密方式', 'Encryption')]), metS]),
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('加密算法', 'Cipher')]), cipS])
			]);
			const ttl = E('h2', {}, [b.title]);
			const head = E('div', { 'class': 'net-f wifi-state' }, [E('label', {}, [T('状态', 'State')]), onSw.btn]);

			const card = E('section', { 'class': 'td-card td-sect wifi-band', 'data-band': b.key, 'id': 'td-band-' + b.key }, [
				E('div', { 'class': 'td-head' }, [ttl]),
				head,
				basic
			]);
			cards.push(card);
			self._ctx.bands.push({
				b: b, radio: d.radio, iface: d.iface,
				onSw: onSw, ssidI: ssidI, keyI: keyI, hidSw: hidSw, metS: metS, cipS: cipS,
				ttl: ttl, basic: basic, card: card, head: head
			});
		}

		/* 加密联动：开放时隐藏算法与密码；sae 系强制 CCMP */
		const syncEnc = () => {
			for (const x of self._ctx.bands) {
				const m = x.metS.value;
				const isNone = (m == 'none');
				const isSae = (m == 'sae' || m == 'sae-mixed');
				x.keyI.closest('.net-f').style.display = isNone ? 'none' : '';
				x.cipS.closest('.net-f').style.display = isNone ? 'none' : '';
				if (!isNone && isSae && x.cipS.value != 'ccmp') x.cipS.value = 'ccmp';
			}
		};
		for (const x of self._ctx.bands) x.metS.addEventListener('change', syncEnc);

		/* 双频合一直接生效（无独立高级列搬运；射频参数在射频卡独立设置） */
		const syncMerge = () => {
			const c2 = self._ctx.bands.find(x => x.b.key == '2g');
			const c5 = self._ctx.bands.find(x => x.b.key == '5g');
			const on = mergeSw.get();
			if (c2 && c5) {
				c5.card.style.display = on ? 'none' : '';
				c2.ttl.textContent = on ? T('2.4G/5G 频段', '2.4/5 GHz') : c2.b.title;
			}
		};
		mergeSw.btn.addEventListener('click', syncMerge);

		/* 频段开关联动：关掉时整卡配置区灰显 */
		const syncOn = () => {
			for (const x of self._ctx.bands) {
				const off = !x.onSw.get();
				x.basic.style.opacity = off ? '0.45' : '';
			}
		};
		for (const x of self._ctx.bands) x.onSw.btn.addEventListener('click', syncOn);

		const tabMain = E('div', { 'class': 'wifi-tabpane' }, [gCard, E('div', { id: 'wifi-setting' }, cards)]);

		/* ================= 射频设置卡（第一卡=全局国家码） ================= */
		const ccS = mkSel(COUNTRIES.map(c => ({ v: c, label: c })), data.country);
		const ccCard = E('section', { 'class': 'td-card td-sect' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [T('射频全局', 'RF Global')])]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('国家码', 'Country code')]), ccS])
		]);
		const rfCards = [ccCard];
		self._ctx.ccS = ccS;
		self._ctx.rf = [];
		const pwTab = data.mt ? PW_MTWIFI : PW_MAC80211;
		for (const d of data.bands) {
			const b = d.b, rf = d.rf;
			const protoOf = v => b.protos.find(p => p.v == v);
			const proS = mkSel(b.protos.map(p => ({ v: p.v, label: p.label })), rf.proto);
			const bwS = mkSel(protoOf(rf.proto).bws.map(w => ({ v: w, label: w + 'MHz' })), rf.bw);
			proS.addEventListener('change', () => {
				const pb = protoOf(proS.value);
				const prev = bwS.value;
				bwS.innerHTML = '';
				for (const w of pb.bws) bwS.appendChild(E('option', { value: w }, [w + 'MHz']));
				bwS.value = (pb.bws.indexOf(prev) >= 0) ? prev : pb.bws[pb.bws.length - 1];
			});
			const chanS = mkSel(b.chans.map(c => ({ v: c, label: c == 'auto' ? T('自动', 'Auto') : T('信道 ' + c, 'Channel ' + c) })), rf.chan);
			const pwS = mkSel([
				{ v: '', label: T('均衡（默认）', 'Balanced (default)') },
				{ v: String(pwTab.eco), label: T('节能', 'Eco') },
				{ v: String(pwTab.wall), label: T('穿墙', 'Wall-piercing') }
			], rf.pw);
			const row = (label, el) => E('div', { 'class': 'net-f' }, [E('label', {}, [label]), el]);
			const card = E('section', { 'class': 'td-card td-sect wifi-band', 'data-band': b.key }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [b.rfTitle])]),
				row(T('协议', 'Protocol'), proS),
				row(T('带宽', 'Bandwidth'), bwS),
				row(T('信道', 'Channel'), chanS),
				row(T('功率', 'Tx power'), pwS)
			]);
			rfCards.push(card);
			self._ctx.rf.push({ b: b, radio: d.radio, proS: proS, bwS: bwS, chanS: chanS, pwS: pwS, card: card });
		}
		const tabRf = E('div', { 'class': 'wifi-tabpane' }, rfCards);

		/* ================= 访客网络卡 ================= */
		const gOn = mkSwitch(data.guest.on);
		const gSsid = E('input', { 'class': 'net-i', value: data.guest.ssid });
		const gKey = E('input', { 'class': 'net-i', type: 'password', value: data.guest.key });
		td.pwdEye(gKey);
		const gHid = mkSwitch(!data.guest.hidden);  /* SSID 广播=开 */
		const gParam = E('div', {}, [
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('访客 Wi-Fi 名称', 'Guest SSID')]), gSsid]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('访客 Wi-Fi 密码（8–63 位）', 'Guest key')]), gKey]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('SSID 广播', 'Broadcast')]), gHid.btn])
		]);
		const gCardMain = E('section', { 'class': 'td-card td-sect' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [T('访客网络', 'Guest Network')])]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('访客网络开关', 'Guest switch')]), gOn.btn]),
			gParam
		]);
		const gSync = () => { gParam.style.display = gOn.get() ? '' : 'none'; };
		gOn.btn.addEventListener('click', gSync);
		gSync();
		const tabGuest = E('div', { 'class': 'wifi-tabpane' }, [gCardMain]);
		self._ctx.guestEn = gOn; self._ctx.gSsid = gSsid; self._ctx.gKey = gKey; self._ctx.gHid = gHid;

		/* ================= 物联网卡 ================= */
		const iOn = mkSwitch(data.iot.on);
		const iSsid = E('input', { 'class': 'net-i', value: data.iot.ssid });
		const iKey = E('input', { 'class': 'net-i', type: 'password', value: data.iot.key });
		td.pwdEye(iKey);
		const iHid = mkSwitch(data.iot.hidden);
		const iParam = E('div', {}, [
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('物联网 Wi-Fi 名称', 'IoT SSID')]), iSsid]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('物联网 Wi-Fi 密码（8–63 位）', 'IoT key')]), iKey]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('隐藏名称', 'Hide SSID')]), iHid.btn])
		]);
		const iCardMain = E('section', { 'class': 'td-card td-sect' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [T('物联网 Wi-Fi', 'IoT Wi-Fi')])]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('物联网 Wi-Fi 开关', 'IoT switch')]), iOn.btn]),
			iParam,
			E('div', { 'class': 'net-f', 'style': 'font-size:12px;color:var(--ink-3)' }, [T('开启后 2.4G 自动降级为 b/g/n（WiFi 4），关闭后自动恢复；5G 不受影响。', 'When enabled, 2.4G falls back to b/g/n (WiFi 4) and restores on disable; 5G stays unchanged.')])
		]);
		const iSync = () => { iParam.style.display = iOn.get() ? '' : 'none'; };
		iOn.btn.addEventListener('click', iSync);
		iSync();
		const tabIot = E('div', { 'class': 'wifi-tabpane' }, [iCardMain]);
		self._ctx.iotEn = iOn; self._ctx.iSsid = iSsid; self._ctx.iKey = iKey; self._ctx.iHid = iHid;

		/* 物联网兼容模式：射频卡 2.4G 协议/带宽禁用 */
		if (data.iotOn) {
			const rf2 = self._ctx.rf.find(x => x.b.key == '2g');
			if (rf2) {
				rf2.proS.disabled = true;
				rf2.bwS.disabled = true;
				const note = E('div', { 'class': 'alert-message info' },
					[T('物联网 Wi-Fi 已开启：2.4G 协议固定为 b/g/n（WiFi 4），请在「物联网」卡片修改或关闭。', 'IoT Wi-Fi is on: 2.4G protocol is fixed to b/g/n (WiFi 4). Change it on the IoT tab.')]);
				rf2.card.parentNode.insertBefore(note, rf2.card);
			}
		}

		/* ================= 卡片切换（默认主人网络） ================= */
		const TABS = [
			{ id: 'main',  label: T('主人网络', 'Main Network'), pane: tabMain },
			{ id: 'guest', label: T('访客网络', 'Guest Network'), pane: tabGuest },
			{ id: 'iot',   label: T('物联网', 'IoT'), pane: tabIot },
			{ id: 'rf',    label: T('射频设置', 'RF Settings'), pane: tabRf }
		];
		const tabBtns = [], panes = [];
		const showTab = id => {
			for (const t of TABS) {
				t.pane.style.display = (t.id == id) ? '' : 'none';
				const btn = tabBtns.find(b => b._tid == t.id);
				btn.classList.toggle('on', t.id == id);
			}
			self._curTab = id;
		};
		for (const t of TABS) {
			const btn = E('button', { 'class': 'wifi-tab', 'type': 'button' }, [t.label]);
			btn._tid = t.id;
			btn.addEventListener('click', () => showTab(t.id));
			tabBtns.push(btn);
			panes.push(t.pane);
			t.pane.style.display = 'none';
		}
		const tabBar = E('div', { 'class': 'wifi-tabs' }, tabBtns);
		showTab('main');

		/* ================= 全页保存并应用 ================= */
		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' }, [T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));

		/* 被管锁（WAP 线定案：被 AC 管理后整页锁定；helper 仅 WAP 线 common.js 导出，防御式调用保持双线同源） */
		if (td.managedLock) td.managedLock();

		/* 首页「设置 ›」深链：#td-band-2g → 主人卡；#wifi-tab-guest → 切到访客卡 */
		requestAnimationFrame(() => {
			const id = (location.hash || '').replace(/^#/, '');
			if (id.indexOf('wifi-tab-') == 0) showTab(id.slice(9));
			else if (id) {
				const el = document.getElementById(id);
				if (el) { showTab('main'); }
			}
			this.scrollToHash();
		});

		return E('div', { 'class': 'td-wifi' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('Wi-Fi', 'Wi-Fi')]),
				E('small', {}, [T('主人网络、访客网络、物联网与射频设置集中管理，改完点底部「保存并应用」。本页为 Wi-Fi 模板配置，保存后自动同步到所有 AP。', 'Main, guest and IoT Wi-Fi plus RF settings in one place — save once at the bottom. This is the Wi-Fi template; changes sync to all APs automatically.')])
			]),
			tabBar,
			...panes,
			applyBtn,
			E('div', { id: 'wifi-result' })
		]);
	},

	/* 深链定位：滚到目标卡片并短暂高亮 */
	scrollToHash() {
		const id = (location.hash || '').replace(/^#/, '');
		if (!id) return;
		const el = document.getElementById(id);
		if (!el) return;
		const target = el.querySelector('.wifi-band') || el;
		const top = target.getBoundingClientRect().top + window.scrollY - 72;
		window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
		target.classList.add('td-anchor');
		setTimeout(() => target.classList.remove('td-anchor'), 1800);
	},

	apply() {
		const self = this;
		const ctx = this._ctx;
		const merge = ctx.mergeSw.get();
		const bands = ctx.bands;
		const b2 = bands.find(x => x.b.key == '2g');
		const b5 = bands.find(x => x.b.key == '5g');

		/* ---- 校验（全部卡一起校验，与当前所在卡片无关） ---- */
		for (const x of bands) {
			const skip5g = (merge && x.b.key == '5g');
			if (!skip5g) {
				if (!x.ssidI.value.trim()) { td.toast(T('请填写 %s Wi-Fi 名称').replace('%s', x.b.title)); return; }
				if (x.metS.value != 'none' && (x.keyI.value.length < 8 || x.keyI.value.length > 63)) { td.toast(T('Wi-Fi 密码须为 8–63 位')); return; }
			}
		}
		/* 射频：5G 160MHz 仅 36/44/52/60 主信道合法（36-64 块），其余静默降 HE80 */
		for (const x of ctx.rf) {
			if (x.b.key != '5g' || x.bwS.value != '160') continue;
			if (x.chanS.value == 'auto') continue;
			if (!['36', '44', '52', '60'].includes(x.chanS.value)) {
				td.toast(T('160MHz 仅支持信道 36/44/52/60，请调整带宽或信道', '160MHz supports channels 36/44/52/60 only; adjust bandwidth or channel'));
				return;
			}
		}
		const guestOn = ctx.guestEn.get();
		const iotOn = ctx.iotEn.get();
		if (guestOn) {
			const gs = ctx.gSsid.value.trim();
			if (!gs) { td.toast(T('请填写访客 Wi-Fi 名称')); return; }
			if (ctx.gKey.value.length < 8 || ctx.gKey.value.length > 63) { td.toast(T('密码须为 8–63 位')); return; }
		}
		if (iotOn) {
			const is = ctx.iSsid.value.trim();
			if (!is) { td.toast(T('请填写物联网 Wi-Fi 名称', 'Enter the IoT SSID')); return; }
			if (ctx.iKey.value.length < 8 || ctx.iKey.value.length > 63) { td.toast(T('密码须为 8–63 位', 'Key must be 8-63 chars')); return; }
		}

		const encStr = x => {
			const m = x.metS.value;
			if (m == 'none') return 'none';
			let c = x.cipS.value;
			if ((m == 'sae' || m == 'sae-mixed') && c != 'ccmp') c = 'ccmp';
			return (c == 'ccmp' && m == 'psk2') ? m : (m + '+' + c);
		};
		const htStr = x => {
			const p = x.proS.value;
			return (p == 'NOHT') ? 'NOHT' : (p + x.bwS.value);
		};

		return uci.load(['wireless', 'network', 'dhcp', 'firewall', 'bingo']).then(() => {
			/* ---- 主人网络：国家码 + 频段开关 + SSID/密码/加密 ---- */
			for (const r of uci.sections('wireless', 'wifi-device'))
				uci.set('wireless', r['.name'], 'country', ctx.ccS.value);
			for (const x of bands) {
				uci.set('wireless', x.radio, 'disabled', x.onSw.get() ? '0' : '1');
				if (!x.iface) continue;
				const use2g = (merge && x.b.key == '5g');
				const src = use2g ? b2 : x;
				const enc = encStr(src);
				uci.set('wireless', x.iface, 'ssid', src.ssidI.value.trim());
				uci.set('wireless', x.iface, 'hidden', src.hidSw.get() ? '1' : '0');
				if (enc == 'none') {
					uci.set('wireless', x.iface, 'encryption', 'none');
					uci.unset('wireless', x.iface, 'key');
				} else {
					uci.set('wireless', x.iface, 'encryption', enc);
					uci.set('wireless', x.iface, 'key', src.keyI.value);
				}
			}

			/* ---- 射频设置：信道/带宽/功率各写各 radio ---- */
			for (const x of ctx.rf)
				uci.set('wireless', x.radio, 'channel', x.chanS.value);
			for (const x of ctx.rf) {
				if (!(x.b.key == '2g' && iotOn))
					uci.set('wireless', x.radio, 'htmode', htStr(x));
				if (x.pwS.value) uci.set('wireless', x.radio, 'txpower', x.pwS.value);
				else uci.unset('wireless', x.radio, 'txpower');
			}

			/* ---- 物联网：开启挂 wifi_iot + 2.4G 降级 HT20；关闭删段还原 htmode ---- */
			let r24 = null;
			for (const r of uci.sections('wireless', 'wifi-device'))
				if (r.band == '2g') { r24 = r['.name']; break; }
			if (r24) {
				if (!uci.get('bingo', 'iot')) uci.add('bingo', 'net', 'iot');
				if (iotOn) {
					if (!uci.get('wireless', IOT)) uci.add('wireless', 'wifi-iface', IOT);
					const curHt = uci.get('wireless', r24, 'htmode') || 'HE20';
					uci.set('bingo', 'iot', 'prev_ht', curHt);
					uci.set('wireless', r24, 'htmode', 'HT20');
					uci.set('wireless', IOT, 'device', r24);
					uci.set('wireless', IOT, 'network', 'lan');
					uci.set('wireless', IOT, 'mode', 'ap');
					uci.set('wireless', IOT, 'ssid', ctx.iSsid.value.trim());
					uci.set('wireless', IOT, 'encryption', 'psk2');
					uci.set('wireless', IOT, 'key', ctx.iKey.value);
					uci.set('wireless', IOT, 'hidden', ctx.iHid.get() ? '1' : '0');
					uci.set('wireless', IOT, 'disabled', '0');
					uci.set('wireless', IOT, 'wpa_disable_eapol_key_retries', '0');
				} else if (uci.get('wireless', IOT)) {
					uci.remove('wireless', IOT);
					const prevHt = uci.get('bingo', 'iot', 'prev_ht') || 'HE20';
					uci.set('wireless', r24, 'htmode', prevHt);
					uci.remove('bingo', 'iot');
				}
			}

			/* ---- 访客网络：开启建段；关闭整段还原 ---- */
			let r24g = null, r5g = null;
			for (const r of uci.sections('wireless', 'wifi-device')) {
				if (r.band == '2g') r24g = r['.name'];
				if (r.band == '5g') r5g = r['.name'];
			}
			const gmk = (sec, radio) => {
				if (!uci.get('wireless', sec)) uci.add('wireless', 'wifi-iface', sec);
				uci.set('wireless', sec, 'device', radio);
				uci.set('wireless', sec, 'network', 'guest');
				uci.set('wireless', sec, 'mode', 'ap');
				uci.set('wireless', sec, 'ssid', ctx.gSsid.value.trim());
				uci.set('wireless', sec, 'encryption', 'psk2');
				uci.set('wireless', sec, 'key', ctx.gKey.value);
				uci.set('wireless', sec, 'hidden', ctx.gHid.get() ? '0' : '1');
				uci.set('wireless', sec, 'disabled', '0');
				uci.set('wireless', sec, 'isolate', '1');
			};
			if (guestOn) {
				if (r24g) gmk(SEC2, r24g);
				if (r5g) gmk(SEC5, r5g);
				if (!uci.get('network', 'guest')) uci.add('network', 'interface', 'guest');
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
				uci.remove('wireless', SEC2);
				uci.remove('wireless', SEC5);
				if (uci.get('network', 'guest')) uci.remove('network', 'guest');
				uci.remove('network', 'brguest');
				uci.remove('dhcp', 'guest');
				uci.remove('firewall', 'guest');
				uci.remove('firewall', 'fwd_guest');
			}

			return uci.save().then(() => uci.apply(120, false)).then(() => {
				if (guestOn) {
					/* fw4 reload 不回收已删 zone 的 nft 链；netifd 同批 apply 可能禁掉 guest 接口 */
					window.setTimeout(() => { L.resolveDefault(callExec('/etc/init.d/firewall', ['restart']), null); }, 15000);
					window.setTimeout(() => { L.resolveDefault(callExec('/sbin/ifup', ['guest']), null); }, 15000);
					window.setTimeout(() => { L.resolveDefault(callExec('/sbin/ifup', ['guest']), null); }, 40000);
				}
				document.getElementById('wifi-result').innerHTML =
					'<div class="alert-message info"><h4>' + esc(T('已保存，正在应用…', 'Saved, applying…')) + '</h4></div>';
				/* 58q10：uci 落盘后延迟触发模板即时同步（等 wireless reload 后 profile 稳定） */
				window.setTimeout(() => { L.resolveDefault(callSync('1'), null); }, 8000);
				if (td.refreshChangesIndicator) td.refreshChangesIndicator();
			}).catch(e => td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e)));
		});
	}
});
