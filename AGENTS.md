# 曲率启动 (curvature)

浏览器 3D 造车对战游戏。Vite 构建, 产物是单文件 HTML, 内置在桌面版 exe 里, 双击图标即玩。

## 接手前必读 (只看这一份就够)

- **`.agents/QUICK.md`** —— 省 token 备忘: 当前快照, 定位表 (想改什么 grep 什么), 最小验收集, 已踩的坑, 会话卫生规则。
- 先跑 `sh .agents/status.sh` 拿版本与规模, 不要通读源码。

## 四条硬规矩

1. 不整篇读文件: `grep -n` 定位后只读改动点前后 40 行。
2. 改局部用 Edit, 不重写 40KB+ 的大文件 (scene / main / builder / index.html)。
3. 验证据改动面选一档 (见 QUICK 第四节)。
4. **每次改动收尾都要同步桌面版 exe** (用户 2026-11-27 明确要求, 长期有效):
   `npm run sync` (= `build:single` + 覆盖桌面版 `resources/app`) →
   `node .shot/release_smoke.mjs` 通过才算交付。只改源码不出包等于没改。
   **启动方式只有桌面版** `C:/Users/one/Desktop/曲率启动-桌面版/曲率启动.exe`;
   桌面上的 `曲率启动.html` 已删除, 不要再往桌面放 html 产物。
   `npm run exe` 只在 换 electron / 换机器 / 桌面版目录被删 时用。

## 其余文档 (按需)

- `.agents/MAP.md` —— 模块职责与分层
- `.agents/PLAN.md` —— 里程碑, 验收条目, 约定, 待决策项
- `.agents/DEVLOG.md` —— 每阶段的改动与 为什么这样写 (按段读, 别整篇)
