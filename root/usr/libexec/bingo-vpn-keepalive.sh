#!/bin/sh
# bingo-vpn-keepalive：VPN 断联自动重拨 watchdog（由 crontab 每分钟调用）。
# 开关：uci network.vpn.auto_reconnect（1=开启）。VPN 接口不存在时直接退出。
[ "$(uci -q get network.vpn.auto_reconnect)" = "1" ] || exit 0

UP="$(ubus -S call network.interface.vpn status 2>/dev/null)"
[ "$UP" != "" ] || exit 0
echo "$UP" | grep -q '"up": true' && exit 0

# 冷却保护：连接建立期 up 也是 false，5 分钟内不重复 ifup，避免打断正在协商的连接
# OpenVPN 特例：openvpn 进程存活时自身会持续重试（UDP 无连接），watchdog ifup 反而
# 会杀进程重置重试——故进程在即视为在协商，直接跳过（与 5 分钟冷却无关）。
[ "$(uci -q get network.vpn.proto)" = "openvpn" ] && pidof openvpn >/dev/null && exit 0
LOCK=/tmp/bingo-vpn-ka.last
NOW=$(date +%s)
LAST=$(cat "$LOCK" 2>/dev/null || echo 0)
[ $((NOW - LAST)) -lt 300 ] && exit 0
echo "$NOW" > "$LOCK"

logger -t bingo-vpn-keepalive "VPN down, auto reconnecting"
ifup vpn
exit 0
