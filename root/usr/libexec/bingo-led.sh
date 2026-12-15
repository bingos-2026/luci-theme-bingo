#!/bin/sh
# 指示灯网络检测（WR3000K_V2 三色状态灯 green:status / blue:status / red:status，双色机兼容）
# 规则：检测地址（默认 3 个国内公共地址）全部 ping 不通 → 红灯；任一恢复 → 蓝灯；开关关闭 → 熄灭
# 数据面：后台 loop 持续检测互联网，结果写入 /tmp/bingo-led.result（key=value 行），页面直接 fs.read 读取。
STATE=/tmp/bingo-led.state
RESULT=/tmp/bingo-led.result
BLUE=/sys/class/leds/blue\:status/brightness
RED=/sys/class/leds/red\:status/brightness
# 三色机（WR3000K_V2 等）：green:status 在位时走三色规则——通网绿常亮、不通红常亮、蓝灯不参与
GREEN=/sys/class/leds/green\:status/brightness

# 区域判定：时区为中国 → CN（国内地址），否则 → INTL（国际地址）
region() {
	local tz
	tz="$(uci -q get system.@system[0].timezone) $(uci -q get system.@system[0].zonename)"
	case "$tz" in
		*CST-8*|*Beijing*|*Shanghai*|*Chongqing*|*Urumqi*|*Asia/Shanghai*|*Hongkong*|*Asia/Hong_Kong*) echo CN ;;
		*) echo INTL ;;
	esac
}

def_addrs() {
	[ "$(region)" = "CN" ] && echo "223.5.5.5 119.29.29.29 www.jd.com" || echo "8.8.8.8 1.1.1.1 www.google.com"
}

enabled() { uci -q get bingo.led.enabled || echo 1; }

addrs() {
	local a1 a2 a3
	a1=$(uci -q get bingo.led.addr1)
	a2=$(uci -q get bingo.led.addr2)
	a3=$(uci -q get bingo.led.addr3)
	if [ -n "$a1$a2$a3" ]; then
		echo "$a1 $a2 $a3"
	else
		def_addrs
	fi
}

# 灯型：green:status 在位=三色机(green)，否则双色机(blue)——结果文件写入 led= 供页面文案分支
led_mode() { [ -e "$GREEN" ] && echo green || echo blue; }

set_led() { # ok|fail|off
	echo "$1" > "$STATE" 2>/dev/null
	if [ -e "$GREEN" ]; then
		# 三色机：绿=通网，红=不通，蓝熄灭
		case "$1" in
			ok)   echo 1 > "$GREEN"; echo 0 > "$RED"; echo 0 > "$BLUE" ;;
			fail) echo 0 > "$GREEN"; echo 1 > "$RED"; echo 0 > "$BLUE" ;;
			off)  echo 0 > "$GREEN"; echo 0 > "$RED"; echo 0 > "$BLUE" ;;
		esac
	else
		# 双色机：蓝=通网，红=不通
		case "$1" in
			ok)   echo 0 > "$RED"; echo 1 > "$BLUE" ;;
			fail) echo 1 > "$RED"; echo 0 > "$BLUE" ;;
			off)  echo 0 > "$RED"; echo 0 > "$BLUE" ;;
		esac
	fi
}

# 检测全部地址并写结果文件（页面 fs.read 的唯一数据源）
check() {
	local a i=1 st overall=fail
	{
		echo "enabled=$(enabled)"
		echo "region=$(region)"
		echo "time=$(date +%s)"
		for a in $(addrs); do
			if ping -c1 -W2 "$a" >/dev/null 2>&1; then
				st=ok; overall=ok
			else
				st=fail
			fi
			echo "addr$i=$a"
			echo "addr${i}_state=$st"
			i=$((i+1))
		done
		echo "led=$(led_mode)"
		echo "state=$overall"
	} > "$RESULT"
	set_led "$overall"
}

# 关闭态：写结果文件（state=off，各地址未检测）
off() {
	local a i=1
	{
		echo "enabled=$(enabled)"
		echo "region=$(region)"
		echo "time=$(date +%s)"
		for a in $(addrs); do
			echo "addr$i=$a"
			echo "addr${i}_state=-"
			i=$((i+1))
		done
		echo "led=$(led_mode)"
		echo "state=off"
	} > "$RESULT"
	set_led off
}

case "$1" in
	status)
		[ -f "$RESULT" ] && cat "$RESULT" || { echo "enabled=$(enabled)"; echo "region=$(region)"; echo "state=off"; }
		;;
	set) # set <0|1> [addr1 addr2 addr3]
		[ -z "$(uci -q get bingo.led)" ] && uci set bingo.led=led
		uci set bingo.led.enabled="$2"
		if [ -n "$3" ]; then
			uci set bingo.led.addr1="$3"
			uci set bingo.led.addr2="$4"
			uci set bingo.led.addr3="$5"
		fi
		uci commit bingo
		if [ "$2" = "1" ]; then
			/etc/init.d/bingo-led restart
		else
			/etc/init.d/bingo-led stop 2>/dev/null
			off
		fi
		;;
	loop)
		check
		while :; do check; sleep 10; done ;;
	check)
		check ;;
	off)
		off ;;
	*)
		echo "usage: $0 status|set <0|1> [addr1 addr2 addr3]|loop|check|off"
		;;
esac
