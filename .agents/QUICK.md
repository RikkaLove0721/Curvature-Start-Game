# 曲率启动 · 省 token 操作备忘

> 这份文件是给 下一个会话 看的: 先读它, 再决定要不要读别的.
> 规矩只有一条: **不整篇读文件, 用 grep 定位后只读改动点前后 40 行.**
> 详细设计理由在 `.agents/DEVLOG.md`(1000 行, 只在查 为什么这样写 时按段读),
> 里程碑与决策在 `.agents/PLAN.md`, 模块职责在 `.agents/MAP.md`.

## 一 开局三步 (总花费 < 5 次工具调用)

1. `sh .agents/status.sh` —— 六七行拿到版本 / 测试数 / 代码量 / 产物 / 最近阶段
2. 要接上一轮的设计: `grep -E '^## ' .agents/DEVLOG.md | tail -3` 看阶段名, 再 `sed -n '<该段起点>,$p'` 只读那一节
3. 动了代码之后: 只跑相关单测 (见第四节), 收尾再全量

不要做的事: 不要 `cat src/*.js`; 不要为了确认一个常量读整个 config; 不要每改一行跑一遍 36 套.

## 二 当前快照 (每次升版改这 6 行)

| 项 | 值 |
|:---|:---|
| 版本 | **0.48.3** (`src/VERSION` + `package.json` + index.html 两处占位 v0.48.3 / Ver. 0.48.3) |
| 规模 | src 60 个 js (含 9 个模式文件与 1 个模式共用工具) + server 1 个 mjs + desktop 4 个文件 + index.html ≈ 37766 行; 单测 36 套; 浏览器脚本 178 个 |
| 产物 | `release/index.html` ≈ 3.11 MB (3255318 字节, MD5 8B700E65386A3DB5309F70D2095E4117), 内联进桌面版 `C:/Users/one/Desktop/曲率启动-桌面版/曲率启动.exe` (唯一入口, 日常 `npm run sync` 刷 `resources/app`, 换 electron/换机器才 `npm run exe` 重打整包) |
| 关键数值 | 轮子 s/m/l = 3100/20 · 3900/24 · 5000/27; 履带单元 ×0.7; 整车纵向加速度上限 6.0 m/s² (超限按质量缩放总驱动), 履带车再乘 0.7 (混装按履带推力占比插值); partHpScale 轻 1.35 / 标准 1.8 / 重装 2.7; 装甲三档 密度 360/760/1320 血 96/168/300; 油耗 1.6+0.11v; 护盾 轮胎 0.62 / 人 0.72; 推进器 3800N 烧 3.0/s; 喷射器 17000N 烧 4.2/s; 气炮 14m 击退 6000; 高射炮 58m 爆炸 4.6m; 护盾冷却 0.07/0.05; 驾驶时只有高射炮可调仰角 (45°±15°) |
| 引擎 | 最多 10 台; 键位 Shift,1..9; 推力与引擎无关 (见约定三十二) |
| 最近阶段 | 激光与机枪单发伤害各降一档, 人机反应更快 / 开炮更密 / 巡航更快 / 射程上限更远 (0.48.3); 上一阶段 人机翻车复位与玩家同源, 不再回出生点补油, 联机快照补发复位阶段与倒计时 (0.48.2); 上一阶段 R 复位门槛放宽到侧倾三十七度, 正立按 R 有提示, 情报箱人机绕到箱后持续顶推并锁到无掩体货运场 (0.48.1); 上一阶段 R 复位加两秒前摇 + 两秒后摇, HUD 倒计时 (0.48.0); 上一阶段 房间卡三行长槽可按住拖动 (0.47.1); 再上一阶段 模式分 娱乐 / 竞技 两档 + 回收七条规则: 炸弹车先慢三秒再加速, 钢铁碰碰加安全圈, 缩圈圈外持续轰炸, 追猎改抽猎人, 木头人无提示并落弹, 站点 / 情报箱默认组队 (0.47.0); 上一阶段 主菜单入口更名 个人界面 (0.46.1); 再上一阶段 成就称号与个人界面 (0.46.0); 更早 站点争夺的争夺弧 + 组队名字换队色 (0.45.0) |

