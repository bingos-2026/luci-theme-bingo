// 在 IP/MAC 过滤后插入「网址过滤 securl」（secfw 顺延）
const fs = require('fs');

const cp = 'htdocs/luci-static/resources/bingo/common.js';
let c = fs.readFileSync(cp, 'utf8');
// GROUPS：插到 secipmac 后
c = c.replace("'admin/bingo/secipmac', 'admin/bingo/secfw'",
              "'admin/bingo/secipmac', 'admin/bingo/securl', 'admin/bingo/secfw'");
// LABELS：加中文标题
c = c.replace("'admin/bingo/secfw': T('防火墙', 'Firewall'),",
              "'admin/bingo/securl': T('网址过滤', 'URL filter'),\n\t'admin/bingo/secfw': T('防火墙', 'Firewall'),");
fs.writeFileSync(cp, c);

// menu.d：复制 secfw 节点为 securl，order 改 23，secfw 顺延为 24
const mp = 'root/usr/share/luci/menu.d/luci-theme-bingo.json';
let m = fs.readFileSync(mp, 'utf8');
const j = JSON.parse(m);
const fw = j['admin/bingo/secfw'];
if (!fw) throw new Error('secfw node missing');
const u = JSON.parse(JSON.stringify(fw));
u.action.path = 'bingo/securl';
u.depends = u.depends || {};
j['admin/bingo/securl'] = u;
j['admin/bingo/securl'].action.order = 23;
j['admin/bingo/secfw'].action.order = 24;
fs.writeFileSync(mp, JSON.stringify(j, null, 2) + '\n');

console.log('inserted securl; orders:',
  Object.keys(j).filter(k => k.indexOf('admin/bingo/sec') === 0)
    .map(k => k + '=' + j[k].action.order).join(', '));
