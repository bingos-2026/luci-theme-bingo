#!/bin/sh
# Remove Bingo and switch LuCI back to Bootstrap.
#   wget -qO- https://raw.githubusercontent.com/bingos-2026/luci-theme-bingo/main/uninstall.sh | sh

if command -v opkg >/dev/null 2>&1 && opkg status luci-theme-bingo | grep -q '^Status: .* installed'; then
	opkg remove luci-theme-bingo
elif command -v apk >/dev/null 2>&1 && apk info -e luci-theme-bingo >/dev/null 2>&1; then
	apk del luci-theme-bingo
else
	# copied in by the 1.0.x installer on OpenWrt 25.x
	rm -rf /www/luci-static/bingo /www/luci-static/resources/bingo /www/luci-static/resources/view/bingo \
		/usr/share/ucode/luci/template/themes/bingo
	rm -f /www/luci-static/resources/menu-bingo.js /usr/share/luci/menu.d/luci-theme-bingo.json \
		/usr/share/rpcd/acl.d/luci-theme-bingo.json /etc/uci-defaults/30_luci-theme-bingo
	uci -q delete luci.themes.Bingo
	[ "$(uci -q get luci.main.mediaurlbase)" = "/luci-static/bingo" ] && uci set luci.main.mediaurlbase=/luci-static/bootstrap
	uci commit luci
	/etc/init.d/rpcd reload >/dev/null 2>&1
fi

rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/
echo "Bingo 已卸载，界面已切回 Bootstrap。设置文件 /etc/config/bingo 保留，可手动删除。"
