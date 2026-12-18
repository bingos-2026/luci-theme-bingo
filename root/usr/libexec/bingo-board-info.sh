#!/bin/sh
# 硬件标称容量（DTS 数据源，20261218 用户定案：根据 DTS 自动适配，不写死、不猜测）：
#   flash = flash 节点 nand-chip-size 自定义属性（/bits/ 64，大端 8 字节）
#   mem   = memory 节点 reg 的 size 段（本平台 #address-cells/#size-cells=2，reg 16 字节，末 8 字节为 64 位 size）
# 输出两行「flash <bytes>」「mem <bytes>」；DT 无对应属性时输出 0（前端显示「—」，绝不猜测）。

hex2dec() { printf '%d' "0x$1" 2>/dev/null || echo 0; }

# flash：优先精确路径（MT7981 snfi），兜底全树搜 nand-chip-size（适配其它机型的节点布局）
f=/sys/firmware/devicetree/base/soc/spi@1100a000/flash@0/nand-chip-size
[ -s "$f" ] || f=$(find /sys/firmware/devicetree/base -name nand-chip-size 2>/dev/null | head -1)
if [ -s "$f" ]; then
	flash=$(hexdump -v -e '1/1 "%02x"' "$f" | tail -c 16 | tr -d '\n')
	flash=$(hex2dec "$flash")
else
	flash=0
fi

# mem：DT 根下 memory 节点（memory@<addr>），reg 末 16 个 hex 字符 = 64 位 size
m=$(find /sys/firmware/devicetree/base -maxdepth 1 -name 'memory*' 2>/dev/null | head -1)/reg
if [ -s "$m" ]; then
	mem=$(hexdump -v -e '1/1 "%02x"' "$m" | tail -c 16 | tr -d '\n')
	mem=$(hex2dec "$mem")
else
	mem=0
fi

echo "flash $flash"
echo "mem $mem"
exit 0
