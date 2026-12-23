'use strict';
'require view';
'require ui';
'require uci';
'require bingo.common as td';

/* 射频设置页（58l 新增）——Wi-Fi 组子页，位于访客网络之后。
 * 从主人网络页拆出的射频高级配置：每频段独立卡片 = 协议 + 带宽 + 信道 + 功率。
 * htmode 合成规则与主人网络页一致（mtwifi 实测）：
 *   2.4G 协议 11ax→HE20/HE40、11n→HT20/HT40、11b/g→NOHT；
 *   5G   协议 11ax→HE20/40/80/160、11ac→VHT80/40/20、11n→HT20/HT40、11a→NOHT。
 * 功率为 mtwifi 档位：空=均衡（默认）、40=节能、100=穿墙（/sbin/mtwifi_cfg 百分比语义）。
 * SSID/密码/加密在「主人网络」页管理，本页不碰 wifi-iface。 */

const T = td.T, esc = td.esc;

const BANDS = [
	{
		key: '2g', title: T('2.4G 射频', '2.4 GHz radio'), chans: ['auto', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13'],
		protos: [
			{ v: 'HE',   label: '11ax',  bws: ['20', '40'] },
			{ v: 'HT',   label: '11n',   bws: ['20', '40'] },
			{ v: 'NOHT', label: '11b/g', bws: ['20'] }
		]
	},
	{
		key: '5g', title: T('5G 射频', '5 GHz radio'), chans: ['auto', '36', '40', '44', '48', '52', '56', '60', '64', '149', '153', '157', '161', '165'],
		protos: [
			{ v: 'HE',   label: '11ax', bws: ['20', '40', '80', '160'] },
			{ v: 'VHT',  label: '11ac', bws: ['20', '40', '80', '160'] },
			{ v: 'HT',   label: '11n',  bws: ['20', '40'] },
			{ v: 'NOHT', label: '11a',  bws: ['20'] }
		]
	}
];

/* htmode → {proto, bw} 反解（与主人网络页同规则，未知值兜底） */
function parseHt(ht, band) {
	const b = (band == '2g') ? BANDS[0] : BANDS[1];
	const up = String(ht || '').toUpperCase();
	let proto = 'HE', bw = '80';
	if (up.indexOf('HE') == 0)       { proto = 'HE';  bw = up.slice(2); }
	else if (up.indexOf('VHT') == 0) { proto = 'VHT'; bw = up.slice(3); }
	else if (up.indexOf('HT') == 0)  { proto = 'HT';  bw = up.slice(2); }
	else if (up.indexOf('NOHT') == 0){ proto = 'NOHT'; bw = '20'; }
	if (!b.protos.find(p => p.v == proto)) proto = 'NOHT';
	const pb = b.protos.find(p => p.v == proto);
	if (pb.bws.indexOf(bw) < 0) bw = pb.bws[pb.bws.length - 1];
	return { proto: proto, bw: bw };
}

function mkSel(opts, val) {
	const s = E('select', { 'class': 'net-i' },
		opts.map(o => E('option', { value: o.v }, [o.label])));
	s.value = val;
	return s;
}

return view.extend({
	load() {
		return L.resolveDefault(uci.load('wireless'), null);
	},

	render(data) {
		const self = this;
		const ctx = { bands: [] };

		const cards = [];
		for (const b of BANDS) {
			let radio = null;
			for (const r of uci.sections('wireless', 'wifi-device'))
				if (r.band == b.key) { radio = r; break; }
			if (!radio) continue;

			const parsed = parseHt(radio.htmode, b.key);
			const chan = radio.channel || 'auto';
			const pw = radio.txpower || '';

			const proS = mkSel(b.protos.map(p => ({ v: p.v, label: p.label })), parsed.proto);
			const bwS = mkSel(b.protos.find(p => p.v == parsed.proto).bws.map(w => ({ v: w, label: w + 'MHz' })), parsed.bw);
			proS.addEventListener('change', () => {
				const pb = b.protos.find(p => p.v == proS.value);
				const prev = bwS.value;
				bwS.innerHTML = '';
				for (const w of pb.bws) bwS.appendChild(E('option', { value: w }, [w + 'MHz']));
				bwS.value = (pb.bws.indexOf(prev) >= 0) ? prev : pb.bws[pb.bws.length - 1];
			});
			const chanS = mkSel(b.chans.map(c => ({ v: c, label: c == 'auto' ? T('自动', 'Auto') : T('信道 ' + c, 'Channel ' + c) })), chan);
			const pwS = mkSel([
				{ v: '',   label: T('均衡（默认）', 'Balanced (default)') },
				{ v: '40', label: T('节能', 'Eco') },
				{ v: '100', label: T('穿墙', 'Wall-piercing') }
			], ['40', '100'].indexOf(pw) >= 0 ? pw : '');

			const row = (label, el) => E('div', { 'class': 'net-f' }, [E('label', {}, [label]), el]);
			const card = E('section', { 'class': 'td-card td-sect wifi-band', 'data-band': b.key }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [b.title])]),
				row(T('协议', 'Protocol'), proS),
				row(T('带宽', 'Bandwidth'), bwS),
				row(T('信道', 'Channel'), chanS),
				row(T('功率', 'Tx power'), pwS)
			]);
			cards.push(card);
			ctx.bands.push({ b: b, radio: radio['.name'], proS: proS, bwS: bwS, chanS: chanS, pwS: pwS });
		}

		const result = E('div', { id: 'rf-result' });
		const saveBtn = E('button', { 'class': 'btn cbi-button-positive important' }, [T('保存并应用', 'Save & Apply')]);
		saveBtn.addEventListener('click', () => {
			for (const x of ctx.bands) {
				const p = x.proS.value;
				uci.set('wireless', x.radio, 'channel', x.chanS.value);
				uci.set('wireless', x.radio, 'htmode', (p == 'NOHT') ? 'NOHT' : (p + x.bwS.value));
				if (x.pwS.value) uci.set('wireless', x.radio, 'txpower', x.pwS.value);
				else uci.unset('wireless', x.radio, 'txpower');
			}
			return uci.save().then(() => uci.apply(120, false)).then(() => {
				result.innerHTML = '<div class="alert-message info"><h4>' + esc(T('已保存，正在应用…', 'Saved, applying…')) + '</h4></div>';
			}).catch(e => td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e)));
		});

		return E('div', { 'class': 'bingo-page' }, [
			E('div', { 'class': 'card' }, [
				E('h2', {}, [T('射频设置', 'RF Settings')]),
				E('p', { 'class': 'td-dim' }, [T('各频段的协议、带宽、信道与发射功率。Wi-Fi 名称与密码请在「主人网络」页调整。', 'Protocol, bandwidth, channel and TX power per band. SSID/key live in Home Network.')]),
				...cards,
				E('div', { 'class': 'right' }, [saveBtn]),
				result
			])
		]);
	}
});
