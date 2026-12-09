<p align="center">
  <img src="docs/logo.svg" width="72" alt="BingOS">
</p>

<h1 align="center">BingOS · luci-theme-bingo</h1>

<p align="center">
  让 OpenWrt 更易用的 LuCI 主题 —— BingOS 设备固件的界面层<br>
  <sub>A LuCI theme that makes OpenWrt simple · The UI layer of BingOS firmware</sub>
</p>

<p align="center">
  <img alt="OpenWrt" src="https://img.shields.io/badge/ImmortalWrt-24.10-D97757?style=flat-square">
  <img alt="device" src="https://img.shields.io/badge/WR1811KJ-AX1800%20%C2%B7%20MT7621-8A7F72?style=flat-square">
  <img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-5B6F9A?style=flat-square">
</p>

<p align="center">
  <a href="#功能">功能</a> · <a href="#安装">安装</a> · <a href="#从源码构建">构建</a> · <a href="#english">English</a>
</p>

<p align="center">
  <img src="docs/screenshot-home.png" alt="BingOS 总览页" width="100%">
</p>

## 简介

BingOS 是一套面向普通用户的 OpenWrt 定制固件，`luci-theme-bingo` 是它的 Web 界面层：不改变 LuCI 的任何能力，而是把页面重新组织成"看得懂、找得到、点得动"的样子——按使用场景分组的导航、卡片式总览、中英双语、手机自适应，工程细节收进「详情」与高级页。

主题以 ipk 随 BingOS 整机固件发布（WR1811KJ 已出厂集成），也可单独安装到其它 OpenWrt 24.10 设备。

## 功能

**总览与监控**
- **首页总览**：网络连接状态（含中继链路识别）、实时上下行速率曲线、在线设备、Wi-Fi 双频状态、CPU/内存/温度、网口插口式状态卡、存储
- **设备管理**：在线用户 / 无线用户 / DHCP 列表，实时单终端速率（上行/下行），支持静态 IP 绑定与 MAC 黑名单一键操作
- **系统状态简化页**：负载、内存、存储、运行时长、固件版本

**上网与组网**
- **设置向导**：两步完成外网 + Wi-Fi 初始化（有线 PPPoE/DHCP/静态、万能中继扫描上级网络）
- **四种工作模式**：路由 / AP / WDS 中继（二层真桥） / 万能中继（无线 WAN + NAT），表单按模式分离，切换自动清理遗留配置
- **中继辅助**：上级 Wi-Fi 扫描（失败/空结果明确提示）、默认地址恒开 `bingos.setup` 域名劫持、管理可达性收口
- **互联网页**：VLAN 划分（1/2 与 IPTV VLAN 保留校验）、WAN 口 MAC 克隆、MTU
- **VPN 管理页**：PPTP / L2TP / WireGuard / OpenVPN 客户端统一管理，连接状态回显、断联自动重拨、代理范围（全局/手动网段/仅接口路由）
- **Tailscale 集成**：认证链接式入网、状态回显、导航条件显示

**安全与其它**
- **Wi-Fi 访问控制**（黑白名单）、家长控制、设备限速、IP-MAC 绑定、URL 过滤、安全管理（密码/SSH）
- **应用管理**：已安装应用列表、更新源（带冷却防连点）
- **双语界面**：中文 / English 全站覆盖（菜单、文案、注说明）
- **手机自适应**：≤760px 全站表格折叠、向导与表单溢出兜底

## 兼容性

| | |
| --- | --- |
| 系统 | ImmortalWrt / OpenWrt 24.10（ipk），基于 ucode 的 LuCI |
| 依赖 | `luci-base`、`gawk`、`kmod-br-netfilter` |
| 已验证设备 | WR1811KJ（JCG Q20 · AX1800 · MT7621） |
| 已知可移植 | 同为 24.10 ucode LuCI 的 MT7981 / IPQ 系列（自行编译验证） |
| 共存 | 可与 Bootstrap、Argon 等主题同时安装 |

## 安装

### 方法一：网页上传

