/* 时间：时区 + 本地时间 + NTP 时间服务器列表。数据源 system uci（@system[0] / ntp）+ luci getTimezones/setLocaltime。 */
'use strict';
'require fs';
'require poll';
'require rpc';
'require ui';
'require view';
'require bingo.common as td';

const T = td.T, esc = td.esc;
const tr = (s, en) => T(s, en);

const callTimezones = rpc.declare({ object: 'luci', method: 'getTimezones', expect: { '': {} } });
const callInfo = rpc.declare({ object: 'system', method: 'info', expect: { localtime: 0 } });
const callSetLocaltime = rpc.declare({ object: 'luci', method: 'setLocaltime', params: [ 'localtime' ], expect: { result: 0 } });
const callUciAdd = rpc.declare({ object: 'uci', method: 'add', params: [ 'config', 'type', 'name', 'values' ] });

const pad = n => (n < 10 ? '0' : '') + n;

/* NTP 默认服务器：中国时区用国内源，其它时区用全球源（用户未自定义时随时区切换） */
const CN_SERVERS = [ 'ntp.tencent.com', 'ntp1.aliyun.com', 'ntp.ntsc.ac.cn', 'cn.ntp.org.cn' ];
const GLOBAL_SERVERS = [ '0.openwrt.pool.ntp.org', '1.openwrt.pool.ntp.org', '2.openwrt.pool.ntp.org', '3.openwrt.pool.ntp.org' ];
const isChinaZone = z => /Asia\/(Shanghai|Urumqi|Hong_Kong|Macau|Taipei)/.test(z);
const defaultServers = z => (isChinaZone(z) ? CN_SERVERS : GLOBAL_SERVERS).join('\n');

const fmtTime = epoch => {
	/* ubus system.info 的 localtime 已含时区偏移（内核预加，墙上时间伪装成 UTC 纪元），
	   必须用 UTC 取值器还原，否则浏览器时区会二次叠加（CST 下正好快 8 小时） */
	const d = new Date(epoch * 1000);
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
};

