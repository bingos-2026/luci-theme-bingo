#!/bin/sh
# WiFi 温度：遍历 mtwifi AP iface（ra*/rax*），取 iwpriv stat 的 CurrentTemperature（°C）
# 输出所有 AP 中的最高温整数；无输出（mac80211 栈/驱动不支持）输出空行，前端显示「—」。
max=0
for if in /sys/class/net/ra[0-9]* /sys/class/net/rax[0-9]*; do
	[ -d "$if" ] || continue
	t=$(iwpriv "${if##*/}" stat 2>/dev/null | grep -oE 'CurrentTemperature[[:space:]]*= *[0-9]+' | grep -oE '[0-9]+')
	[ -n "$t" ] && [ "$t" -gt "$max" ] && max=$t
done
echo "$max"
exit 0
