#!/bin/sh
# 应用管理 helper：软件源切换 / 已装应用列表 / 搜索 / 安装 / 卸载 / 刷新源列表。
# acl.d 只对该脚本放行 file.exec，不开放裸 opkg/任意命令。
# 用法: bingo-pkg.sh feeds|setfeed|installed|search|install|remove|update [参数]

FEEDS=/etc/opkg/distfeeds.conf

# 软件源的目标/架构目录按本机实际派生（os-release 的 DISTRIB_TARGET / DISTRIB_ARCH）。
# 写死会在跨机型时把 distfeeds 指到错误架构（WR1811KJ=ramips/mt7621 + mipsel_24kc，
# WR3000K_V2=mediatek/filogic + aarch64_cortex-a53）——切源后所有包架构不匹配、装不上。
[ -f /etc/openwrt_release ] && . /etc/openwrt_release
TARGET_DIR="targets/${DISTRIB_TARGET:-ramips/mt7621}/packages"
ARCH_DIR="packages/${DISTRIB_ARCH:-mipsel_24kc}"

# 生成一份 distfeeds：$1=基础地址（到 releases/<版本> 为止，不含尾斜杠）
write_feeds() {
	base="${1%/}"
	[ -n "$base" ] || return 1
	cp "$FEEDS" "${FEEDS}.bak" 2>/dev/null
	{
		echo "src/gz bingo_core $base/$TARGET_DIR"
		echo "src/gz bingo_base $base/$ARCH_DIR/base"
		echo "src/gz bingo_luci $base/$ARCH_DIR/luci"
		echo "src/gz bingo_packages $base/$ARCH_DIR/packages"
		echo "src/gz bingo_routing $base/$ARCH_DIR/routing"
		echo "src/gz bingo_telephony $base/$ARCH_DIR/telephony"
	} > "$FEEDS"
	# 源档位直接经 uci CLI 落盘（Web 端 uci/apply 对无 init 脚本的配置段会 ubus 超时 code 5）
	uci -q set bingo.pkg=pkgset
	uci -q set bingo.pkg.source="$mode"
}

case "$1" in
feeds)
	# ===TYPE=== 行输出当前源档位识别（immortalwrt/vsean/openwrt/custom），随后原样输出源文件
	echo "===TYPE==="
	if grep -q downloads.openwrt.org "$FEEDS" 2>/dev/null; then
		echo openwrt
	elif grep -q 'mirrors.vsean.net' "$FEEDS" 2>/dev/null; then
		echo vsean
	elif grep -q immortalwrt "$FEEDS" 2>/dev/null; then
		echo immortalwrt
	else
		echo custom
	fi
	echo "===FEEDS==="
	cat "$FEEDS" 2>/dev/null
	;;
setfeed)
	mode="$2"; url="$3"
	case "$mode" in
	immortalwrt) write_feeds "https://downloads.immortalwrt.org/releases/24.10.6" || exit 1 ;;
	vsean)       write_feeds "https://mirrors.vsean.net/openwrt/releases/24.10-SNAPSHOT" || exit 1 ;;
	openwrt)     write_feeds "https://downloads.openwrt.org/releases/24.10.6" || exit 1 ;;
	custom)      write_feeds "$url" || exit 1 ;;
	*) echo "bad mode"; exit 1 ;;
	esac
	uci -q commit bingo
	if [ "$mode" = "custom" ]; then uci -q set bingo.pkg.url="$url"; else uci -q delete bingo.pkg.url 2>/dev/null; fi
	uci -q commit bingo
	echo "OK: $(cat "$FEEDS" | head -1)"
	;;
installed)
	# 系统组件（firewall/package-manager）不列入「已安装应用」，仅列出真正的应用
	opkg list-installed 2>/dev/null | grep -E '^luci-app-' | grep -vE '^luci-app-(firewall|package-manager)\b' || true
	# 非 LuCI 应用（纯 CLI，无 Web 页面）：默认名单 + uci bingo.pkg.apps 可扩展。
	# 只展示白名单内的包，避免 dnsmasq/firewall 等系统服务混入应用列表。
	apps="tailscale $(uci -q get bingo.pkg.apps 2>/dev/null | tr ' ' '\n' | tr '\n' ' ')"
	extra="$(printf '%s' "$apps" | tr ' ' '\n' | sed '/^$/d' | sort -u | awk 'NR>1{printf "|"}{printf $1}')"
	[ -n "$extra" ] && opkg list-installed 2>/dev/null | grep -E "^($extra)" || true
	;;
