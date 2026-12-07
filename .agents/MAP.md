# 曲率启动 代码地图

> 省 token 入口: 先看 `.agents/QUICK.md` (快照 / 定位表 / 最小验收集 / 坑清单).
> 本文件只回答 该动哪个文件; QUICK 回答 怎么最快找到并验证它.
>
> 用途: 想改某个功能时, 先在这里找到 该动哪个文件, 再进文件看 `@file` 头与函数注释.
> 约定: 每个 `src/*.js` 第一行都有 `@file 路径 | 职责 | 见 .agents/MAP.md`,
> 于是 `grep -r "@file" src/` 一条命令就能列出全部模块.
>
> 维护方式: 新增模块时同时改三处 —— 文件头的 @file, 本文件的表格, PLAN 的模块状态表.

## 一 分层

```
src/
├─ 数据与规则    config / parts / power / damage / guns / vehicle-spec / arenas / presets / clothing / music / rules / match / horde / bombard / modes / mode-help / mode-bomb / mode-bump / mode-core / mode-ring / mode-point / mode-hunt / mode-redlight / mode-intel
├─ 物理与仿真    physics / powertrain / weapons / breakage / obstacles / pickups / terrain / rider / curvature
├─ 渲染与表现    scene / models / textures / structures / fx / character / zombie / thumb / audio
├─ 联机          net / net-battle  (+ server/lan-server.mjs)
└─ 界面与流程    main / builder / home / room / input  (+ index.html)
```

一句话区分:
- **数据与规则** 只放数字与纯函数, 不 import three 与 rapier, 因此能在 node 里直接断言.
- **物理与仿真** 只碰刚体与零件账本, 不碰 DOM 与 three, 因此 `test/*.mjs` 可以无渲染跑完整对局.
- **渲染与表现** 只读物理层的状态与事件队列, 不反向依赖.
- **界面与流程** 是唯一同时认识 DOM 与上面三层的地方.

## 二 模块表