return view.extend({
	load() {
		/* 58r：被管态全站配置锁 */
		td.managedLock();

		return Promise.all([
			td.uciSection('system', '@system[0]'),
			td.uciSection('system', 'ntp'),
			L.resolveDefault(callTimezones(), {}),
			L.resolveDefault(callInfo(), 0)
		]);
	},

	render([ sys, ntp, tzs, now ]) {
		const zones = Object.keys(tzs || {}).sort()
			.map(name => ({ name: name, tz: String((tzs[name] || {}).tzstring || '') }))
			.filter(z => z.tz);

		const curZone = String(sys.zonename || '');
		const ntpOn = (ntp && ntp.enabled != null) ? String(ntp.enabled) : '1';
		const servers = (ntp && ntp.server != null && (Array.isArray(ntp.server) ? ntp.server.length : String(ntp.server).trim()))
			? (Array.isArray(ntp.server) ? ntp.server.join('\n') : String(ntp.server))
			: defaultServers(curZone);

		const tzOpts = zones.map(z => `<option value="${esc(z.name)}">${esc(z.name)}</option>`).join('');

		const root = td.html(`<div class="td-look">
			<div class="td-head"><div>
				<h1 class="td-serif">${esc(tr('时间', 'Time'))}</h1>
				<p class="td-sub">${esc(tr('时区、本地时间与网络对时（NTP）。', 'Timezone, local time and network time sync (NTP).'))}</p>
			</div></div>

			<section class="td-card td-sect">
				<h3 class="td-sect-t">${esc(tr('时区', 'Timezone'))}</h3>
				<div class="td-row"><div class="lb"><b>${esc(tr('设备时区', 'Device timezone'))}</b></div>
					<select class="net-i" id="tm-tz">${tzOpts}</select></div>
			</section>

			<section class="td-card td-sect">
				<h3 class="td-sect-t">${esc(tr('本地时间', 'Local time'))}</h3>
				<div class="td-row"><div class="lb"><b>${esc(tr('设备当前时间', 'Current device time'))}</b></div>
					<span class="tm-btns"><span class="net-i" id="tm-now">${esc(fmtTime(now))}</span>
					<button type="button" class="btn primary" id="tm-sync">${esc(tr('同步浏览器时间', 'Sync browser time'))}</button>
					<button type="button" class="btn" id="tm-ntpsync">${esc(tr('网络时间同步', 'Sync network time'))}</button></span></div>
			</section>

			<section class="td-card td-sect">
				<h3 class="td-sect-t">${esc(tr('NTP 时间服务器', 'NTP servers'))}</h3>
				<p class="td-sect-d">${esc(tr('设备定期与下列服务器对时，每行一条。', 'The device syncs against these servers, one per line.'))}</p>
				<div class="td-row"><div class="lb"><b>${esc(tr('NTP 客户端', 'NTP client'))}</b></div>
					<select class="net-i" id="tm-nen"><option value="1">${esc(tr('开启', 'On'))}</option><option value="0">${esc(tr('关闭', 'Off'))}</option></select></div>
				<div class="td-row"><div class="lb"><b>${esc(tr('服务器列表', 'Server list'))}</b></div>
					<textarea class="net-i" id="tm-nsrv" rows="4" spellcheck="false">${esc(servers)}</textarea></div>
				<p class="td-sect-d">${esc(tr('修改服务器列表后约需一分钟重新对时。', 'After changing the server list it takes about a minute to resync.'))}</p>
			</section>

			<div class="td-actions"><button type="button" class="btn primary large" id="tm-save">${esc(tr('保存并应用', 'Save & apply'))}</button></div>
		</div>`);

		this.root = root;

		const tzSel = root.querySelector('#tm-tz');
		tzSel.value = curZone;
		if (tzSel.value !== curZone) {  /* zonename 不在列表（异常态）落第一项 */
			tzSel.selectedIndex = 0;
		}

		/* 时区：只记选择，落盘统一走底部「保存并应用」；服务器列表仍是默认值时随地区自动切换（自定义过的列表不动） */
		let tz0 = tzSel.value;
		tzSel.addEventListener('change', () => {
			const z = zones.find(x => x.name == tzSel.value) || {};
			if (!z.tz) return;
			const cur = srvTa.value.split(/\n+/).map(s => s.trim()).filter(Boolean).join('\n');
			if (cur == CN_SERVERS.join('\n') || cur == GLOBAL_SERVERS.join('\n')) {
				srvTa.value = defaultServers(tzSel.value);
				td.toast(tr('已按新时区切换默认 NTP 服务器，保存后生效', 'Default NTP servers switched for the new timezone; save to apply'));
			}
		});

		const nowEl = root.querySelector('#tm-now');

		/* 本地时间：10s 轮询刷新 */
		poll.add(L.bind(() => L.resolveDefault(callInfo(), 0)
			.then(v => { if (v) nowEl.textContent = fmtTime(v); }), this), 10);

		root.querySelector('#tm-sync').addEventListener('click', () => {
			L.resolveDefault(callSetLocaltime(Math.floor(Date.now() / 1000)), null)
				.then(() => L.resolveDefault(callInfo(), 0))
				.then(v => { if (v) nowEl.textContent = fmtTime(v); td.toast(tr('已同步', 'Synced')); })
				.catch(e => ui.addNotification(null, E('p', String(e.message || e)), 'error'));
		});

		/* 网络时间同步：重启 sysntpd 触发立即对时（busybox ntpd 启动即步进校时），同步后回读刷新显示 */
		const ntpBtn = root.querySelector('#tm-ntpsync');
		ntpBtn.addEventListener('click', () => {
			if (ntpBtn.disabled) return;
			ntpBtn.disabled = true;
			L.resolveDefault(fs.exec('/etc/init.d/sysntpd', [ 'restart' ]), null)
				.then(() => L.resolveDefault(callInfo(), 0))
				.then(v => {
					if (v) nowEl.textContent = fmtTime(v);
					td.toast(tr('已触发网络对时，约一分钟内完成校准', 'Network sync started, takes up to a minute'));
				})
				.catch(e => ui.addNotification(null, E('p', String(e.message || e)), 'error'))
				.finally(() => { ntpBtn.disabled = false; });
		});

		/* NTP：system.ntp 段缺失先建段，再写 enabled + server 列表，最后 restart sysntpd */
		const enSel = root.querySelector('#tm-nen');
		const srvTa = root.querySelector('#tm-nsrv');
		const saveBtn = root.querySelector('#tm-save');
		let srv0 = srvTa.value.split(/\n+/).map(s => s.trim()).filter(Boolean).join('\n');
		let en0 = ntpOn == '0' ? '0' : '1';

		enSel.value = en0;

		saveBtn.addEventListener('click', () => {
			if (saveBtn.disabled) return;
			const list = srvTa.value.split(/\n+/).map(s => s.trim()).filter(Boolean);
			if (!list.length) { td.toast(tr('请至少填写一台服务器', 'Add at least one server')); return; }
			const tzChanged = tzSel.value != tz0;
			const ntpChanged = enSel.value != en0 || list.join('\n') != srv0;
			if (!tzChanged && !ntpChanged) { td.toast(tr('没有需要保存的修改', 'Nothing to save')); return; }
			saveBtn.disabled = true;
			let step = Promise.resolve();
			if (tzChanged) {
				const z = zones.find(x => x.name == tzSel.value) || {};
				step = step.then(() => td.uciSet('system', '@system[0]', { zonename: z.name, timezone: z.tz }))
					.then(() => L.resolveDefault(fs.exec('/etc/init.d/system', [ 'reload' ]), null));
			}
			if (ntpChanged) {
				const vals = { enabled: enSel.value, server: list };
				step = step.then(() => (ntp && ntp['.type']) ? td.uciSet('system', 'ntp', vals) : callUciAdd('system', 'timeserver', 'ntp', vals))
					.then(() => L.resolveDefault(fs.exec('/etc/init.d/sysntpd', [ 'restart' ]), null));
			}
			step.then(() => {
					/* 保存成功后刷新基线，改回已保存值不会被误判为无改动 */
					tz0 = tzSel.value;
					srv0 = list.join('\n');
					en0 = enSel.value;
					td.toast(tr('已保存并应用', 'Saved and applied'));
					/* 刷新「未保存的配置」徽标：以服务端 uci.changes() 为准（用户定案） */
					try { td.refreshChangesIndicator(); window.setTimeout(() => td.refreshChangesIndicator(), 1500); } catch (e) {}
				})
				.catch(e => ui.addNotification(null, E('p', tr('保存失败：', 'Could not save: ') + String(e.message || e)), 'error'))
				.finally(() => { saveBtn.disabled = false; });
		});

		poll.start();
		return root;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
