# 万能中继（无线组网）管理可达性设计收口

> 20261208 · WR1811KJ BingOS · r96/r97 定稿 · 结论取代 r95 及之前所有 relayd 伪桥时代的遗留描述

## 1. 演进史（为什么改）

| 阶段 | 形态 | 结果 |
|---|---|---|
| r94 及以前 | relayd 伪桥（STA 独立 wwan + relay_bridge） | LAN 客户端能出网，但**设备自身永远无 LAN 侧可达管理地址**（伪桥不代理设备自身地址 + br-lan 无 IP + dnsmasq 起不来），bingos.setup 也应答不出（`address=/#` 依赖入接口地址）→ 结构性缺陷，配置不可修 |
| r96（定稿） | **WDS 四地址真桥**（STA `wds='1'` 桥入 br-lan） | 设备 br-lan 直接向上级取**一个地址**作管理地址；LAN 口/无线 AP/STA 同桥，客户端透传取上级租约 |
| r97 | 改名 | WDS 中继 = 二层真桥（无 NAT）；万能中继 = 无线 WAN 带 NAT（原热点放大/WISP） |

## 2. 「管理地址限制」遗留项的收口结论

r95 时代记录的"relay 模式管理地址限制未解"是 **relayd 伪桥的结构性缺陷**；r96 改真桥后**已结构性解除**：

1. **同桥可达**：LAN 客户端与设备同处 br-lan，设备地址 = br-lan 实地址（上级租约或手动指定），客户端直接访问该 IP 即达管理页（纯 L2，不依赖 NAT/路由）。
2. **跨网段可达**：上级路由对 172.27.0.5 这类地址有回程路由时，其它网段的客户端也可路由到达（真桥设备就是上级网段的一台普通主机）。
3. **bingos.setup 兜底**（r96 重做）：
   - dnsmasq `addnhosts`（`/tmp/bingo-relay-mgmt.hosts`）应答域名 → 设备 br-lan 地址；
   - fw4 具名 redirect `bingo_relay_dns`（src lan + src_dip 上级网关/53）DNAT 到 `dest_ip`；
   - `60-bingo-relay-mgmt` hotplug（lan ifup）按实际地址维护 hosts/dest_ip，并强制 `bridge-nf-call-iptables=1`（OpenWrt 默认 0）；
   - 桥上 DNS 能进 fw4 依赖 **kmod-br-netfilter**（已进固件，开机 autoload）。
4. **残余边界**（唯一已知限制，属正常语义）：上级无 DHCP 且未手动指定地址时设备无管理地址——用中继页「接口地址-手动」填写上级网段 IP/网关/DNS 即可规避；文档/注文案已引导。

## 3. 实施要点（维护者备忘）

- STA 具名段 `wireless.mode_sta`：`network='lan'` + `wds='1'`；wan/wan6 disabled；lan proto=dhcp（静态字段留存）或手动静态；`dhcp.lan.ignore='1'`。
- 关闭中继还原路由态时必须 `uci unset wireless.mode_sta.wds`（mode.js/relay.js 两条链路都已做）。
- relayd 残留（wwan/relay_bridge）在各分支幂等清理，wisp 分支不删 relay_bridge 会导致 relayd 继续跑、LAN 被 DHCP 中继到上级（r94 教训）。
- netifd 拒 3 地址 STA 进桥（BRIDGE_NOT_ALLOWED），**不开 WDS 的"真桥"配不出来**——上级 AP 必须支持 WDS/4-address，否则链路不通（这是产品前提，页面注已注明）。
- 同 SSID 多上级节点（mesh）各节点密钥可能不同，STA 乱漫游报 WRONG_KEY/4WAY_HANDSHAKE_TIMEOUT——排查时锁 BSSID。

## 4. 验证状态

- r96 镜像 BingOS_WR_V202612082025 已刷机验收：版本/os-release、主题包、br_netfilter 加载、Web、LAN DHCP 全过。
- r97 改名已热更设备（opkg），文案全库残留 0；**r97 整机镜像重出中**。
- WDS 端到端组网（关联/桥透传/域名劫持/互切回归）待用户搭建 WDS 上级环境后按本文件清单验证。

## 5. 待验证清单（搭环境后）

1. 上级开 WDS → WDS 中继关联成功（`iwinfo assoclist` + wds=1）
2. br-lan 取上级一个地址（hotplug 产出 hosts/dest_ip，`cat /tmp/bingo-relay-mgmt.hosts`）
3. LAN 客户端直接取上级租约（不经过本机 DHCP）
4. 客户端浏览器 `bingos.setup` 打开管理页（`nft list ruleset | grep bingo_relay_dns` counter 递增）
5. WDS 中继 ↔ 万能中继互切：无 relayd/wwan 残留，`mode_sta.ssid/key` 完整
6. 关闭中继还原路由态：wds 标志回收、lan 静态恢复、DHCP 服务恢复