| 文件 | 职责 | 关键出口 |
|:---|:---|:---|
| `src/config.js` | 全部可调参数与三种 AI 人格 / 三档难度 | `CONFIG` `PERSONALITIES` `DIFFICULTY` `AUTHOR` |
| `src/parts.js` | 零件表, 蓝图, 连通性, 自动座椅, 编译成车辆配置 | `PARTS` `PART_GROUPS` `placeCell` `ensureSeat` `seatCellOf` `analyze` `validate` `compile` `splitComponents` |
| `src/power.js` | 动力组 (引擎编号/配对/按键) 与 制弹机供弹线, 轮子出力 | `nextEngineId` `bindPower` `pairLineFor` `normalizeBindings` `bindGun` `gunOf` `makersFeeding` `nearestGun` `WHEEL_POWER` |
| `src/damage.js` | 分块血量, 伤害类型与倍率, 结构完整度, 完整度护盾 | `PART_HP` `DAMAGE_TYPES` `applyDamage` `makePart` `structureRatio` `mobility` `wheelProtect` `riderProtect` |
| `src/guns.js` | 十种武器的弹药参数与炮位映射, 弹药箱份额与制弹机补弹 | `WEAPONS` `WEAPON_FOR_SLOT` `gunsFromBlocks` `createWeaponState` `regenAmmo` `makerRate` |
| `src/heat.js` | 过热与冷却的三段状态机 (纯函数) | `stepHeat` `canWork` `HEAT_MAX` |
| `src/smoke.js` | 烟雾场: 雾团的出生 / 胀开 / 消散 / 遮挡度 | `createSmokeField` `emitSmoke` `stepSmoke` `smokeCover` |
| `src/vehicle-spec.js` | 轮径表, 预设车展开, 炮口与离地高度推导 | `WHEEL` `WHEEL_SIZES` `makeSpec` `WHEEL_HP_SCALE` |
| `src/arenas.js` | 场地数据: 地形剖面, 出生垫与随机选址, 木桶, 水泥墩, 战壕与装饰; `intel` 货运场是无掩体的推箱专用平地 | `ARENAS` `pickSeatSpawns` `spawnsOf` |
| `src/presets.js` | 蓝图 ↔ 紧凑存档, localStorage 读写; 出战车辆 (一台) 与预设快照的边界 | `packBlueprint` `unpackBlueprint` `loadPresets` `loadDeployed` `saveDeployed` `deployedFromPreset` `sameCells` (`[x,y,z,kind,rot,size?,link?,gun?]`) |
| `src/clothing.js` | 服装单品表与默认搭配: 13 上装 / 13 下装 / 4 肤色 / 装饰 10 件 (含 无) | `CLOTHING` `DECO` `STYLE_LOOK` `DEFAULT_LOOK` `resolveLook` `decoById` |
| `src/music.js` | 背景乐谱 (纯数据) | `planStep` `noteFreq` `TOTAL_STEPS` |
| `src/physics.js` | 物理世界, 车辆工厂, 驾驶控制, 撞击结算, 车毁, 曲率 / 推进器 / 维修的推进, 原地扶正 (两秒前摇 + 两秒后摇, 侧倾三十七度即可按 R, 正立有提示) | `createPhysics` `stepPhysics` `applyControls` `stepRepair` `resetCar` `requestUpright` `stepUpright` `uprightCar` `wreckCar` |
| `src/powertrain.js` | 引擎 / 油箱 / 转向能力的存活账本, 油量, 电磁熄火 | `stepFuel` `engineFactor` `fuelFactor` `steerFactor` `canDrive` |
| `src/weapons.js` | 开火, 持续武器 (激光/烟雾), 护盾吸收, 弹道射线, 命中与溅射, 弹道透镜, 爆炸 | `updateWeapon` `triggered` `stepProjectiles` `stepBlasts` `stepShield` `aimDirRot` `elevCapOf` `nearestRider` |
| `src/breakage.js` | 打爆一块 → 关碰撞体 / 重算连通 / 拆碎块 | `breakPart` `retireWheel` |
| `src/obstacles.js` | 木桶 / 炸药桶 / 水泥墩的生成, 破坏两条路径 | `spawnProps` `spawnExplosives` `spawnBarriers` `damageProp` `breakProp` |
| `src/pickups.js` | 地图补给 (油桶 / 弹药箱): 撒点, 拾取判定, 定时重生 | `createPickups` `stepPickups` |
| `src/terrain.js` | 地形剖面与顶点 (物理渲染共用), 海岸战壕下挖 | `buildTerrain` `PROFILES` `COAST_TRENCHES` |
| `src/rider.js` | 驾驶员的血量, 落座点与受击体积 (躯干球 + 头球) | `createRider` `damageRider` `riderLocalPos` `RIDER_HIT_RADIUS` `RIDER_HEAD_OFFSET` |
| `src/curvature.js` | 曲率状态机与速度弯曲的纯函数 | `createCurve` `stepCurve` `bendVelocity` `takeStrain` |
| `src/scene.js` | 战场渲染: 车, 车轮, 驾驶员, 特效 (含 EMP 电弧与复位前后摇), 相机, 碎块, 曲率壳 | `GameScene` `CarView` `_syncEmp` |
| `src/models.js` | 全部程序化建模 (方块 / 炮 / 轮 / 木桶) | `createBlockObject` `createWheelMesh` `createBarrelObject` |
| `src/textures.js` | 全部程序化贴图 (canvas 现场画) | `tex` `texRepeat` |
| `src/fx.js` | 一个 Points 装全部粒子的粒子系统 | `ParticleSystem` |
| `src/character.js` | 1.8 格高三段人物与换装; 装饰挂在 head 节点里, 单槽位 | `createCharacter` `applyLook` `setSegmentStyle` `setDeco` |
| `src/zombie.js` | 丧尸模型与姿态: 同一套人物换灰绿皮肤 / 驼背 / 红眼, 四套配色, run 与 ride 两套姿势 | `createZombieModel` `poseZombie` |
| `src/pilot-idle.js` | 主页人物的待机小动作 (抱臂 / 叉腰 / 躺地翘腿 / 后空翻 / 起跑准备 / 伸懒腰 / 侧踢, 按权重随机, 站立 70%, 其余均分) | `createPilotIdle` `POSES` `IDLE_WEIGHTS` |
| `src/wind.js` | 主页背景的风 (微风 + 随机阵风) 与旗面顶点摆动 | `createWind` `waveCloth` `restCloth` |
| `src/thumb.js` | 预设俯视缩略图 (纯 canvas) | `planTopDown` `drawTopDown` |
| `src/audio.js` | WebAudio 合成: 引擎, 炮声, 命中, 爆炸, 音乐调度 | `audio` `enginePitch` `attenuation` |
| `src/ai.js` | AI 驾驶与开火: 站位规划, 弹道解算 (提前量 / 仰角 / 脱靶米数门限), 三种人格, 三档难度, 失能改行为; 模式目标的跨岛寻路, `direct` 归零站位, `modeSlow` 限速; 翻车自救与玩家同源, 走 `requestUpright` 的两秒前摇 + 两秒后摇, 落水才用 `resetCar` | `AIDriver` `solveSlotAim` `solveLaunchTan` `yawOf` `wrapPi` |
| `src/enemy-cars.js` | 12 台 AI 车图鉴与难度叠加 | `compileEnemy` `enemyCarKey` `enemyName` `REFERENCE_CARS` |
| `src/main.js` | 主循环, 模式切换, HUD, 面板, 临时菜单 | 见文件内 `----------` 分段 |
| `src/builder.js` | 车库/主页的 3D 建造器: 相机, 放置, 选中, 配对连线 (红=动力组 / 蓝=供弹, 走哪条由选中件决定) | `Builder` `beginPair` `pairTo` `gunLines` |
| `src/structures.js` | 可复用的场外建模: 高楼 / 沙袋 / 碉堡 / 捷克刺猬 / 岩石 / 木桥 / 铁丝网 / 木桩 | `createBuildingObject` `createSandbagObject` `createBunkerObject` `createHedgehogObject` `createRockObject` `createBridgeObject` `createWireFence` `createBeachPost` |
| `src/home.js` | 主页菜单, 出战车辆与预设快照面板, AI 图鉴, 换装面板, 个人页 (名字 / 称号 / 成就 / 战绩) | `createHome` `noteBuild` `adoptDeployed` `loadAsDeployed` `overwritePreset` `paintDeploy` |
| `src/profile.js` | 个人档案: 累计战绩, 19 条成就 (= 19 个称号), 解锁判定, 佩戴与摘下, 名字与称号拼接 (纯数据, 不碰 DOM) | `ACHIEVEMENTS` `recordBattle` `checkAch` `equipTitle` `composeName` `splitTitle` `summary` |
| `src/rules.js` | 对局规则数据: 十一个模式 (三套基础 + 八个玩法模式, 分娱乐 / 竞技两档并各自带枪械倍率), 时长档位, 四队表, 规则开关, 造物强度, 座位与人机上限 | `MODES` `MODE_CATS` `TIME_LIMITS` `TEAMS` `autoTeam` `RULE_FLAGS` `HP_TIERS` `MAX_SEATS` `MAX_BOTS` |
| `src/modes.js` | 玩法模式钩子层: 实现表, 每步推进, 撞击分发, HUD 与收局, 结算组表 (不引 three / rapier) | `MODE_IMPLS` `createModeState` `stepMode` `onModeImpact` `modeHud` `modeOver` `modeRows` `hasModeImpl` `flatDist` |
| `src/mode-bomb.js` | 炸弹车: 定时核心抽人, 撞人传递, 接手先减速三秒再持续加速, 爆炸自伤与溅射 | `BOMB` `bombMode` |
| `src/mode-bump.js` | 钢铁碰碰: 接触力判碰撞强度, 每对车冷却, 撞倒加分, 安全圈收缩且圈外掉血, 到目标分收局 | `BUMP` `bumpMode` |
| `src/mode-core.js` | 曲率核心: 定点停车充能加冕, 限时推力 / 回血强化, 挨打打断 | `CORE` `coreMode` |
| `src/mode-ring.js` | 缩圈: 宽限后乘性收缩到下限, 圈外持续掉血扣油并持续轰炸, 圈内回血与加权位置分 | `RING` `ringMode` |
| `src/mode-help.js` | 玩法模式共用工具: 定种子随机, 阵营划分 (组队 / 按座位), 存活, 落水找岸, 水平车速 | `makeRng` `sideSetup` `sideMembers` `isAlive` `findDry` `flatSpeed` |
| `src/mode-point.js` | 站点争夺: 三个中场站点, 圈内单方停车充能 (只对 `owner !== side` 的那一方累加), 占下后按秒计分, 无人则衰减; 不生成炮塔 | `POINT` `pointMode` |
| `src/mode-hunt.js` | 追猎: 抽一名猎人并三强化 (速度 / 防御 / 伤害), 猎人追杀其余人, 猎人倒下由凶手接管 | `HUNT` `huntMode` |
| `src/mode-redlight.js` | 一二三木头人: 灯序不给文字提示, 红灯车速超限即挨枪并落范围弹, 人机只靠观察别人动没动行动, 冲线判胜 | `REDLIGHT` `redlightMode` |
| `src/mode-intel.js` | 护送情报箱: 撞箱给冲量并滑行, 顶进非自家基地即判胜, 落水回场中; 箱子挡掩体, 人机绕到箱后持续顶推 | `INTEL` `intelMode` |
| `src/match.js` | 对局规则机: 计分, 击杀归属, 3 秒复活排程, 同队判据, 收局与全场最佳 | `createMatch` `stepMatch` `sameSide` `teamSuffix` `noteZombieKill` `finish` |
| `src/horde.js` | 丧尸场: 刷波, 追车, 爬车落点, 撕咬节拍, 中弹与击杀 (纯数据) | `HORDE` `createHorde` `stepHorde` `hurtZombie` `nearestZombie` `zombieWorld` |
| `src/bombard.js` | 轰炸排程: 预警 / 落弹的时间轴与场地内落点 | `BOMBARD` `createBombard` `stepBombard` `strikeProgress` |
| `src/net.js` | 局域网房间客户端 (WebSocket): 建房 / 加入 / 座位 / 事件 | `Net` |
| `src/net-battle.js` | 联机对局同步: 房主快照, 客机影子车插值, 规则机 / 丧尸 / 轰炸 / 世界物 / 损伤油弹 / 曲率 / 护盾 / 复位阶段, 命中与维修事件转发, 客机炮位回写 | `NetBattle` |
| `src/room.js` | 房间卡: 三栏设置 (长槽可按住拖动横滚), 角色卡, 人机增删与随机配装, 联机大厅 | `createRoom` `enableSlotDrag` `PALETTES` `paintSpec` |
| `server/lan-server.mjs` | 零依赖 Node 房间服务器: 单文件产物 + WebSocket 转发 + 局域网地址 | `start` |
| `src/input.js` | 键盘 / 鼠标 → 一帧输入 (含引擎按键组) | `Input` |
| `index.html` | 全部样式与 DOM 骨架 | `@file` 头在 `<head>` 里 |

