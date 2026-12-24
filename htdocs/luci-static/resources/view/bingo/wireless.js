'use strict';
'require view';
'require poll';
'require rpc';
'require bingo.common as td';

/* 无线接口：各频段（2.4G / 5G）无线接口的 SSID、模式、加密方式与在线客户端数。
 * 从状态页「无线」区块迁移而来（状态页已整体移除无线区块，这里承接原无线卡片内容）。 */

const T = td.T, esc = td.esc;

const callWl = rpc.declare({ object: 'network.wireless', method: 'status', expect: { '': {} } });

/* 频段 → 展示名（与 common.js / wifi.js 口径一致） */
const bandName = b => b == '5g' ? T('5G 频段', '5 GHz') : b == '6g' ? T('6G 频段', '6 GHz') : T('2.4G 频段', '2.4 GHz');
/* 频宽 htmode（HT20/HE160 …）→ MHz，NOHT 无频宽返回空 */
const htmodeMhz = h => { const m = /\d+/.exec(String(h || '')); return m ? m[0] + ' MHz' : ''; };
/* 信道：auto/空 → 自动，否则「信道 36」 */
const chanName = c => (c == null || c === '' || c == 'auto') ? T('自动', 'Auto') : `${T('信道', 'Channel')} ${c}`;
/* 加密方式 → 展示名（对齐 wifi.js 定稿口径；网络里可能是 method+cipher，取 method 段） */
const encName = e => {
	const m = String(e || '').split('+')[0];
	return {
		'psk2': 'WPA2-PSK', 'psk-mixed': 'WPA/WPA2', 'sae-mixed': 'WPA2/WPA3',
		'sae': 'WPA3-SAE', 'none': T('开放', 'Open'), 'wep-open': 'WEP', 'wep-shared': 'WEP'
	}[m] || e || T('未加密', 'None');
};
/* 模式 → 展示名 */
const modeName = m => m == 'sta' ? T('客户端', 'Client') : m == 'ap' ? T('接入点', 'Access Point') : (m || '');

return view.extend({
	load() {
		/* 58r：被管态全站配置锁 */
		td.managedLock();

		return L.resolveDefault(callWl(), {});
	},

	render(data) {
		const root = td.html(`<div class="td-wired">
			<div class="td-head"><div>
				<h1 class="td-serif">${esc(T('无线接口', 'Wireless Interfaces'))}</h1>
				<p class="td-sub">${esc(T('各频段无线接口的名称、加密方式与在线客户端数。', 'SSID, encryption and connected clients of each radio.'))}</p>
			</div></div>
			<section class="td-card" id="td-wireless-card"></section>
		</div>`);
		this.root = root;
		this.card = root.querySelector('#td-wireless-card');
		this.apply(data);
		/* 无线接口状态变化不频繁，10s 全量刷新 */
		poll.add(() => this.load().then(d => this.apply(d)), 10);
		return root;
	},

	/* 结构键：radio 名 + 各接口 SSID；变了才重建，否则只刷新客户端数 */
	apply(data) {
		const radios = Object.keys(data || {}).filter(k => data[k] && typeof data[k] == 'object' && data[k].config);
		const key = radios.map(r => r + ':' + ((data[r].interfaces || []).map(i => (i.config || {}).ssid || '').sort().join(','))).join('|');
		if (key !== this._key) {
			this._key = key;
			this.build(radios.map(r => ({ name: r, ...data[r] })));
		} else {
			this.patchClientCount(data);
		}
	},

	/* 全量构建：每个频段一个组，每个接口一个字段块 */
	build(radios) {
		const card = this.card;
		card.innerHTML = '';

		if (!radios.length) {
			card.appendChild(E('p', { class: 'td-hint' }, [ T('未检测到无线接口。', 'No wireless interfaces detected.') ]));
			return;
		}

		const field = (label, val, key) => (val != null && val !== '') ? E('div', { class: 'td-net-f' }, [
			E('dt', {}, [label]), E('dd', key ? { 'data-stat': key } : {}, [val])
		]) : null;

		const wrap = E('div', { class: 'td-net-fields' }, []);
		wrap.style.setProperty('--td-n', Math.max(radios.length, 1));

		radios.forEach(r => {
			const cfg = r.config || {};
			const disabled = !!cfg.disabled;
			/* 组标题：频段 · 信道 · 频宽（频宽为空省略） */
			const meta = [ chanName(cfg.channel), htmodeMhz(cfg.htmode) ].filter(Boolean).join(' · ');
			const grp = E('div', { class: 'td-net-grp' + (disabled ? ' off' : '') }, [
				E('h4', { class: 'td-net-h' }, [
					bandName(cfg.band),
					meta ? E('span', { class: 'td-net-h-meta' }, [ ' · ' + meta ]) : null
				])
			]);

			(r.interfaces || []).forEach(i => {
				const c = i.config || {};
				const n = (i.stations || []).length;
				const items = [
					field(T('名称', 'Name'), c.ssid || ''),
					field(T('模式', 'Mode'), modeName(c.mode)),
					field(T('加密', 'Encryption'), encName(c.encryption)),
					(c.mode != 'sta') ? field(T('在线客户端', 'Connected clients'), String(n), 'clients') : null,
					field(T('网络', 'Network'), (c.network || []).map(x => x.toUpperCase()).join(', '))
				].filter(Boolean);
				if (items.length) {
					const blk = E('div', { class: 'td-net-ap' }, items);
					grp.appendChild(blk);
				}
			});

			wrap.appendChild(grp);
		});

		card.appendChild(wrap);
		this._wrap = wrap;
	},

	/* 客户端数增量刷新（接口结构不变时，只更新各 AP 的在线客户端数） */
	patchClientCount(data) {
		const wrap = this._wrap;
		if (!wrap || !wrap.isConnected) return;
		/* 组顺序与 build 一致，逐组取对应 radio 的 interfaces，逐个接口更新在线客户端 */
		const radios = Object.keys(data || {}).filter(k => data[k] && typeof data[k] == 'object' && data[k].config);
		[...wrap.querySelectorAll('.td-net-grp')].forEach((grp, gi) => {
			const r = data[radios[gi]];
			if (!r) return;
			const apBlocks = [...grp.querySelectorAll('.td-net-ap')];
			(r.interfaces || []).forEach((i, ii) => {
				const blk = apBlocks[ii];
				if (!blk) return;
				const dd = blk.querySelector('dd[data-stat="clients"]');
				if (dd) dd.textContent = String((i.stations || []).length);
			});
		});
	},

	handleSave: null, handleSaveApply: null, handleReset: null
});
