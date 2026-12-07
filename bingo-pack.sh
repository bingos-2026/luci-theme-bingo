#!/bin/sh
# BingOS 整机出包脚本（20261207 用户定案）
# 固件版本名：BingOS_WR_V<yyyyMMddHHmm>（X=年月日时分，12 位，打包时间）
# 生效位置（同源，改 /etc/openwrt_release 一处即全同步）：
#   1) 主题总览-路由器状态卡（home.js ← ubus system board release.description）
#   2) 系统-状态页固件版本行（status/include/10_system.js，同源）
#   3) 镜像文件名 BingOS_WR_V<时间>-<设备名>-factory/sysupgrade.bin
# 用法：
#   scripts/bingo-pack.sh            # 写版本 + 重编 base-files + 全量编译 + 改名拷贝
#   scripts/bingo-pack.sh --no-build # 只写版本 + 重编 base-files（不跑整机编译/拷贝）
#   scripts/bingo-pack.sh --pack-only <时间戳>  # 只拷贝改名（配上次构建用，一般不用）
# 注：版本写入临时生效（打包后还原模板），构建树 git 不留 diff（build_dir root.*
#     不可 rm——还原只改 files/ 模板，不影响已编好的 rootfs）。

set -e
TOPD=$(cd "$(dirname "$0")/.." && pwd)
cd "$TOPD"

MODE=$1
STAMP_FILE="$TOPD/.bingo-pack-stamp"

# 时间戳：三步共用一个，保证页面版本 == 镜像名
if [ "$MODE" = "--pack-only" ]; then
    T=$2
else
    T=$(date +%Y%m%d%H%M)
    echo "$T" > "$STAMP_FILE"
fi
echo "==> BingOS_WR_V$T"

REL=package/base-files/files/etc/openwrt_release

if [ "$MODE" != "--pack-only" ]; then
    # 1) 写版本：DISTRIB_DESCRIPTION 定为字面版本号（无 % 占位符，VERSION_SED_SCRIPT 原样保留）
    sed -i "s#^DISTRIB_DESCRIPTION=.*#DISTRIB_DESCRIPTION='BingOS_WR_V$T'#" "$REL"
    grep DISTRIB_DESCRIPTION "$REL"

    # 1b) banner 版本行同步为 BingOS_WR_V$T（SSH/串口登录横幅）
    sed -i "s#^ BingOS_WR_V.*# BingOS_WR_V$T#" package/base-files/files/etc/banner

    # 1c) os-release 的 OPENWRT_RELEASE 同步（ubus system board → 页面固件版本真正源头）
    sed -i "s#^OPENWRT_RELEASE=.*#OPENWRT_RELEASE=\"BingOS_WR_V$T\"#" package/base-files/files/usr/lib/os-release

    # 1d) 主题打包版本 Bingo_V<yyyyMMddHHMM> 注入 common.js（总览页「主题版本」行）
    sed -i "s#^const BUILD = 'Bingo_V0';#const BUILD = 'Bingo_V$T';#" \
        package/luci-theme-bingo/htdocs/luci-static/resources/bingo/common.js

    # 2) 强制重编 base-files（clean compile；勿 rm build_dir root.*）
    echo "==> 重编 base-files"
    make package/base-files/clean package/base-files/compile -j$(nproc)

    # 3) 整机编译（可跳过）
    if [ "$MODE" != "--no-build" ]; then
        echo "==> 整机编译（增量）"
        make -j$(nproc)
    fi

    # 4) 还原模板（git 不留 diff；已编好的 rootfs/镜像不受影响）
    sed -i "s#^DISTRIB_DESCRIPTION=.*#DISTRIB_DESCRIPTION='%D %V %C'#" "$REL"
    sed -i "s#^ BingOS_WR_V.*# BingOS_WR_V0#" package/base-files/files/etc/banner
    sed -i "s#^OPENWRT_RELEASE=.*#OPENWRT_RELEASE=\"BingOS_WR_V0\"#" package/base-files/files/usr/lib/os-release
    sed -i "s#^const BUILD = 'Bingo_V.*';#const BUILD = 'Bingo_V0';#" \
        package/luci-theme-bingo/htdocs/luci-static/resources/bingo/common.js
fi

# 5) 镜像改名拷贝
OUT=$TOPD/bin/targets/ramips/mt7621
if [ -d "$OUT" ] && [ "$MODE" != "--no-build" ]; then
    DEST=$TOPD/bin/targets/ramips/mt7621/bingos
    mkdir -p "$DEST"
    for f in "$OUT"/immortalwrt-ramips-mt7621-*-squashfs-factory.bin \
             "$OUT"/immortalwrt-ramips-mt7621-*-squashfs-sysupgrade.bin; do
        [ -e "$f" ] || continue
        dev=$(basename "$f" | sed -e 's/^immortalwrt-ramips-mt7621-//' \
             -e 's/-squashfs-factory\.bin$//' -e 's/-squashfs-sysupgrade\.bin$//')
        kind=$(echo "$f" | grep -q factory && echo factory || echo sysupgrade)
        cp -f "$f" "$DEST/BingOS_WR_V$T-$dev-$kind.bin"
        echo "    $DEST/BingOS_WR_V$T-$dev-$kind.bin"
    done
fi
echo "==> 完成"