search)
	kw="$(printf '%s' "$2" | tr -cd 'A-Za-z0-9_-')"
	[ -n "$kw" ] || { echo 'empty keyword'; exit 1; }
	# 可搜索范围 = luci-app-* + 应用白名单（纯 CLI 应用，默认 tailscale）。
	# 原先只匹配 luci-app-，这类应用在「可安装应用」里永远搜不到，只能上传 ipk 安装。
	apps="tailscale $(uci -q get bingo.pkg.apps 2>/dev/null | tr ' ' '\n' | tr '\n' ' ')"
	alts="$(printf '%s' "$apps" | tr ' ' '\n' | sed '/^$/d' | sort -u | tr '\n' ' ')"
	# 关键词只在包名段（首个空格前）内匹配；不能用 grep 前缀正则拼接——
	# `^(luci-app-|tailscale)[^ ]*tailscale` 在包名本身即关键词时永远匹配不上（前缀已消耗关键词）。
	opkg list 2>/dev/null | awk -v kw="$kw" -v alts="$alts" '
		{
			name = $1
			ok = (name ~ /^luci-app-/)
			if (!ok) {
				n = split(alts, a, " ")
				for (i = 1; i <= n; i++) if (index(name, a[i]) == 1) { ok = 1; break }
			}
			if (ok && index(name, kw) > 0) print
		}' | head -80 || true
	;;
install)
	[ -n "$2" ] || exit 1
	opkg install "$2" 2>&1 | tail -30
	;;
put)
	# 分块上传：put <安全文件名> <base64块>，解码后追加到 /tmp/bingo_up_<名>
	# 设备无 base64 工具（busybox 亦无该 applet），用纯 awk 解码（已实测二进制逐字节一致）
	name="$(printf '%s' "$2" | tr -cd 'A-Za-z0-9._-')"
	[ -n "$name" ] || { echo 'bad name'; exit 1; }
	[ -f "/tmp/bingo_up_$name" ] || : > "/tmp/bingo_up_$name"
	printf '%s' "$3" | awk 'BEGIN{
		b="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
		for(i=1;i<=length(b);i++) T[substr(b,i,1)]=i-1;
		T["="]=0;
	}{
		s=$0; gsub(/[^A-Za-z0-9+\/=]/,"",s);
		n=length(s); i=1;
		while(i+3<=n){
			c1=T[substr(s,i,1)]; c2=T[substr(s,i+1,1)]; c3=T[substr(s,i+2,1)]; c4=T[substr(s,i+3,1)]; i+=4;
			pad=0;
			if(substr(s,i-1,1)=="=") pad++; if(substr(s,i-2,1)=="=") pad++;
			v=c1*262144+c2*4096+c3*64+c4;
			if(pad==0) printf "%c%c%c", int(v/65536)%256, int(v/256)%256, v%256;
			else if(pad==1) printf "%c%c", int(v/65536)%256, int(v/256)%256;
			else printf "%c", int(v/65536)%256;
		}
	}' >> "/tmp/bingo_up_$name" || { echo 'decode failed'; exit 1; }
	echo "OK $(wc -c < /tmp/bingo_up_$name)"
	;;
installfile)
	# 安装已上传的包：installfile <名>，装完清理临时文件
	name="$(printf '%s' "$2" | tr -cd 'A-Za-z0-9._-')"
	f="/tmp/bingo_up_$name"
	[ -s "$f" ] || { echo 'no uploaded file'; exit 1; }
	opkg install "$f" 2>&1 | tail -30
	rm -f "$f"
	;;
checkfile)
	# 兼容性校验：opkg --noaction 干跑，判定当前系统（架构/依赖）能否安装
	name="$(printf '%s' "$2" | tr -cd 'A-Za-z0-9._-')"
	f="/tmp/bingo_up_$name"
	[ -s "$f" ] || { echo 'no uploaded file'; exit 1; }
	opkg --noaction install "$f" 2>&1 | tail -30
	;;
discard)
	# 校验失败丢弃上传文件
	name="$(printf '%s' "$2" | tr -cd 'A-Za-z0-9._-')"
	rm -f "/tmp/bingo_up_$name"
	echo discarded
	;;
remove)
	[ -n "$2" ] || exit 1
	pkg="$2"
	# 先卸反向依赖：opkg 拒绝卸载「被别的包依赖」的包（如 luci-i18n-passwall-zh-cn 依赖
	# luci-app-passwall，卸载直接报 print_dependents_warning）。从 opkg status 里反查
	# Depends 含本包的已装包，先卸它们再卸目标，避免用户看到「卸载不了」。
	rev=$(awk -v p="$pkg" '
		/^Package: /{ name=$2 }
		/^Depends: /{ d=$0; sub(/^Depends: */, "", d); n=split(d, a, ",");
			for (i=1;i<=n;i++) { gsub(/^ +| +$/, "", a[i]); if (a[i]==p) { print name; break } } }
	' /usr/lib/opkg/status 2>/dev/null | grep -vx "$pkg" | sort -u | tr '\n' ' ')
	if [ -n "$rev" ]; then
		echo "先卸载依赖它的应用：$rev"
		opkg remove $rev 2>&1 | tail -20
	fi
	opkg remove "$pkg" 2>&1 | tail -30
	;;
update)
	opkg update 2>&1 | tail -40
	;;
*)
	echo "usage: $0 feeds|setfeed|installed|search|install|remove|update"
	exit 1
	;;
esac
