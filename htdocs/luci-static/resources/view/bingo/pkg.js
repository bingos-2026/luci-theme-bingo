'use strict';
'require view';
'require ui';
'require uci';
'require fs';
'require bingo.common as td';

/* 应用 → 软件包：简化应用管理页（替代原生 系统-软件包）。
 * 三卡：软件源（ImmortalWrt 24.10.6 / OpenWrt 24.10.6 / 手动，默认 ImmortalWrt）/
 * 已安装应用（luci-app-* + 非 LuCI 应用白名单，默认 tailscale，uci bingo.pkg.apps 可扩展 + 卸载）/ 可安装应用（搜索 + 安装）。
 * 全部经 /usr/libexec/bingo-pkg.sh（acl 白名单），不开放裸 opkg。
 * 新装 luci-app 的页面会自动进入「应用」导航（GROUPS prefix 收编）。 */

const T = td.T, esc = td.esc, icon = td.icon;
const HELPER = '/usr/libexec/bingo-pkg.sh';
const callExec = (params) => L.resolveDefault(fs.exec(HELPER, params || []), { code: -1, stdout: '', stderr: T('助手脚本调用失败', 'Helper call failed') });

/* 源档位选项：value 与 helper setfeed 的 mode 对应 */
const SOURCES = [
	{ v: 'immortalwrt', label: T('ImmortalWrt 24.10.6', 'ImmortalWrt 24.10.6') },
	{ v: 'vsean', label: T('vsean.net 24.10-SNAPSHOT（含第三方应用）', 'vsean.net 24.10-SNAPSHOT (3rd-party apps)') },
	{ v: 'openwrt', label: T('OpenWrt 24.10.6', 'OpenWrt 24.10.6') },
	{ v: 'custom', label: T('手动', 'Manual') }
];

