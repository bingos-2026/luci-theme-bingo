'use strict';
'require view';
'require ui';
'require rpc';
'require poll';
'require bingo.common as td';

/* 安全 → 连接数限制（per-IP conntrack 连接数限制，nft 动态集合 ct count 实现）：
 * 背景（WR3011GP conntrack 打满实案）：单终端 P2P/打洞流量 v4+v6 双栈并行刷满
 * nf_conntrack 表（16384/16384，UDP ASSURED 占 98.8%），整机丢包「时好时坏上不了网」。
 * 本页三层防线：
 *  1. 连接状态卡——当前连接数 / 设备最大连接数 + 使用率 + Top 终端排行（现场定位嫌疑终端）；
 *  2. 每终端连接数上限——超限的新连接直接丢弃（v4+v6 双栈，只限 v4 会被 v6 绕过）；
 *  3. 例外终端——服务器/管理机豁免。
 * 落盘：uci bingo.connlmt（enabled / limit / list except）；
 * 生效：/usr/libexec/bingo-connlmt.sh set（nft 表 inet bingo_connlmt forward 链重建），
 *       开机由 /etc/init.d/bingo-connlmt 按 uci 自动重建。
 * 已建立的连接不受影响（只拦 ct state new 超限连接），保存后即生效。 */

const T = td.T;
const esc = td.esc;
const callConntrack = rpc.declare({ object: 'luci', method: 'getConntrackList', expect: { result: [] } });
const callExec = rpc.declare({
	object: 'file', method: 'exec',
	params: [ 'command', 'params' ]
	/* 注意：不能加 expect:{code:0}——LuCI rpc 的 expect 会把响应收缩为 code 字段
	 * 本身（数字 0），stdout/stderr 全丢。file exec 需要读 stdout，故不设 expect。 */
});

/* 归一化一条例外：合法 IPv4 或「冒号 + 十六进制」形态的 IPv6；非法返回 null */
function validIp(v) {
	const s = String(v || '').trim();
	if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return s;
	if (/^[0-9a-fA-F:]{3,39}$/.test(s) && s.indexOf(':') !== -1) return s;
	return null;
}

/* 解析 helper get 输出：首行 "<en> <limit> <aging>"，次行 "MAX <n>"，其余为例外 IP */
function parseCfg(stdout) {
	const lines = String(stdout || '').trim().split('\n');
	const m = (lines[0] || '0 300 3600').trim().split(/\s+/);
	let max = 0;
	const except = [];
	for (let i = 1; i < lines.length; i++) {
		const l = lines[i].trim();
		if (/^MAX\s+\d+$/.test(l)) max = parseInt(l.split(/\s+/)[1], 10) || 0;
		else if (validIp(l)) except.push(l);
	}
	return {
		enabled: m[0] === '1',
		limit: parseInt(m[1], 10) || 300,
		aging: parseInt(m[2], 10) || 3600,
		max: max,
		except: except
	};
}

