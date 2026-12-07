#!/bin/sh
# Tailscale 管理助手：安装检测 / 状态 / 连接 / 断开 / 退出登录 / 服务启停。
# 应用页（admin/bingo/tailscale）与导航条件显示共用；acl.d 白名单放行本脚本。
# 用法: bingo-tailscale.sh installed|status|up|down|logout|enable|disable

TS=/usr/sbin/tailscale
INIT=/etc/init.d/tailscale

CONF=tailscale
SID=ts

# 组装 tailscale up 参数（uci tailscale.ts 配置 → 命令行），输出一行
up_args() {
	local r=""
	local dns="$(uci -q get $CONF.$SID.acceptdns || echo 0)"
	r="$r --accept-dns=$([ "$dns" = "1" ] && echo true || echo false)"
	local host="$(uci -q get $CONF.$SID.hostname)"
	[ -n "$host" ] && r="$r --hostname=$host"
	local routes="$(uci -q get $CONF.$SID.routes)"
	[ -n "$routes" ] && r="$r --advertise-routes=$routes"
	[ "$(uci -q get $CONF.$SID.exitnode || echo 0)" = "1" ] && r="$r --advertise-exit-node"
	[ "$(uci -q get $CONF.$SID.acceptroutes || echo 0)" = "1" ] && r="$r --accept-routes"
	printf '%s' "$r"
}

get() {
	if ! have; then
		echo "installed=no"
		return
	fi
	echo "hostname=$(uci -q get $CONF.$SID.hostname || true)"
	echo "routes=$(uci -q get $CONF.$SID.routes || true)"
	echo "exitnode=$(uci -q get $CONF.$SID.exitnode || echo 0)"
	echo "acceptroutes=$(uci -q get $CONF.$SID.acceptroutes || echo 0)"
	echo "acceptdns=$(uci -q get $CONF.$SID.acceptdns || echo 0)"
}

# set <field> <value>：保存配置参数（uci tailscale.ts），逐对传递
savecfg() {
	local f="$2" v="$3"
	[ -n "$f" ] || { echo "missing field"; exit 1; }
	case "$f" in
	hostname) v="$(printf '%s' "$v" | tr -cd 'A-Za-z0-9._-')"; [ -n "$v" ] || v="";;
	routes)
		# 网段校验：逗号分隔 CIDR 列表，允许为空
		local ok=1 out="" seg
		IFS=','; for seg in $v; do
			[ -n "$seg" ] || continue
			printf '%s' "$seg" | grep -qE '^(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])){3}/(3[0-2]|[12]?[0-9])$' || ok=0
			out="${out:+$out,}$seg"
		done; unset IFS
		[ "$ok" = "1" ] || { echo "invalid routes"; exit 1; }
		v="$out";;
	exitnode|acceptroutes|acceptdns) [ "$v" = "1" ] && v="1" || v="0";;
	*) echo "bad field"; exit 1;;
	esac
	uci -q get $CONF.$SID >/dev/null 2>&1 || { uci -q set $CONF.$SID=tsconfig 2>/dev/null || { echo "uci section create failed"; exit 1; }; }
	if [ -n "$v" ]; then uci set $CONF.$SID.$f="$v"; else uci -q delete $CONF.$SID.$f 2>/dev/null; fi
	uci commit $CONF
	echo OK
}

have() {
	# 安装检测：二进制在场即视为已安装（依赖 opkg 装好后的 /usr/bin/tailscale）
	[ -x "$TS" ] && return 0
	return 1
}

case "$1" in
installed)
	have && echo yes || echo no
	;;
get)
	get
	;;
set)
	savecfg "$@"
	;;
status)
	if ! have; then
		echo "installed=no"
		exit 0
	fi
	echo "installed=yes"
	if "$INIT" running >/dev/null 2>&1; then
		echo "running=1"
	else
		echo "running=0"
	fi
	# 登录态：ip -4 有输出=已登录拿到 Tailscale 地址；status 首行兜底描述
	ip="$("$TS" ip -4 2>/dev/null | head -n1)"
	echo "ip=${ip:-}"
	echo "state=$("$TS" status 2>/dev/null | head -n1 | cut -c1-120)"
	echo "version=$("$TS" version 2>/dev/null | head -n1)"
	;;
up)
	# 连接：确保服务在跑，再 tailscale up（未登录时输出认证 URL）。
	# busybox 无 timeout applet：后台执行，URL 落 /tmp 后轮询读取，登录由 tailscaled 异步完成。
	have || { echo "tailscale not installed"; exit 1; }
	"$INIT" enabled >/dev/null 2>&1 || "$INIT" enable >/dev/null 2>&1
	"$INIT" running >/dev/null 2>&1 || "$INIT" start >/dev/null 2>&1
	sleep 1
	rm -f /tmp/bingo_ts_up.out
	( "$TS" up $(up_args) >/tmp/bingo_ts_up.out 2>&1 & )
	# 最多等 8 秒：拿到认证 URL 或完成输出即返回；登录动作由 tailscaled 在后台继续
	i=0 url=""
	while [ $i -lt 8 ]; do
		sleep 1
		url="$(grep -o 'https://login\.tailscale\.com/[a-zA-Z0-9/._-]*' /tmp/bingo_ts_up.out 2>/dev/null | head -n1)"
		[ -n "$url" ] && break
		# 已登录的快速路径：up 直接成功返回（输出非空且含成功字样）
		grep -qiE 'Success|Logged in' /tmp/bingo_ts_up.out 2>/dev/null && break
		i=$((i + 1))
	done
	[ -n "$url" ] && echo "url=$url"
	grep -v 'https://login\.tailscale\.com/' /tmp/bingo_ts_up.out 2>/dev/null | tail -5
	rm -f /tmp/bingo_ts_up.out
	;;
down)
	have || exit 1
	"$TS" down 2>&1 | tail -3
	;;
logout)
	have || exit 1
	"$TS" logout 2>&1 | tail -3
	;;
disable)
	"$INIT" disable >/dev/null 2>&1
	"$INIT" stop >/dev/null 2>&1
	echo OK
	;;
enable)
	"$INIT" enable >/dev/null 2>&1
	"$INIT" start >/dev/null 2>&1
	echo OK
	;;
*)
	echo "usage: $0 installed|status|up|down|logout|enable|disable"
	exit 1
	;;
esac
