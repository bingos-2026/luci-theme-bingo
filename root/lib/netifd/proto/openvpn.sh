#!/bin/sh
# OpenVPN netifd proto（bingo 定制）：让 network.vpn 接口支持 proto=openvpn，
# 复用主题 VPN 页的 ubus 状态/保活机制。依赖 openvpn-openssl（/usr/sbin/openvpn）。
# uci 参数：config（.ovpn 路径）、auth_username/auth_password（可选，账号密码）。

[ -x /usr/sbin/openvpn ] || exit 0

[ -n "$INCLUDE_ONLY" ] || {
	. /lib/functions.sh
	. ../netifd-proto.sh
	init_proto "$@"
}

proto_openvpn_init_config() {
	proto_config_add_string "config"
	proto_config_add_string "auth_username"
	proto_config_add_string "auth_password"
	available=1
	no_device=1
}

proto_openvpn_setup() {
	local ifname="$1"
	json_get_vars config auth_username auth_password

	[ -n "$config" ] && [ -f "$config" ] || {
		proto_notify_error "$ifname" "NO_CONFIG"
		proto_block_restart "$ifname"
		return 1
	}

	# 账号密码可选拼接：写入临时文件（0600），openvpn --auth-user-pass 消费
	local opts="--syslog openvpn-vpn --verb 3 --config $config"
	# tun 建立后经 --up 钩子上报 netifd（link-up / l3_device=tunX），接口状态才转 up。
	# 接口名经 /tmp/openvpn-ifname 传递：proto_run_command 不继承 setup shell 的 export，
	# --up 只收一个参数且变量展开的引号不会被重新分词。
	echo "$ifname" > /tmp/openvpn-ifname
	opts="$opts --ifconfig-noexec --route-noexec --script-security 2 --up /lib/netifd/openvpn-up.sh"
	if [ -n "$auth_username" ] && [ -n "$auth_password" ]; then
		local upfile="/tmp/openvpn-userpass.$ifname"
		printf '%s\n%s\n' "$auth_username" "$auth_password" > "$upfile"
		chmod 600 "$upfile"
		opts="$opts --auth-user-pass $upfile"
	fi

	proto_run_command "$ifname" openvpn $opts
}

proto_openvpn_teardown() {
	proto_kill_command "$1"
	rm -f "/tmp/openvpn-userpass.$1"
}

add_protocol openvpn