return view.extend({
	load() {
		return Promise.all([
			callExec('/usr/libexec/bingo-connlmt.sh', [ 'get' ]),
			L.resolveDefault(callConntrack(), []),
			td.clients()
		]).then(([ cfg, ct, cl ]) => {
			this.cfg = parseCfg(cfg.stdout);
			this.ctMax = this.cfg.max;
			this.ctRows = ct || [];
			this.clients = cl || [];
			return this.cfg;
		});
	},

	/* 每地址当前连接数 map（v4+v6 一起算，跳过本机回环） */
	connMap(rows) {
		const map = {};
		(rows || []).forEach(c => {
			if (!c || !c.src || !c.dst || c.src === '127.0.0.1' || c.src === '::1') return;
			map[c.src] = (map[c.src] || 0) + 1;
		});
		return map;
	},

	render(data) {
		const swBtn = E('button', { 'class': 'td-switch', 'type': 'button', 'role': 'switch', 'aria-checked': data.enabled ? 'true' : 'false' });
		const paintSw = () => swBtn.setAttribute('aria-checked', swBtn.classList.contains('on') ? 'true' : 'false');
		swBtn.addEventListener('click', () => { swBtn.classList.toggle('on'); paintSw(); });
		if (data.enabled) swBtn.classList.add('on');
		paintSw();

		const limInput = E('input', { id: 'cl-limit', 'class': 'net-i', type: 'number', min: '10', max: '100000', value: String(data.limit) });
		const excTa = E('textarea', { id: 'cl-except', 'class': 'net-i', rows: 5, placeholder: '192.168.1.10\nfd00::10' }, [data.except.join('\n')]);

		/* 在线终端下拉（供例外快捷添加，选项实时附带该终端当前连接数） */
		const pickSel = E('select', { 'class': 'net-i' }, [E('option', { value: '' }, [T('— 从在线终端选择 —', '— Pick an online host —')])]);
		const paintPick = () => {
			const keep = pickSel.value;
			const cmap = this.connMap(this.ctRows);
			pickSel.innerHTML = '';
			pickSel.appendChild(E('option', { value: '' }, [T('— 从在线终端选择 —', '— Pick an online host —')]));
			for (const c of this.clients) {
				if (!c.ip) continue;
				const n = cmap[c.ip] || 0;
				pickSel.appendChild(E('option', { value: c.ip }, [(c.display || c.ip) + ' (' + c.ip + ') · ' + n]));
			}
			if (keep) pickSel.value = keep;
		};
		paintPick();
		const addBtn = E('button', { 'class': 'btn small', type: 'button' }, [T('添加为例外', 'Add as exempt')]);
		addBtn.addEventListener('click', () => {
			const v = pickSel.value;
			if (!v) return;
			const cur = String(excTa.value || '').trim();
			if (('\n' + cur + '\n').indexOf('\n' + v + '\n') === -1)
				excTa.value = cur ? cur + '\n' + v : v;
			pickSel.value = '';
		});

		/* 连接状态卡（只读，10 秒轮询刷新） */
		const statEl = E('div', { id: 'cl-stat' });

		poll.add(() => Promise.all([
			L.resolveDefault(callConntrack(), []),
			L.resolveDefault(callExec('/usr/libexec/bingo-connlmt.sh', [ 'get' ]))
		]).then(([ ct, cfg ]) => {
			this.ctRows = ct || [];
			if (cfg && cfg.code === 0) this.ctMax = parseCfg(cfg.stdout).max;
			this.paintStat(statEl);
			paintPick();
		}), 10);
		this.paintStat(statEl);

		this.apply = function() {
			const en = swBtn.classList.contains('on') ? 1 : 0;
			const lm = parseInt(limInput.value, 10) || 300;
			const uniq = [...new Set(String(excTa.value || '').split('\n').map(s => validIp(s)).filter(Boolean))];
			return callExec('/usr/libexec/bingo-connlmt.sh', [ 'set', String(en), String(lm), ...uniq ]).then(res => {
				if (res.code === 0 && String(res.stdout || '').indexOf('OK') === 0)
					return T('连接数限制已保存并生效。', 'Connection limit saved and applied.');
				throw (res.stderr || res.stdout || T('应用失败，请重试。', 'Apply failed, retry.'));
			});
		};

		return td.makePage(this, {
			title: T('连接数限制', 'Connection limits'),
			desc: T('限制每台终端可建立的连接数，防止个别终端（P2P 下载/中毒主机）刷满设备连接表拖垮全网。', 'Limit connections per host to keep a single P2P/infected host from flooding the connection table.'),
			body: [
				E('div', { 'class': 'td-card' }, [
					E('div', { 'class': 'td-h2' }, [T('连接状态', 'Connection status')]),
					statEl,
					E('p', { 'class': 'td-hint' }, [
						E('span', { style: 'display:block' }, [T('注：', 'Note:')]),
						E('span', { style: 'display:block' }, [T('1、当前连接数为设备连接表（conntrack）总条数；使用率偏高时建议排查占连接数最多的终端。', '1. Active connections is the total conntrack table size; if usage is high, check which host is flooding.')]),
						E('span', { style: 'display:block' }, [T('2、下拉列表中的终端实时附带其当前连接条数，便于挑选需豁免或重点关注的终端。', '2. Each host in the picker shows its live connection count, making it easy to spot candidates for exemption or scrutiny.')])
					])
				]),
				E('div', { 'class': 'td-card' }, [
					E('div', { 'class': 'td-h2' }, [T('每终端连接数限制', 'Per-host connection limit')]),
					E('div', { 'class': 'net-f' }, [E('label', {}, [T('启用连接数限制', 'Enable connection limit')]), swBtn]),
					E('div', { 'class': 'net-f' }, [E('label', {}, [T('每终端上限', 'Limit per host')]), limInput]),
					E('div', { 'class': 'net-f' }, [E('label', {}, [T('例外终端', 'Exempted hosts')]), excTa]),
					E('div', { 'class': 'net-f' }, [E('label', {}, [T('快捷添加', 'Quick add')]), pickSel, addBtn]),
					E('p', { 'class': 'td-hint' }, [
						E('span', { style: 'display:block' }, [T('注：', 'Note:')]),
						E('span', { style: 'display:block' }, [T('1、例外终端不受上限约束，请仅添加服务器/管理机，IPv4 与 IPv6 地址均可添加。', '1. Exempted hosts bypass the limit — servers/admin hosts only, IPv4 and IPv6 addresses both accepted.')]),
						E('span', { style: 'display:block' }, [T('2、IPv4 与 IPv6 双栈分别计数并同受上限约束，防止单栈绕过。', '2. IPv4 and IPv6 are counted separately and both limited, no single-stack bypass.')]),
						E('span', { style: 'display:block' }, [T('3、连接计数随连接自然释放：连接断开或超时（如 UDP 约 30-180 秒、TCP 已建连约 2 小时）后计数自动下降，无需手动清理。', '3. Counters decay naturally: when a connection closes or times out (UDP ~30-180s, established TCP ~2h), the count drops by itself — no manual cleanup.')]),
						E('span', { style: 'display:block' }, [T('4、已建立的连接不受影响，超限后只拦新连接；保存后立即生效并持久化，重启自动恢复。', '4. Established connections are kept, only new ones over the limit are dropped; applied instantly and persisted across reboot.')])
					])
				])
			],
			apply: this.apply
		});
	},

	/* 连接状态卡：当前数/最大数 + 使用率条（innerHTML 只刷只读区） */
	paintStat(el) {
		if (!el || !el.isConnected) return;
		const cur = this.ctRows.length, mx = this.ctMax || 0;
		const pct = mx ? Math.min(100, Math.round(cur * 100 / mx)) : 0;
		const col = pct >= 95 ? '#e5484d' : (pct >= 80 ? '#f5a623' : 'var(--accent,#3b82f6)');
		el.innerHTML = `
			<div class="ct-kv"><span>${esc(T('当前连接数', 'Active connections'))}</span><b>${cur}</b></div>
			<div class="ct-kv"><span>${esc(T('设备最大连接数', 'Max connections'))}</span><b>${mx || '—'}</b></div>
			<div class="td-bar" style="margin:10px 0 2px;height:8px"><i style="width:${pct}%;background:${col}"></i></div>
			<div class="td-hint" style="margin-bottom:10px">${esc(T('使用率', 'Usage'))} ${pct}%${pct >= 80 ? ' — ' + esc(T('偏高，建议排查占连接数最多的终端或上调设备最大连接数', 'High — check top hosts or raise the device max')) : ''}</div>`;
	}
});