## 三 定位表: 想改什么 → grep 什么 (不读整文件)

| 想改 | 文件 | grep 锚点 |
|:---|:---|:---|
| 手感 / 数值 | `src/config.js` | `CONFIG` 分组名 (powertrain / combat / booster / curve / explosive) |
| 推力与极速 | `src/power.js` | `WHEEL_POWER` `wheelPower` `TRACK_UNIT_FORCE` |
| 引擎编号 / 配对 / 键位 | `src/power.js` | `nextEngineId` `bindPower` `pairLineFor` `beginPair` `engineKeyCodes` `normalizeBindings` `triggered` |
| 新零件 | `src/parts.js` + `src/models.js` + `src/damage.js` | `PARTS` `PART_GROUPS` `ROTATABLE` `PLAYER_ROTATABLE` `BUILDERS` `PART_HP` |
| 新弹种 / 新武器 | `src/guns.js` + `src/weapons.js` | `WEAPONS` `WEAPON_FOR_SLOT` `doSplash` `workContinuous` `fireLaser` `stepShield` `elevAdjust` |
| 座椅 / 车头方向 | `src/parts.js` + `src/builder.js` | `ensureSeat` `seatCellOf` `biggestGroup` `seatYaw` `builder.removeAt` |
| 成就 / 称号 / 个人界面 | `src/profile.js` + `src/home.js` | `ACHIEVEMENTS` `recordBattle` `equipTitle` `composeName` `paintProfile` |
| 电磁电弧 / 弹道颜色 | `src/scene.js` | `_syncEmp` `_rollEmpArcs` `EMP_ARC_LINES` `tracerMat` `trailColor` |
| 过热 | `src/heat.js` + `src/config.js` | `stepHeat` `canWork` `CONFIG.booster.heat` `def.heat` |
| 烟雾 | `src/smoke.js` + `scene._syncSmoke` | `emitSmoke` `stepSmoke` `smokeCover` `CONFIG.smoke` |
| 维修 | `src/physics.js` | `stepRepair` `CONFIG.repair` `physics.repairs` |
| 原地复位 | `src/physics.js` + `src/main.js` | `uprightCar` `CONFIG.reset` `KeyR` |
| 制弹机接炮 | `src/builder.js` + `src/power.js` | `beginPair` `pairLineFor` `bindGun` `gunPair` |
| 油量 / 补给件 | `src/powertrain.js` + `src/config.js` | `stepFuel` `oilMakersOf` `CONFIG.support` `CONFIG.powertrain` |
| 弹药箱 / 制弹机 | `src/parts.js` + `src/guns.js` + `src/powertrain.js` | `ammoPool` `makerRate` `regenAmmo` `makerBaseline` |
| 配对两条线 | `src/power.js` + `src/builder.js` + `src/main.js` | `bindGun` `gunOf` `makersFeeding` `pairMode` `_pairTargetOk` `btnPairFeed` |
| 车毁 / 人挨打的体积 | `src/physics.js` + `src/rider.js` + `src/weapons.js` | `wreckCar` `liveBlocksOf` `nearestRider` `RIDER_HEAD_OFFSET` |
| 轮胎 / 人物减伤 | `src/damage.js` + `src/weapons.js` | `wheelProtect` `riderProtect` `shielded` `CONFIG.combat.protect` |
| 撞击伤人 | `src/physics.js` | `ramRiderHitOf` `applyRamRider` `CONFIG.combat.ramRider*` |
| 地图补给 | `src/pickups.js` + `src/scene.js` | `createPickups` `stepPickups` `_syncPickups` `CONFIG.pickups` |
| 驾驶与撞击 | `src/physics.js` | `applyControls` `stepPhysics` `applyPlowHit` `stepBoosters` (推进器与喷射器) |
| 打爆一块 | `src/breakage.js` | `breakPart` 三态 `dead / broken / detached / retired / spent` |
| 曲率 | `src/curvature.js` + `weapons.applyCurvatureLens` | `canStartCurve` `stepCurve` `bendVelocity` |
| HUD / 面板 | `src/main.js` + `index.html` | `updateWeaponPanel` `buildWeaponPanel` `syncStatus` |
| 建造器交互 | `src/builder.js` | `beginPair` `pairTo` `removeSelected` `_setMode` |
| 场景特效 | `src/scene.js` | `onBoost` `onTear` `_spawnChunks` `onCurve` |
| 主页 / 换装 | `src/home.js` + `src/clothing.js` | `createHome` `CLOTHING` `clothPreview` |
| 主页人物待机动作 | `src/pilot-idle.js` | `POSES` `IDLE_WEIGHTS` `createPilotIdle` `setPilotIdle` |
| 主页背景的风 | `src/wind.js` + `src/builder.js` | `createWind` `waveCloth` `restCloth`; `setWind` `cloths` `_view` |
| AI | `src/ai.js` | `_updateFire` 的 `aim` 段; `solveSlotAim` `solveLaunchTan`; `update(` 里的 `inp.engines` |
| 存档格式 | `src/presets.js` | `packBlueprint` `unpackBlueprint` (八元组 `[x,y,z,kind,rot,size?,link?,gun?]`) |
| 联机 / 快照 | `src/net.js` + `src/net-battle.js` | `Net` `buildSnapshot` `receiveSnapshot` `applyDiscrete` `inputFor` |
| 房间服务 | `server/lan-server.mjs` | `create` `join` `peersOf` `wsAccept` `encodeFrame` |
| 房间卡 / 设置 | `src/room.js` + `src/rules.js` | `createRoom` `render` `renderCards` `seatCount` `renderTimeModal`; `MODES` `TIME_LIMITS` `RULE_FLAGS` `HP_TIERS` |
| 死斗判定 / 全场最佳 | `src/physics.js` + `src/main.js` + `src/match.js` | `outcome` 段; `playOutcome` `showBest` `bestNumbers` `paintBestKeys`; `finish` `rankingOf` `teamSuffix` |
| 对局模式 / 时长 | `src/rules.js` + `src/main.js` | `MODES` `TIME_LIMITS` `getTimeLimit` `MAX_SEATS` `MAX_BOTS`; `startBattle` 的规则归一化与 `modeDef.arena` |
| 玩法模式 (站点 / 追猎 / 木头人 / 情报箱) | `src/modes.js` + `src/mode-*.js` + `src/scene.js` | `MODE_IMPLS` 的 `net` 第 16 位; `POINT` `HUNT` `REDLIGHT` `INTEL`; `_syncModes` 的四段标记 |
| 模式自带地图 / 出生线 | `src/arenas.js` + `src/room.js` | `spawnLine`; `spawnsOf` `allSpawnsOf` 的 spawnLine 分支; `render` 里的地图锁 |
| 复活 | `src/physics.js` + `src/main.js` | `respawnCar`; `drainRespawns` |
| 组队 / 四队 | `src/rules.js` + `src/match.js` + `src/weapons.js` | `TEAMS` `autoTeam` `teamOf`; `sameSide`; 各命中入口的 `sameSide` 判据 |
| 丧尸 / 末日危机 | `src/horde.js` + `src/zombie.js` + `src/physics.js` | `HORDE` `stepHorde` `rideSpotFor`; `createZombieModel` `poseZombie`; `stepHordeDamage` |
| 轰炸区 | `src/bombard.js` + `src/physics.js` + `src/scene.js` | `BOMBARD` `stepBombard` `strikeProgress`; `stepBombardDamage`; `_syncBombard` |
| 右上角名册 | `index.html` + `src/main.js` | `#roster`; `buildRoster` `updateRoster` |
| 房间卡人像 | `src/portrait.js` | `paintPilotPortrait` `boot` `ensureModel` |
| 多人模式大厅 | `src/room.js` | `renderLobby` `renderRoomInfo` `enterRoomView` `attachNet` |
| 桌面版 / exe | `desktop/main.cjs` + `desktop/build.mjs` | `bootServer` `startLanServer` `packager` |
| 造价 | `src/cost.js` | `BASE_PRICE` `PRICE_GROUPS` `COST_TIERS` `costOf` `overCostSeats` |
| 头顶名牌 | `src/scene.js` | `makeNameSprite` `_buildNameTags` `setCarNames` |

