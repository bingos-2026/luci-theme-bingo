#!/bin/sh
# OpenVPN --up 钩子：tun 设备建立后向 netifd 上报 link-up 与地址。
# openvpn 参数序：$1=tun设备 $2=tun_mtu $3=link_mtu $4=local_ip $5=remote_ip
# 接口名由 proto 脚本 setup 写入 /tmp/openvpn-ifname（proto_run_command 不继承
# setup shell 的 export，--up 只收一个参数，故经文件传递）。
# 必须配 --ifconfig-noexec：netifd 接管设备后不带走 openvpn 自己配的地址，
# 改由这里经 notify_proto 下发（netifd claim 设备时会清掉已有地址）。
DEV="$1"; LOCAL="$4"; REMOTE="$5"
IF="$(cat /tmp/openvpn-ifname 2>/dev/null)"
[ -n "$IF" ] && [ -n "$DEV" ] && [ -n "$LOCAL" ] || exit 0
. /lib/netifd/netifd-proto.sh
proto_init_update "$DEV" 1
proto_add_ipv4_address "$LOCAL" "255.255.255.255" "" "$REMOTE"
proto_send_update "$IF"
