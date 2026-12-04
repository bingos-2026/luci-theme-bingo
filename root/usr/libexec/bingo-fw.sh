#!/bin/sh
# 快速转发 / NAT 类型数据面 helper：写 firewall @defaults 并 reload fw4
# 子命令：get | offload <none|soft|hw> | nattype <sym|fullcone|fullcone6>
# 安全口径：只写 flow_offloading(_hw) 与 fullcone(_fullcone6) 四个键，fw4 reload 不重启整机服务

cfg() { uci -q get firewall.@defaults[0]."$1"; }
setk() { uci -q set firewall.@defaults[0]."$1"="$2"; }

apply() { uci -q commit firewall; /etc/init.d/firewall reload >/dev/null 2>&1; }

case "$1" in
get)
	so=$(cfg flow_offloading); hw=$(cfg flow_offloading_hw)
	fc=$(cfg fullcone); fc6=$(cfg fullcone6)
	if [ "$so" = "1" ] && [ "$hw" = "1" ]; then o=hw
	elif [ "$so" = "1" ]; then o=soft
	else o=none; fi
	if [ "$fc" = "1" ] && [ "$fc6" = "1" ]; then n=fullcone6
	elif [ "$fc" = "1" ]; then n=fullcone
	else n=sym; fi
	echo "$o $n"
	;;
offload)
	case "$2" in
	none) setk flow_offloading 0;  setk flow_offloading_hw 0 ;;
	soft) setk flow_offloading 1;  setk flow_offloading_hw 0 ;;
	hw)   setk flow_offloading 1;  setk flow_offloading_hw 1 ;;
	*) echo 'bad mode'; exit 1 ;;
	esac
	apply
	echo "OK $2"
	;;
nattype)
	case "$2" in
	sym)      setk fullcone 0; setk fullcone6 0 ;;
	fullcone) setk fullcone 1; setk fullcone6 0 ;;
	fullcone6) setk fullcone 1; setk fullcone6 1 ;;
	*) echo 'bad mode'; exit 1 ;;
	esac
	apply
	echo "OK $2"
	;;
*)
	echo 'usage: get | offload <none|soft|hw> | nattype <sym|fullcone|fullcone6>'
	exit 1
	;;
esac