## 四 最小验收集 (按改动面选一档, 不要一次跑完)

| 改了什么 | 跑什么 |
|:---|:---|
| 只动数值 | `node test/<相关>.mjs` 一套 |
| 物理 / 零件 / 武器 | `node test/parts.mjs && node test/sim.mjs && node test/powertrain.mjs` |
| 动力组 / 键位 | `node test/power.mjs` |
| 补给件 / 护盾 / 撞人 / 补给 | `node test/support.mjs` |
| 开火键 / 制弹机配对 / 车毁 / 打人 | `node test/wreck.mjs` |
| 待机动作 / 风力 | `node test/pilot-idle.mjs && node test/wind.mjs` |
| 座椅 / 仰角滑块 / EMP 电弧 / 弹道颜色 | `node .shot/check_026.mjs` (dev server + chrome 9223) |
| 房间卡 / 四人死斗 / 弹字 | `npm run build:single` → `node .shot/room_flow.mjs` (局域网服务器 + chrome 9223) |
| 对局模式 / 丧尸 / 轰炸 / 名册 | `node .shot/rules_probe.mjs` 与 `node .shot/team_probe.mjs` (dev server + chrome 9223) |
| 第二档四个玩法 / 六座房间 | `node test/modes2.mjs` (纯数据) + `node .shot/modes2_flow.mjs` `node .shot/modes2_rules.mjs` `node .shot/modes2_rules2.mjs` `node .shot/modes2_respawn.mjs` (dev server + chrome 9223) |
| 人机准头 / 弹道解算 / 短程武器 | `node test/aim.mjs && node test/ai.mjs` |
| 丧尸外观 / 爬车落点 | `node .shot/zombie_close.mjs` (同上, 产出 `.shot/zombie_close.png` 与 `zombie_side.png`) |
| 联机两端 | `node test/net.mjs` (纯数据) + `node .shot/net_flow.mjs` 与 `node .shot/net_full.mjs` (需 8137 服务器 + chrome 9223 与 9224 各一个) |
| 界面 | `node .shot/<名字>.mjs` (前提: dev server 127.0.0.1:5173 与 chrome 9223 已起) |
| 出包同步 (每次改完必做) | `npm run sync` (= `build:single` + 覆盖桌面版 `resources/app`) → `node .shot/release_smoke.mjs` |
| 桌面版整包 | `npm run exe` 只在 换 electron / 换机器 / 桌面版目录被删 时用; 产物 `desktop/exe/曲率启动-win32-x64/` |