/* 内置应用提示：这些是出厂自带且系统运行必需，不提供卸载 */
function builtin(pkg) {
	return pkg == 'luci-app-package-manager' || pkg == 'luci-app-firewall';
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(uci.load(['bingo']), null),
			callExec(['feeds'])
		]).then(([, feeds]) => {
			/* 解析当前源：TYPE 行给档位兜底，源文件第一行给手动档的基础地址回显 */
			const out = String((feeds && feeds.stdout) || '');
			let type = (out.split('===TYPE===\n')[1] || '').split('\n')[0].trim();
			if (SOURCES.findIndex(s => s.v == type) < 0) type = 'custom';
			const first = (out.split('===FEEDS===\n')[1] || '').split('\n')[0] || '';
			const m = /^(?:src\/gz\s+\S+\s+)(https?:\/\/\S+?)\/(?:targets\/|packages\/)/.exec(first.trim());
			this._feeds = { type, base: m ? m[1] : '' };
			return null;
		});
	},

	render() {
		const root = E('div', { 'class': 'td-pkg' });

		/* ---------- 卡片 1：软件源 ---------- */
		const cur = (uci.get('bingo', 'pkg', 'source') || this._feeds.type || 'immortalwrt');
		const srcSel = E('select', { 'class': 'net-i', 'id': 'pkg-src' },
			SOURCES.map(s => E('option', { 'value': s.v }, [s.label])));
		const srcUrl = E('input', { 'class': 'net-i', 'id': 'pkg-src-url', 'type': 'text',
			'placeholder': T('基础地址，如 https://downloads.openwrt.org/releases/24.10.6', 'Base URL, e.g. https://downloads.openwrt.org/releases/24.10.6') });
		srcSel.value = cur;
		const srcNote = E('div', { 'class': 'td-hint' });
		const srcWrap = E('div', { 'class': 'net-grp', 'style': 'display:none' }, [srcUrl]);

		const srcOut = E('div', { 'class': 'td-hint', 'style': 'white-space:pre-wrap' });

		const syncSrc = () => {
			const v = srcSel.value;
			srcWrap.style.display = (v == 'custom') ? '' : 'none';
			if (v == 'custom' && !srcUrl.value)
				srcUrl.value = this._feeds.base || '';
			srcNote.textContent = (v == 'openwrt')
				? T('提示：不同固件源的内核模块（kmod）不通用，切换后仅建议安装 LuCI 应用类软件包。', 'Note: kernel modules (kmod) are not shared between firmware sources — after switching, only LuCI app packages are recommended.')
				: (v == 'custom' ? T('提示：填到 releases/<版本> 为止的基础地址，会按当前平台自动生成六个软件源。', 'Note: enter the base URL up to releases/<version>; the six feeds are generated for this platform.') : '');
		};
		srcSel.addEventListener('change', syncSrc);

		const srcSave = E('button', { 'class': 'btn primary large' }, [T('保存并应用', 'Save & apply')]);
		const srcUpd = E('button', { 'class': 'btn large' }, [T('更新源', 'Update lists')]);
		/* 更新源：只刷新软件源列表（opkg update），不改软件源配置 */
		srcUpd.addEventListener('click', () => {
			if (srcUpd.disabled) return;
			srcUpd.disabled = true;
			srcOut.textContent = T('正在刷新软件源列表（opkg update），约需数十秒…', 'Refreshing package lists (opkg update), this may take a while…');
			callExec(['update']).then(r => {
				srcOut.textContent = (r.stdout || '').trim() || T('软件源列表已刷新。', 'Package lists refreshed.');
			}).catch(e => {
				srcOut.textContent = String(e.message || e);
			}).finally(() => {
				/* 冷却 3 秒（r107，20261209 用户定案）：刷新结束后按钮保持禁用 3s 再恢复，
				 * 避免 opkg update 秒回（如缓存命中/出错）时连点重复触发 */
				window.setTimeout(() => { srcUpd.disabled = false; }, 3000);
			});
		});
		srcSave.addEventListener('click', () => {
			if (srcSave.disabled) return;
			const v = srcSel.value;
			let base = '';
			if (v == 'custom') {
				base = srcUrl.value.trim().replace(/\/+$/, '');
				if (!/^https?:\/\/[A-Za-z0-9.\-_]+(\/[A-Za-z0-9.\-_]*)*$/.test(base)) {
					srcOut.textContent = T('失败：基础地址格式不正确。', 'Failed: invalid base URL.');
					return;
				}
			}
			srcSave.disabled = true;
			srcOut.textContent = T('正在切换软件源并刷新列表，约需数十秒…', 'Switching source and refreshing lists, this may take a while…');

			/* 源档位由 helper 经设备端 uci CLI 落盘（Web 端 uci/apply 对无 init 配置段会 ubus 超时） */
			callExec(v == 'custom' ? ['setfeed', v, base] : ['setfeed', v]).then(r1 => {
				if ((r1.code || 0) != 0)
					throw T('切换失败：', 'Switch failed: ') + String(r1.stderr || r1.stdout || '');
				srcOut.textContent = T('软件源已切换，正在刷新软件源列表（opkg update）…', 'Source switched, refreshing package lists (opkg update)…');
				return callExec(['update']);
			}).then(r2 => {
				srcOut.textContent = (r2.stdout || '').trim() || T('软件源列表已刷新。', 'Package lists refreshed.');
				srcSave.disabled = false;
			}).catch(e => {
				srcOut.textContent = String(e.message || e);
				srcSave.disabled = false;
			});
		});
		syncSrc();

		root.appendChild(E('div', { 'class': 'td-head' }, [
			E('div', {}, [
				E('h1', { 'class': 'td-serif' }, [T('应用', 'Apps')]),
				E('p', { 'class': 'td-sub' }, [T('管理软件源与已安装的应用。新装应用的入口会出现在「应用」导航中。', 'Manage software sources and installed apps. Newly installed apps appear in the Apps navigation.')])
			])
		]));

		root.appendChild(E('section', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [T('软件源', 'Software source')]),
			E('div', { 'class': 'net-grp', 'style': 'display:flex;gap:8px;align-items:center' }, [srcSel, srcSave, srcUpd]),
			srcWrap,
			srcOut
		]));

		/* ---------- 卡片 2：已安装应用（分页：20261218 用户定案 每页默认10） ---------- */
		const insTbl = E('table', { 'class': 'table', 'id': 'pkg-ins-tbl' });
		const insPg = E('div', { 'class': 'td-pager', id: 'pkg-ins-pager' });
		const insOut = E('div', { 'class': 'td-hint' });

		const renderInstalled = (rows) => {
			this._insRows = rows;
			this.paintIns();
		};
		this.paintIns = () => {
			const rows = this._insRows || [];
			const r = this.pagerIns.slice(rows);
			const head = E('tr', {}, [
				E('th', {}, [T('应用', 'App')]), E('th', {}, [T('版本', 'Version')]), E('th', {}, [T('操作', 'Action')])
			]);
			const body = r.view.map(row => {
				let act;
				if (builtin(row.name))
					act = E('span', { 'style': 'color:var(--ink-3)' }, [T('系统组件', 'System')]);
				else {
					const del = E('button', { 'class': 'btn small' }, [T('卸载', 'Remove')]);
					del.addEventListener('click', () => {
						if (!confirm(T(`确定卸载 ${row.name} 吗？`, `Remove ${row.name}?`))) return;
						del.disabled = true;
						insOut.textContent = T(`正在卸载 ${row.name}…`, `Removing ${row.name}…`);
						callExec(['remove', row.name]).then(res => {
							insOut.textContent = String(res.stdout || res.stderr || T('完成', 'Done')).trim();
							insOut.textContent += '\n' + T('提示：带页面的应用卸载后，其导航入口会自动消失。', 'Note: navigation entries of removed apps disappear automatically.');
							loadInstalled();
						});
					});
					act = del;
				}
				return E('tr', {}, [
					E('td', {}, [row.name]), E('td', {}, [row.ver]), E('td', {}, [act])
				]);
			});
			insTbl.innerHTML = '';
			if (!rows.length)
				insTbl.appendChild(E('tbody', {}, [E('tr', {}, [E('td', { 'colspan': '3', 'style': 'text-align:center;color:var(--ink-3)' }, [T('没有已安装的应用。', 'No apps installed.')])])]));
			else
				insTbl.appendChild(E('tbody', {}, [head].concat(body)));
			this.pagerIns.render(insPg, r);
		};
		this.pagerIns = td.makePager({ onChange: () => this.paintIns() });
		this.pagerIns.bindPager(insPg);

		const loadInstalled = () => {
			renderInstalled([]);
			callExec(['installed']).then(res => {
				const rows = String(res.stdout || '').split('\n').filter(Boolean).map(ln => {
					const m = /^(\S+)\s+-\s+(.+)$/.exec(ln.trim());
					return m ? { name: m[1], ver: m[2] } : null;
				}).filter(Boolean);
				renderInstalled(rows);
			});
		};
		loadInstalled();

		root.appendChild(E('section', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [T('已安装的应用', 'Installed apps')]),
			insTbl,
			insPg,
			insOut
		]));

		/* ---------- 卡片 3：可安装应用（分页同上） ---------- */
		const kwIn = E('input', { 'class': 'net-i', 'id': 'pkg-kw', 'type': 'text', 'placeholder': T('输入关键字，如 banip / samba4 / tailscale', 'Keyword, e.g. banip / samba4 / tailscale') });
		const kwBtn = E('button', { 'class': 'btn' }, [T('搜索', 'Search')]);
		const avTbl = E('table', { 'class': 'table', 'id': 'pkg-av-tbl' });
		const avPg = E('div', { 'class': 'td-pager', id: 'pkg-av-pager' });
		const avOut = E('div', { 'class': 'td-hint', 'style': 'white-space:pre-wrap' });

		const renderAvail = (rows) => {
			this._avRows = rows;
			this.paintAv();
		};
		this.paintAv = () => {
			const rows = this._avRows || [];
			const r = this.pagerAv.slice(rows);
			const head = E('tr', {}, [
				E('th', {}, [T('软件包', 'Package')]), E('th', {}, [T('版本', 'Version')]), E('th', {}, [T('说明', 'Description')]), E('th', {}, [T('操作', 'Action')])
			]);
			const body = r.view.map(row => {
				const ins = E('button', { 'class': 'btn small primary' }, [T('安装', 'Install')]);
				ins.addEventListener('click', () => {
					ins.disabled = true;
					avOut.textContent = T(`正在安装 ${row.name}…`, `Installing ${row.name}…`);
					callExec(['install', row.name]).then(res => {
						const out = String(res.stdout || res.stderr || '').trim();
						avOut.textContent = out || T('完成', 'Done');
						if (/^Installed|is installed|Configuring/i.test(out))
							avOut.textContent += '\n' + T('已安装。若该应用带页面，入口已出现在「应用」导航中。', 'Installed. If the app ships pages, its entry is now in the Apps navigation.');
						ins.textContent = T('已安装', 'Installed');
						loadInstalled();
					});
				});
				return E('tr', {}, [E('td', {}, [row.name]), E('td', {}, [row.ver]), E('td', {}, [row.desc]), E('td', {}, [ins])]);
			});
			avTbl.innerHTML = '';
			if (!rows.length)
				avTbl.appendChild(E('tbody', {}, [E('tr', {}, [E('td', { 'colspan': '4', 'style': 'text-align:center;color:var(--ink-3);white-space:nowrap' }, [T('输入关键字后点「搜索」。', 'Enter a keyword and press Search.')])])]));
			else
				avTbl.appendChild(E('tbody', {}, [head].concat(body)));
			this.pagerAv.render(avPg, r);
		};
		this.pagerAv = td.makePager({ onChange: () => this.paintAv() });
		this.pagerAv.bindPager(avPg);

		const doSearch = () => {
			const kw = kwIn.value.trim();
			if (!kw) { avOut.textContent = T('请输入搜索关键字。', 'Enter a keyword first.'); return; }
			kwBtn.disabled = true;
			avOut.textContent = T('搜索中…', 'Searching…');
			renderAvail([]);
			callExec(['search', kw]).then(res => {
				kwBtn.disabled = false;
				avOut.textContent = '';
				const rows = String(res.stdout || '').split('\n').filter(Boolean).map(ln => {
					const m = /^(\S+)\s+-\s+(\S+)\s*-\s*(.*)$/.exec(ln.trim());
					return m ? { name: m[1], ver: m[2], desc: m[3] || '' } : null;
				}).filter(Boolean);
				renderAvail(rows);
				if (!rows.length)
					avOut.textContent = T('没有匹配的软件包。若刚切换软件源，先「保存并应用」刷新列表。', 'No matching packages. If the source was just switched, run Save & apply first.');
			});
		};
		kwBtn.addEventListener('click', doSearch);
		kwIn.addEventListener('keydown', ev => { if (ev.key == 'Enter') doSearch(); });

		/* ---------- 上传安装：本机 .ipk 分块上传到 /tmp，兼容性校验通过后 opkg 安装 ---------- */
		const upBtn = E('button', { 'class': 'btn' }, [T('上传安装', 'Upload & install')]);
		const upFile = E('input', { 'type': 'file', 'accept': '.ipk,.apk', 'style': 'display:none' });
		const putChunk = (name, b64) => callExec(['put', name, b64]);

		upBtn.addEventListener('click', () => { if (!upBtn.disabled) upFile.click(); });
		upFile.addEventListener('change', () => {
			const f = upFile.files && upFile.files[0];
			upFile.value = '';
			if (!f) return;
			const name = f.name.replace(/[^A-Za-z0-9._-]/g, '_');
			if (!/\.(ipk|apk)$/.test(name)) {
				avOut.textContent = T('仅支持 .ipk 应用包。', 'Only .ipk app packages are supported.');
				return;
			}
			upBtn.disabled = true;
			const reader = new FileReader();
			reader.onload = () => {
				const b64 = String(reader.result || '').split(',')[1] || '';
				if (!b64) {
					avOut.textContent = T('读取文件失败。', 'Failed to read the file.');
					upBtn.disabled = false;
					return;
				}
				const total = b64.length, chunk = 24000;
				let i = 0;
				const putNext = () => {
					if (i < total) {
						avOut.textContent = T(`正在上传 ${f.name}… ${Math.round(i / total * 100)}%`, `Uploading ${f.name}… ${Math.round(i / total * 100)}%`);
						putChunk(name, b64.slice(i, i + chunk)).then(r => {
							if ((r.code || 0) != 0)
								throw T('上传失败：', 'Upload failed: ') + String(r.stderr || r.stdout || '');
							i += chunk;
							putNext();
						}).catch(e => {
							avOut.textContent = String(e.message || e);
							upBtn.disabled = false;
						});
					}
					else {
						avOut.textContent = T('上传完成，正在校验与当前系统的兼容性…', 'Upload complete, checking compatibility…');
						callExec(['checkfile', name]).then(sr => {
							const out = String(sr.stdout || sr.stderr || '');
							const bad = /Collected errors|Cannot install package|cannot find dependency|incompatible with the architectures|Unknown architecture|Malformed package|No such file/i.test(out);
							if ((sr.code || 0) != 0 || bad || !/Installing\s/i.test(out)) {
								callExec(['discard', name]);
								const deps = [...new Set([...out.matchAll(/cannot find dependency\s+(\S+)/gi)].map(m => m[1]))];
								if (deps.length) {
									const line = deps.join('、');
									/* 自动把搜索框填成首个缺失依赖，方便用户先装依赖 */
									kwIn.value = deps[0];
									doSearch();
									throw T(`缺少依赖应用：${line}。请先在搜索框安装它们，再重新上传安装。`, `Missing dependencies: ${deps.join(', ')}. Install them via search above, then upload again.`);
								}
								throw T('校验未通过，已拒绝安装（当前系统无法安装该包）：\n', 'Compatibility check failed, install refused:\n') + out.trim();
							}
							avOut.textContent = T('兼容性校验通过，正在安装…', 'Compatibility check passed, installing…');
							return callExec(['installfile', name]).then(res => {
								const out = String(res.stdout || res.stderr || '').trim();
								avOut.textContent = out || T('完成', 'Done');
								if (/^Installed|is installed|Configuring/i.test(out))
									avOut.textContent += '\n' + T('已安装。若该应用带页面，入口已出现在「应用」导航中。', 'Installed. If the app ships pages, its entry is now in the Apps navigation.');
								loadInstalled();
							});
						}).catch(e => {
							avOut.textContent = String(e.message || e);
						}).finally(() => { upBtn.disabled = false; });
					}
				};
				putNext();
			};
			reader.readAsDataURL(f);
		});

		root.appendChild(E('section', { 'class': 'td-card td-sect' }, [
			E('h2', {}, [T('安装应用', 'Install apps')]),
			E('div', { 'class': 'net-grp', 'style': 'display:flex;gap:8px;align-items:center' }, [kwIn, kwBtn, upBtn, upFile]),
			avTbl,
			avPg,
			avOut
		]));

		return root;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
