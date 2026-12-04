'use strict';
'require view';
'require ui';
'require uci';
'require rpc';
'require bingo.common as td';

/* 路由表：当前路由展示 + 静态路由管理融合页 —— 网络 → 路由表。
 * 版式参照 TP-Link（静态路由列表为表格行：目的网段｜子网掩码｜网关｜接口｜操作），
 * 上半当前 IPv4 路由表（只读），下半静态路由表格（增/删，简化为 4 列）。
 * 数据源：逐接口 ubus status 的 route 数组（dump 不含路由，实测踩坑）。
 * 静态路由落 uci network 的 route 段（本页接管全部 @route 段，重建幂等）。 */

const T = td.T, esc = td.esc;

function callStatus(name) {
	return rpc.declare({ object: 'network.interface.' + name, method: 'status', expect: { '': {} } });
}
const CALLS = ['wan', 'wan2', 'lan', 'wwan'].map(n => ({ n: n, c: callStatus(n) }));

function asList(v) {
	if (Array.isArray(v)) return v.slice();
	return String(v || '').trim() ? String(v).trim().split(/\s+/) : [];
}
function maskToPrefix(m) {
	if (/^\d{1,2}$/.test(String(m))) return +m;
	const parts = String(m).split('.').map(Number);
	if (parts.length != 4 || parts.some(p => isNaN(p) || p < 0 || p > 255)) return -1;
	return parts.reduce((n, p) => n + ((p >>> 0).toString(2).match(/1/g) || []).length, 0);
}
function prefixToMask(p) {
	const m = (0xFFFFFFFF << (32 - p)) >>> 0;
	return [24, 16, 8, 0].map(s => String((m >>> s) & 255)).join('.');
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load('network'), null),
			...CALLS.map(o => L.resolveDefault(o.c(), {}))
		]).then(([, ...st]) => {
			const rows = [], seen = {};
			CALLS.forEach((o, i) => {
				const s = st[i] || {};
				for (const r of (s.route || [])) {
					if (String(r.mask).indexOf(':') > -1 || String(r.target).indexOf(':') > -1) continue;
					const key = [r.target, r.mask, r.nexthop || r.gateway || '', o.n].join('|');
					if (seen[key]) continue;
					seen[key] = 1;
					rows.push({ target: r.target, mask: r.mask, gw: r.nexthop || r.gateway || '', iface: o.n.toUpperCase(), proto: r.proto || '' });
				}
			});
			rows.sort((a, b) => (a.target > b.target ? 1 : -1));
			const statics = (uci.sections('network', 'route') || []).map(s => ({
				target: s.target || '', mask: String(maskToPrefix(s.mask) >= 0 ? maskToPrefix(s.mask) : 24),
				gateway: s.gateway || '', iface: s.interface || 'wan'
			}));
			return { rows: rows, statics: statics };
		});
	},

	render(data) {
		const mk = (tag, cls, kids) => E(tag, { 'class': cls }, kids);
		/* ---- 当前路由表 ---- */
		const routeRows = data.rows.length
			? data.rows.map(r => E('tr', {}, [
				E('td', {}, [r.target + '/' + maskToPrefix(r.mask)]),
				E('td', {}, [r.gw || '—']),
				E('td', {}, [r.iface]),
				E('td', {}, [r.proto === 'static' ? T('静态', 'static') : T('动态', 'dynamic')])
			]))
			: [E('tr', {}, [E('td', { colspan: '4' }, [T('（无 IPv4 路由）', '(no IPv4 routes)')])])];
		const routeTbl = E('table', { 'class': 'td-rt-tbl' }, [
			E('thead', {}, [E('tr', {}, [T('目的网段/前缀', 'Target'), T('网关', 'Gateway'), T('接口', 'Interface'), T('来源', 'Source')]
				.map(h => E('th', {}, [h])))]),
			E('tbody', {}, routeRows)
		]);

		/* ---- 静态路由表格（TP-Link 式表格行） ---- */
		const tbl = E('table', { 'class': 'td-rt-tbl', id: 'rt-tbl' }, []);
		const rebuild = () => {
			tbl.innerHTML = '';
			tbl.appendChild(E('thead', {}, [E('tr', {}, [
				T('目的网段', 'Target'), T('子网掩码', 'Netmask'), T('网关', 'Gateway'), T('接口', 'Interface'), T('操作', 'Action')
			].map(h => E('th', {}, [h])))]));
			const tb = E('tbody', {}, []);
			this._ctx.statics.forEach((r, i) => {
				const tr = E('tr', {}, [
					E('td', {}, [E('input', { 'class': 'net-i', value: r.target, placeholder: '192.168.10.0' })]),
					E('td', {}, [E('select', { 'class': 'net-i' },
						[0, 8, 16, 20, 22, 24, 25, 28, 30, 32].map(p =>
							E('option', { value: String(p), selected: r.mask == String(p) ? '' : null }, ['/' + p])))]),
					E('td', {}, [E('input', { 'class': 'net-i', value: r.gateway, placeholder: '192.168.20.1' })]),
					E('td', {}, [E('select', { 'class': 'net-i' },
						['wan', 'lan'].map(n => E('option', { value: n, selected: r.iface == n ? '' : null }, [n.toUpperCase()])))]),
					E('td', {}, [E('button', { 'class': 'btn rt-del' }, ['×'])])
				]);
				r._els = [...tr.querySelectorAll('input, select')];
				tr.querySelector('.rt-del').addEventListener('click', () => { this._ctx.statics.splice(i, 1); rebuild(); });
				tb.appendChild(tr);
			});
			tbl.appendChild(tb);
			if (!this._ctx.statics.length)
				tbl.appendChild(E('p', { 'class': 'td-hint' }, [T('暂无静态路由，点下方「添加」开始。', 'No static routes yet — click Add below.')]));
		};
		this._ctx = { statics: data.statics.slice() };
		rebuild();

		const addBtn = E('button', { 'class': 'btn' }, [T('添加静态路由', 'Add static route')]);
		addBtn.addEventListener('click', () => {
			this._ctx.statics.push({ target: '', mask: '24', gateway: '', iface: 'wan' });
			rebuild();
		});

		const applyBtn = E('button', { 'class': 'btn primary large', 'style': 'margin-top:14px' }, [T('保存并应用', 'Save and apply')]);
		applyBtn.addEventListener('click', ui.createHandlerFn(this, 'apply'));

		return E('div', { 'class': 'td-route' }, [
			E('div', { 'class': 'td-head' }, [
				E('h1', {}, [T('路由表', 'Routing')]),
				E('small', {}, [T('当前路由表与静态路由统一管理。', 'Active routes and static routes in one place.')])
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('当前路由表', 'Active routes')])]),
				routeTbl
			]),
			E('section', { 'class': 'td-card td-sect' }, [
				E('div', { 'class': 'td-head' }, [E('h2', {}, [T('静态路由', 'Static routes')])]),
				tbl, addBtn
			]),
			applyBtn,
			E('div', { id: 'rt-result' })
		]);
	},

	apply() {
		const ipRe = /^\d{1,3}(\.\d{1,3}){3}$/;
		const items = this._ctx.statics.map(r => ({
			target: r._els[0].value.trim(),
			prefix: +r._els[1].value,
			gateway: r._els[2].value.trim(),
			iface: r._els[3].value
		}));
		for (const it of items) {
			if (!ipRe.test(it.target) || !ipRe.test(it.gateway)) {
				td.toast(T('目的网段和网关须为合法 IPv4 地址', 'Target and gateway must be valid IPv4'));
				return;
			}
		}
		return uci.load('network').then(() => {
			for (const s of uci.sections('network', 'route')) uci.remove('network', s['.name']);
			for (const it of items) {
				const sid = uci.add('network', 'route');
				uci.set('network', sid, 'interface', it.iface);
				uci.set('network', sid, 'target', it.target);
				uci.set('network', sid, 'netmask', prefixToMask(it.prefix));
				uci.set('network', sid, 'gateway', it.gateway);
			}
			return uci.save().then(() => uci.apply(120, false)).then(() => {
				document.getElementById('rt-result').innerHTML =
					'<div class="alert-message info"><h4>' +
					esc(T('已保存并应用（%s 条静态路由）', 'Saved and applied (%s static routes)').replace('%s', String(items.length))) +
					'</h4></div>';
			}).catch(e => {
				td.toast(T('应用失败：', 'Apply failed: ') + (e && e.message ? e.message : e));
			});
		});
	}
});
