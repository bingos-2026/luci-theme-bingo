#!/bin/sh
# 「定时与启动」「重启」子页数据面 helper：启动项开关（关键服务锁保护）、定时重启（uci+crontab）、立即重启
# 子命令：list | toggle <名> <on|off> | rebootset <en> <mode> <hour> <minute> <day> | rebootnow
# mode: day=每天 week=每周 month=每月；day 在 week 模式下为星期 1-7（1=周一），month 模式下为 1-28 号
LOCKED='firewall network dnsmasq odhcpd uhttpd dropbear rpcd system ubus log boot urandom_seed'
CRON=/etc/crontabs/root

is_locked() {
	for l in $LOCKED; do [ "$1" = "$l" ] && return 0; done
	return 1
}

case "$1" in
list)
	# 启动项：<名> <on|off> <0|1 是否锁保护>
	echo "===STARTUP==="
	for i in /etc/init.d/*; do
		n=$(basename "$i")
		[ -x "$i" ] || continue
		st=off
		"$i" enabled >/dev/null 2>&1 && st=on
		lk=0
		is_locked "$n" && lk=1
		echo "$n $st $lk"
	done
	# 定时重启：en mode hour minute day
	mode=$(uci -q get bingo.reboot.mode || echo day)
	echo "===REBOOT==="
	echo "$(uci -q get bingo.reboot.enabled || echo 0) $mode $(uci -q get bingo.reboot.hour || echo 3) $(uci -q get bingo.reboot.minute || echo 0) $(uci -q get bingo.reboot.day || echo 1)"
	;;
toggle)
	# 启用/禁用启动项：toggle <名> <on|off>
	n=$(printf '%s' "$2" | tr -cd 'A-Za-z0-9._-')
	[ -x "/etc/init.d/$n" ] || { echo 'no such service'; exit 1; }
	is_locked "$n" && { echo 'locked'; exit 1; }
	if [ "$3" = "on" ]; then /etc/init.d/"$n" enable; else /etc/init.d/"$n" disable; fi
	echo "OK $n $3"
	;;
rebootset)
	# 定时重启：rebootset <0|1> <day|week|month> <小时0-23> <分钟0-59> <day:周1-7|月1-28>
	en="$2"; mode="$3"; h="$4"; m="$5"; d="$6"
	case "$mode" in day|week|month) ;; *) echo 'bad mode'; exit 1 ;; esac
	case "$h$m$d" in *[!0-9]*) echo 'bad time'; exit 1 ;; esac
	[ "$h" -ge 0 ] && [ "$h" -le 23 ] && [ "$m" -ge 0 ] && [ "$m" -le 59 ] || { echo 'bad time'; exit 1; }
	if [ "$mode" = "week" ]; then
		[ "$d" -ge 1 ] && [ "$d" -le 7 ] || { echo 'bad day'; exit 1; }
	elif [ "$mode" = "month" ]; then
		[ "$d" -ge 1 ] && [ "$d" -le 28 ] || { echo 'bad day'; exit 1; }
	else
		d=0
	fi
	uci -q set bingo.reboot=bgreboot
	uci -q set bingo.reboot.enabled="$en"
	uci -q set bingo.reboot.mode="$mode"
	uci -q set bingo.reboot.hour="$h"
	uci -q set bingo.reboot.minute="$m"
	uci -q set bingo.reboot.day="$d"
	uci -q commit bingo
	# 重写 crontab 中带 bingo-reboot 标记的行
	tmp="/tmp/cron.$$"
	grep -v bingo-reboot "$CRON" > "$tmp" 2>/dev/null || : > "$tmp"
	if [ "$en" = "1" ]; then
		case "$mode" in
		week)  echo "$m $h * * $d /sbin/reboot # bingo-reboot" >> "$tmp" ;;
		month) echo "$m $h $d * * /sbin/reboot # bingo-reboot" >> "$tmp" ;;
		*)     echo "$m $h * * * /sbin/reboot # bingo-reboot" >> "$tmp" ;;
		esac
	fi
	cp "$tmp" "$CRON" && rm -f "$tmp"
	/etc/init.d/cron restart
	echo "OK en=$en mode=$mode at=$h:$m day=$d"
	;;
rebootnow)
	# 立即重启（UI 已二次确认）
	sync
	reboot
	echo OK
	;;
*)
	echo 'usage: list | toggle <名> <on|off> | rebootset <en> <mode> <hour> <minute> <day> | rebootnow'
	exit 1
	;;
esac
