#!/bin/sh
# 每物理端口连接时长守护：轮询 carrier，down→up 记录 link-up 时间戳
# 状态文件 /tmp/bingo-port-link，格式「port=epoch」行（epoch=link-up 秒，0=当前 down）
# 由 /etc/init.d/bingo-port-link 以 start-stop-daemon 常驻（loop 模式）
STATE=/tmp/bingo-port-link
POLL=2

# 端口发现：wan + lan1..lanN（DSA 物理口；wan 为符号链接但 carrier 可读）
ports() {
	ls /sys/class/net/ 2>/dev/null | grep -E '^(wan|lan[0-9]+)$' | sort
}

carrier() {
	cat "/sys/class/net/$1/carrier" 2>/dev/null || echo 0
}

loop() {
	# 首次初始化：启动时已 up 的口以「启动时刻」为 link-up 起点（内核不记录插线时间，此为近似）
	local boot now prev p c tmp
	boot=$(date +%s)
	: > "$STATE"
	for p in $(ports); do
		c=$(carrier "$p")
		[ "$c" = "1" ] && echo "$p=$boot" >> "$STATE" || echo "$p=0" >> "$STATE"
	done

	while :; do
		tmp="$STATE.tmp"
		: > "$tmp"
		for p in $(ports); do
			c=$(carrier "$p")
			prev=$(sed -n "s/^$p=//p" "$STATE" 2>/dev/null | tail -1)
			[ -z "$prev" ] && prev=0
			if [ "$c" = "1" ]; then
				# down→up：记录此刻为 link-up 时间戳；保持 up：沿用旧时间戳
				[ "$prev" = "0" ] && echo "$p=$(date +%s)" >> "$tmp" || echo "$p=$prev" >> "$tmp"
			else
				echo "$p=0" >> "$tmp"
			fi
		done
		mv "$tmp" "$STATE"
		sleep "$POLL"
	done
}

case "$1" in
	loop) loop ;;
	*) echo "usage: $0 loop" ;;
esac
