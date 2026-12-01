#!/bin/sh
# 项目状态一览: 六七行, 替代 读 VERSION + 数测试 + 看产物 + 翻日志 那几步.
# 用法: sh .agents/status.sh
cd "$(dirname "$0")/.." || exit 1

ver=$(tr -d '\r\n' < src/VERSION)
tests=$(ls test/*.mjs 2>/dev/null | wc -l | tr -d ' ')
shots=$(ls .shot/*.mjs 2>/dev/null | wc -l | tr -d ' ')
lines=$(wc -l src/*.js index.html 2>/dev/null | tail -1 | awk '{print $1}')
art=$( [ -f release/index.html ] && du -h release/index.html | cut -f1 || echo 未构建 )
# 玩家真正双击的是桌面版 exe, 它加载 resources/app/index.html
DESK_APP="/c/Users/one/Desktop/曲率启动-桌面版/resources/app"
desk=$( [ -f "$DESK_APP/index.html" ] && du -h "$DESK_APP/index.html" | cut -f1 || echo 未同步 )
deskver=$(cat "$DESK_APP/VERSION" 2>/dev/null || echo '?')
last=$(grep -E '^## ' .agents/DEVLOG.md 2>/dev/null | tail -1 | sed 's/^## //')

printf '版本    %s\n' "$ver"
printf '规模    %s 行 (src + index.html)  ·  单测 %s 套  ·  浏览器 %s 个\n' "$lines" "$tests" "$shots"
printf '产物    release %s  ·  桌面版 %s (v%s)\n' "$art" "$desk" "$deskver"
printf '最近    %s\n' "$last"
