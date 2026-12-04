#!/usr/bin/env python3
"""Bingo 主题 CSS 安全压缩器。

只做空白/注释压缩，绝不触碰现代语法（:has() / color-mix() / @container / calc() / env()）。
替代 luci.mk 默认的 csstidy —— csstidy 会毁掉上述现代语法（@container 掉成单列、
color-mix() 被展开破坏、:has() 解析失败）。

用法： minify-css.py <file.css> [...]
就地覆盖原文件。
"""
import re
import sys


def minify(css: str) -> str:
    # 1. 占位保护 /*! license 注释（保留，不删除）
    licenses = []
    css = re.sub(
        r'/\*!.*?\*/',
        lambda m: (licenses.append(m.group(0)) or '\x00L%d\x00' % (len(licenses) - 1)),
        css,
        flags=re.S,
    )
    # 2. 去普通注释
    css = re.sub(r'/\*.*?\*/', '', css, flags=re.S)
    # 3. 占位保护字符串（"..." 与 '...'，含反斜杠转义）
    strings = []
    css = re.sub(
        r'"[^"\\]*(?:\\.[^"\\]*)*"|\'[^\'\\]*(?:\\.[^\'\\]*)*\'',
        lambda m: (strings.append(m.group(0)) or '\x00S%d\x00' % (len(strings) - 1)),
        css,
    )
    # 4. 空白压缩
    css = re.sub(r'\s+', ' ', css)                # 连续空白 → 单空格
    css = re.sub(r'\s*([{}:;,])\s*', r'\1', css)  # 去 {} : ; , 前后空白（安全，不涉 token 粘连）
    css = css.replace(';}', '}')                  # 去最后一个分号
    # 5. 恢复字符串与 license 注释
    for i, s in enumerate(strings):
        css = css.replace('\x00S%d\x00' % i, s)
    for i, s in enumerate(licenses):
        css = css.replace('\x00L%d\x00' % i, s)
    css = re.sub(r' +', ' ', css)
    return css.strip()


def main() -> int:
    if not sys.argv[1:]:
        sys.stderr.write('usage: minify-css.py <file.css> [...]\n')
        return 2
    for path in sys.argv[1:]:
        with open(path, encoding='utf-8') as f:
            raw = f.read()
        with open(path, 'w', encoding='utf-8') as f:
            f.write(minify(raw))
    return 0


if __name__ == '__main__':
    sys.exit(main())
