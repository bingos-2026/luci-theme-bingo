#!/bin/sh
# 连接数限制数据面 helper：nft 动态集合 per-IP ct count 限连（forward 链，IPv4+IPv6 双栈）
# 背景（WR3011GP conntrack 打满实案）：P2P 终端 v4/v6 双栈并行刷表，只限 v4 会被 v6 绕过。
# 子命令：get | set <0|1> <limit> [ip...] | rebuild（按当前 uci 重建 nft 表）
# 配置：uci bingo.connlmt（enabled / limit / list except，例外 IPv4/IPv6 皆可）

TBL=bingo_connlmt

valid_ip() { case "$1" in *.*.*.*) return 0;; *:*) return 0;; *) return 1;; esac; }
is_v6() { case "$1" in *:*) return 0;; *) return 1;; esac; }

rebuild() {
	nft delete table inet $TBL 2>/dev/null
	en=$(uci -q get bingo.connlmt.enabled)
	[ "$en" = "1" ] || return 0
	lm=$(uci -q get bingo.connlmt.limit)
	case "$lm" in ''|*[!0-9]*) lm=300;; esac
	exc4=""; exc6=""
	for ip in $(uci -q get bingo.connlmt.except); do
		valid_ip "$ip" || continue
		if is_v6 "$ip"; then exc6="$exc6$ip, "; else exc4="$exc4$ip, "; fi
	done
	[ -n "$exc4" ] && E4="		elements = { ${exc4%, } }"
	[ -n "$exc6" ] && E6="		elements = { ${exc6%, } }"
	# 走临时文件（fw4 同款），不用 nft -f -（管道输入会触发交互式逐行解析，
	# 第一行 table 块被当作「进入已存在表」而报 did you mean 'fw4'）
	# 设备 nft 较老：table 块只能「编辑已存在表」，必须先 add table 创建
	cat > /tmp/bingo-connlmt.nft <<NFTEOF
add table inet $TBL
table inet $TBL {
	set exc4 {
		type ipv4_addr
		flags interval
$E4
	}
	set exc6 {
		type ipv6_addr
		flags interval
$E6
	}
	set lmt4 {
		type ipv4_addr
		size 65535
		flags dynamic
	}
	set lmt6 {
		type ipv6_addr
		size 65535
		flags dynamic
	}
	chain forward {
		type filter hook forward priority filter + 10; policy accept;
		ip saddr @exc4 counter accept
		ip6 saddr @exc6 counter accept
		ct state new add @lmt4 { ip saddr ct count over $lm } counter drop
		ct state new add @lmt6 { ip6 saddr ct count over $lm } counter drop
	}
}
NFTEOF
	nft -f /tmp/bingo-connlmt.nft 2>&1
	rm -f /tmp/bingo-connlmt.nft
}

get() {
	en=$(uci -q get bingo.connlmt.enabled)
	[ -z "$en" ] && en=0
	lm=$(uci -q get bingo.connlmt.limit)
	[ -z "$lm" ] && lm=300
	max=$(cat /proc/sys/net/netfilter/nf_conntrack_max 2>/dev/null)
	echo "$en $lm"
	echo "MAX ${max:-0}"
	for ip in $(uci -q get bingo.connlmt.except); do
		valid_ip "$ip" && echo "$ip"
	done
}

set_cfg() {
	en=$1
	lm=$2
	[ "$en" = "1" ] && en=1 || en=0
	case "$lm" in ''|*[!0-9]*) lm=300;; esac
	[ "$lm" -lt 10 ] 2>/dev/null && lm=10
	uci -q get bingo.connlmt >/dev/null || uci set bingo.connlmt=connlmt
	uci set bingo.connlmt.enabled=$en
	uci set bingo.connlmt.limit=$lm
	if [ $# -gt 2 ]; then
		uci -q delete bingo.connlmt.except
		shift 2
		for ip in "$@"; do
			valid_ip "$ip" && uci add_list bingo.connlmt.except="$ip"
		done
	fi
	uci commit bingo
	rebuild
	echo "OK en=$en limit=$lm"
}

case "$1" in
get) get ;;
set) shift; set_cfg "$@" ;;
rebuild) rebuild; echo "OK rebuilt" ;;
*)
	echo 'usage: get | set <0|1> <limit> [ip...] | rebuild'
	exit 1
	;;
esac
