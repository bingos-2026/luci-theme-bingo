'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* Wi-Fi 页 v2 —— 网络 → Wi-Fi（20261124 需求定稿）：
 * 全局配置卡：双频合一开关（默认关）+ 国家码选择（默认 CN）。
 * 每频段独立卡片（2.4G / 5G）：
 *   基本配置 = 状态开关（点一下开/关，radio.disabled）+ 隐藏名称开关（iface.hidden）
 *     + Wi-Fi 名称 + Wi-Fi 密码 + 加密方式 + 加密算法；
 *   高级设置折叠区 = 协议 + 带宽 + 信道 + 功率。
 * 双频合一开启：5G 卡片标题改为「2.4G/5G」，5G 基本配置隐藏（沿用 2.4G 的
 *   名称/密码/加密/隐藏），高级设置 2.4G 与 5G 各自独立保留。
 * 只改写 config_generate 生成的 default_radio* 段（不新建段）。
 * htmode 合成规则（MT7915E，HW Mode(s) 实测 11ax/b/g/n 与 11ac/ax/n）：
 *   2.4G 协议 11ax→HE20/HE40、11n→HT20/HT40、11b/g→NOHT；
 *   5G   协议 11ax→HE20/HE40/HE80、11ac→VHT80/40/20、11n→HT20/HT40、11a→NOHT。
 * 加密写法：method+cipher（psk2+ccmp 等），none 时清 key。 */

const T = td.T, esc = td.esc;
const callWlStatus = rpc.declare({ object: 'network.wireless', method: 'status', expect: { '': {} } });

/* 功率档位双栈（20261212）：mac80211 栈 txpower 是 dBm（0-30）；
 * mtwifi 闭源栈 /sbin/mtwifi_cfg 把 txpower 当最大值百分比（<100 →
 * PERCENTAGEenable=1, TxPower=值），100 = 满功率。按 radio type 选表。 */
const PW_MAC80211 = { eco: 13, bal: 20, wall: 23 };
const PW_MTWIFI = { eco: 40, bal: 70, wall: 100 };