**出包同步是每次改动的收尾动作, 不是可选项** (用户 2026-11-27 定的规矩, 长期有效)。
玩家双击的是桌面版 `曲率启动.exe`, 它用本地 http 服务加载 `resources/app/index.html`;
桌面上的 `曲率启动.html` 已经删掉, 不要再往桌面放 html 产物。
判断是否真的同步过:
`md5sum release/index.html "/c/Users/one/Desktop/曲率启动-桌面版/resources/app/index.html"` 两行一致。
同步时桌面版还开着会写不进去 (文件被锁), 关掉 exe 再跑。

冒烟脚本需要 chrome 9223, 起法:
```sh
"/c/Program Files/Google/Chrome/Application/chrome.exe" --headless=new \
  --remote-debugging-port=9223 --disable-gpu --enable-unsafe-swiftshader \
  --user-data-dir=/tmp/cdp-smoke about:blank &
```
跑完记得 kill, 否则下一次连上的是上一个陈旧页面。

全量一行:
```sh
for f in test/*.mjs; do out=$(node "$f" 2>&1); printf "%-10s %s\n" "$(basename $f .mjs)" "$(echo "$out" | tail -1)"; done
```
单测的通过标志是最后一行含 `全部通过`; 失败会打印 `   - 原因`, 不需要看全文。