1. 从 [Releases](https://github.com/bingos-2026/luci-theme-bingo/releases) 下载 ipk
2. 路由器后台 → **系统 → 软件包 → 上传软件包…**，选择 ipk 安装
3. 若依赖缺失先在软件包页安装 `gawk` 与 `kmod-br-netfilter`，刷新页面
4. **系统 → 系统 → 语言和界面**，把 **主题** 设为 **Bingo**，保存并应用

### 方法二：命令行

```sh
# 把 ipk 推到路由器 /tmp 后（scp 或 cat | ssh 管道）
opkg install --force-reinstall /tmp/luci-theme-bingo_*.ipk
uci set luci.main.mediaurlbase=/luci-static/bingo
uci commit luci && /etc/init.d/rpcd restart
```

> BingOS 整机固件用户无需安装——主题已出厂集成，随固件 `sysupgrade` 升级。

## 从源码构建

在 OpenWrt / ImmortalWrt 24.10 构建树中：

```sh
git clone https://github.com/bingos-2026/luci-theme-bingo.git package/luci-theme-bingo
echo CONFIG_PACKAGE_luci-theme-bingo=y >> .config   # =y 进 rootfs，=m 只出 ipk
make defconfig
make package/luci-theme-bingo/compile V=s
```

产物在 `bin/packages/<架构>/base/`。做整机固件时须确认主题为 `=y`（`=m` 只编包不进固件），且 `gawk`、`kmod-br-netfilter` 一并加入 `.config`。

## 目录结构

```
htdocs/luci-static/bingo/              样式、图标（sprite）
htdocs/luci-static/resources/bingo/    主题 helper（common.js 等）
htdocs/luci-static/resources/view/bingo/  简化页视图（总览/设备/Wi-Fi/向导…）
ucode/template/themes/bingo/           页面框架、登录页模板
root/                                  默认配置、菜单、ACL 权限、hotplug、uci-defaults
docs/                                  Logo 与 README 门面截图
install.sh / uninstall.sh              安装 / 卸载脚本
```

## 版本

- 主题版本格式 `Bingo_V<yyyyMMddHHMM>`（总览页「路由器状态卡」可见）
- 每轮发布随 PKG_RELEASE 递增（当前 1.0.21-r116）

## 卸载

```sh
opkg remove luci-theme-bingo
uci set luci.main.mediaurlbase=/luci-static/bootstrap && uci commit luci
```

## English

**BingOS** is a user-friendly OpenWrt firmware line, and `luci-theme-bingo` is its web UI layer: it changes none of LuCI's capabilities, but re-organizes the pages into something non-engineers can actually read — scenario-grouped navigation, card-based dashboard, bilingual (zh/en) texts, mobile-responsive layouts, with the engineering details tucked into *Details* and advanced pages.

Highlights:

- **Dashboard**: network status (incl. relay uplink detection), live throughput chart, online devices, dual-band Wi-Fi, CPU/RAM/temperature, port-status tiles, storage
- **Setup wizard**: Internet + Wi‑Fi in two steps (DHCP/PPPoE/Static, or relay with upstream scan)
- **Four operating modes**: Router / AP / WDS relay (true layer-2 bridge) / Universal relay (wireless WAN + NAT), with per-mode forms and automatic cleanup
- **VPN manager**: unified PPTP / L2TP / WireGuard / OpenVPN client page with status, auto-redial and scoped proxying; **Tailscale** integration via one-click auth link
- **Security suite**: Wi‑Fi access control, parental controls, per-device rate limit, IP-MAC binding, URL filter
- **Bilingual** zh/en across the whole UI, mobile-adaptive down to 360px

**Install**: grab an ipk from [Releases](https://github.com/bingos-2026/luci-theme-bingo/releases), upload it under *System → Software*, then select the Bingo theme in *System → System → Language and Interface*. Dependencies: `gawk`, `kmod-br-netfilter`.

**Build** inside an OpenWrt 24.10 tree:

```sh
git clone https://github.com/bingos-2026/luci-theme-bingo.git package/luci-theme-bingo
echo CONFIG_PACKAGE_luci-theme-bingo=y >> .config && make defconfig
make package/luci-theme-bingo/compile V=s
```

**Uninstall**: `opkg remove luci-theme-bingo`.

## 致谢

- 上游项目 [itsmaiGe/luci-theme-bingo](README.itsmaiGe.md) —— 本仓库在其基础上深度定制，上游原文保留于 `README.itsmaiGe.md`
- [OpenWrt LuCI](https://github.com/openwrt/luci)

## License

[Apache-2.0](LICENSE)
