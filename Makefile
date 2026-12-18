# SPDX-License-Identifier: Apache-2.0
#
# Bingo — an elegant, lightweight LuCI theme.
# Drop this directory into feeds/luci/themes/ (or package/) of an OpenWrt
# buildroot / SDK and select it under LuCI -> Themes.

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-theme-bingo
PKG_VERSION:=1.0.21
PKG_RELEASE:=153

LUCI_TITLE:=Bingo — an elegant, lightweight LuCI theme
LUCI_DESCRIPTION:=A calm, card based LuCI theme with five palettes, light/dark mode, \
	a friendly home dashboard and grouped navigation. Built for OpenWrt 23.05+ (ucode LuCI).
LUCI_DEPENDS:=+luci-base +gawk +kmod-br-netfilter +kmod-nft-connlimit
LUCI_PKGARCH:=all

# JS 原样发布（buildroot 的 jsmin 会误读部分正则字面量）。
# CSS 由 scripts/minify-css.py 安全压缩（见文件末尾 override CssTidy）——
# buildroot 的 csstidy 会毁 @container / color-mix() / :has()，故禁用之。
LUCI_MINIFY_CSS:=0
LUCI_MINIFY_JS:=0

PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=itsmaiGe <https://github.com/itsmaiGe>

define Package/luci-theme-bingo/conffiles
/etc/config/bingo
endef


define Package/luci-theme-bingo/postinst
#!/bin/sh
# ipk 装包会丢 root/ 下脚本的执行位：init.d 脚本不可执行则开机服务全不启动
# （保活定时不会注册——出厂固件级故障）；libexec/lib/netifd 同理。
# 注意时序（20261209 归因）：本脚本由 default_postinst 在 uci-defaults
# 执行并删除之后调用，/etc/uci-defaults/*bingo* 必然无匹配——glob 落空
# 会让 chmod 退出码为 1（2>/dev/null 只藏报错不藏退出码）→ opkg 报
# "postinst returned 1"。故此处不再 chmod uci-defaults（首次开机的执行位
# 兜底由 99-bingo-exec-fix 在 uci-defaults 执行阶段负责），并显式 exit 0。
[ -n "$${IPKG_INSTROOT}" ] || chmod 755 \
	/usr/libexec/bingo-*.sh \
	/etc/init.d/bingo-* \
	/lib/netifd/proto/openvpn.sh \
	/lib/netifd/openvpn-up.sh 2>/dev/null
exit 0
endef

define Package/luci-theme-bingo/postrm
#!/bin/sh
[ "$$1" = upgrade ] && exit 0
[ -n "$${IPKG_INSTROOT}" ] || {
	uci -q delete luci.themes.Bingo
	[ "$$(uci -q get luci.main.mediaurlbase)" = "/luci-static/bingo" ] && \
		uci -q set luci.main.mediaurlbase=/luci-static/bootstrap
	uci commit luci
	rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/
}
endef

include $(TOPDIR)/feeds/luci/luci.mk

# 覆盖 luci.mk 的 CssTidy 宏：改用 scripts/minify-css.py 安全压缩（csstidy 会毁现代语法）。
# 关键：luci.mk 第 355 行在 include 时就会 $(eval $(call BuildPackage,...)) 一次，彼时 CssTidy
# 仍是 "does not support"（LUCI_MINIFY_CSS:=0 走 else 分支）。故 override 后必须再 eval 一次
# BuildPackage，让 Package/install 里的 $(call CssTidy,...) 捕获本宏新值（后 eval 覆盖前 eval）。
define CssTidy
	find $(1) -type f -name '*.css' | while read src; do \
		python3 $(CURDIR)/scripts/minify-css.py "$$$$src"; \
	done
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
