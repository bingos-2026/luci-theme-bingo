/* 备份/升级：仅原生「备份与升级」页的操作内容——生成备份下载 / 恢复出厂 / 恢复备份 / 刷写固件。
 * 不含原生页的「配置」（/etc/sysupgrade.conf 备份文件列表）与 mtdblock 专业功能。
 * 上传走 ui.uploadFile（cgi-io），数据面走 fs.exec（sysupgrade/firstboot/tar/reboot）。 */
'use strict';
'require dom';
'require fs';
'require rpc';
'require ui';
'require view';
'require bingo.common as td';

const T = td.T, icon = td.icon, esc = td.esc;
const tr = (s, en) => T(s, en);

const callValidateImage = rpc.declare({
	object: 'system', method: 'validate_firmware_image', params: [ 'path' ],
	expect: { '': { valid: false, forcable: true } }
});

const X = (cmd, args, fallback) =>
	L.resolveDefault(fs.exec(cmd, args), fallback || { code: -1, stdout: '', stderr: 'exec failed' });

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(fs.stat('/lib/upgrade/platform.sh'), {}),
			L.resolveDefault(fs.trimmed('/proc/mtd'), ''),
			L.resolveDefault(fs.trimmed('/proc/mounts'), '')
		]);
	},

	render([ platform, procmtd, procmounts ]) {
		const hasSysupgrade = platform && platform.type == 'file';
		const hasRootfsData = /"rootfs_data"/.test(procmtd) || /overlayfs:\/overlay \/ /.test(procmounts);

		const root = td.html(`<div class="td-look">
			<div class="td-head"><div>
				<h1 class="td-serif">${esc(tr('备份/升级', 'Backup & upgrade'))}</h1>
				<p class="td-sub">${esc(tr('备份配置、恢复出厂或刷写新固件。刷写期间请勿断电。', 'Back up settings, factory reset or flash new firmware. Do not power off while flashing.'))}</p>
			</div></div>

			<section class="td-card td-sect">
				<h3 class="td-sect-t">${esc(tr('备份', 'Backup'))}</h3>
				<p class="td-sect-d">${esc(tr('下载当前配置的 tar 归档。', 'Download a tar archive of the current configuration.'))}</p>
				<div class="td-row"><div class="lb"><b>${esc(tr('配置备份', 'Configuration backup'))}</b></div>
					<button type="button" class="btn primary" id="bk-dl">${esc(tr('生成备份', 'Generate archive'))}</button></div>
			</section>

			<section class="td-card td-sect">
				<h3 class="td-sect-t">${esc(tr('恢复', 'Restore'))}</h3>
				${hasRootfsData ? `<div class="td-row"><div class="lb"><b>${esc(tr('恢复出厂', 'Reset to defaults'))}</b><small>${esc(tr('抹掉全部配置并重启，设备回到出厂状态。', 'Erase all settings and reboot to factory state.'))}</small></div>
					<button type="button" class="btn" id="bk-reset">${esc(tr('恢复出厂', 'Perform reset'))}</button></div>` : ''}
				<div class="td-row"><div class="lb"><b>${esc(tr('恢复备份', 'Restore backup'))}</b><small>${esc(tr('上传之前生成的备份归档，校验通过后恢复并重启。', 'Upload a previously generated archive; it is checked before restoring and rebooting.'))}</small></div>
					<input type="file" id="bk-file" accept=".tar.gz,.tgz" style="display:none">
					<button type="button" class="btn primary" id="bk-restore">${esc(tr('上传归档…', 'Upload archive…'))}</button></div>
			</section>

			<section class="td-card td-sect">
				<h3 class="td-sect-t">${esc(tr('固件升级', 'Flash new firmware'))}</h3>
				${hasSysupgrade ? `<p class="td-sect-d">${esc(tr('上传 sysupgrade 兼容固件替换当前系统。', 'Upload a sysupgrade-compatible image to replace the running firmware.'))}</p>
					<div class="td-row"><div class="lb"><b>${esc(tr('保留配置', 'Keep settings'))}</b></div>
						<div><label class="btn" style="gap:6px"><input type="checkbox" id="fw-keep" checked> ${esc(tr('保留当前配置（取消勾选则复位升级，恢复出厂设置）', 'Keep current settings (uncheck to reset to factory defaults)'))}</label></div></div>
					<div class="td-row"><div class="lb"><b>${esc(tr('固件文件', 'Firmware image'))}</b></div>
						<input type="file" id="fw-file" accept=".bin" style="display:none">
						<button type="button" class="btn primary" id="fw-flash">${esc(tr('选择固件并升级', 'Flash image…'))}</button></div>`
				: `<p class="td-sect-d">${esc(tr('本机不支持在线升级（无 sysupgrade）。', 'This device has no sysupgrade support.'))}</p>`}
			</section>

			<div class="td-hint">${icon('info')}<span>${esc(tr('升级前建议先「生成备份」；默认保留配置升级，取消勾选则复位升级（配置恢复出厂）。', 'Generate a backup before upgrading. Settings are kept by default; unchecking resets to factory defaults.'))}</span></div>
		</div>`);

		this.root = root;

		/* 生成备份：POST /cgi-backup（带 sessionid）触发归档下载 */
		root.querySelector('#bk-dl').addEventListener('click', ev => {
			const form = E('form', {
				'method': 'post',
				'action': L.env.cgi_base + '/cgi-backup',
				'enctype': 'application/x-www-form-urlencoded'
			}, E('input', { 'type': 'hidden', 'name': 'sessionid', 'value': rpc.getSessionID() }));

			ev.currentTarget.parentNode.appendChild(form);
			form.submit();
			form.parentNode.removeChild(form);
		});

		/* 恢复出厂：firstboot -r -y，断开后自动等待重连 */
		root.querySelector('#bk-reset').addEventListener('click', () => {
			if (!confirm(tr('确定抹掉全部设置并恢复出厂？设备会自动重启。', 'Really erase all settings and reset to defaults? The device will reboot.')))
				return;
			ui.showModal(tr('正在擦除…', 'Erasing…'), [
				E('p', { 'class': 'spinning' }, [ tr('正在擦除配置分区，完成后设备将自动重启。', 'Erasing the configuration partition. The device will reboot when finished.') ])
			]);
			X('/sbin/firstboot', [ '-r', '-y' ]);
			ui.awaitReconnect('192.168.1.1', 'immortalwrt.lan');
		});

		/* 恢复备份：上传 → tar 校验 → 确认 → sysupgrade --restore-backup → 重启 */
		const restoreBtn = root.querySelector('#bk-restore');
		let bkBusy = false;
		restoreBtn.addEventListener('click', () => {
			if (bkBusy) return;
			bkBusy = true;
			restoreBtn.disabled = true;
			restoreBtn.textContent = tr('上传归档中…', 'Uploading archive…');
			ui.uploadFile('/tmp/backup.tar.gz')
				.then(() => {
					restoreBtn.textContent = tr('校验归档…', 'Checking archive…');
					return X('/bin/tar', [ '-tzf', '/tmp/backup.tar.gz' ]);
				})
				.then(res => {
					if (res.code != 0) {
						ui.addNotification(null, E('p', tr('上传的备份归档无法读取', 'The uploaded backup archive is not readable')));
						return fs.remove('/tmp/backup.tar.gz');
					}
					ui.showModal(tr('应用备份？', 'Apply backup?'), [
						E('p', [ tr('归档校验通过，包含以下文件。点「继续」恢复备份并重启，点「取消」放弃。', 'The archive looks valid and contains the files listed below. Press "Continue" to restore and reboot, or "Cancel" to abort.') ]),
						E('pre', {}, [ res.stdout ]),
						E('div', { 'class': 'right' }, [
							E('button', { 'class': 'btn', 'click': ui.createHandlerFn(this, () => fs.remove('/tmp/backup.tar.gz').finally(ui.hideModal)) }, [ tr('取消', 'Cancel') ]), ' ',
							E('button', { 'class': 'btn cbi-button-action important', 'click': ui.createHandlerFn(this, 'restoreConfirm', restoreBtn) }, [ tr('继续', 'Continue') ])
						])
					]);
				})
				.catch(e => {
					if (e && !/cancel/i.test(String(e.message || e)))
						ui.addNotification(null, E('p', String(e.message || e)));
				})
				.finally(() => {
					bkBusy = false;
					restoreBtn.disabled = false;
					restoreBtn.textContent = tr('上传归档…', 'Upload archive…');
				});
		});

		this.restoreConfirm = function(btn) {
			btn.textContent = tr('正在恢复…', 'Restoring…');
			return X('/sbin/sysupgrade', [ '--restore-backup', '/tmp/backup.tar.gz' ])
				.then(res => {
					if (res.code != 0)
						L.raise('Error', tr('恢复命令失败，代码 %d：%s', 'Restore failed, code %d: %s').format(res.code, res.stderr || ''));
					btn.textContent = tr('正在重启…', 'Rebooting…');
					return X('/sbin/reboot');
				})
				.then(res => {
					if (res.code != 0)
						L.raise('Error', tr('重启命令失败，代码 %d', 'Reboot failed, code %d').format(res.code));
					ui.hideModal();
					ui.showModal(tr('正在重启…', 'Rebooting…'), [
						E('p', { 'class': 'spinning' }, [ tr('设备正在重启。如果恢复了不同的 LAN 配置，可能需要重新连接。', 'The system is rebooting. If the restored configuration changed the LAN, you might need to reconnect manually.') ])
					]);
					ui.awaitReconnect(window.location.host, '192.168.1.1', 'immortalwrt.lan');
				})
				.catch(e => { ui.hideModal(); ui.addNotification(null, E('p', String(e.message || e)), 'error'); })
				.finally(() => { btn.textContent = tr('上传归档…', 'Upload archive…'); });
		};

		/* 固件升级：上传 → validate + sysupgrade --test → 确认弹窗（保留配置/强制）→ sysupgrade */
		const fwBtn = root.querySelector('#fw-flash');
		const fwInput = root.querySelector('#fw-file');
		if (fwBtn && fwInput) {
			let fwBusy = false;
			fwBtn.addEventListener('click', () => {
				if (fwBusy) return;
				fwBusy = true;
				fwBtn.disabled = true;
				fwBtn.textContent = tr('上传固件中…', 'Uploading image…');
				/* LuCI 24.10 uploadFile 自带选文件弹窗与进度条 */
				ui.uploadFile('/tmp/firmware.bin')
					.then(() => {
						fwBtn.textContent = tr('校验固件…', 'Checking image…');
						return X('/sbin/sysupgrade', [ '--test', '/tmp/firmware.bin' ]).then(test =>
							callValidateImage('/tmp/firmware.bin').then(v => [ test, v ]));
					})
					.then(([ test, val ]) => {
						fwBtn.textContent = tr('选择固件并升级', 'Flash image…');
						this.flashModal(fwBtn, test, val);
					})
					.catch(e => {
						if (e && !/cancel/i.test(String(e.message || e)))
							ui.addNotification(null, E('p', String(e.message || e)));
					})
					.finally(() => {
						fwBusy = false;
						fwBtn.disabled = false;
						fwBtn.textContent = tr('选择固件并升级', 'Flash image…');
					});
			});

			this.flashModal = function(btn, test, val) {
				const force = E('input', { 'type': 'checkbox' });
				const keep = root.querySelector('#fw-keep');  /* 保留配置勾选在页面上，默认勾选 */
				const items = [];
				if (test.size) items.push(E('li', {}, [ '%s: %1024.2mB'.format(tr('大小', 'Size'), test.size) ]));
				if (test.checksum) items.push(E('li', {}, [ '%s: %s'.format('MD5', test.checksum) ]));
				const body = [
					E('p', [ tr('固件已上传，请核对下方校验信息后点「继续」开始刷写。', 'The image was uploaded. Compare the checksums below, then press "Continue" to flash.') ]),
					E('ul', {}, items),
					E('p', {}, [ keep && keep.checked
						? tr('将以「保留配置」方式升级，当前设置会保留。', 'Upgrading while keeping settings.')
						: tr('将以「复位升级」方式刷写，配置会恢复出厂默认！', 'RESET upgrade: settings will be wiped to factory defaults!') ])
				];

				let block = false;
				if (test.code != 0 || !val.valid) {
					block = true;
					body.push(E('p', { 'class': 'alert-message danger' }, [
						test.stderr || tr('固件校验未通过：文件格式不受支持或不匹配本设备。', 'Image check failed: unsupported format or wrong device.')
					]));
					if (val.forcable)
						body.push(E('p', {}, [ E('label', { 'class': 'btn' }, [ force, ' ', tr('强制升级（仅确认固件无误时使用）', 'Force upgrade (only if you are sure)') ]) ]));
				}

				const cnt = E('button', { 'class': 'btn cbi-button-action important', 'click': ui.createHandlerFn(this, 'flashConfirm', keep, force) }, [ tr('继续', 'Continue') ]);
				if (block && val.forcable) { cnt.disabled = true; force.addEventListener('change', ev => { cnt.disabled = !ev.target.checked; }); }
				if (block && !val.forcable) { cnt.disabled = true; }

				body.push(E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'click': ui.createHandlerFn(this, () => fs.remove('/tmp/firmware.bin').finally(ui.hideModal)) }, [ tr('取消', 'Cancel') ]), ' ', cnt
				]));

				ui.showModal(tr('刷写固件？', 'Flash image?'), body);
			};

			this.flashConfirm = function(keep, force) {
				ui.showModal(tr('正在刷写…', 'Flashing…'), [
					E('p', { 'class': 'spinning' }, [ tr('正在刷写固件，请勿断电！约 2-3 分钟后重新连接。', 'Flashing. DO NOT POWER OFF! Reconnect in about 2-3 minutes.') ])
				]);
				const args = [];
				if (!keep.checked) args.push('-n');  /* 未勾选保留配置 → 复位升级 */
				if (force.checked) args.push('--force');
				args.push('/tmp/firmware.bin');
				fs.exec('/sbin/sysupgrade', args);
				if (keep.checked) ui.awaitReconnect(window.location.host);
				else ui.awaitReconnect('192.168.1.1', 'immortalwrt.lan');
			};
		}

		return root;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
