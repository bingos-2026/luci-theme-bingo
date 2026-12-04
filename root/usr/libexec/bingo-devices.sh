#!/bin/sh
# 设备页数据面：静态 IP(DHCP 固定租约)增删查 + ARP 表
CONF=dhcp

statics() {
	local i=0 mac ip name
	while :; do
		t=$(uci -q get $CONF.@host[$i]) || break
		mac=$(uci -q get $CONF.@host[$i].mac)
		ip=$(uci -q get $CONF.@host[$i].ip)
		name=$(uci -q get $CONF.@host[$i].name)
		[ -n "$mac$ip" ] && echo "idx=$i mac=$mac ip=$ip name=$name"
		i=$((i + 1))
	done
	[ "$i" = "0" ] && echo "none"
}

case "$1" in
	arp)
		cat /proc/net/arp 2>/dev/null | tail -n +2 | awk '$3!="0x0" || $6!="0x0" {print $1" "$4" "$6}' | grep -v '00:00:00:00:00:00'
		;;
	static)
		statics
		;;
	addstatic) # addstatic <MAC> <IP> [name]
		mac=$(echo "$2" | tr 'a-f' 'A-F')
		ip="$3"; name="$4"
		echo "$mac" | grep -qiE '^([0-9A-F]{2}:){5}[0-9A-F]{2}$' || { echo "err: bad mac"; exit 1; }
		echo "$ip" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' || { echo "err: bad ip"; exit 1; }
		# 已存在同 MAC 则改 IP，不重复添加
		i=0
		while uci -q get $CONF.@host[$i] >/dev/null; do
			m=$(uci -q get $CONF.@host[$i].mac | tr 'a-f' 'A-F')
			if [ "$m" = "$mac" ]; then
				uci set $CONF.@host[$i].ip="$ip"
				[ -n "$name" ] && uci set $CONF.@host[$i].name="$name"
				uci commit $CONF
				/etc/init.d/dnsmasq restart >/dev/null 2>&1
				echo "ok:updated"
				exit 0
			fi
			i=$((i + 1))
		done
		uci add $CONF host >/dev/null
		i=$(($(uci -q show $CONF | grep -c '=host') - 1))
		uci set $CONF.@host[$i].mac="$mac"
		uci set $CONF.@host[$i].ip="$ip"
		[ -n "$name" ] && uci set $CONF.@host[$i].name="$name"
		uci commit $CONF
		/etc/init.d/dnsmasq restart >/dev/null 2>&1
		echo "ok:added"
		;;
	delstatic) # delstatic <idx>
		uci -q delete $CONF.@host[$2] || { echo "err:notfound"; exit 1; }
		uci commit $CONF
		/etc/init.d/dnsmasq restart >/dev/null 2>&1
		echo "ok:deleted"
		;;
	delblack) # delblack <mac>
		[ -n "$2" ] || { echo "err: no mac"; exit 1; }
		uci -q del_list firewall.bingo_blacklist.src_mac="$2"
		# 列表空则停用规则
		[ -z "$(uci -q get firewall.bingo_blacklist.src_mac)" ] && uci -q set firewall.bingo_blacklist.enabled='0'
		uci commit firewall
		/etc/init.d/firewall reload >/dev/null 2>&1
		echo "ok"
		;;
	blacklist) # 输出黑名单 MAC
		uci -q get firewall.bingo_blacklist.src_mac || echo "none"
		;;
	rates) # 输出各终端累计字节：mac up_bytes down_bytes（bridge 层计数，含有线/无线/桥接终端）
		# 确保 bingo_acc 计数表存在（幂等）
		nft list table bridge bingo_acc >/dev/null 2>&1 || {
			nft -f - <<'NFTEOF'
table bridge bingo_acc {
	set up {
		type ether_addr
		flags dynamic
	}
	set down {
		type ether_addr
		flags dynamic
	}
	chain i {
		type filter hook prerouting priority filter - 10; policy accept;
		update @up { ether saddr counter }
	}
	chain o {
		type filter hook postrouting priority filter - 10; policy accept;
		update @down { ether daddr counter }
	}
}
NFTEOF
		}
		ACCTMP=/tmp/.bingo_acc.$$
		nft list table bridge bingo_acc 2>/dev/null > $ACCTMP
		awk '
			function h2i(s,  m, i, c, v) {
				m = "0123456789abcdef"
				v = 0
				for (i = 1; i <= length(s); i++) {
					c = index(m, tolower(substr(s, i, 1)))
					v = v * 16 + (c - 1)
				}
				return v
			}
			function ismulti(mac) { return (h2i(substr(mac, 1, 2)) % 2 == 1) }
			/set up {/ { inup = 1; indown = 0 }
			/set down {/ { inup = 0; indown = 1 }
			match($0, /[0-9A-Fa-f:]+[ 	]+counter packets [0-9]+ bytes [0-9]+/) {
				s = substr($0, RSTART, RLENGTH)
				split(s, a, /[ 	]+/)
				if (length(a[1]) != 17) next
				mac = toupper(a[1])
				if (ismulti(mac)) next
				if (inup) u[mac] = a[6]
				else if (indown) d[mac] = a[6]
			}
			END { for (m in u) print m, u[m] + 0, d[m] + 0 }
		' $ACCTMP
		rm -f $ACCTMP
		;;
	addblack) # addblack <mac>：确保规则段存在，加入列表，启用并生效
		mac=$(echo "$2" | tr 'a-f' 'A-F')
		echo "$mac" | grep -qiE '^([0-9A-F]{2}:){5}[0-9A-F]{2}$' || { echo "err: bad mac"; exit 1; }
		if ! uci -q get firewall.bingo_blacklist >/dev/null; then
			uci add firewall rule >/dev/null
			uci rename firewall.@rule[-1]='bingo_blacklist'
			uci set firewall.bingo_blacklist.name='bingo_blacklist'
			uci set firewall.bingo_blacklist.src='lan'
			uci set firewall.bingo_blacklist.dest='wan'
			uci set firewall.bingo_blacklist.target='REJECT'
			uci set firewall.bingo_blacklist.enabled='0'
		fi
		m=0
		for item in $(uci -q get firewall.bingo_blacklist.src_mac); do
			[ "$item" = "$mac" ] && m=1
		done
		[ "$m" = "0" ] && uci add_list firewall.bingo_blacklist.src_mac="$mac"
		uci set firewall.bingo_blacklist.enabled='1'
		uci commit firewall
		/etc/init.d/firewall reload >/dev/null 2>&1
		echo "ok"
		;;
	*)
		echo "usage: $0 arp|static|addstatic <MAC> <IP> [name]|delstatic <idx>|blacklist|addblack <MAC>|delblack <MAC>"
		;;
esac
