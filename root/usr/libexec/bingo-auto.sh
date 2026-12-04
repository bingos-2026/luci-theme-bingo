#!/bin/sh
# Bingo 频谱自动优化：对 radio0/radio1 逐信道 CSA 切换采样空口占用率，
# 选择占用率最低的可用信道写入 uci 并 wifi reload 应用。
# 由 /etc/init.d/bingo-auto 按用户设定时间经 crontab 调度。

LOCK=/tmp/bingo_auto.lock
exec 9>"$LOCK" || exit 1
flock -n 9 || exit 0	# 已有实例在跑则跳过本次

log_run() {
	uci -q set bingo.specauto.last="$1"
	uci -q commit bingo
}

TS="$(date '+%Y-%m-%d %H:%M')"
# 确保 specauto 具名段存在（uci set option 需要已存在的 section）
uci -q get bingo.specauto >/dev/null 2>&1 || { uci set bingo.specauto=specauto; uci -q commit bingo; }
RESULT=""

for R in radio0 radio1; do
	case "$R" in
		radio0) DEV=phy0-ap0; VHT=false ;;
		radio1) DEV=phy1-ap0; VHT=true ;;
	esac
	ST="$(ubus call hostapd.$DEV get_status 2>/dev/null)"
	echo "$ST" | grep -q ENABLED || continue

	ORIGC_NUM="$(iw dev "$DEV" info 2>/dev/null | sed -n 's/.*channel \([0-9][0-9]*\) (\([0-9][0-9]*\) MHz).*/\1|\2/p')"
	[ -n "$ORIGC_NUM" ] || continue
	ORIGF="${ORIGC_NUM##*|}"

	# 采样窗口：目标信道的 survey active/busy（iw 输出为 TAB 分隔，按字段取值）
	sv_block() {
		iw dev "$DEV" survey dump 2>/dev/null | awk -v f="$1" '
			$1 == "frequency:" && $2 == f { on = 1 }
			on && $1 == "channel" && $2 == "active" { act = $4 }
			on && $1 == "channel" && $2 == "busy"   { print act, $4; exit }
		'
	}

	BESTC=""; BESTU=""
	# DFS/受限信道排除名单（freqlist restricted 标志，跟随国家代码）
	RESTR="$(ubus call iwinfo freqlist "{\"device\":\"$R\"}" 2>/dev/null | awk '
		/"channel":/ { ch = $2; gsub(/[^0-9]/, "", ch) }
		/"restricted": true/ { print ch }
	')"
	# 信道枚举：iw phy 输出，跳过 no IR / radar / disabled 的信道（跟随国家代码）
	CHANS="$(iw phy "$(echo "$DEV" | sed 's/-ap0//')" channels | awk '
		/^	\* [0-9]+ MHz \[/ {
			if (ch != "" && !skip) print ch "|" mhz;
			mhz = $2; c = $4; sub(/^\[/, "", c); sub(/\].*/, "", c); ch = c; skip = 0; next
		}
		/no IR|radar|disabled|Disabled/ { if (ch != "") skip = 1 }
		END { if (ch != "" && !skip) print ch "|" mhz }
	')"

	for CM in $CHANS; do
		C="${CM%%|*}"; F="${CM##*|}"
		[ "$F" = "$ORIGF" ] && continue
		case " $RESTR " in *" $C "*) continue ;; esac	# DFS/受限信道不参与自动优化
		PRE="$(sv_block "$F")"
		ubus call "hostapd.$DEV" switch_chan \
			"{\"freq\":$F,\"bcn_count\":5,\"center_freq1\":$F,\"bandwidth\":20,\"ht\":true,\"vht\":$VHT,\"he\":true,\"block_tx\":false,\"force\":false}" >/dev/null 2>&1
		sleep 2
		POST="$(sv_block "$F")"
		U="$(printf '%s\n%s\n' "$PRE" "$POST" | awk '
			NR == 1 { split($0, a, " ") }
			NR == 2 {
				split($0, b, " ");
				da = b[1] - a[1]; db = b[2] - a[2];
				if (da < 800) { da = b[1]; db = b[2] }	# 切换后计数器清零，整窗即本次驻留
				if (da >= 800) { u = db / da * 100; if (u > 100) u = 100; printf "%.0f", u }
			}
		')"
		[ -n "$U" ] || continue
		if [ -z "$BESTU" ] || [ "$U" -lt "$BESTU" ]; then BESTU="$U"; BESTC="$C"; fi
	done

	# 还原：CSA 切回原信道，随后统一 wifi reload 应用 uci
	ORIGW="$(iw dev "$DEV" info 2>/dev/null | sed -n 's/.*width: \([0-9][0-9]*\) MHz.*/\1/p')"
	ORIGC="$(iw dev "$DEV" info 2>/dev/null | sed -n 's/.*center1: \([0-9][0-9]*\) MHz.*/\1/p')"
	[ -n "$ORIGW" ] || ORIGW=20
	[ -n "$ORIGC" ] || ORIGC="$ORIGF"
	eval "O${R#radio}_F=$ORIGF; O${R#radio}_W=$ORIGW; O${R#radio}_C=$ORIGC"
	ubus call "hostapd.$DEV" switch_chan \
		"{\"freq\":$ORIGF,\"bcn_count\":5,\"center_freq1\":$ORIGC,\"bandwidth\":$ORIGW,\"ht\":true,\"vht\":$VHT,\"he\":true,\"block_tx\":false,\"force\":false}" >/dev/null 2>&1

	if [ -n "$BESTC" ]; then
		uci set wireless.$R.channel="$BESTC"
		RESULT="$RESULT $R→信道$BESTC(${BESTU}%)"
	fi
done

if [ -n "$RESULT" ]; then
	uci commit wireless
fi
sleep 1
wifi reload
sleep 8

# 终验：确保两个 radio 都回到无线配置信道（uci 为 auto 则回到进入时信道），否则强制 CSA 纠偏
for R in radio0 radio1; do
	case "$R" in
		radio0) DEV=phy0-ap0; VHT=false ;;
		radio1) DEV=phy1-ap0; VHT=true ;;
	esac
	eval "OF=\$O${R#radio}_F; OW=\$O${R#radio}_W; OC=\$O${R#radio}_C"
	[ -n "$OF" ] || continue
	UCH="$(uci -q get wireless.$R.channel)"
	case "$UCH" in
		''|auto) TF="$OF" ;;
		*) TF="$(awk -v c="$UCH" -v g5="$([ "$R" = radio1 ] && echo 1 || echo 0)" 'BEGIN { print (g5 ? 5000 : 2407) + 5 * c }')" ;;
	esac
	CURF="$(iw dev "$DEV" info 2>/dev/null | sed -n 's/.*channel [0-9][0-9]* (\([0-9][0-9]*\) MHz).*/\1/p')"
	if [ "$CURF" != "$TF" ]; then
		ubus call "hostapd.$DEV" switch_chan \
			"{\"freq\":$TF,\"bcn_count\":5,\"center_freq1\":$OC,\"bandwidth\":$OW,\"ht\":true,\"vht\":$VHT,\"he\":true,\"block_tx\":false,\"force\":false}" >/dev/null 2>&1
		sleep 2
	fi
done

log_run "$TS$RESULT"