const BANDS = [
	{
		key: '2g', title: T('2.4G 频段', '2.4 GHz'), chans: ['auto', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13'], defChan: 'auto', defBw: 'HE40',
		protos: [
			{ v: 'HE',  label: '11ax', bws: ['20', '40'] },
			{ v: 'HT',  label: '11n',  bws: ['20', '40'] },
			{ v: 'NOHT', label: '11b/g', bws: ['20'] }
		], pw: { eco: 13, bal: 20, wall: 23 }
	},
	{
		key: '5g', title: T('5G 频段', '5 GHz'), chans: ['auto', '36', '40', '44', '48', '52', '56', '60', '64', '149', '153', '157', '161', '165'], defChan: 'auto', defBw: 'HE80',
		protos: [
			{ v: 'HE',  label: '11ax',  bws: ['20', '40', '80', '160'] },
			{ v: 'VHT', label: '11ac',  bws: ['20', '40', '80', '160'] },
			{ v: 'HT',  label: '11n',   bws: ['20', '40'] },
			{ v: 'NOHT', label: '11a',  bws: ['20'] }
		], pw: { eco: 13, bal: 20, wall: 23 }
	}
];

/* 加密方式 / 算法选项（hostapd 合法值）。sae 系只允许 CCMP，算法选择器自动隐藏/回退。 */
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

/* htmode → {proto, bw} 反解，未知值兜底 11ax + 默认带宽 */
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

/* 下拉，options=[{v,label}] */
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
			L.resolveDefault(callWlStatus(), {})
		]).then(([, st]) => {
			const bands = [];
			for (const b of BANDS) {
				let radio = null;
				for (const r of uci.sections('wireless', 'wifi-device'))
					if (r.band == b.key) { radio = r; break; }
				if (!radio) continue;
				const rn = radio['.name'];
				let iface = null;
				for (const i of uci.sections('wireless', 'wifi-iface'))
					if (i.device == rn && i.mode != 'sta') { iface = i; break; }
				const cfg = (st[rn] && st[rn].config) || {};
				const ht = parseHt(radio.htmode || b.defBw, b.key);
				/* 加密拆 method/cipher；未知 method 兜底 psk2 */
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
					proto: ht.proto, bw: ht.bw,
					chan: (radio.channel != null) ? String(radio.channel) : (radio.channel === undefined ? b.defChan : 'auto'),
					pw: radio.txpower || ''
				});
			}
			const sid2 = bands.find(x => x.b.key == '2g');
			const sid5 = bands.find(x => x.b.key == '5g');
			const r0 = uci.sections('wireless', 'wifi-device')[0];
			return {
				/* mtwifi 闭源栈：txpower 按百分比档位（PW_MTWIFI），见文件头注释 */
				mt: uci.sections('wireless', 'wifi-device').some(r => r.type == 'mtwifi'),
				bands: bands,
				country: (r0 && r0.country) || 'CN',
				/* 物联网兼容模式开着时，2.4G 协议/带宽由物联网页接管 */
				iotOn: !!uci.get('wireless', 'wifi_iot'),
				/* 双频合一定案：默认关。仅当两频段名称/密码一致且 5G 开着时回显为开 */
				merge: !!(sid2 && sid5 && sid5.on && sid2.on && sid2.ssid && sid2.ssid === sid5.ssid && sid2.key === sid5.key)
			};
		});
	},

	render(data) {
		const self = this;
		/* ---- 全局配置卡：双频合一 + 国家码 ---- */
		const mergeSw = mkSwitch(data.merge);
		const ccS = mkSel(COUNTRIES.map(c => ({ v: c, label: c })), data.country);
		const gCard = E('section', { 'class': 'td-card td-sect' }, [
			E('div', { 'class': 'td-head' }, [E('h2', {}, [T('全局配置', 'Global')])]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('双频合一', 'Band merging')]), mergeSw.btn]),
			E('div', { 'class': 'net-f' }, [E('label', {}, [T('国家码', 'Country code')]), ccS])
		]);

		/* ---- 每频段卡片 ---- */
		const cards = [];
		self._ctx = { mergeSw: mergeSw, ccS: ccS, bands: [] };
		for (const d of data.bands) {
			const b = d.b;
			const onSw = mkSwitch(d.on);
			const ssidI = E('input', { 'class': 'net-i', value: d.ssid });
			const keyI = E('input', { 'class': 'net-i', type: 'password', value: d.key });
			td.pwdEye(keyI);
			const hidSw = mkSwitch(d.hidden);
			const metS = mkSel(ENC_METHODS.map(m => ({ v: m.v, label: T(m.label.cn, m.label.en) })), d.method);
			const cipS = mkSel(ENC_CIPHERS.map(c => ({ v: c.v, label: T(c.label.cn, c.label.en) })), d.cipher);

			/* 高级设置：协议/带宽联动 */
			const protoOf = v => b.protos.find(p => p.v == v);
			const proS = mkSel(b.protos.map(p => ({ v: p.v, label: p.label })), d.proto);
			const bwS = mkSel(protoOf(d.proto).bws.map(w => ({ v: w, label: w + 'MHz' })), d.bw);
			proS.addEventListener('change', () => {
				const pb = protoOf(proS.value);
				/* 重建下拉后浏览器把选中项重置为第一个 option——保留原带宽，
				 * 原带宽不在新档位内时取最大档，绝不静默降到 20MHz */
				const prev = bwS.value;
				bwS.innerHTML = '';
				for (const w of pb.bws) bwS.appendChild(E('option', { value: w }, [w + 'MHz']));
				bwS.value = (pb.bws.indexOf(prev) >= 0) ? prev : pb.bws[pb.bws.length - 1];
			});
			const chanS = mkSel(b.chans.map(c => ({ v: c, label: c == 'auto' ? T('自动', 'Auto') : T('信道 ' + c, 'Channel ' + c) })), d.chan);
			const pwTab = data.mt ? PW_MTWIFI : PW_MAC80211;
			const pwS = mkSel([
				{ v: '', label: T('均衡（默认）', 'Balanced (default)') },
				{ v: String(pwTab.eco), label: T('节能', 'Eco') },
				{ v: String(pwTab.wall), label: T('穿墙', 'Wall-piercing') }
			], d.pw);

			/* 高级配置：双栏结构（col 可在 2.4G 卡与 5G 卡之间搬运）。
			 * 合一开启：5G col 移入 2.4G 卡 grid 右栏（左 2.4G / 右 5G），5G 卡整卡隐藏；
			 * 合一关闭：5G col 移回 5G 卡。栏头仅在合一双栏时显示。 */
			const colT = E('div', { 'class': 'wifi-col-t', style: 'display:none' }, [b.title]);
			const col = E('div', { 'class': 'wifi-col' }, [
				colT,
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('协议', 'Protocol')]), proS]),
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('带宽', 'Bandwidth')]), bwS]),
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('信道', 'Channel')]), chanS]),
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('功率', 'Tx power')]), pwS])
			]);
			const adv = E('div', { style: 'display:none;margin-top:6px' }, []);
			if (b.key == '2g') {
				self._advGrid = E('div', { 'class': 'wifi-2col' }, [col]);
				adv.appendChild(self._advGrid);
			}
			const advBtn = E('button', { 'class': 'btn small' }, [T('▸ 高级设置', 'Advanced')]);
			advBtn.addEventListener('click', () => {
				const show = adv.style.display == 'none';
				adv.style.display = show ? '' : 'none';
				advBtn.textContent = show ? T('▾ 高级设置', 'Advanced') : T('▸ 高级设置', 'Advanced');
			});

			/* 基本配置（双频合一开启时 5G 卡整卡隐藏） */
			const basic = E('div', { 'class': 'wifi-basic' }, [
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('Wi-Fi 名称', 'SSID')]), ssidI]),
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('Wi-Fi 密码', 'Key')]), keyI]),
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('隐藏名称', 'Hide SSID')]), hidSw.btn]),
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('加密方式', 'Encryption')]), metS]),
				E('div', { 'class': 'net-f' }, [E('label', {}, [T('加密算法', 'Cipher')]), cipS])
			]);
			const ttl = E('h2', {}, [b.title]);
			const head = E('div', { 'class': 'net-f wifi-state' }, [E('label', {}, [T('状态', 'State')]), onSw.btn]);

			/* id 供首页「设置 ›」深链定位（#td-band-2g / #td-band-5g） */
			const card = E('section', { 'class': 'td-card td-sect wifi-band', 'data-band': b.key, 'id': 'td-band-' + b.key }, [
				E('div', { 'class': 'td-head' }, [ttl]),
				head,
				basic,
				advBtn, adv
			]);
			cards.push(card);
			self._ctx.bands.push({
				b: b, radio: d.radio, iface: d.iface,
				onSw: onSw, ssidI: ssidI, keyI: keyI, hidSw: hidSw, metS: metS, cipS: cipS,
				proS: proS, bwS: bwS, chanS: chanS, pwS: pwS,
				adv: adv, advBtn: advBtn, col: col, colT: colT,
				ttl: ttl, basic: basic, card: card, head: head
			});
		}

		/* 物联网兼容模式：2.4G 协议/带宽锁给物联网页管理 */
		self._iotOn = !!data.iotOn;
		if (self._iotOn) {
			const c2 = self._ctx.bands.find(x => x.b.key == '2g');
			if (c2) {
				c2.proS.disabled = true;
				c2.bwS.disabled = true;
				const note = E('div', { 'class': 'alert-message info' },
					[T('物联网兼容模式已开启：2.4G 协议固定为 b/g/n（WiFi 4），请在“物联网”页修改或关闭。', 'IoT compat mode is on: 2.4G protocol is fixed to b/g/n (WiFi 4). Change it on the IoT page.')]);
				c2.card.insertBefore(note, c2.card.querySelector('.wifi-basic'));
			}
		}

		/* ---- 加密方式联动：开放时隐藏算法与密码；sae 系强制 CCMP ---- */
		const syncEnc = () => {
			for (const x of self._ctx.bands) {
				const m = x.metS.value;
				const isNone = (m == 'none');
				const isSae = (m == 'sae' || m == 'sae-mixed');
				const keyRow = x.keyI.closest('.net-f');
				const cipRow = x.cipS.closest('.net-f');
				keyRow.style.display = isNone ? 'none' : '';
				cipRow.style.display = isNone ? 'none' : '';
				if (!isNone && isSae && x.cipS.value != 'ccmp') x.cipS.value = 'ccmp';
			}
		};
		for (const x of self._ctx.bands) x.metS.addEventListener('change', syncEnc);

		/* ---- 双频合一联动：2.4G 卡标题变 2.4G/5G；5G 卡隐藏，其高级配置列移入
		 *      2.4G 卡高级区右栏（左 2.4G / 右 5G 并排），栏头仅双栏时显示 ---- */
		const syncMerge = () => {
			const c2 = self._ctx.bands.find(x => x.b.key == '2g');
			const c5 = self._ctx.bands.find(x => x.b.key == '5g');
			const on = mergeSw.get();
			if (c2 && c5) {
				if (on) self._advGrid.appendChild(c5.col);   /* appendChild 移动节点 */
				else c5.adv.appendChild(c5.col);
				c2.colT.style.display = on ? '' : 'none';
				c5.colT.style.display = on ? '' : 'none';
				c5.card.style.display = on ? 'none' : '';
				c2.ttl.textContent = on ? T('2.4G/5G 频段', '2.4/5 GHz') : c2.b.title;
			}
		};
		mergeSw.btn.addEventListener('click', syncMerge);

		/* ---- 频段开关联动：关掉时整卡配置区灰显 ---- */
		const syncOn = () => {
			for (const x of self._ctx.bands) {
				const off = !x.onSw.get();
				x.basic.style.opacity = off ? '0.45' : '';
				x.adv.style.opacity = off ? '0.45' : '';
				x.advBtn.style.opacity = off ? '0.45' : '';
			}
		};
		for (const x of self._ctx.bands) x.onSw.btn.addEventListener('click', syncOn);

		syncEnc(); syncMerge(); syncOn();

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' }, [T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));
/* 58r：被 AC 托管时锁本地配置——所有配置由 WAC 下发，本地修改会在同步时被覆盖 */
		L.resolveDefault(rpc.declare({ object: 'wac-agent', method: 'status' }), null).then(s => {
			if (s && s.managed) {
				applyBtn.disabled = true;
				applyBtn.title = T('已由 AC 管理，配置由 AC 下发', 'Managed by AC');
				requestAnimationFrame(() => {
					const lock = E('div', { 'class': 'alert-message info', 'style': 'margin-top:10px' }, [
						E('h4', {}, [T('本设备已由 AC 统一管理', 'Managed by AC')]),
						T('所有配置由 AC 下发，本地修改将在同步时被覆盖；请到 AC 的「AP 管理」页修改。', 'All settings are pushed from the AC and local changes will be overwritten. Edit from the AC AP management page.')
					]);
					(applyBtn.parentNode || document.body).insertBefore(lock, applyBtn);
				});
			}
		});


		/* 首页「设置 ›」带 #wifi-setting / #td-band-2g 进来：等节点进 DOM 后滚到对应区块并高亮 1.6s */
		requestAnimationFrame(() => this.scrollToHash());

		return E('div', { 'class': 'td-wifi' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('Wi-Fi', 'Wi-Fi')]),
				E('small', {}, [T('Wi-Fi 名称与密码，高级参数按需调整。', 'Wi-Fi names and passwords; advanced options optional.')])
			]),
			gCard,
			E('div', { id: 'wifi-setting' }, cards),
			applyBtn,
			E('div', { id: 'wifi-result' })
		]);
	},

	/* 深链定位：外部（首页「设置 ›」）带 hash 进入时，滚到目标卡片并短暂高亮 */
	scrollToHash() {
		const id = (location.hash || '').replace(/^#/, '');
		if (!id) return;
		const el = document.getElementById(id);
		if (!el) return;
		/* 目标若是频段容器，落到容器里的第一张频段卡上，避免只停在容器顶部空白 */
		const target = el.querySelector('.wifi-band') || el;
		const top = target.getBoundingClientRect().top + window.scrollY - 72;   /* 72：让开主题固定头部 */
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

		/* 校验：开着且需要写名称/密码的卡（合一时 5G 沿用 2.4G 输入） */
		for (const x of bands) {
			const skip5g = (merge && x.b.key == '5g');
			if (!skip5g) {
				if (!x.ssidI.value.trim()) { td.toast(T('请填写 %s Wi-Fi 名称').replace('%s', x.b.title)); return; }
				if (x.metS.value != 'none' && (x.keyI.value.length < 8 || x.keyI.value.length > 63)) { td.toast(T('Wi-Fi 密码须为 8–63 位')); return; }
			}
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

		return uci.load('wireless').then(() => {
			/* M13：带宽-信道组合校验（20261212）——5G 160MHz 仅 36/44/52/60 主信道
			 * 合法（36-64 块）；149 系选 160 驱动会静默降 HE80（V20261211 实测），
			 * 这里 apply 前显式拦截，避免「选了 160 实跑 80」的无感知降级。 */
			for (const x of bands) {
				if (x.b.key != '5g' || x.bwS.value != '160') continue;
				if (x.chanS.value == 'auto') continue;
				if (!['36', '44', '52', '60'].includes(x.chanS.value)) {
					td.toast(T('160MHz 仅支持信道 36/44/52/60，请调整带宽或信道', '160MHz supports channels 36/44/52/60 only; adjust bandwidth or channel'));
					return;
				}
			}
			/* 全局：国家码写两 radio */
			for (const r of uci.sections('wireless', 'wifi-device'))
				uci.set('wireless', r['.name'], 'country', ctx.ccS.value);
			/* 频段开关 + 各卡参数 */
			for (const x of bands) {
				uci.set('wireless', x.radio, 'disabled', x.onSw.get() ? '0' : '1');
				if (!x.iface) continue;
				const use2g = (merge && x.b.key == '5g');
				const src = use2g ? b2 : x;
				const enc = encStr(src);
				uci.set('wireless', x.iface, 'ssid', src.ssidI.value.trim());
				uci.set('wireless', x.iface, 'hidden', (use2g ? src.hidSw.get() : src.hidSw.get()) ? '1' : '0');
				if (enc == 'none') {
					uci.set('wireless', x.iface, 'encryption', 'none');
					uci.unset('wireless', x.iface, 'key');
				} else {
					uci.set('wireless', x.iface, 'encryption', enc);
					uci.set('wireless', x.iface, 'key', src.keyI.value);
				}
				/* 高级设置 2.4G/5G 永远各写各卡（合一时亦然）；
				 * 物联网兼容模式开启时 2.4G htmode 由物联网页接管（b/g/n），此处跳过 */
				uci.set('wireless', x.radio, 'channel', x.chanS.value);
				if (!(x.b.key == '2g' && self._iotOn))
					uci.set('wireless', x.radio, 'htmode', htStr(x));
				if (x.pwS.value) uci.set('wireless', x.radio, 'txpower', x.pwS.value);
				else uci.unset('wireless', x.radio, 'txpower');
			}
			return uci.save().then(() => uci.apply(120, false)).then(() => {
				document.getElementById('wifi-result').innerHTML =
					'<div class="alert-message info"><h4>' + esc(T('已保存，正在应用…', 'Saved, applying…')) + '</h4></div>';
				return self._report();
			}).catch(e => td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e)));
		});
	}
});
