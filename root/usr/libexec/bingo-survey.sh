#!/bin/sh
# Bingo 主题频谱分析页专用：输出指定 radio 的 survey dump + 当前信道信息（深度检测用）
# 仅接受 radio0/radio1（映射到 phy*-ap0），避免通过 file.exec 白名单执行任意 iw 子命令
case "$1" in
	radio0|phy0)
		DEV=phy0-ap0
		;;
	radio1|phy1)
		DEV=phy1-ap0
		;;
	*)
		exit 1
		;;
esac
iw dev "$DEV" survey dump 2>/dev/null
echo '===IWINFO==='
iw dev "$DEV" info 2>/dev/null | grep -E '\* channel|width|center1'