## 三 按功能查

| 想改什么 | 动这里 | 具体位置 |
|:---|:---|:---|
| 手感 (加速 / 转向 / 抓地) | `config.js` → `physics.js` | `CONFIG.engine` `CONFIG.steering`; `applyControls` |
| 轮子出力与极速 | `power.js` → `parts.js` | `WHEEL_POWER` 表; `compile()` 的 `drive` |
| 伤害 / 血量 / 弹种克性 | `damage.js` | `PART_HP` `DAMAGE_TYPES.vs` |
| 加一种新零件 | `parts.js` → `models.js` → (可选) `damage.js` | `PARTS` `PART_GROUPS`; `BUILDERS` `MATSPEC`; `PART_HP` |
| 加一种新武器 | `guns.js` → `parts.js` → `power.js` → `models.js` | `WEAPONS` `WEAPON_FOR_SLOT` (power 的 GUN_KINDS 自动跟上); `PARTS` 一行; `buildXxx` |
| 动力组 / 引擎配对 / 按键 | `power.js` → `builder.js` → `main.js` | `bindPower` `bindGun`; 配对态与 红/蓝 两条线; 选中卡 |
| 建造交互 (放置 / 选中 / 删除) | `builder.js` | `beginPlace` `selectAt` `rotateActive` `removeAt` (座椅拒绝删除) |
| 存档格式 | `presets.js` | `packBlueprint` / `unpackBlueprint` 的字段顺序 |
| 物理表现 (断裂 / 碎块) | `breakage.js` → `scene.js` | `breakPart` `detachChunk`; `_makeDebris` |
| 特效与打击感 | `scene.js` → `fx.js` → `audio.js` | `onImpact` `applyHit` `_breakBurst`; `emit`; 各 `audio.*` |
| 曲率 | `curvature.js` → `physics.js` → `scene.js` | 状态机; `stepCurvature` `applyCurvatureBend`; `onCurve` |
| HUD 布局与透明度 | `index.html` → `main.js` | `#roster #weapon #status` 的 background; `buildRoster` `updateRoster` `updateHud` |
| 对局模式 / 计分 / 复活 | `rules.js` → `match.js` → `physics.js` | `MODES` `TIME_LIMITS`; `stepMatch` `respawnCar`; `outcome` 段 |
| 玩法模式 (炸弹车 / 碰碰 / 核心 / 缩圈 / 站点 / 追猎 / 木头人 / 情报箱) | `rules.js` → `modes.js` → `mode-*.js` → `physics.js` → `main.js` | `timed` `respawn` `net` `arena` 四个字段; `createModeState` `stepMode` `onModeImpact`; `physics.util` `stepMode` 调用点; `modeHud` `modeRows` 接线 |
| 模式自带的场地 | `rules.js` → `arenas.js` → `main.js` → `room.js` | 模式条目的 `arena`; `spawnLine` 固定出生线; `startBattle` 的 `modeDef.arena || conf.arena`; 房间卡的地图锁 |
| 模式的物理能力 | `physics.js` | `physics.util` 的 `damageAround` `hurtRider` `sameSide` `event`; `hurtRiderAt` 的 `ignoreProtect` |
| 模式的 AI 站位 | `ai.js` | `self.modeGoto` 覆盖链, `modeHold` / `modeSlow` 控速, `direct` 归零 keep |
| 丧尸 / 末日危机 | `horde.js` → `physics.js` → `zombie.js` → `scene.js` | `HORDE` `stepHorde` `stepHordeDamage`; `createZombieModel` `poseZombie`; `_syncZombies` |
| 轰炸区 | `bombard.js` → `physics.js` → `scene.js` | `BOMBARD` `stepBombard` `stepBombardDamage`; `_syncBombard` |
| 组队 / 四队 | `rules.js` → `match.js` → `weapons.js` | `TEAMS` `autoTeam`; `sameSide` `teamSuffix` |
| 临时菜单 | `main.js` + `index.html` | `togglePause` / `pauseTo*`; `#pauseMenu` |
| 开局流程与场地 | `main.js` → `arenas.js` | `startBattle`; `ARENAS` |
| AI 行为 | `ai.js` → `config.js` | `AIDriver.update` `_updateFire` `solveSlotAim` `solveLaunchTan`; `PERSONALITIES` `DIFFICULTY` `CONFIG.ai.aim` |
| 版本号 | `src/VERSION` | 构建期注入; `index.html` 的占位字要一起改 |

