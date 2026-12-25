		/* 被管锁（WAP 线定案：被 AC 管理后整页锁定；helper 仅 WAP 线 common.js 导出，防御式调用保持双线同源） */
		if (td.managedLock) td.managedLock();

		/* 首页「设置 ›」深链：#td-band-2g → 主人卡；#wifi-tab-guest → 切到访客卡 */