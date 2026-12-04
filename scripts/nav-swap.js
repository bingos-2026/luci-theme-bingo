// 防火墙页保留；仅从安全组 GROUPS 中移除 nftables/iptables 两个原生表入口
const fs = require('fs');

const cp = 'htdocs/luci-static/resources/bingo/common.js';
let c = fs.readFileSync(cp, 'utf8');

// 回退 securl 误改（恢复 secfw）
c = c.replace("'admin/bingo/securl'", "'admin/bingo/secfw'");
c = c.replace("'admin/bingo/securl': T('网址过滤', 'URL filter'),",
              "'admin/bingo/secfw': T('防火墙', 'Firewall'),");

// 移除 GROUPS security 中的 nftables/iptables
c = c.replace(/,\s*\n?\s*'admin\/status\/nftables',\s*'admin\/status\/iptables'/, '');
fs.writeFileSync(cp, c);
console.log('GROUPS security now:', /pages:\s*\[[^\]]*\]/.exec(c)[0].replace(/\s+/g, ' '));

// menu.d 无需动（secfw 节点仍在；nftables/iptables 节点属于原生菜单，只是不再挂在安全组导航）
console.log('done');