## 五 别再重新发现的坑 (一行一条)

- 座椅是自动的: 面板里没有它, `ensureSeat` 在 `rebuild` 开场补一把/搬家, 拆不掉. 想测 没座椅 的边界就直接改蓝图 Map, 别走 builder.
- `ROTATABLE` 与 `PLAYER_ROTATABLE` 不能合成一份: 前者编译期要用 (决定 rot 保不保留), 后者才是界面与 R 键. 从 `ROTATABLE` 删座椅会让 `seatYaw` 恒为 0.
- 驾驶时调仰角只有 `elevAdjust: true` 的炮 (目前只有高射炮); 其余炮的开关并进弹药行, 别把它一起删了.
- EMP 电弧读 `car.empTimer`, 形状存本地坐标每帧乘车身四元数; 1 像素的线要靠 6 条 + 火星才看得见.
- 弹道颜色有两处: `WEAPONS[x].tracer/trailColor` 与 `scene.tracerMat[x]`. 新弹种漏了 tracerMat 不会报错, 只会静默落到 ap 的浅蓝.
- 零件四态不可混用: `dead` 血量为零 / `broken` 断裂已跑 / `retired` 轮已摘 / `spent` 一次性用完. 混用 = 静默 return.
- 只有一条路径错 的 bug 用调试参数直进战场会绕开; 要按真实路径 (主页 → 出战) 走一遍.
- 无头 Chrome 约 3fps, 物理按帧推进: 墙钟 1.2s ≈ 仿真 0.4s. 浏览器脚本里等冷却要么清零 `slot.cool`, 要么把等待放三倍.
- 页面是单文件 `file://`, 换 `#fragment` 不会重载文档; 脚本跳转前先 `about:blank`.
- 曲率壳必须普通混合 (加法混合在亮天空下烧成白); 且要反向抵消车身四元数.
- 弹道透镜权重不能线性衰减 (每秒 120m 的弹只走两步); 只给切向会让弹绕车转圈.
- HUD 透明度取 0.55: 0.75 会让白底黑字糊掉.
- 临时菜单 / 模式切换必须 `input.forgetKeys()`, 否则继续的第一帧车自己冲.
- 出厂接线: 测试夹具新建车后要 `normalizeBindings(bp)`, 否则新炮默认未配对、不响.
- 起始车必须接好线 (新手按 Shift 第一下就要有反应), `test/power.mjs` F 段守着这条.
- 加引擎不再加速是设计 (约定三十二); 改推力只动 `WHEEL_POWER`.
- `index.html` 里 v0.x.0 是脚本跑起来前的占位, 升版要和 `src/VERSION` 一起改.
- 联机只走 房主权威: 客机不 `stepPhysics`, 位置由快照摆; 在客机上调物理不会有人看见.
- 客机的 `physics.outcome` 永远是 null, 结算靠快照里的 `ph`; 别在客机上加 `physics.outcome` 判定.
- 座位号 ≠ 数组下标: 有人中途退出后座位会是 2 或 3, 开局要按 `seat` 找自己的下标 (见 `onNetGo`).
- 快照里不含伤害数字: 方块/轮子/驾驶员状态才是事实, 表现事件单独走 `fx` 数组.
- 联机菜单不设 `paused`: 它只是收起按键, 冻住的是自己不是别人.
- `NetBattle` 的快照 20Hz: 调稀会拖影, 调密只是烧带宽; 插值系数 16 是按 60fps 手感定的.
- 无头多标签只有前台那个跑 rAF: 两端联机验收要开两个浏览器实例, 且动手前先 `Page.bringToFront`.
- 开火只有一条路: 这门炮挂的那台引擎的键 (`weapons.triggered`). 测试夹具写 `engines: [true]`, 不要再写 `fire: true` —— 那个字段已经不存在了.
- 炮口偏角上限是 `CONFIG.weapons.elevLimit` (15°), HUD 滑块的 min/max 也读它; 改上限只改配置一处.
- 制弹机的供弹线存在蓝图里 (`cell.gunPair` = 炮的格键), 编译期只读不猜; 放机器时 `placeCell` 给一个 最近的一门炮 的默认值.
- 车毁 = 存活方块为 0 (见 `physics.wreckCar`); 不要再给 座椅没了 之类写特例, 那会让残骸上的人 看得见打不着.
- 人物关节每帧从 `userData.segments` 重新取: 换装换款式会整段重建 pivot, 缓存引用 = 把姿态写进空气里.
- 待机动作关掉时必须 `snap` 立正 (不缓动): 皮肤页特写第一帧不能是 正在起身.
- 旗面只在 `_view === 'home'` 时被吹: 换机位走 `setView` 一处, 停风要顺手 `restCloth` 把布摆直, 否则车辆界面留着被吹歪的定格.
- 重建方块要清 `this.cloths`: 旧旗面引用留着 = 每帧往已移除的几何里写顶点.
- 房间卡人像是离屏 3D 渲染 (`src/portrait.js`), 一个共享 renderer + 按换装 key 缓存; renderer 起不来就自动退回 2D 色块, 别删那条兜底.
- 桌面版必须走 http://127.0.0.1:端口: file:// 下 `net.supported` 是 false, 联机整套都不可用.
- 打包用 `asar: false`: 房间服务器是动态 import 的 ES module, 从 asar 里 import 会解析不到.
- 在带 `ELECTRON_RUN_AS_NODE=1` 的终端里跑 exe 会变成纯 Node (没有窗口, require('electron') 报错); 验收前 `env -u ELECTRON_RUN_AS_NODE`.
- `desktop/build.mjs` 会先删 `desktop/exe`; 上次的 exe 还开着就删不掉, 会直接报错退出.
- 造价档位与 造物强度 是两根旋钮: 前者改准入线 (`cost.js`), 后者改零件血量 (`rules.js` 的 `HP_TIERS`), 别混着调.
- 造价文案的 再 X 元升下一档 要算 `limit - total + 1`: 133 加 27 还是轻量, 加 28 才换档.
- 组件栏显示的是 再放一件 的价, 不是静价; 栏宽 170 是给 火箭推进器 + 价格 留的, 别缩.
- 规则开关只有一个判据: 同队 / 末日危机的免伤全部落在 `match.sameSide` 上, 新加伤害入口时接它, 不要各写一套 `if`.
- `sameSide` 在末日危机里对车手一律为真: 丧尸不是车手, 所以 打丧尸 那条射线要单独走 `nearestZombie`, 不能被同队判据拦掉.
- 丧尸不是刚体: 位置是纯数据, 每帧球求交; 别给它挂 collider, 十几个求解器刚体会直接把帧率吃掉.
- 丧尸爬车的落点必须按这台车自己的方块算 (`rideSpotFor` 读 `parts.blocks` 的 `local` 与 `cell`); 写死坐标会让轻骑挂在车身外一米.
- 每台车最多挂 `HORDE.rideMax` 只: 不设上限时九只会叠在同一台车上, 二十秒把车咬穿, 局还没开始就结束.
- 丧尸姿态折腰 (`upper.rotation.x`), 不转整个人: 转 body 等于绕脚底翻, 会变成横着浮在车顶的超人.
- 复活是重建整车 (`respawnCar`), 旧车留着当残骸: 不要试图原地逐块复原, 那条路径每个字段都要单独记得还原.
- 复活点取最远出生点再撒随机偏移: 场地只有两个对称出生点时, 不加偏移会连着两次落在同一格.
- 名册高度随人数变: `#status` 的 top 由 `buildRoster` 量出来写, 固定 202px 只够两人局, 四人局会把第四行盖住.
- 歼灭战/末日危机的 全场最佳 看分与击杀, 不是命中率: `bestNumbers` 按模式分支, 新增模式要一起加.
- 单测的通过标志是最后一行含 `通过`; 输出里的 `0 失败` 不是失败, 别被搜索关键字骗到.
- 开火门限是 距离 × 角度 的脱靶米数 (`CONFIG.ai.aim.hitRadius`), 不是固定角度: 十五度偏角在五米能打, 在三十米必然脱靶. 别再把 `fireAngle` 加回来.
- 慢弹打不中先看 `slot.aiElev`: 高射炮出厂仰角 45 度, AI 不解算就是朝天打. 仰角只在 `fireOne` / `fireLaser` 处由 `aiElev` 覆盖, 不回写 `slot.elev` (玩家还要用那个值).
- 火焰 / 气炮的射程 (9 / 14 米) 小于车的最小转弯半径, 它们的 `keep` 必须归零直线压上; 在 6 米上摆环会让车从目标身上穿过去.
- 固定炮台夹具要关后坐力 (`CONFIG.weapons.recoilScale = 0`): 没有轮子时炮口后坐力会把车体转偏, 越打越歪, 看起来像 AI 算错了.
- 制弹机会把 开火数 抵消成负数: 测 失能还击 与 打空停火 前都要 `makerBaseline = 0` 且 `slot.makers = 0`.
- 联机快照的车数组是定长位置表: 0-12 位姿与开关, 13 速度, 14 油量, 15 炮位, 16 损伤, 17 推进器, 18 护盾, 19 统计, 20 曲率; 加字段只许往后接, 改中间会让老客机读到别人的油量.
- 客机不跑物理, 所以 命中 / 维修 也要走事件: `noteHit` 进 `fx`, `noteRepair` 进 `ev`; 直接调 `scene.applyHit` 会丢掉震屏与受击闪红.
- 打烂的木桶 `prop.body` 是空的: 快照必须退回 `prop.spawn`, 否则每帧在 `prop.body.translation()` 上抛异常. 客机回放用 `prop.body ? ... : prop.spawn`.
- 客机炮位开关与仰角是输入的一部分: 只改本地 HUD 不会让房主停火. 输入包里的 `w` 是 `[enabled, elevMilli]`, 房主收到后写回对应座位的 `slot`.
- 联机配置漏一个字段就是一句规则没了: `onNetGo` 必须带 `mode/arena/hp/seats/timeLimit/team/bombard`, 少 `timeLimit` 客机就变成无限时.
- 联机客机上的 `physics.clock` 由 `match.clock` 写回, 不是房主的物理时钟; 新加依赖 clock 的表现要确认取的是哪一个.

## 六 会话卫生 (省 token 的硬规则)

1. 一个大功能一个会话; 做完就让用户开新的, 别在长历史里改下一个.
2. 读文件: `grep -n` 拿行号 → `sed -n 'A,Bp'`, 一次不超过 80 行.
3. 改文件: 用 Edit 改局部, 不要 Write 重写 40KB+ 的 scene/main/builder.
4. 调参: 一次给 2~3 个候选值, 跑一遍取结果, 不要一轮一个值.
5. 截图判读: 一次只问 2~3 个判断点, 不要让它描述整张图.
6. 回复: 结论 + 数据 + 改动文件三样即可, 不复述过程.