## 四 测试与验收

| 目录 | 内容 | 跑法 |
|:---|:---|:---|
| `test/*.mjs` | 35 套无渲染验收: 物理, 零件, 武器, AI 与准头, 曲率, 动力组, 合影规则, 房间与死斗, 联机快照, 玩法模式, 第二档四个模式 (`modes2.mjs`)… | `node test/xxx.mjs`, 末行打印 `全部通过` |
| `.shot/net_full.mjs` | 双浏览器联机: 规则时钟 / 丧尸 / 轰炸 / 木桶 / 补给 / 损伤油弹 / 炮位回写 | 8137 服务器 + 9223 与 9224 |
| `.shot/net_modes.mjs` | 双浏览器联机: 玩法模式私有状态 (持有者 / 引信 / 圈) 与模式事件 / 模式栏解禁 | 同上, 需先 `npm run build:single` |
| `.shot/*.mjs` | 无头 Chrome 的 CDP 脚本: 真实点击, 截图, 断言 DOM | 先开 dev server 与 9223 调试端口 |
| `.shot/release_smoke.mjs` | 单文件产物冒烟 (file:// 下双击即玩) | 先 `npm run build:single` 并同步桌面 |
| `.shot/power_ui.mjs` | 动力组 UI: 配对态, 红线, HUD 角标, 临时菜单 | 同上 |
| `.agents/PLAN.md` | 里程碑与验收标准 (唯一进度来源) | — |
| `.agents/DEVLOG.md` | 每阶段做了什么与踩了什么坑 | — |

