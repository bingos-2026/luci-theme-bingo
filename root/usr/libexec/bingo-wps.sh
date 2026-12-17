#!/bin/sh
# BingoOS WPS helper —— mtwifi 栈专属（WR3000K_V2 等闭源驱动机型）。
# 数据面定案（20261217 侦察）：mtwifi 栈 uci wireless 无 WSC 通路；dat 为 wifi-profile
# 静态文件（b0=2.4G / b1=5G，驱动开机加载）；iwpriv set WscConfMode 运行时立即生效。
# 故持久 = sed dat，立即 = iwpriv set，二者由本脚本双写保证一致。
# mac80211 栈不走本脚本（view 按 wifi-device type 分流，走 ubus hostapd wps_start）。
# usage: bingo-wps.sh status
#        bingo-wps.sh on|off <2g|5g>
#        bingo-wps.sh pbc   <2g|5g>

B0=/etc/wireless/mediatek/mt7981.dbdc.b0.dat
B1=/etc/wireless/mediatek/mt7981.dbdc.b1.dat

# band → (dat, iwpriv 物理接口)。ra0=2.4G / rax0=5G 为 mtwifi 惯例命名。
band_pair() {
	case "$1" in
		2g) echo "$B0 ra0" ;;
		5g) echo "$B1 rax0" ;;
		*)  echo "" ;;
	esac
}

get_conf() {
	grep -o "^WscConfMode=[0-9]*" "$1" | cut -d= -f2
}

# $1=band $2=值：dat 持久写 + iwpriv runtime 立即生效（双写）
set_conf() {
	local pair dat ifc
	pair=$(band_pair "$1") || return 1
	dat=${pair% *}; ifc=${pair#* }
	sed -i "s/^WscConfMode=[0-9]*/WscConfMode=$2/" "$dat"
	iwpriv "$ifc" set WscConfMode="$2" >/dev/null 2>&1
	return 0
}

case "$1" in
	status)
		for b in 2g 5g; do
			pair=$(band_pair "$b"); dat=${pair% *}
			echo "$b=$(get_conf "$dat")"
		done
		;;
	on)
		set_conf "$2" 7 && echo ok
		;;
	off)
		set_conf "$2" 0 && echo ok
		;;
	pbc)
		pair=$(band_pair "$2")
		[ -n "$pair" ] || { echo "bad-band"; exit 2; }
		dat=${pair% *}; ifc=${pair#* }
		cur=$(get_conf "$dat")
		[ "$cur" = "0" ] && { echo "wps-off"; exit 3; }
		# PBC：WscMode=2（1=PIN 2=PBC，源码 ap_cfg.c Set_AP_WscMode_Proc/WscGetConf 定案）
		iwpriv "$ifc" set WscMode=2 >/dev/null 2>&1
		iwpriv "$ifc" set WscGetConf=1 >/dev/null 2>&1
		echo ok
		;;
	*)
		echo "usage: $0 status | on|off <2g|5g> | pbc <2g|5g>"
		exit 1
		;;
esac
