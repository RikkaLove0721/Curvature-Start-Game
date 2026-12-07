/* @file src/physics.js | 物理世界, 车辆工厂, 驾驶与撞击 | 见 .agents/MAP.md */
import { CONFIG } from './config.js';
import { PRESETS, makeSpec, spawnHeight, WHEEL_HP_SCALE } from './vehicle-spec.js';
import { buildTerrain } from './terrain.js';
import { applyDamage, makePart, riderProtect, wheelProtect, structureRatio } from './damage.js';
import { updateWeapon, stepProjectiles, stepBlasts, triggered, stepShield } from './weapons.js';
import { pushEvent } from './events.js';
import { stepHeat } from './heat.js';
import { createSmokeField, stepSmoke } from './smoke.js';
import { breakPart, retireWheel, blowUpCar } from './breakage.js';
import { WEAPON_FOR_SLOT, regenAmmo } from './guns.js';
import { createRider, damageRider, riderLocalPos } from './rider.js';
import { spawnProps, spawnBarriers, spawnExplosives, damageProp } from './obstacles.js';
import {
  spawnsOf,
  allSpawnsOf,
  pickSeatSpawns,
  generateBridges,
  navRoute,
  islandZoneAt,
  nearestIslandCenter,
} from './arenas.js';
import { createPickups, stepPickups } from './pickups.js';
import { sameSide, stepMatch, noteZombieKill } from './match.js';
import { stepHorde, hurtZombie, HORDE, zombieWorld } from './horde.js';
import { stepBombard, BOMBARD } from './bombard.js';
import { stepMode, onModeImpact } from './modes.js';
import {
  bendAngle,
  bendVelocity,
  createCurve,
  stepCurve,
  takeStrain,
} from './curvature.js';
import {
  canDrive,
  createFuel,
  engineFactor,
  enginesOf,
  fuelCapacity,
  fuelFactor,
  refreshComponents,
  stepFuel,
  steerFactor,
  wheelStateOf,
} from './powertrain.js';

const IDLE = { steer: 0, throttle: 0, brake: false, fire: false, boost: false };
/*
 * 原地复位的前摇 / 后摇期间用的输入: 方向与油门归零, 刹车踩死, 不开火.
 * 单独一份而不是改调用方的 input, 因为 AI 与联机客机的输入对象不归这里所有.
 */
const RESET_LOCK = Object.freeze({ steer: 0, throttle: 0, brake: true, fire: false, boost: false, curve: false });
const IMPACT_COOLDOWN = 0.35;

/*
 * 创建物理世界: 地面 加 空气墙 加 若干车辆 加 场地障碍.
 *
 * opts.arena 给了就用那张场地的地形剖面, 出生点, 木桶与水泥墩;
 * 不给则退回 平地 + 撒木桶 的旧行为 —— 仿真脚本与旧测试都靠这一条不动。
 * opts.rough 是旧参数, 等价于 起伏地形但没有场地数据.
 * opts.flat 在仿真脚本里表示 只有一块地面的干净世界, 此时不撒木桶.
 * opts.enemy 为假时不生成敌方车.
 */
export function createPhysics(RAPIER, opts = {}) {
  const arena = opts.arena || null;
  const seed = opts.seed ?? (arena && arena.bridgeSeed) ?? Math.random() * 4294967295;
  /*
   * 出生点要分两份:
   * - allSpawns 是 全部可能的出生位置, 只用于把地形压平 —— 随机出生的图
   *   必须在建图时把所有垫子都压好, 否则这一局刚好抽到没压过的那块, 车就站在坡上;
   * - spawns 是 这一局真正摆车的那几个.
   */
  const allSpawns = arena ? allSpawnsOf(arena) : spawnsOf(null);
  const profile = arena ? arena.terrain : opts.rough ? 'dunes' : CONFIG.world.flat !== false ? 'flat' : 'dunes';
  const flat = profile === 'flat';
  const withProps = opts.barrels ?? opts.flat !== true;
  const withEnemy = opts.enemy !== false;

  /* 海岛: 每局重新掷一次木桥, 缺哪条边由这局决定 */
  const bridges = arena && arena.terrain === 'islands' ? generateBridges(seed) : [];

  const world = new RAPIER.World({ x: 0, y: CONFIG.gravity, z: 0 });
  world.timestep = CONFIG.fixedDt;
  const eventQueue = new RAPIER.EventQueue(true);

  /* 地面: 物理与渲染共用同一份顶点. 平地直接给一个巨大的立方体碰撞器 */
  const terrain = buildTerrain({
    profile,
    spawns: allSpawns,
    size: CONFIG.world.terrainSize,
    segments: CONFIG.world.terrainSegments,
    bridges,
    arena,
  });
  const ground = terrain.heightAt;
  const groundBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  if (flat) {
    const half = terrain.size / 2;
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(half, 1, half).setTranslation(0, -1, 0).setFriction(1.0),
      groundBody
    );
  } else {
    world.createCollider(
      RAPIER.ColliderDesc.trimesh(terrain.positions, terrain.indices).setFriction(1.0),
      groundBody
    );
  }

  addWalls(RAPIER, world);

  /* 木桥是静刚体: 桥面能站, 两侧的低栏把车拦在桥上 */
  const bridgeColliders = addBridges(RAPIER, world, bridges);

  /*
   * 水.
   *
   * 只有 剖面自带水面 的图才有这一份. 水面本身没有碰撞体 (车要能掉进去),
   * 判定全在 stepWater 里做: 车心低于水面且脚下是海床, 就算进水.
   */
  const water = terrain.waterLevel === null || terrain.waterLevel === undefined
    ? null
    : {
      level: terrain.waterLevel,
      /* 这里的水深由地面高度决定, 于是 浅滩 与 深海 是同一条公式 */
      depthAt: (x, z) => terrain.waterLevel - ground(x, z),
      isWaterAt: (x, z) => ground(x, z) < terrain.waterLevel - 0.05,
      bridges,
    };


  /*
   * 玩家车可以由拼装系统提供. 给了 playerSpec 就直接用它,
   * 不给则退回手写预设, 这样仿真脚本与旧路径都不用改.
   *
   * 2 人以上的对局走 specs: 每个座位一份已经编译好的车, 顺序就是座位顺序,
   * 出生点按同一顺序取. playerIndex 指定本地玩家坐哪一台 —— 相机与 HUD
   * 都按 physics.player 走, 于是联机客机把 自己 指到对应的车上即可.
   */
  const cars = [];
  /* 碰撞体到零件的反查表, 炮弹命中方块时靠它定位到具体零件 */
  const partByCollider = new Map();
  const roster = Array.isArray(opts.specs) && opts.specs.length ? opts.specs : null;

  /*
   * 这一局的座位出生点.
   *
   * 随机出生的图 (海岛) 从出生垫里抽, 其余图按场地表里写死的那四个位置.
   * 抽的时候前两台一定落在不同的岛上 —— 见 arenas.pickSeatSpawns.
   */
  const seatCount = roster ? roster.length : withEnemy ? 2 : 1;
  const spawns = arena && arena.randomSpawns
    ? pickSeatSpawns(arena, seatCount, opts.spawnRand || Math.random)
    : spawnsOf(arena);

  let player = null;
  let enemy = null;

  if (roster) {
    roster.forEach((entry, i) => {
      const place = spawns[i % spawns.length];
      const car = createCar(RAPIER, world, entry.spec || PRESETS.player, {
        x: place.x,
        y: ground(place.x, place.z),
        z: place.z,
        yaw: place.yaw,
      }, partByCollider);
      car.groundFlat = flat;
      /* 座位号与人机标记: 联机同步与 HUD 都要按座位找车 */
      car.seatIndex = i;
      car.name = entry.name || (entry.spec && entry.spec.name) || '';
      car.bot = !!entry.bot;
      /*
       * 人机的补给补偿, 与旧路径给敌方车的那一份相同:
       * 取消自动回油之后, 一台没有补给件的对手在四十秒后就是一块停着的靶子,
       * 而 AI 不会 为了省油松开油门. 玩家这边没有这份补偿, 补给件要自己挂.
       */
      if (car.bot) {
        car.extraOilMakers = 2;
        car.makerBaseline = 1;
      }
      cars.push(car);
    });

    const idx = Math.max(0, Math.min(cars.length - 1, opts.playerIndex | 0));
    player = cars[idx];
    enemy = cars.find((c) => c !== player) || null;
  } else {
    player = createCar(RAPIER, world, opts.playerSpec || PRESETS.player, {
      x: spawns[0].x,
      y: ground(spawns[0].x, spawns[0].z),
      z: spawns[0].z,
      yaw: spawns[0].yaw,
    }, partByCollider);
    cars.push(player);

    /*
     * 地形是不是平的, 每台车各记一份.
     * 履带的 地形适应性差 就靠这一个布尔: 它不该回头去读 terrain 对象,
     * 那会把 一块地形 与 一台车 绑在一起, 仿真测试也不好造.
     */
    player.groundFlat = flat;

    if (withEnemy) {
      /*
       * 敌方车可以由难度档位提供. 难度只改 预设车 / 准头 / 反应延迟,
       * 车的部分就从这里进来; 不给则用标准预设.
       */
      enemy = createCar(RAPIER, world, opts.enemySpec || PRESETS.enemy, {
        x: spawns[1].x,
        y: ground(spawns[1].x, spawns[1].z),
        z: spawns[1].z,
        yaw: spawns[1].yaw,
      }, partByCollider);
      cars.push(enemy);
      enemy.groundFlat = flat;
      enemy.seatIndex = 1;
      enemy.extraOilMakers = 2;
      enemy.makerBaseline = 1;
    }
    player.seatIndex = 0;
  }

  /*
   * 把场地信息挂到每台车上.
   *
   * 车自己带着一份水与导航, 于是 控制器 (玩家或 AI) 不需要认识 physics:
   * AI 只要问 this.self.nav 就能知道 我在哪座岛、下一座桥在哪.
   */
  for (const car of cars) {
    car.arena = arena;
    car.water = water;
    car.nav = arena && arena.terrain === 'islands'
      ? {
        bridges,
        zoneAt: islandZoneAt,
        route: (from, to) => navRoute(bridges, from, to),
        nearest: nearestIslandCenter,
      }
      : null;  }

  const byCollider = new Map();
  for (const car of cars) {
    for (const h of car.colliderHandles) byCollider.set(h, car);
  }

  const physics = {
    world,
    eventQueue,
    terrain,
    arena,
    water,
    bridges: bridgeColliders,
    cars,
    player,
    enemy,
    byCollider,
    partByCollider,
    /* 木桶碰撞体到木桶的反查, 用于把 车撞桶 的接触事件认出来 */
    propByCollider: new Map(),
    cooldown: new Map(),
    spawn: player.spawn,
    RAPIER,
    /* 弹道与命中事件. 事件由表现层在每帧末尾取走, 因此用队列而不是返回值 */
    projectiles: [],
    nextShotId: 1,
    pendingHits: [],
    /* 被打断下来、已经脱离车身的碎块, 由场景层负责显示 */
    debris: [],
    nextDebrisId: 1,
    /*
     * 车身被撕开一截的记录. 结构断裂是物理层自己做的决定,
     * 表现层需要知道 什么时候 在哪儿 断了, 才能给火花, 尘土与撕裂声.
     */
    tears: [],
    /*
     * 车上的人倒下之后, 整台车炸开的那几笔记录.
     * 表现层用它放火球 / 冲击环 / 震屏与爆炸声; 爆炸本身没有伤害,
     * 伤害在 让人倒下 的那一发里已经结算完了.
     */
    blows: [],
    /*
     * 车上炸药桶被引爆的记录.
     *
     * breakage 只负责 把位置记下来, 真正结算溅射的是 weapons.stepBlasts ——
     * 让 breakage 去 import weapons 会绕成环 (weapons 已经 import breakage),
     * 于是这里传的是 数据 而不是回调.
     */
    blasts: [],
    /* 助推点火的记录, 表现层用它喷火与放声音 */
    boosts: [],
    /*
     * 曲率态的启停记录. 音效 / 震屏 / 镜头推拉都只在这里发生一次,
     * 而不是让表现层每帧去比对 car.curve.active 的前后值.
     */
    curveEvents: [],
    /* 场地木桶与它们碎掉之后的木片 */
    props: [],
    /* 水泥墩单独留一份: 它们是静的, 表现层不必每帧同步, 结算时也好统计 */
    barriers: [],
    nextPropId: 1,
    splinters: [],
    nextSplinterId: 1,
    /* 车撞桶的接触记录, 表现层取走做音效与扬尘 */
    propHits: [],
    /* 地图补给 (油桶 / 弹药箱) 与 拾取记录 */
    pickups: null,
    pickupEvents: [],
    /*
     * 烟雾场: 一百多团雾只活在这一个数组里.
     * 它不参与物理, 于是 物理层 与 渲染层 之间只有 位置与半径 这两个数.
     */
    smoke: createSmokeField(),
    /* 维修器修好一块时记一笔, 表现层用它出焊花并把那一格的颜色刷回去 */
    repairs: [],
    /*
     * 局内累计时间, 秒. 目前只用来给 人被打倒 记一个时间戳,
     * 于是表现层能算出 倒下多久了. 顺手也给将来的回合计时留了口子.
     */
    clock: 0,
    /*
     * 胜负结论. 一旦判定就不再变, 由主循环读一次并切到结算界面.
     * winner 为 null 表示还没分出胜负.
     */
    outcome: null,
    /*
     * 规则机.
     *
     * 没有 match 时 (仿真脚本 / 旧路径) 本局按 死斗 处理: physics.outcome
     * 自己判, 同队免伤与计时复活都不参与, 于是旧的自测一条都不用改.
     */
    match: opts.match || null,
    /* 丧尸场与轰炸区: 只有对应模式 / 规则打开时才存在 */
    horde: opts.horde || null,
    bombard: opts.bombard || null,
    /*
     * 玩法模式的状态 (炸弹车 / 钢铁碰碰 / 曲率核心 / 缩圈).
     *
     * 与 horde / bombard 同级: 都是 纯数据 + 每步推进, 由 modes.js 调度.
     * 老三个模式 (死斗 / 歼灭战 / 末日危机) 不需要它, 于是这里是 null,
     * 它们那条路径一个字节都不用改.
     */
    modeState: opts.modeState || null,
    /* 模式层要用的几个口子. 走 util 而不是 import, 否则会绕成 modes ↔ physics 环 */
    util: null,
    /* 模式的一次性事件 (核心落地 / 爆炸 / 传递), 表现层每帧取走 */
    modeEvents: [],
    /* 这一局排好的出生点: 复活时从这里重抽一个, 离活人最远的那个 */
    spawns,
  };

  /*
   * 模式层的三个口子.
   *
   * 挂在这里而不是让主循环直接调私有函数, 是因为模式文件不该 import
   * 这个模块 (会绕成 modes → physics → modes). 传一个对象进去,
   * 依赖方向就只剩 主循环 → 两边.
   */
  physics.util = {
    /* 对一个点周围的所有车结算零件伤害 + (可选) 人的伤害 */
    damageAround(point, radius, total, label, opts = {}) {
      return damageAround(physics, point, radius, total, label, opts);
    },
    /* 直接扣一台车上那个人的血, 带 stats / 事件 / 倒下 */
    hurtRider(car, amount, point, kind, opts) {
      return hurtRiderAt(physics, car, amount, point, kind, opts);
    },
    /* 同队 / 免伤 判据. 模式不该各写一套 if */
    sameSide(a, b) {
      return sameSide(physics.match, a, b);
    },
    /* 表现层事件 (爆炸火光 / 核心落地 / 传递) */
    event(ev) {
      physics.modeEvents.push(ev);
      if (physics.modeEvents.length > 24) physics.modeEvents.shift();
    },
  };


  if (withProps) {
    spawnProps(physics, {
      ...(arena && arena.barrels ? arena.barrels : {}),
      ground,
      waterLevel: terrain.waterLevel,
    });
    /* 炸药桶与木桶分开撒: 它们数量少, 间距要求也不同 */
    spawnExplosives(physics, arena && arena.explosives ? arena.explosives : {});
    /*
     * 水泥墩与木桶一起生成, 也一起被 opts.flat 关掉 ——
     * 仿真脚本要的是 只有一块地面的干净世界, 多一面墙就会让
     * 位移与速度的断言全部报废.
     */
    if (arena && arena.barriers) spawnBarriers(physics, arena.barriers, ground);
  }

  /*
   * 地图补给与障碍同一条口子: 也受 withProps 控制.
   * 仿真脚本要的是 干净世界 —— 一颗油桶飞过来补满油, 会让
   * 油量消耗 这类断言直接失效.
   */
  if (withProps) physics.pickups = createPickups(physics);

  return physics;
}

/*
 * 空气墙.
 *
 * 一圈看不见的竖板, 内表面正好落在 可视光圈 的半径上.
 *
 * 旧版是四面方墙: 正方形的边贴着半径 100 的圆, 但四个角伸到 141 米 ——
 * 于是玩家沿着对角线能开出光圈四十米才撞墙, 看到的是 边界画错了.
 * 现在是 180 段正多边形, 每一段的面心都落在同一个半径上, 误差只有几厘米.
 */
function addWalls(RAPIER, world) {
  const a = CONFIG.world.arena;
  const h = CONFIG.world.wallHeight;
  const thick = 2;
  const segments = 180;
  const len = ((2 * Math.PI * a) / segments) * 1.06;
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());

  for (let i = 0; i < segments; i++) {
    const ang = (i / segments) * Math.PI * 2;
    /* 板心放在 半径 a + 半厚 上, 于是内表面正好是 a */
    const r = a + thick / 2;
    const x = Math.sin(ang) * r;
    const z = Math.cos(ang) * r;
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(len / 2, h / 2, thick / 2)
        .setTranslation(x, h / 2, z)
        .setRotation(quatFromYaw(ang))
        .setFriction(0.4)
        .setRestitution(0.05),
      body
    );
  }
}

/*
 * 木桥的物理.
 *
 * 一条桥 = 一块桥面 + 两根低栏. 桥面用 cuboid, 不建 trimesh ——
 * 桥面本来就是一块平板, 用网格反而是把简单的事做复杂.
 *
 * 低栏只有 0.55 米高: 它能拦住车不掉下去, 又不像真正的墙那样把桥变成一条槽.
 * 桥宽 6.4 米, 两侧各让出 0.3 米, 中间还有 5.8 米, 两台车能并排过.
 */
function addBridges(RAPIER, world, bridges) {
  if (!bridges.length) return [];
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());

  for (const br of bridges) {
    const q = quatFromYaw(br.yaw);

    world.createCollider(
      RAPIER.ColliderDesc.cuboid(br.w / 2, 0.22, br.len / 2)
        .setTranslation(br.x, br.deck - 0.22, br.z)
        .setRotation(q)
        .setFriction(0.9)
        .setRestitution(0.04),
      body
    );

    for (const side of [-1, 1]) {
      const ox = side * (br.w / 2 - 0.15);
      const wx = br.x + Math.cos(br.yaw) * ox;
      const wz = br.z - Math.sin(br.yaw) * ox;
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(0.12, 0.28, br.len / 2)
          .setTranslation(wx, br.deck + 0.28, wz)
          .setRotation(q)
          .setFriction(0.5)
          .setRestitution(0.05),
        body
      );
    }
  }
  return bridges;
}

/*
 * 车辆工厂. 一辆车 等于 一个刚体 加 多个碰撞块 加 一个射线式车辆控制器.
 * 同时建立零件的血量账本: 每个碰撞块与每个车轮各是一个零件.
 */
function createCar(RAPIER, world, preset, place, partByCollider) {
  /*
   * 预设车走 makeSpec 展开, 拼装车已经是展开好的配置, 带 wheels 与 blocks 就直接用.
   */
  const spec = preset.wheels && preset.blocks ? preset : makeSpec(preset);
  const ride = spec.rideHeight ?? spawnHeight();
  const y = place.y + ride + 0.08;
  const yawQ = quatFromYaw(place.yaw || 0);

  const chassis = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(place.x, y, place.z)
      .setRotation(yawQ)
      .setLinearDamping(0.06)
      .setAngularDamping(0.5)
      .setCcdEnabled(true)
  );

  const car = {
    id: preset.id || 'car',
    spec,
    chassis,
    colliderHandles: [],
    parts: { blocks: [], wheels: [] },
    /*
     * 驾驶员.
     *
     * 胜负判据是人, 不是车. 于是每个人物必须挂在一台车上,
     * 并且知道自己的座位在哪 —— 表现层据此把人摆到椅子上.
     */
    rider: createRider(spec),
    /*
     * 弹药状态在车辆数据里已经按炮位建好了, 这里只复制一份.
     * 不能共用同一个对象: 两局之间反复开战会把弹药扣穿.
     */
    weapon: cloneWeapon(spec.weapon),
    spawn: { x: place.x, y, z: place.z, yaw: place.yaw || 0 },
    /* 运行时状态, 由控制器写入 */
    stalled: 0,
    flipTimer: 0,
    /* 结构断裂时以核心块为 车 的锚点, 见 breakage.js */
    coreIndex: 0,
    /*
     * 对局统计.
     *
     * 只记 能画在结算页上的数, 不做通用账本: shots 与 hits 用来算命中率,
     * dealt / taken 用来报 打了多少 挨了多少, blocksLost 报 掉了几个零件.
     * 这些数字由武器与伤害两条路径各自累加, 于是不必在结算时回去遍历残骸.
     */
    stats: { shots: 0, hits: 0, dealt: 0, taken: 0, blocksLost: 0 },
    /* 这一局点火过几次助推. 只用于测试与结算, 不影响手感 */
    boosts: 0,
    /* 两次点火之间的冷却, 由 applyControls 递减 */
    boostCd: 0,
    /*
     * 本帧正在喷的推进器 / 喷射器, 以及它们的喷口朝向.
     *
     * 由 stepBoosters 每帧重写, 表现层拿去喷火 —— 用 状态 而不是 事件,
     * 是因为 持续喷射 没有 一次 这个单位: 松开就灭, 不该留下残余事件.
     */
    thrusterFx: [],
    /*
     * 电磁脉冲剩余时间. 大于 0 时全部引擎失灵: 炮位不响, 车也没有驱动力.
     * 由 weapons 在命中时写入, 由这里每步递减.
     */
    empTimer: 0,
    /* 电子护盾的当前状态 (active / 半径 / 圆心). 由 weapons.stepShield 每帧重写 */
    shield: null,
    /*
     * 曲率状态. 两台车各一份, 于是敌方将来装上同样的驱动就有同一套规则.
     * 充能 / 启动 / 耗尽 / 过载 的状态机在 curvature.js, 这里只放数据.
     */
    curve: createCurve(),
    /*
     * 水与场地导航.
     *
     * submerged 由 stepWater 每步重写: 车心低于水面且脚下是海床.
     * nav 只有海岛图有, 是 AI 过桥用的 岛 — 桥 — 岛 寻路.
     */
    submerged: false,
    waterTimer: 0,
    water: null,
    nav: null,
  };

  spec.blocks.forEach((b, i) => {
    const collider = world.createCollider(
      RAPIER.ColliderDesc.cuboid(b.w / 2, b.h / 2, b.d / 2)
        .setTranslation(b.x, b.y, b.z)
        .setDensity(b.density ?? spec.bodyDensity)
        .setFriction(0.5)
        .setRestitution(0.08)
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(CONFIG.combat.contactForceThreshold),
      chassis
    );
    car.colliderHandles.push(collider.handle);

    const part = makePart('block', b.slot, i, spec.hpScale || 1);
    part.collider = collider;
    part.local = { x: b.x, y: b.y, z: b.z };
    /* 格坐标只用于断结构时的六邻接判定, 预设车没有格, 也就不会被拆 */
    part.cell = b.cell || null;
    /*
     * 颜色与朝向要带到零件上.
     *
     * 颜色: 碎块按被打掉那一块的原色染色, 于是 掉下来的装甲是装甲色,
     *       而不是一律的钢灰 —— 后者看起来像从别的车上掉下来的.
     * 朝向: 助推器与推土铲的效果方向由它自己决定, 物理层不能回头去查 spec.
     */
    part.color = b.color;
    part.rot = b.rot || 0;
    /*
     * 这块动力组物品挂在哪台引擎上 (按键序号, -1 = 未接线).
     * 蒸汽与助推都靠它决定 按哪个键才动, 见 weapons.triggered.
     */
    part.engine = b.engine === undefined ? -1 : b.engine;
    /*
     * 制弹机配给哪一门炮 (方块下标, -1 = 车上没有炮).
     * 配对在编译时按 最近距离 定好, 运行时只读它数 这台炮还有几台活的制弹机.
     */
    part.pair = b.pair === undefined ? -1 : b.pair;
    car.parts.blocks.push(part);
    partByCollider.set(collider.handle, { car, part });
  });

  /*
   * 纵向加速度上限.
   *
   * 逐轮出力只由轮径与轮数决定, 轻车的 总推力除以自重 会明显高于重车.
   * 这里在 建车时 把 总驱动力 压到 质量 × maxDriveAccel 以内.
   * 只在超过上限时才缩放, 于是标准车与重车的油门响应不变,
   * 轻骑不会在坡上 车头一抬 就把自己折过去.
   */
  {
    let total = 0;
    let trackTotal = 0;
    for (const w of spec.wheels) {
      if (!w.drive) continue;
      const f = w.force === undefined ? spec.drive.forcePerWheel : w.force;
      total += f;
      if (w.track) trackTotal += f;
    }
    /*
     * 履带份额参与这道闸. 纯履带车取满 trackAccelScale, 纯轮车取 1,
     * 混装按 履带推力 / 总推力 插值 —— 一条履带一条轮的车落在中间.
     */
    const trackShare = total > 0 ? trackTotal / total : 0;
    const scale = 1 - trackShare * (1 - (CONFIG.engine.trackAccelScale ?? 1));
    const cap = chassis.mass() * CONFIG.engine.maxDriveAccel * scale;
    car.driveScale = total > cap && cap > 0 ? cap / total : 1;
  }

  /* 核心块 = 最靠近车身原点的方块. 它的连通组就是 车, 其余组都会被拆掉 */
  {
    let best = Infinity;
    car.parts.blocks.forEach((p, i) => {
      const d = p.local.x * p.local.x + p.local.y * p.local.y + p.local.z * p.local.z;
      if (d < best) {
        best = d;
        car.coreIndex = i;
      }
    });
  }

  /* 履带条的血量池, 键是 compile 给的 trackGroup */
  const beltPools = new Map();

  spec.wheels.forEach((w, k) => {
    /*
     * 履带整条共用一份血量.
     *
     * 同一组 (相邻同尺寸) 的每一节都指向同一个 pool 对象, 于是 打哪一节
     * 扣的都是同一份血 —— 这才是 一条履带 该有的样子: 它不是四只轮子,
     * 它是一条履带。池一空, 整条同时判死 (见 damage.applyDamage),
     * 断裂流程由 stepPhysics 末尾统一补跑.
     *
     * 每节的血量仍按组大小放大: 一条越长的履带越厚实, 这条手感留了下来,
     * 只是它现在 合计在一份池里, 不再分散在四份各自的血条上.
     */
    const trackBoost = w.track ? 1 + 0.45 * ((w.trackCount || 1) - 1) : 1;
    const slot = w.track ? 'track' : 'wheel';
    const part = makePart('wheel', slot, k, (WHEEL_HP_SCALE[w.size] ?? 1) * trackBoost * (spec.hpScale || 1));
    part.size = w.size || 's';
    part.cell = w.cell || null;
    part.track = !!w.track;
    part.trackGroup = w.trackGroup;
    part.trackCount = w.trackCount || 1;
    if (w.track) {
      let pool = beltPools.get(w.trackGroup);
      if (!pool) {
        pool = { hp: 0, max: 0, members: [] };
        beltPools.set(w.trackGroup, pool);
      }
      pool.members.push(part);
      part.pool = pool;
      /*
       * 挂在哪台引擎上 (按键序号). null = 这台车没有 履带挂引擎 这个概念
       * (手写预设车), -1 = 没挂 / 挂的引擎不在车上.
       */
      part.beltEngine = w.beltEngine === undefined ? null : w.beltEngine;
    }
    car.parts.wheels.push(part);
  });

  /*
   * 把每一组的血量池合起来.
   *
   * 池的总量取 各节旧血量的和: 一条四节的履带原本是 四份 2.35 倍血,
   * 现在是一份 9.4 倍血 —— 总耐久不变, 变的是 打哪一节都算数.
   */
  for (const pool of beltPools.values()) {
    let max = 0;
    for (const m of pool.members) max += m.maxHp;
    pool.max = max;
    pool.hp = max;
    for (const m of pool.members) {
      m.hp = pool.hp;
      m.maxHp = pool.max;
    }
  }

  /*
   * 拼装车的车轮格同时是一块结构方块, 这里把两者接起来:
   * 射线打到车轮格时优先判成打中轮胎, 打中轮胎才是打瘸的正确入口.
   */
  spec.wheels.forEach((w, k) => {
    for (const part of car.parts.blocks) {
      if (part.wheel !== undefined) continue;

      /* 拼装车有格坐标, 直接按格对齐, 挂臂几何怎么偏移都不影响配对 */
      if (w.cell && part.cell) {
        if (
          part.cell.x !== w.cell.x ||
          part.cell.y !== w.cell.y ||
          part.cell.z !== w.cell.z
        ) continue;
        part.wheel = k;
        car.parts.wheels[k].block = part.index;
        break;
      }

      /* 预设车没有格坐标, 退回按车身本地坐标比对 */
      const hard = w.hardOffset ?? spec.wheel.hardPointY;
      const blockY = (w.y === undefined ? spec.wheel.hardPointY : w.y) - hard;
      if (Math.abs(part.local.x - w.x) > 0.02) continue;
      if (Math.abs(part.local.z - w.z) > 0.02) continue;
      if (Math.abs(part.local.y - blockY) > 0.02) continue;
      part.wheel = k;
      car.parts.wheels[k].block = part.index;
      break;
    }
  });

  /*
   * 车身包络盒.
   *
   * 碾压判定要回答 一个人是不是被压在车底下, 靠的是 人的位置 落在
   * 这台车的本地包围盒里, 而不是 两块碰撞体有没有接触.
   *
   * 这也是那个 裸露的人撞不到 的真因: 人没有碰撞体, 车架被打光之后
   * 车与人的接触事件根本不会发生, 于是只能靠几何判定补这一刀.
   */
  {
    let minX = -0.5;
    let maxX = 0.5;
    let minZ = -0.5;
    let maxZ = 0.5;
    let maxY = 0.6;
    for (const b of spec.blocks) {
      minX = Math.min(minX, b.x - b.w / 2);
      maxX = Math.max(maxX, b.x + b.w / 2);
      minZ = Math.min(minZ, b.z - b.d / 2);
      maxZ = Math.max(maxZ, b.z + b.d / 2);
      maxY = Math.max(maxY, b.y + b.h / 2);
    }
    for (const w of spec.wheels) {
      minX = Math.min(minX, w.x - 0.3);
      maxX = Math.max(maxX, w.x + 0.3);
      minZ = Math.min(minZ, w.z - 0.3);
      maxZ = Math.max(maxZ, w.z + 0.3);
    }
    car.bounds = { minX, maxX, minZ, maxZ, maxY };
  }

  const vehicle = world.createVehicleController(chassis);
  const W = spec.wheel;

  spec.wheels.forEach((w, i) => {
    /* 预设车没有逐轮参数, 整台车共用一个 WHEEL 表 */
    const size = w.radius !== undefined ? w : W;
    const hardY = w.y === undefined ? W.hardPointY : w.y;

    vehicle.addWheel(
      { x: w.x, y: hardY, z: w.z },
      { x: 0, y: -1, z: 0 },
      { x: -1, y: 0, z: 0 },
      size.suspensionRestLength,
      size.radius
    );
    vehicle.setWheelSuspensionStiffness(i, size.suspensionStiffness);
    vehicle.setWheelSuspensionCompression(i, size.suspensionCompression);
    vehicle.setWheelSuspensionRelaxation(i, size.suspensionRelaxation);
    vehicle.setWheelMaxSuspensionTravel(i, size.maxSuspensionTravel);
    vehicle.setWheelMaxSuspensionForce(i, size.maxSuspensionForce);
    vehicle.setWheelFrictionSlip(i, size.frictionSlip);
    vehicle.setWheelSideFrictionStiffness(i, size.sideFrictionStiffness);
    vehicle.setWheelSuspensionRestLength(i, size.suspensionRestLength);
  });

  car.vehicle = vehicle;

  /*
   * 引擎表.
   *
   * 拼装车由 compile 给出 [{eid,name,key,block}], 顺序就是按键顺序.
   * 手写预设车 (PRESETS / 敌方旧预设) 没有这个概念, 补一台 隐形引擎:
   * 它的 block 是 -1 (打不掉), 于是 预设车永远有一台活引擎 ——
   * 与重构之前 预设车不需要引擎也能开 的行为一致.
   */
  car.engines = spec.engines && spec.engines.length
    ? spec.engines.map((e) => ({ ...e }))
    : [{ eid: 1, name: '引擎1', key: 0, block: -1 }];
  /*
   * 每台引擎活没活. 打掉引擎那一块 = 这台引擎死了, 挂在它身上的炮与助推一起哑.
   * block 为 -1 的隐形引擎永远活着.
   */
  car.engineAlive = car.engines.map((e) => e.block < 0 || !!(car.parts.blocks[e.block] && !car.parts.blocks[e.block].dead && !car.parts.blocks[e.block].detached));

  /*
   * 动力系统的账本基线. enginesInitial 记为 0 表示 这台车本来就没有引擎方块,
   * 于是 engineFactor 会一直是 1, 不会把预设车判成 引擎全毁.
   */
  car.enginesInitial = enginesOf(car);
  car.steerInitial = spec.wheels.filter((w) => w.steer).length;
  car.extraTanks = spec.preset ? 2 : 0;
  /*
   * 补给补偿的默认值: 什么也不给.
   * 真正给 敌方 的那一份在 createPhysics 里, 因为它才知道 谁是敌人 ——
   * 这里按 spec.preset 判会把 手写的玩家预设车 也算成敌人.
   */
  car.extraOilMakers = 0;
  /* 制弹机基线的默认值同理: 0 台. 敌方由 createPhysics 补一份 */
  car.makerBaseline = 0;
  car.oilRate = CONFIG.powertrain.oilmakerRate;
  /* 补弹速率随车走, 于是测试里可以单独压住它而不动全局配置 */
  car.support = {
    ammoRate: CONFIG.support.ammoRate,
    ammoPairExponent: CONFIG.support.ammoPairExponent,
  };
  car.fuel = createFuel(car);
  car.fuel = createFuel(car);
  refreshComponents(car);

  return car;
}

function quatFromYaw(yaw) {
  return { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
}

/* 车顶朝上的世界 Y 分量: 1 正立, 0 侧躺, -1 完全翻过来 */
function upYOf(q) {
  return 1 - 2 * (q.x * q.x + q.z * q.z);
}

/* 四元数 → 偏航角. 翻着的时候取最接近的那个水平朝向 */
function yawOfQuat(q) {
  return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.x * q.x + q.y * q.y));
}

/* 深一层就够: 炮位数组要各自一份, 炮位里的数值字段是基本类型 */
function cloneWeapon(w) {
  if (!w || !w.slots) return null;
  return { slots: w.slots.map((s) => ({ ...s })) };
}

/*
 * 每步驱动: 转向 加 油门 加 刹车.
 * input 为 [-1,1] 的 steer 与 throttle, 以及 brake 布尔.
 *
 * 转向方向约定: steer 为正表示车头向屏幕右转.
 * 相机位于车后看向正 Z, 屏幕右对应世界负 X, 而 setWheelSteering 的正角度
 * 会让偏航角增加 即 车头转向正 X, 因此此处必须取反, 否则按键与车头方向相反.
 *
 * 出力 = 额定力 × 引擎存活比例 × 油量系数, 转向角 = 满舵 × 转向轮是否还在.
 * 于是 打掉引擎会变慢, 打掉油箱会短腿, 打掉转向轮会拐不了弯, 三件事互不替代.
 */
/*
 * 履带的地形折扣.
 *
 * 平地上履带已经不占便宜了 —— 一条履带只算一个驱动单元 (见 parts.compile),
 * 于是 慢 由 单元数 决定, 这里只补 起伏地形 的额外惩罚:
 * 链节之间的摩擦在坡上会打滑, 而轮子的接地是离散的, 反而更适应起伏.
 * 只用 存活 的驱动轮算: 履带被打掉之后剩下的若是普通轮子, 车就该恢复轮子出力.
 */
function trackFactor(car) {
  const wheels = (car.parts && car.parts.wheels) || [];
  let drive = 0;
  let track = 0;
  for (const w of wheels) {
    if (w.dead) continue;
    const spec = car.spec.wheels[w.index];
    if (!spec || !spec.drive) continue;
    drive++;
    if (spec.track) track++;
  }
  if (drive === 0 || track === 0) return 1;
  if (car.groundFlat === false) return 1 - (track / drive) * 0.25;
  return 1;
}

/*
 * 进水.
 *
 * 一张有水的图上, 每台车每步都要回答一次 我是不是在水里.
 * 判据两条同时成立: 车心低于水面, 且脚下的地面低于水面 (说明脚下是海床,
 * 而不是 站在岸上但车顶刚被浪打了一下).
 *
 * 水里做三件事:
 * 1. 阻力. 每步按比例削掉水平速度, 于是 掉进去之后冲不出去, 只能往下沉;
 * 2. 下沉. 给一点向下的冲量, 让车比 自由落水 更快坐到底 —— 玩家要看到的是
 *    沉底, 不是浮在水面上漂;
 * 3. 把 submerged 写进车的数据. 火力 (weapons) 与动力 (applyControls) 都读它,
 *    于是 水里的船 是自己认识的, 不需要武器层再去查地形.
 */
function stepWater(physics, car, dt) {
  const w = physics.water;
  if (!w) {
    car.submerged = false;
    return;
  }

  const t = car.chassis.translation();
  const groundH = physics.terrain.heightAt(t.x, t.z);
  const overWater = groundH < w.level - 0.05;
  const under = overWater && t.y < w.level - 0.05;

  car.submerged = under;
  if (!under) {
    car.waterTimer = 0;
    return;
  }

  car.waterTimer += dt;

  const v = car.chassis.linvel();
  const keep = Math.max(0, 1 - CONFIG.water.drag * dt);
  car.chassis.setLinvel({ x: v.x * keep, y: v.y, z: v.z * keep }, true);

  /*
   * 下沉用的是 质量乘以重力 的一个比例, 不是固定力.
   * 固定力会让轻车一沉到底, 重车反而浮着 —— 与直觉正好相反.
   */
  if (t.y > groundH + 1.0) {
    const mass = car.chassis.mass ? car.chassis.mass() : 1000;
    car.chassis.applyImpulse(
      { x: 0, y: -mass * 20 * CONFIG.water.sinkFactor * dt, z: 0 },
      true
    );
  }
}

export function applyControls(car, input, dt) {
  const { vehicle, spec } = car;
  const E = spec.drive;
  const S = CONFIG.steering;

  refreshComponents(car);

  const vel = car.chassis.linvel();
  const speed = Math.hypot(vel.x, vel.z);

  stepFuel(car, input, speed, dt);
  /*
   * 履带轮慢, 而且怕起伏地形.
   *
   * 两件事同源: 履带靠大片接触面积换抓地, 但链节之间的摩擦也更大,
   * 上下坡时链条会打滑. 平地 0.6, 起伏再乘 0.75 ——
   * 它不是 更差的轮子, 而是 用速度换耐久 的另一条路线.
   */
  const power = engineFactor(car) * fuelFactor(car) * trackFactor(car) *
    /* 进水: 螺旋桨不转, 轮子在水里只是搅浑水 */
    (car.submerged ? CONFIG.water.powerScale : 1) *
    /* 曲率刚结束时的线圈过载: 引擎还在喘, 但车能开 */
    (car.curve && car.curve.overload > 0 ? CONFIG.curve.overloadPower : 1);
  const canSteer = steerFactor(car) > 0;

  /*
   * 座椅朝向决定 WASD 的方向.
   *
   * 轮子永远朝车身的 +Z 推, 但玩家按键时想的是 我坐的那个方向.
   * 座椅转 90 度之后, 同一个 W 应该让车往车身侧面开.
   *
   * 三种档位穷举而不是走通用旋转矩阵: 每档只涉及 取反 或 交换,
   * 写清楚比乘法好读, 也没有浮点残差让车斜着跑.
   *
   * rot: 0 朝前(+Z), 1 朝左(-X), 2 朝后(-Z), 3 朝右(+X).
   *
   * 关键点: 座椅转向改变的是 油门与转向各自映射到车体哪一边,
   * 而不是简单给某个量取反. 朝左与朝右时, 油门仍走车身的前后轴,
   * 转向轴换到另一侧, 所以只需给 steer 取反; 朝后时油门整个反向.
   */
  const seatRot = seatRotOf(car);
  /* 座椅朝侧 = 走侧推力, 轮子不出前后向的力. 见下面的 applyLateralThrust */
  const lateral = seatRot === 1 || seatRot === 3;
  /*
   * 侧向档位时前轮也不转.
   *
   * 前后向的 转向 与侧向的 平移 是两套不同的动作: 横着走的时候打方向,
   * 车会被前轮的偏角带着画圈, 而侧推力还在往侧面推 —— 两股力叠在一起,
   * 车就绕着圈加速, 越转越快. 横着走的时候前轮必须摆直.
   */
  const steerAllowed = canSteer && !lateral;
  let throttleIn = input.throttle;
  let steerIn = input.steer;
  if (seatRot === 1 || seatRot === 3) {
    /* 座椅朝左/朝右: 前进仍是车身前后, 转向绕另一根轴, 符号翻转 */
    steerIn = -steerIn;
  } else if (seatRot === 2) {
    /* 座椅朝后: 前进与倒车互换 */
    throttleIn = -throttleIn;
  }

  /*
   * 座椅被打掉 = 没人开车.
   *
   * 这一条不是可选的: 座椅是方向源, 源没了还继续按 WASD 就走,
   * 玩家会以为 打掉座椅没有后果. 刹车仍然留着, 让滑行的车能停住,
   * 否则被拆了座椅的车会一直飘到撞墙.
   */
  const seatAlive = seatAliveOf(car);
  if (!seatAlive) {
    throttleIn = 0;
    steerIn = 0;
  }

  /* 速度越快允许的转向角越小. 高速打死方向是翻车第一元凶. */
  const t = Math.min(1, speed / S.speedForMinSteer);
  const maxAngle = S.minAngle + (S.maxAngle - S.minAngle) * Math.pow(1 - t, S.curve);
  /*
   * 曲率态里前轮摆直.
   *
   * 转向在这时候由 弯曲速度方向 单独负责 (见下面的 applyCurvatureBend).
   * 两边同时作用会让车一边被轮子推着转头, 一边被曲率甩速度方向,
   * 结果是车头与轨迹互相打架, 跑出来是一条抖的弧线.
   */
  const curving = !!(car.curve && car.curve.active);
  const targetSteer = steerAllowed && !curving ? -steerIn * maxAngle : 0;

  let throttle = throttleIn;
  if (throttle > 0 && speed > E.maxSpeed) throttle = 0;
  if (power <= 0) throttle = 0;

  /*
   * 缺轮断油.
   *
   * 轮子掉到只剩一只时, 无论玩家怎么踩, 都不再给驱动力 ——
   * 剩下那只轮子只够让车原地磨, 不该把整台车推走. 这条比下面的阻力更硬,
   * 因为阻力只是 让它慢, 断油才是 让它停.
   *
   * 与它配套的还有两件事, 都在 applyCrippleDrag 里:
   * 拖地阻力按缺失比例给, 于是 掉一个还能歪着开, 掉两个就明显爬,
   * 掉光只剩滑行. 这三段梯度是这一条修复的全部意义.
   */
  const crippled = !canDrive(car);
  if (crippled) throttle = 0;

  /*
   * 模式给的乘子.
   *
   * modeSlow 是 减速 (炸弹车接手的两秒), modeThrust 是 强化 (曲率核心).
   * 两个都只作用在 向外给的驱动力 上, 不改 driveScale 本身 ——
   * 后者是建车时按质量算死的, 改它会把 这局之后的每一帧 都改掉.
   */
  if (throttle > 0) {
    throttle *= (car.modeThrust || 1) * (car.modeSlow || 1);
  } else if (throttle < 0) {
    throttle *= (car.modeSlow || 1);
  }


  spec.wheels.forEach((w, i) => {
    /*
     * 打掉的轮子不再接受任何指令: 不给力, 不刹车, 也不转向.
     * 剩下的轮子继续按各自那份力工作, 所以掉两个轮子的车只是变慢,
     * 掉光驱动轮的车才彻底动不了, 这条梯度是 M4 的验收基础.
     */
    if (car.parts && car.parts.wheels[i] && car.parts.wheels[i].dead) {
      vehicle.setWheelEngineForce(i, 0);
      vehicle.setWheelBrake(i, 0);
      return;
    }

    /*
     * 履带要挂引擎才出力.
     *
     * beltEngine 是编译期换算好的 按键序号: -1 表示这条履带没挂引擎,
     * 或挂的那台引擎已经不在车上. 两种都按 不出力 处理 ——
     * 一条履带只占一个配对名额, 于是 没挂 不是 少一点力, 而是整条不动.
     * 手写预设车没有这条规则 (beltEngine 为 null), 保持老行为.
     */
    const wp = car.parts && car.parts.wheels[i];
    if (w.track && wp && wp.beltEngine !== null && wp.beltEngine !== undefined) {
      const live = wp.beltEngine >= 0 && car.engineAlive && car.engineAlive[wp.beltEngine];
      if (!live) {
        vehicle.setWheelEngineForce(i, 0);
        vehicle.setWheelBrake(i, 0);
        return;
      }
    }

    /*
     * 曲率态下抓地打折.
     *
     * 车是被 弯曲的速度方向 带过去的, 轮胎如果还咬着地面, 就会把车身
     * 拽回原来的轨迹. 打到三成五之后, 车会顺着弧线滑一点 ——
     * 那一点侧滑正是 空间在弯 的读感, 也是它区别于普通转向的地方.
     *
     * 只在活着的轮子上写: 死轮由 retireWheel 压到 0.08, 不能在这里恢复.
     */
    if (car.curve) {
      const base = w.frictionSlip ?? spec.wheel.frictionSlip;
      vehicle.setWheelFrictionSlip(i, curving ? base * CONFIG.curve.gripScale : base);
    }

    if (w.steer) {
      const cur = vehicle.wheelSteering(i) ?? 0;
      const next = cur + (targetSteer - cur) * Math.min(1, S.rate * dt);
      vehicle.setWheelSteering(i, next);
    } else {
      /* 动力轮不参与转向. 显式写 0, 免得复用控制器时残留上一台车的角度 */
      vehicle.setWheelSteering(i, 0);
    }

    if (input.brake) {
      vehicle.setWheelEngineForce(i, 0);
      vehicle.setWheelBrake(i, E.brakeForce);
    } else if (throttle === 0 || lateral) {
      /*
       * 侧向档位时轮子不出前后向的力.
       * 留着的话车会同时被 轮子的 Z 向力 与 侧推力 推, 结果是斜着跑 ——
       * 玩家按 W 看到车往斜前走, 只会以为操作坏了. 侧向由侧推力单独负责.
       */
      vehicle.setWheelBrake(i, 0);
      vehicle.setWheelEngineForce(i, 0);
    } else if (throttle > 0) {
      vehicle.setWheelBrake(i, 0);
      /*
       * 每只轮子出自己的那份力: 数量决定总量, 尺寸决定单只多少 (power.WHEEL_POWER).
       * 预设车没有逐轮 force 字段, 退回 drive.forcePerWheel.
       */
      const force = w.force === undefined ? E.forcePerWheel : w.force;
      vehicle.setWheelEngineForce(i, w.drive ? throttle * force * power * car.driveScale : 0);
    } else {
      vehicle.setWheelBrake(i, 0);
      const force = w.force === undefined ? E.reverseForce : w.force * 0.55;
      vehicle.setWheelEngineForce(i, w.drive ? throttle * force * power * car.driveScale : 0);
    }
  });

  applyLateralThrust(car, seatRot, throttle, power, input.brake);
  applyCrippleDrag(car, input, dt, crippled);
  applyCurvatureBend(car, steerIn, dt);
  stepBoosters(car, input, dt);
}

/*
 * 曲率态的方向弯曲.
 *
 * 这一步不产生任何 力: 它直接改写刚体的水平速度方向与偏航角速度.
 * 看起来像作弊, 但它换来的正是这个机制想说的那句话 —— 弯的是空间, 不是车.
 * 三条细节:
 *
 * - 只弯 速度, 不弯 油门. 于是玩家松开油门时速度掉得很快, 曲率态不会变成
 *   一台 无摩擦滑轨; 想维持高速弧线必须一直踩着油门.
 * - 低速弯不动 (bendMinSpeed). 停着的车靠曲率原地旋转会让这个机制
 *   退化成 陀螺, 而它应该是 高速时的另一种走位.
 * - 偏航角速度顺手对上, 让车头朝着新轨迹. 只转速度不转头的话,
 *   玩家看到的是一台横着飘的车, 读不出 我在往那边拐.
 */
function applyCurvatureBend(car, steerIn, dt) {
  const curve = car.curve;
  if (!curve || !curve.active) return;
  if (!steerIn) return;

  const v = car.chassis.linvel();
  const sp = Math.hypot(v.x, v.z);
  if (sp < CONFIG.curve.bendMinSpeed) return;

  const b = bendVelocity(v.x, v.z, bendAngle(steerIn, dt));
  car.chassis.setLinvel({ x: b.x, y: v.y, z: b.z }, true);

  /*
   * 偏航: 保留翻滚与俯仰 (撞车后还在转的车不该被强行扶平),
   * 只把绕竖直轴的那一份换成曲率给的角速度.
   */
  const av = car.chassis.angvel();
  car.chassis.setAngvel(
    { x: av.x * 0.6, y: steerIn * CONFIG.curve.bendRate, z: av.z * 0.6 },
    true
  );
}

/*
 * 曲率状态的每步推进.
 *
 * 与 applyControls 分开的理由: 它要碰零件 (自伤会打爆块, 打爆块要重算结构),
 * 而 applyControls 的签名里没有 physics. 放在 stepPhysics 里调用,
 * 于是 断裂 与 伤害 仍然只走 breakPart / applyDamage 两条既有通道.
 */
function stepCurvature(physics, car, input, dt) {
  const curve = car.curve;
  if (!curve) return;

  const v = car.chassis.linvel();
  const speed = Math.hypot(v.x, v.z);
  const powered = engineFactor(car) > 0 && car.fuel && car.fuel.value > 1;

  const ev = stepCurve(curve, dt, {
    speed,
    maxSpeed: car.spec.drive ? car.spec.drive.maxSpeed : 24,
    powered,
    /* 按住才维持: 松手立刻退出, 于是它是一段要主动维持的状态, 不是一次大招 */
    hold: !!input.curve,
  });

  if (ev.started || ev.ended) {
    physics.curveEvents.push({ car, type: ev.started ? 'start' : 'end' });
    while (physics.curveEvents.length > 8) physics.curveEvents.shift();
  }
  if (!curve.active) return;

  /* 油量: 曲率线圈是整台车最费油的东西 */
  if (car.fuel) {
    car.fuel.value = Math.max(0, car.fuel.value - CONFIG.curve.fuelDrain * dt);
  }

  /*
   * 结构自伤: 每次结算只打一块, 随机挑.
   *
   * 摊到随机一块而不是均匀扣全车, 是为了让 状态图 上真的有一格变黄 ——
   * 均匀扣血会让所有格子一起变暗, 玩家读不出 空间正在吃掉我的车.
   */
  const strain = takeStrain(curve, dt);
  if (strain <= 0) return;

  const alive = [];
  for (const p of car.parts.blocks) {
    if (!p.dead && !p.detached) alive.push(p);
  }
  if (alive.length === 0) return;

  const part = alive[Math.floor(Math.random() * alive.length)];
  const result = applyDamage(part, 'strain', strain);
  if (result.damage <= 0) return;

  const t = car.chassis.translation();
  pushEvent(physics, {
    type: 'strain',
    def: { type: 'strain', name: '曲率张力', damage: strain, fxSize: 0.35, fxLife: 0.14 },
    point: { x: t.x, y: t.y + 0.4, z: t.z },
    normal: { x: 0, y: 1, z: 0 },
    car,
    part,
    damage: result.damage,
    destroyed: result.destroyed,
    splash: false,
  });
  if (result.destroyed) breakPart(physics, car, part);
}

/*
 * 火箭推进器 与 火箭喷射器.
 *
 * 两者共用一套 烧油 + 积热 + 过热锁死 的账, 差别只在 推力方向:
 * - 推进器: 由零件自己的朝向决定 (rot 0 朝后喷, 车向前冲), 带一点抬升;
 * - 喷射器: 只能沿车身 +Y 抬升, 于是它是一台 让车离地 的东西.
 *
 * 与旧版 一次性助推 的三处差别:
 * - 按住就持续推, 松开就停, 不再是 用掉一块就没有;
 * - 热量会涨, 涨满锁死, 于是 一直按着 换不来一直加速;
 * - 每帧的推力按 dt 摊, 于是 冲量不再与帧率有关.
 *
 * 冲量仍然打在 零件自己的位置 上, 不是质心: 装在车尾的推进器让车头抬,
 * 装在车头的喷射器让车尾沉, 这一条是 装在哪儿 这件事唯一能被读出来的地方.
 */
function stepBoosters(car, input, dt) {
  const B = CONFIG.booster;
  const T = CONFIG.thruster;
  if (!car.thrusterFx) car.thrusterFx = [];
  car.thrusterFx.length = 0;

  const blocks = car.parts && car.parts.blocks;
  if (!blocks || !input) return;

  const q = car.chassis.rotation();
  const t = car.chassis.translation();

  for (const p of blocks) {
    if (p.slot !== 'booster' && p.slot !== 'thruster') continue;
    if (p.dead || p.detached) continue;

    const lift = p.slot === 'thruster';
    const cfg = lift ? T : B;
    const fuelOk = !!car.fuel && car.fuel.value > cfg.minFuel;
    const want = fuelOk && triggered(car, input, p.engine);

    /*
     * 热量. 传 want 而不是 传 true: 没接线 / 没油 / 松开键 的时候
     * 它应该在散热, 而不是一边空转一边积热.
     */
    const h = stepHeat(
      { heat: p.heat || 0, overheated: !!p.overheated },
      want,
      dt,
      cfg.heat
    );
    p.heat = h.heat;
    p.overheated = h.overheated;

    if (h.justOverheated || !want || p.overheated) {
      p.firing = false;
      continue;
    }

    car.fuel.value = Math.max(0, car.fuel.value - cfg.fuelPerSecond * dt);

    /* 升力到顶就不再加速: 喷管仍然在烧油, 但车不再往上窜到天上 */
    let power = 1;
    if (lift) {
      const vy = car.chassis.linvel().y;
      if (vy >= T.maxRise) power = 0;
      else if (vy > T.maxRise * 0.8) power = (T.maxRise - vy) / (T.maxRise * 0.2);
    }

    const lp = rotateVec(q, p.local.x, p.local.y, p.local.z, {});
    const point = { x: t.x + lp.x, y: t.y + lp.y, z: t.z + lp.z };

    let ix = 0;
    let iy = 0;
    let iz = 0;
    if (lift) {
      /* 升力沿车身 +Y: 车翻过来之后它就不举了, 这是 装在车上 的代价 */
      const up = rotateVec(q, 0, 1, 0, {});
      const k = cfg.thrust * power * dt;
      ix = up.x * k;
      iy = up.y * k;
      iz = up.z * k;
    } else {
      /* rot 0 = +Z, 1 = -X, 2 = -Z, 3 = +X; 与 parts.rotYaw 同一套换算 */
      const rot = ((p.rot || 0) % 4 + 4) % 4;
      const lx = rot === 1 ? -1 : rot === 3 ? 1 : 0;
      const lz = rot === 0 ? 1 : rot === 2 ? -1 : 0;
      const dir = rotateVec(q, lx, 0, lz, {});
      const k = cfg.thrust * power * dt;
      ix = dir.x * k;
      iy = cfg.thrust * B.liftRatio * power * dt;
      iz = dir.z * k;
    }

    car.chassis.applyImpulseAtPoint({ x: ix, y: iy, z: iz }, point, true);

    /* 本帧正在喷的位置, 表现层拿去喷火. 每帧重写, 于是 松开就灭 */
    const nd = Math.hypot(ix, iy, iz) || 1;
    car.thrusterFx.push({
      x: point.x,
      y: point.y,
      z: point.z,
      dx: -ix / nd,
      dy: -iy / nd,
      dz: -iz / nd,
      kind: lift ? 'thruster' : 'booster',
    });

    /* 点火的那一帧记一次 点火事件: 只给音效与一次白烟, 推力在上面已经给了 */
    if (!p.firing) {
      p.firing = true;
      car.boosts = (car.boosts || 0) + 1;
      physics_boost(car, { car, part: p, point, dir: { x: -ix, y: -iy, z: -iz } });
    }
  }
}

/*
 * 维修器.
 *
 * 三条规则, 都是用户明确要求的:
 * - 不接引擎, 但车上没有一台活引擎时它不转 (它靠引擎带动的液压泵);
 * - 一次只修一块, 修的是 受损但没碎 的方块 —— 已经打爆的修不回来;
 * - 修完最近的那块, 下一帧就去找下一块最近的, 直到全车现存的方块都修满.
 *
 * 为什么 一次一块 而不是 全车一起焊:
 * 全车一起修等于 一条稳定的回血曲线, 打它和不打它没区别; 一次一块则让
 * 玩家看见 焊花从车尾一路挪到车头, 中间还有一段 没轮到的坏件 ——
 * 于是 先打哪一块 变成一个决定.
 */
function stepRepair(physics, car, dt) {
  const R = CONFIG.repair;
  const blocks = (car.parts && car.parts.blocks) || [];
  if (!blocks.length) return;

  let units = 0;
  for (const p of blocks) {
    if (p.slot === 'repair' && !p.dead && !p.detached) units++;
  }
  if (units === 0) return;

  /* 没有引擎 = 没有液压 = 维修器只是一只铁盒子 */
  if (enginesOf(car) <= 0) return;
  if (!car.fuel || car.fuel.value <= 0.4) return;

  /*
   * 挑目标: 每台维修器各认领一块, 认领过的这一帧不再被别人抢.
   * 最近 按到维修器自己的安装位置算, 于是 装在车尾的维修器修车尾,
   * 装在车头的修车头 —— 装在哪, 就先救哪.
   */
  const taken = new Set();
  let worked = 0;
  let sample = null;

  for (const u of blocks) {
    if (u.slot !== 'repair' || u.dead || u.detached || !u.local) continue;

    let best = null;
    let bestD = Infinity;
    for (const b of blocks) {
      if (b.dead || b.detached || !b.local) continue;
      if (b.hp >= b.maxHp) continue;
      if (taken.has(b.index)) continue;
      const dx = b.local.x - u.local.x;
      const dy = b.local.y - u.local.y;
      const dz = b.local.z - u.local.z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    if (!best) continue;

    taken.add(best.index);
    best.hp = Math.min(best.maxHp, best.hp + R.hpPerSecond * dt);
    worked++;
    if (!sample) sample = best;
  }

  if (worked === 0) {
    car.repairTimer = 0;
    return;
  }

  car.fuel.value = Math.max(0, car.fuel.value - R.fuelPerSecond * worked * dt);

  /*
   * 焊花按固定节拍出, 不是每帧出: 60 帧的焊花会连成一根不动的亮条,
   * 而 每 0.12 秒一次 才读得出 有人在焊.
   */
  car.repairTimer = (car.repairTimer || 0) + dt;
  if (car.repairTimer < R.sparkInterval) return;
  car.repairTimer = 0;

  if (!sample) return;
  const q = car.chassis.rotation();
  const t = car.chassis.translation();
  const lp = rotateVec(q, sample.local.x, sample.local.y, sample.local.z, {});
  physics.repairs.push({
    car,
    part: sample,
    index: sample.index,
    point: { x: t.x + lp.x, y: t.y + lp.y, z: t.z + lp.z },
    ratio: sample.maxHp > 0 ? sample.hp / sample.maxHp : 1,
  });
  while (physics.repairs.length > 24) physics.repairs.shift();
}

/*
 * 助推事件入队.
 *
 * 这个函数存在的唯一原因是 stepBoosters 拿不到 physics 引用 ——
 * applyControls 的签名是 (car, input, dt), 它被 stepPhysics 与测试同时调用,
 * 为了一个事件去改它的签名不值得. 于是把队列挂在车上, 由 stepPhysics 转走.
 */
function physics_boost(car, ev) {
  if (!car.pendingBoosts) car.pendingBoosts = [];
  car.pendingBoosts.push(ev);
  if (car.pendingBoosts.length > 8) car.pendingBoosts.shift();
}

/*
 * 缺轮的拖地阻力.
 *
 * 掉轮子的车不是 少一只脚的三轮车, 而是 车架压在碎石上被拖着走.
 * 所以这里给车身一份与缺失比例相关的反向冲量, 而不是继续让轮子去承担.
 *
 * 三个细节:
 * - 用冲量不用力. 力会被 Rapier 按步长积分, 一旦某步重复调用就爆;
 *   冲量等于 力 × 步长, 每步给多少就是多少.
 * - 冲量不超过当前动量. 超过的话车会先被刹停再被反向推, 表现为原地抖.
 * - 断电(只剩一个轮以下)时额外加一份制动, 否则残骸会以几米每秒一直滑到墙上.
 */
function applyCrippleDrag(car, input, dt, crippled) {
  const P = CONFIG.powertrain;
  const s = wheelStateOf(car);
  if (s.missing <= 0) return;

  const v = car.chassis.linvel();
  const sp = Math.hypot(v.x, v.z);
  if (sp < 0.02) return;

  const m = car.chassis.mass();
  const nx = v.x / sp;
  const nz = v.z / sp;
  const k = Math.pow(s.loss, P.crippleDragCurve ?? 1.2) * (P.crippleDrag ?? 9);
  const dv = Math.min(sp, k * dt);
  car.chassis.applyImpulse({ x: -nx * dv * m, y: 0, z: -nz * dv * m }, true);

  if (crippled && !input.brake) {
    const b = P.crippleBrake ?? 24;
    const dv2 = Math.min(sp - dv > 0 ? sp - dv : 0, b * dt);
    if (dv2 > 0) {
      car.chassis.applyImpulse({ x: -nx * dv2 * m, y: 0, z: -nz * dv2 * m }, true);
    }
  }
}
/*
 * 侧向平移.
 *
 * 座椅朝左或朝右时, 玩家按 W 期望车往那个方向走. 轮子只能沿车身前后出力,
 * 所以这里另开一路推力, 直接作用在车身质心上.
 *
 * 三个取舍, 都是有意的:
 * 1. 效率打折 (横向系数 < 1). 履带式的横移本来就不可能和前后向一样有力,
 *    打折之后 横着开 是可行的战术而不是更快的默认走法.
 * 2. 只在 座椅朝侧 + 有油门 + 有动力 时才推, 且与座椅方向绑死 ——
 *    这不是一个 侧移技能, 它是 座位朝侧时前后向的替身.
 * 3. 打掉座椅就不推: 没人开车, 横向推力也不该出现.
 */
function applyLateralThrust(car, seatRot, throttle, power, brake) {
  if (brake) return;
  if (seatRot !== 1 && seatRot !== 3) return;
  if (!seatAliveOf(car)) return;
  if (!throttle || power <= 0) return;

  /*
   * 侧向速度上限.
   *
   * 判据用 车身侧向分量的绝对值 与 总速度 两个: 侧向分量管 横着开别太快,
   * 总速度管 别越过整车极速. 只用侧向分量是不够的 —— 车被斜推之后
   * 车身会跟着转, 侧向轴也在转, 于是侧向分量永远追不上限速, 车会一直加速.
   * 第一版就栽在这儿: 1 秒跑到 103 米每秒, 侧向分量却始终只有几米.
   */
  const E = car.spec.drive;
  const q0 = car.chassis.rotation();
  const ax = localAxisX(q0, {});
  const v = car.chassis.linvel();
  const sideSpeed = Math.abs(v.x * ax.x + v.z * ax.z);
  const totalSpeed = Math.hypot(v.x, v.z);
  if (sideSpeed > E.maxSpeed || totalSpeed > E.maxSpeed) return;

  /*
   * 侧向力按 引擎总量 给, 不按 forcePerWheel 乘轮数.
   *
   * forcePerWheel 是 总量已经按驱动轮数分摊 之后的单轮力, 再乘轮数就等于
   * 把总量算了两遍 —— 第一版就是这样, 结果侧向 3 秒钟跑出 98 米,
   * 而前后向只有 20 米. 侧向必须是 同级但打折 的力, 不是翻倍.
   */
  const engineTotal = (car.spec.drive.engines || 1) * CONFIG.powertrain.engineForce;
  const k = CONFIG.powertrain.lateralScale ?? 0.7;
  /* 座椅朝左(rot 1) = 车身 -X 方向, 朝右(rot 3) = +X */
  const sign = seatRot === 1 ? -1 : 1;
  const f = throttle * engineTotal * k * power * sign;

  const dir = localAxisX(q0, {});
  /*
   * 用 applyImpulse 而不是 addForce.
   *
   * 两种 semantics 差别很大: addForce 是 持续力, Rapier 会自己按步长积分,
   * 但它是在 下一步 里一次性叠加 —— 一旦某步被重复调用 (或者步长没走完),
   * 力就变成了一个巨大的冲量, 车瞬间被弹到八十米每秒.
   * 第一版就是这样: 侧向第 1 秒冲到 78 m/s, 之后才被限速拉回来.
   *
   * applyImpulse 是 一次性的冲量, 值等于 力 × 步长, 于是每步给多少就是多少,
   * 不会因为调用次数或步长变化而被放大.
   */
  const dt = CONFIG.fixedDt;
  const trim = Math.max(0, 1 - totalSpeed / E.maxSpeed);
  if (trim <= 0) return;
  const imp = f * trim * dt;
  car.chassis.applyImpulse({ x: dir.x * imp, y: 0, z: dir.z * imp }, true);
}

/*
 * 车身本地 X 轴在世界里的方向.
 *
 * 直接用 rotateVec 同一套公式, 不另写一份 —— 侧推方向错了车会往诡异的方向跑,
 * 而这条公式在 weapons.js 里已经被上千次弹道验证过.
 */
function localAxisX(q, out) {
  return rotateVec(q, 1, 0, 0, out);
}

/* 四元数旋转向量, 与 weapons.js 里那份完全一致 */
function rotateVec(q, x, y, z, out) {
  const ix = q.w * x + q.y * z - q.z * y;
  const iy = q.w * y + q.z * x - q.x * z;
  const iz = q.w * z + q.x * y - q.y * x;
  const iw = -q.x * x - q.y * y - q.z * z;
  out.x = ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y;
  out.y = iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z;
  out.z = iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x;
  return out;
}

/*
 * 座椅朝向档位. 座椅是整车的方向源, 物理层只关心档位这一个数.
 * 座位方块可能已经被打掉, 那时退回 spec 里记录的朝向 —— 车已经开不动了,
 * 但输入方向仍需一致, 免得残骸突然 换个方向响应刹车.
 */
export function seatRotOf(car) {
  const s = car && car.spec && car.spec.seat;
  if (!s) return 0;
  const part = car.parts && car.parts.blocks && car.parts.blocks[s.block];
  /* 座椅方块还活着就用它当前的朝向, 否则用编译时记的 */
  if (part && !part.dead && !part.detached) {
    const b = car.spec.blocks[s.block];
    if (b) return ((b.rot || 0) % 4 + 4) % 4;
  }
  return ((s.rot || 0) % 4 + 4) % 4;
}

/* 座椅是否还在. 打掉它车就没人开, 油门与方向全部失效 */
export function seatAliveOf(car) {
  const s = car && car.spec && car.spec.seat;
  if (!s || s.block < 0) {
    /* 没有座椅信息的老数据 (预设车) 视为 有人开, 不让旧路径突然失灵 */
    return !s;
  }
  const part = car.parts && car.parts.blocks && car.parts.blocks[s.block];
  return !!part && !part.dead && !part.detached;
}

export function resetCar(car) {
  const s = car.spawn;
  car.chassis.setTranslation({ x: s.x, y: s.y, z: s.z }, true);
  car.chassis.setRotation(quatFromYaw(s.yaw), true);
  car.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  car.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
  car.stalled = 0;
  car.flipTimer = 0;
  car.uprightPhase = '';
  car.uprightTimer = 0;
  if (car.weapon) car.weapon.cool = 0;
  /*
   * 复位只给一份 救援油, 不是满箱.
   *
   * 取消自动回油之后, 满箱 = 一箱免费补给, 而 R 是随时能按的 ——
   * 那等于把 油量 这条新约束整个废掉. 给四分之一箱: 够把车开到一个油桶边上
   * 或者重新占位, 不够把它当成补给站.
   */
  if (car.fuel) {
    const cap = fuelCapacity(car);
    car.fuel.value = Math.max(car.fuel.value, cap * 0.25);
  }
}

/*
 * 原地复位 (驾驶时按 R).
 *
 * 与 resetCar 是两件事: resetCar 回到出生点并补一份救援油, 是 换一条命;
 * 这里只把翻倒的车身转回水平, 位置留在原地, 油 / 弹药 / 血量 / 零件损伤
 * 一概不动 —— 它买回的是 还能继续开, 买不到 位置 与 补给.
 *
 * 为什么不送回出生点: 车被掀翻在半场中间时, 传送到出生点等于一次免费转移,
 * 把 走位 这件事的代价整个抹掉. 原地扶正只解决 车躺下了, 不奖励 翻车.
 *
 * 只在真翻车时动手 (车顶朝上分量低于 CONFIG.reset.upY): 正常行驶按 R
 * 不该变成一脚免费的急刹.
 */
export function uprightCar(car, physics) {
  if (!car || !car.chassis) return false;
  if (car.wrecked || car.blown) return false;
  const q = car.chassis.rotation();
  if (upYOf(q) >= CONFIG.reset.upY) return false;

  const t = car.chassis.translation();
  /*
   * 抬高到 轮子刚好贴地, 但不往下拽.
   *
   * 翻着时车心可能低于静止高度, 直接转正会把车架塞进地形;
   * 而车停在桥上时 heightAt 读的是桥下海床 —— 只看 max 才不会把它按到桥底.
   */
  const ride = car.spec.rideHeight ?? spawnHeight();
  const groundY = physics && physics.terrain ? physics.terrain.heightAt(t.x, t.z) : null;
  const floor = groundY === null ? -Infinity : groundY + ride + CONFIG.reset.clearance;
  const y = Math.max(t.y, floor);

  car.chassis.setTranslation({ x: t.x, y, z: t.z }, true);
  car.chassis.setRotation(quatFromYaw(yawOfQuat(q)), true);
  car.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  car.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
  return true;
}

/*
 * 按 R 的入口. 只登记 前摇开始, 不立刻扶正 —— 扶正发生在 stepUpright
 * 跑满 CONFIG.reset.windup 之后. 车没翻或已经炸掉时不动作,
 * 复位已经在走时也不重开计时 (连按 R 不能把前摇刷掉).
 */
export function requestUpright(car, physics) {
  void physics;
  if (!car || !car.chassis) return false;
  if (car.wrecked || car.blown || car.uprightPhase) return false;
  if (upYOf(car.chassis.rotation()) >= CONFIG.reset.upY) return false;
  car.uprightPhase = 'windup';
  car.uprightTimer = CONFIG.reset.windup;
  return true;
}

function cancelUpright(car) {
  car.uprightPhase = '';
  car.uprightTimer = 0;
}

/*
 * 原地复位的前摇 / 后摇.
 *
 * 前摇: 车还躺着, 只能等. 后摇: 已经扶正, 但方向 / 油门 / 开火全锁.
 * 两段都算 活靶子时间, 于是气炮把车打翻之后有四秒窗口补刀,
 * 而不是一秒之后对方又站起来接着跑.
 *
 * 前摇里自己正过来就取消: 玩家不需要为一次没发生的扶正继续付后摇.
 * 后摇里又被打翻也取消: 这次复位已经失败, 想再起来得重新按 R.
 */
export function stepUpright(car, physics, dt) {
  if (!car || !car.uprightPhase) return;
  if (car.wrecked || car.blown) {
    cancelUpright(car);
    return;
  }
  const up = upYOf(car.chassis.rotation());
  if (car.uprightPhase === 'windup') {
    if (up >= CONFIG.reset.upY) {
      cancelUpright(car);
      return;
    }
    car.uprightTimer -= dt;
    if (car.uprightTimer > 0) return;
    if (!uprightCar(car, physics)) {
      cancelUpright(car);
      return;
    }
    car.uprightPhase = 'recover';
    car.uprightTimer = CONFIG.reset.recover;
    return;
  }
  if (up < CONFIG.reset.levelY) {
    cancelUpright(car);
    return;
  }
  car.uprightTimer -= dt;
  if (car.uprightTimer <= 0) cancelUpright(car);
}

/*
 * 固定步长推进一次. 先更新各车控制, 再积分, 最后收集撞击.
 * 返回本步内发生的撞击列表, 供表现层消费.
 */
export function stepPhysics(physics, inputs = []) {
  const { world, cars, eventQueue, byCollider, cooldown } = physics;
  const dt = CONFIG.fixedDt;

  physics.clock = (physics.clock || 0) + dt;

  cars.forEach((car, i) => {
    const raw = inputs[i] || IDLE;
    /* 前摇 / 后摇先推进: 它决定这一帧能不能给油, 转向与开火 */
    stepUpright(car, physics, dt);
    const input = car.uprightPhase ? RESET_LOCK : raw;
    /* 电磁脉冲倒数: 它管着 炮能不能响 与 车能不能动 两件事 */
    if (car.empTimer > 0) car.empTimer = Math.max(0, car.empTimer - dt);
    /* 曲率状态先推进: 下面 applyControls 要靠 curve.active 决定弯曲与转向 */
    stepCurvature(physics, car, input, dt);
    /* 水里的判定必须在开车之前: applyControls 要靠 car.submerged 收油门 */
    stepWater(physics, car, dt);
    applyControls(car, input, dt);
    /*
     * 护盾先于开火: 撑起来的那一帧炮闩就该锁死.
     * 顺序反过来会出现 开盾的同一步打出去一发 的怪事.
     */
    stepShield(physics, car, input, dt);
    /* 开火与驾驶同一层处理, 因此 AI 将来挂上武器即可还手, 不需要改主循环 */
    if (car.weapon) updateWeapon(physics, car, input, dt);
    /* 制弹机补弹: 每秒几发, 于是这一步只加零点零几发, 靠浮点累积 */
    regenAmmo(car, dt);
    /* 维修器: 耗油, 一次修一块, 修完找下一块最近的 */
    stepRepair(physics, car, dt);

    /* 助推是在 applyControls 里点火的 (它拿不到 physics), 这里把事件转进队列 */
    if (car.pendingBoosts && car.pendingBoosts.length) {
      physics.boosts.push(...car.pendingBoosts);
      car.pendingBoosts.length = 0;
      /* 没人消费时也要有界: 仿真脚本会连着跑几千步而不进主循环 */
      while (physics.boosts.length > 16) physics.boosts.shift();
    }
  });
  cars.forEach((car) => car.vehicle.updateVehicle(dt));

  /*
   * 撞击角色判定必须在积分前采样速度.
   * 积分后速度已经被碰撞响应改写, 拿到的接近速度是结果而不是起因.
   */
  for (const car of cars) {
    const v = car.chassis.linvel();
    if (!car.prevVel) car.prevVel = { x: 0, y: 0, z: 0 };
    car.prevVel.x = v.x;
    car.prevVel.y = v.y;
    car.prevVel.z = v.z;
  }

  world.step(eventQueue);

  /* 弹道必须在本步积分之后推进: 射线要打到本步最新的车体位置 */
  stepProjectiles(physics, dt);

  /*
   * 第三方威胁.
   *
   * 两条都放在 弹道之后: 丧尸被子弹打死的击杀归属要与这一帧的弹道一致,
   * 而轰炸的落点又要撞上本帧最新的车位置. 它们都不是车, 于是各自一套
   * 更新 + 结算, 不与 车与车 的接触事件纠缠.
   */
  if (physics.horde) stepHordeDamage(physics, dt);
  if (physics.bombard) stepBombardDamage(physics, dt);

  for (const key of cooldown.keys()) {
    const left = cooldown.get(key) - dt;
    if (left <= 0) cooldown.delete(key);
    else cooldown.set(key, left);
  }

  const impacts = [];
  const propBreaks = [];
  const spikeHits = [];
  const plowHits = [];
  const ramHits = [];

  eventQueue.drainContactForceEvents((ev) => {
    const force = ev.totalForceMagnitude();
    if (force < CONFIG.combat.contactForceThreshold) return;

    const h1 = ev.collider1();
    const h2 = ev.collider2();
    const a = byCollider.get(h1);
    const b = byCollider.get(h2);

    if (a && b) {
      if (a === b) return;
      const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
      if (cooldown.has(key)) return;
      cooldown.set(key, IMPACT_COOLDOWN);
      const cls = classifyImpact(a, b);
      impacts.push({ a, b, force, ...cls });
      /*
       * 同队 / 末日危机 下的车与车之间不做任何伤害结算.
       * 撞击本身照常发生 (物理是刚体自己在解), 这里只是不往下传伤害:
       * 铁刺 / 推土铲 / 撞人 / 碾压 四条路径都必须在同一个门口被拦住,
       * 否则 同队 这条规则总会在某一条路径上漏一次.
       */
      const friendly = sameSide(physics.match, a, b);
      /* 铁刺的伤害要先记下来, 等 drain 结束再真扣血: 回调里删碰撞体会崩 */
      const spike = friendly ? null : spikeHitOf(cls);
      if (spike) spikeHits.push(spike);
      /* 推土铲同理: 冲量与伤害都等 drain 之后再加 */
      const plow = friendly ? null : plowHitOf(cls);
      if (plow) plowHits.push(plow);
      /* 撞人对人的伤害也留到 drain 之后: 它会推事件, 事件里要读完整的状态 */
      const ram = friendly ? null : ramRiderHitOf(a, b, cls);
      if (ram) ramHits.push(ram);
      return;
    }

    /*
     * 车撞木桶. 这里不算 撞击伤害, 木桶本来就是被撞飞的东西;
     * 但撞击力度超过阈值时它会被撞烂, 这一条让 冲撞 成为一个可以拆障碍的手段.
     */
    const prop = physics.propByCollider.get(h1) || physics.propByCollider.get(h2);
    if (!prop || prop.dead) return;
    const car = physics.propByCollider.get(h1) ? b : a;
    if (!car) return;

    const key = `p${prop.id}|${car.id}`;
    if (cooldown.has(key)) return;
    cooldown.set(key, IMPACT_COOLDOWN);

    physics.propHits.push({ prop, car, force });
    if (physics.propHits.length > 32) physics.propHits.shift();

    /*
     * 撞烂与否看 沿撞击方向的车速, 不看接触力.
     * 接触力在低速时就已经大得离谱, 用它做判据等于让桶一碰就碎.
     *
     * 炸药桶的门槛单独给: 它比木桶脆得多, 蹭一下就炸才是它该有的样子.
     */
    const speedIn = approachSpeed(car, prop);
    const minSpeed =
      prop.kind === 'explosive' ? CONFIG.explosive.ramMinSpeed : CONFIG.obstacles.ramMinSpeed;
    if (speedIn > minSpeed) {
      propBreaks.push({ prop, speed: speedIn });
    }
  });

  /*
   * 拆桶必须等到 drain 结束之后.
   * 在回调里删除碰撞体, 后面的接触事件还会引用已经失效的 handle,
   * 那是最难查的一类崩溃.
   */
  for (const hit of propBreaks) {
    const dmg = (hit.speed - CONFIG.obstacles.ramMinSpeed) * CONFIG.obstacles.ramDamagePerSpeed;
    if (dmg > 0) damageProp(physics, hit.prop, 'crash', dmg);
  }

  for (const h of spikeHits) applySpikeHit(physics, h);
  for (const h of plowHits) applyPlowHit(physics, h);
  for (const h of ramHits) applyRamRider(physics, h);

  /*
   * 模式层的撞击钩子.
   *
   * 放在 ramHits 之后: 炸弹车的 撞上就传 要在这一下的伤害结算完之后,
   * 否则被传的人还没吃到撞击伤害就先背上了倒计时.
   */
  if (physics.modeState && physics.modeState.impl.onImpact) {
    for (const imp of impacts) onModeImpact(physics.modeState, physics, imp);
  }

  /*
   * 碾压.
   *
   * 与上面那条 撞击 → 人 的路径并存, 但回答的是另一个问题:
   * 撞击路径只认 两块碰撞体之间的接触事件, 而人没有碰撞体 —
   * 车架被拆光、只剩一把椅子露天摆在地上的对手, 你压过去的时候
   * 根本没有接触事件 (两侧的碰撞体一个都不在了), 于是 一滴血都不掉.
   *
   * 这里改成纯几何: 人的躯干点落在 车身本地包围盒 的横向范围内, 且
   * 竖直方向没有飞在头顶上, 就算 被压在车下. 门槛比撞击低 (碾压是持续接触,
   * 不是一瞬间的对撞), 伤害按 接近速度 算, 于是 慢慢蹭过去只是推一下,
   * 冲过去才是真的压死人.
   */
  const crushed = crushHitsOf(physics, cars, ramHits);
  for (const hit of crushed) applyRamRider(physics, { hits: [hit] });

  /*
   * 车上炸药桶的爆炸留到最后结算.
   *
   * 顺序很重要: 它可能在 breakPart 里被入队, 而 breakPart 会重算结构,
   * 结算溅射时再打坏别的块又会入队新的断裂 —— 如果把爆炸放在 drain 中间,
   * 就会在遍历事件队列的同时改结构. 放到这一步之后, 队列是完整的.
   */
  stepBlasts(physics);

  /*
   * 车毁.
   *
   * 车体的方块全没了 (打爆或整块被拆走) 之后, 那台车在物理上只剩一个空刚体:
   * 悬挂的射线还在撑着它, 于是 四个轮子与驾驶员 会一起浮在半空,
   * 既打不着 (轮子与人都不是碰撞体) 也掉不下去. 这是玩家看到的那一幕.
   *
   * 规则很简单: 没有车架可坐, 人就算完了. 于是 把人随车带走、把轮子退役,
   * 让 胜负判定 在同一步里接上 —— 打光一台车 与 打倒驾驶员 都是赢法,
   * 而且 打光车架 本来就该意味着 这台车不存在了.
   *
   * 放在 stepBlasts 之后: 爆炸可能一次打掉最后几块, 这一步要看到最终的结构.
   */
  /*
   * 人倒了, 车就炸.
   *
   * 放在 车毁 判定之前: 打光车架的路径已经由 wreckCar 自己炸过一次,
   * 这里负责另一条主线 —— 驾驶员被子弹或撞击打倒. 两条路共用一个入口,
   * 于是 击杀反馈 不会因为 死于哪种伤害 而长得不一样.
   */
  for (const car of cars) {
    if (car.rider && !car.rider.alive && !car.blown) blowUpCar(physics, car);
  }

  for (const car of cars) {
    if (car.wrecked || liveBlocksOf(car) > 0) continue;
    wreckCar(physics, car);
  }

  /*
   * 地图补给.
   *
   * 放在这一步的最后: 车的位置已经是积分之后的, 于是 擦着补给开过去
   * 判定用的是 屏幕上看到的那一秒. 拾取只改油量与弹药, 不碰刚体,
   * 所以放在 结构断裂 / 爆炸 之后也不会踩到任何正在遍历的列表.
   */
  stepPickups(physics, dt);

  /* 烟雾: 长年龄, 算半径, 清掉到寿的. 纯数据, 不碰刚体 */
  stepSmoke(physics.smoke, dt, CONFIG.smoke);

  /*
   * 履带: 整条一起报废时要补跑断裂流程.
   *
   * 血池空了的时候, 同一条里的几节会在同一次伤害结算里一起判死,
   * 而调用方只对 被打中的那一节 走了 breakPart. 剩下的在这里补:
   * 记掉件, 退役悬挂, 让动力链真的断掉. 不补的话, 车上会出现
   * 几条 已经死了但仍然挂着、还在撑车的轮胎.
   */
  for (const car of cars) {
    if (car.blown) continue;
    const wheels = (car.parts && car.parts.wheels) || [];
    for (const w of wheels) if (w.dead && !w.broken) breakPart(physics, car, w);
  }

  /*
   * 胜负判定.
   *
   * 只判一次, 判完就锁住: outcome 之后不再变化, 主循环读一次就切结算.
   * 死斗的口径是 活到最后: 还有两个人站着就继续打, 只剩一个人就结束;
   * 一个人都不剩 (同归于尽) 判平局.
   * 座椅被打掉但人还活着不算输 —— 人还能从残骸上站起来, 只是开不了车.
   *
   * 歼灭战与末日危机 不在这里判: 它们有计时与计分, 结论由 match.js 给,
   * 否则 歼灭战 会在第一次有人倒下时就结束, 复活 那条规则等于不存在.
   */
  if (!physics.outcome && (!physics.match || physics.match.mode === 'dm')) {
    const alive = cars.filter((c) => c.rider && c.rider.alive);
    if (alive.length <= 1 && cars.length > 1) {
      const winner = alive[0] || null;
      const loser = cars.find((c) => c.rider && !c.rider.alive) || null;
      physics.outcome = {
        winner,
        loser,
        draw: !winner,
        clock: physics.clock,
        /* 玩家视角: 主循环只关心 我是不是输了 / 赢的是不是我 */
        playerLost: !!winner && winner !== physics.player,
      };
    }
  }

  /* 规则机: 计分 / 复活排程 / 计时判胜. 放在最后, 读到的是本步最终的损坏与生死 */
  if (physics.match) stepMatch(physics.match, cars, dt);

  /*
   * 玩法模式. 放在规则机之后: 模式要按 这一帧谁倒下了 记分,
   * 而 倒下 是上面几步才写出来的. 收局不在这里做 —— 主循环问 modeOver,
   * 于是 模式 与 match 两边谁都不必知道对方的存在.
   */
  if (physics.modeState) stepMode(physics.modeState, physics, dt);

  return impacts;
}

/* 还连在车身上、没被打爆的方块数 */
function liveBlocksOf(car) {
  let n = 0;
  for (const p of car.parts.blocks) if (!p.dead && !p.detached) n++;
  return n;
}

/*
 * 把一台 没有车架 的车判死.
 *
 * 三件事: 轮子全部退役 (悬挂塌掉, 视觉上也不再挂着), 驾驶员倒下,
 * 以及一条给表现层的 解体 事件. 不删刚体 —— 外面的代码还握着 car 的引用,
 * 而且刚体没有碰撞体, 本来就不会再和任何东西交互.
 */
function wreckCar(physics, car) {
  car.wrecked = true;
  if (car.stats) car.stats.wrecked = true;

  for (let i = 0; i < car.parts.wheels.length; i++) retireWheel(car, i);

  const r = car.rider;
  if (!r || !r.alive) return;

  r.hp = 0;
  r.alive = false;
  r.diedAt = physics.clock || 0;

  /*
   * 解体事件.
   *
   * 类型用 crash (撞击), destroyed 为真, part 为 null ——
   * 表现层据此放一大团火花与一声金属断裂, 但不会去隐藏某一块方块
   * (方块早就各自消失了). 这是 车散架 与 掉一块 在反馈上的区别.
   */
  const t = car.chassis.translation();
  pushEvent(physics, {
    type: 'crash',
    def: null,
    point: { x: t.x, y: t.y, z: t.z },
    normal: { x: 0, y: 1, z: 0 },
    car,
    part: null,
    damage: 80,
    destroyed: true,
    splash: false,
    rider: false,
  });

  /*
   * 车架打光也是 人倒下, 于是同样要炸.
   * 这一刻剩下的是轮子与驾驶员, 爆炸给的是 一台车没了 的收尾.
   */
  blowUpCar(physics, car);
}

/* ---------------- 第三方威胁: 丧尸与轰炸 ---------------- */

/*
 * 丧尸.
 *
 * 更新与结算放在一起: horde 只负责 位置 / 状态 / 咬的节拍, 扣血要读零件,
 * 于是咬的动作在这里翻译成 damageNear (几块零件) 加 damageRider (人).
 * 咬点取丧尸的世界位置, 于是 趴在车头咬 与 趴车尾咬 打烂的是不同的零件.
 */
function stepHordeDamage(physics, dt) {
  const h = physics.horde;
  const cars = physics.cars;
  stepHorde(h, {
    cars,
    dt,
    ground: physics.terrain.heightAt,
  });

  for (const ev of h.events) {
    if (ev.type === 'bite') {
      const car = cars[ev.seat];
      if (!car || !car.rider || !car.rider.alive) continue;
      const p = zombieWorld(ev.zombie, cars, {});
      damageNear(physics, car, p, HORDE.bitePart, 1.7, '丧尸');
      const res = damageRider(car.rider, 'crash', HORDE.biteRider * riderProtect(car), physics.clock || 0);
      if (res.damage > 0) {
        car.stats.taken += res.damage;
        pushEvent(physics, {
          type: 'crash',
          def: null,
          point: p,
          normal: { x: 0, y: 0.4, z: 0 },
          car,
          part: null,
          damage: res.damage,
          destroyed: false,
          splash: false,
          rider: true,
          killed: res.killed,
        });
        if (res.killed) {
          pushEvent(physics, {
            type: 'riderDown',
            def: null,
            point: p,
            normal: { x: 0, y: 0.4, z: 0 },
            car,
            part: null,
            damage: 0,
            destroyed: false,
            splash: false,
            rider: true,
            killer: null,
          });
        }
      }
    } else if (ev.type === 'kill') {
      /*
       * 打死一只: 加分, 补油补弹.
       *
       * 补给按 上限的比例 给, 于是 打三只丧尸 差不多是一箱油;
       * 不直接补满 —— 那样 末日危机 就退化成 无限油, 油量这条约束消失.
       */
      const seat = ev.seat;
      noteZombieKill(physics.match, seat, 1);
      const car = seat >= 0 ? cars[seat] : null;
      if (car) {
        refillCar(car, HORDE.refuel, HORDE.refill);
        const p = zombieWorld(ev.zombie, cars, {});
        pushEvent(physics, {
          type: 'he',
          def: { type: 'he', name: '丧尸', damage: 0, fxSize: 0.8, fxLife: 0.3 },
          point: p,
          normal: { x: 0, y: 1, z: 0 },
          car: null,
          part: null,
          damage: 0,
          destroyed: true,
          splash: false,
          zombie: true,
        });
      }
    }
  }
  h.events.length = 0;

  /*
   * 把世界坐标写回丧尸数据.
   *
   * 趴在车上时它的本地落点要乘车的四元数, 这件事每帧都要算一次;
   * 算在这里, 于是渲染层与联机快照读到的都是同一个数.
   */
  for (const z of h.list) {
    const p = zombieWorld(z, cars, {});
    z.wx = p.x;
    z.wy = p.y;
    z.wz = p.z;
  }
}

/* 补油补弹: fuelRatio / ammoRatio 都是 相对上限 的比例 */
function refillCar(car, fuelRatio, ammoRatio) {
  if (car.fuel) {
    const cap = fuelCapacity(car);
    car.fuel.value = Math.min(cap, car.fuel.value + cap * fuelRatio);
  }
  const w = car.weapon;
  if (!w) return;
  for (const slot of w.slots) {
    const cap = slot.maxAmmo === undefined ? slot.ammo : slot.maxAmmo;
    slot.ammo = Math.min(cap, (slot.ammo || 0) + cap * ammoRatio);
    /* 弹夹是 弹药的子集: 补完不能比总量还多 */
    if (Number.isFinite(slot.mag)) {
      const want = Math.min(slot.mag, slot.ammo);
      slot.inMag = Math.max(slot.inMag || 0, want);
    }
  }
}

/*
 * 轰炸区.
 *
 * 落点与节拍由 bombard.js 排, 这里只结算:
 * 圈内每台车吃一次 掀车冲量 + 半径内的分块伤害 + 一份驾驶员的震荡伤害.
 * 丧尸同样会被炸死 —— 否则 轰炸区 在末日危机里只炸车手, 读起来像
 * 天上那东西跟丧尸是一伙的.
 */
function stepBombardDamage(physics, dt) {
  const b = physics.bombard;
  stepBombard(b, { dt, arenaRadius: CONFIG.world.arena });

  for (const ev of b.events) {
    if (ev.type !== 'hit') continue;
    const s = ev.strike;
    const gy = physics.terrain.heightAt(s.x, s.z);
    const point = { x: s.x, y: gy + 0.2, z: s.z };
    /* 每一份轰炸区可以有自己的杀伤半径与伤害 (缩圈的圈外轰炸比默认小一圈) */
    const blast = b.blastRadius || BOMBARD.radius;
    const power = b.damage || BOMBARD.damage;

    for (const car of physics.cars) {
      if (!car.rider || !car.rider.alive) continue;
      const t = car.chassis.translation();
      const d = Math.hypot(t.x - s.x, t.y - point.y, t.z - s.z);
      if (d > blast) continue;
      const fall = 1 - (d / blast) * 0.65;

      if (car.chassis.applyImpulseAtPoint) {
        let ax = t.x - s.x;
        let az = t.z - s.z;
        const len = Math.hypot(ax, az) || 1;
        ax /= len;
        az /= len;
        car.chassis.applyImpulseAtPoint(
          {
            x: ax * BOMBARD.impulse * fall * 0.55,
            y: BOMBARD.impulse * BOMBARD.lift * fall,
            z: az * BOMBARD.impulse * fall * 0.55,
          },
          { x: t.x, y: t.y + 0.3, z: t.z },
          true
        );
      }

      damageNear(physics, car, point, power * fall, blast * 0.75, '轰炸');
      const res = damageRider(
        car.rider,
        'he',
        power * 0.2 * fall * riderProtect(car),
        physics.clock || 0
      );
      if (res.damage > 0) {
        car.stats.taken += res.damage;
        pushEvent(physics, {
          type: 'crash',
          def: null,
          point,
          normal: { x: 0, y: 1, z: 0 },
          car,
          part: null,
          damage: res.damage,
          destroyed: false,
          splash: true,
          rider: true,
          killed: res.killed,
        });
      }
    }

    if (physics.horde) {
      for (const z of physics.horde.list) {
        if (z.state === 'dead') continue;
        const pos = zombieWorld(z, physics.cars, {});
        const d = Math.hypot(pos.x - s.x, pos.z - s.z);
        if (d > blast) continue;
        hurtZombie(physics.horde, z, power, -1);
      }
    }

    pushEvent(physics, {
      type: 'he',
      def: { type: 'he', name: '轰炸', damage: power, fxSize: 2.8, fxLife: 0.6, blast: true },
      point,
      normal: { x: 0, y: 1, z: 0 },
      car: null,
      part: null,
      damage: 0,
      destroyed: false,
      splash: false,
      bombard: true,
    });
  }
  b.events.length = 0;
}

/*
 * 复活.
 *
 * 不做 原地修车.
 *
 * 一台车被打倒时, 全部方块已经被 blowUpCar 拆成碎块、轮子全部退役、
 * 人也不在了. 把这一整套逐块复原 (碰撞体 / 断裂标记 / 血量 / 碎块回收)
 * 比重建一台更脆弱: 任何一处漏掉, 下一局就会带着上一局的残骸开.
 *
 * 于是做法是 建一台新的, 旧的留在原地当残骸: 它的碰撞体已经全关,
 * 不会挡路也不会被打, 玩家的镜头跟着新车上路.
 * 代价是老刚体留在世界里的几百字节, 一局最多几次, 可以接受.
 */
export function respawnCar(physics, index, opts = {}) {
  const old = physics.cars[index];
  if (!old) return null;

  const spots = physics.spawns && physics.spawns.length
    ? physics.spawns
    : [{ x: 0, z: 0, yaw: 0 }];
  const living = physics.cars.filter((c) => c && c !== old && c.rider && c.rider.alive);

  /* 选离活人最远的那个出生点: 复活就落在对手脸上是最糟的开局 */
  let spot = spots[0];
  let bestD = -1;
  for (const s of spots) {
    let d = Infinity;
    for (const c of living) {
      const t = c.chassis.translation();
      d = Math.min(d, Math.hypot(t.x - s.x, t.z - s.z));
    }
    if (!living.length) d = Math.hypot(s.x, s.z);
    if (d > bestD) {
      bestD = d;
      spot = s;
    }
  }

  /*
   * 复活点 = 离活人最远的出生点, 再撒一个几米的随机偏移.
   *
   * 只要最远点不够: 场地只有两个对称出生点时, 连着死两次会落在完全相同的位置,
   * 甚至朝向一样 —— 玩家看到的是 时间倒回去了, 而不是 换了个地方重开.
   */
  const jitter = opts.jitter === undefined ? 3.5 : opts.jitter;
  const baseX = spot.x + (Math.random() * 2 - 1) * jitter;
  const baseZ = spot.z + (Math.random() * 2 - 1) * jitter;
  const px = opts.x === undefined ? baseX : opts.x;
  const pz = opts.z === undefined ? baseZ : opts.z;

  const place = {
    x: px,
    y: physics.terrain.heightAt(px, pz),
    z: pz,
    yaw: opts.yaw === undefined ? spot.yaw || 0 : opts.yaw,
  };

  const fresh = createCar(physics.RAPIER, physics.world, old.spec, place, physics.partByCollider);
  fresh.groundFlat = old.groundFlat;
  fresh.seatIndex = index;
  fresh.name = old.name;
  fresh.bot = old.bot;
  fresh.arena = old.arena;
  fresh.water = old.water;
  fresh.nav = old.nav;
  if (fresh.bot) {
    fresh.extraOilMakers = 2;
    fresh.makerBaseline = 1;
  }
  for (const h of fresh.colliderHandles) physics.byCollider.set(h, fresh);

  physics.cars[index] = fresh;
  if (physics.player === old) physics.player = fresh;
  if (physics.enemy === old) physics.enemy = fresh;

  /* 扒在这台车上的丧尸掉回地上: 不处理的话它们会跟着新车一起传送 */
  if (physics.horde) {
    const t = old.chassis.translation();
    for (const z of physics.horde.list) {
      if (z.seat !== index) continue;
      z.state = 'run';
      z.seat = -1;
      z.local = null;
      z.x = t.x;
      z.z = t.z;
      z.y = physics.terrain.heightAt(t.x, t.z);
    }
  }

  /* 旧车的残骸标记: 表现层据此不再把它当活车 */
  old.retired = true;
  return fresh;
}

/* 存活且仍连在车身上的铁刺数 */
function spikesOf(car) {  if (!car || !car.parts) return 0;
  let n = 0;
  for (const p of car.parts.blocks) {
    if (p.dead || p.detached) continue;
    if (WEAPON_FOR_SLOT[p.slot]) continue;
    if (p.slot === 'spike') n++;
  }
  return n;
}

/*
 * 把一次撞击翻译成 铁刺伤害.
 *
 * 只有施动方 且 身上还有刺 才算数: 被撞的一方哪怕装满了刺也不会反伤,
 * 否则 谁撞谁疼 这条直觉就乱了, 玩家会看到自己正面撞上去却掉血.
 */
function spikeHitOf(cls) {
  const { attacker, victim } = cls;
  if (!attacker || !victim) return null;
  const n = spikesOf(attacker);
  if (n <= 0) return null;

  const pa = attacker.chassis.translation();
  const pb = victim.chassis.translation();
  let dx = pb.x - pa.x;
  let dz = pb.z - pa.z;
  const len = Math.hypot(dx, dz) || 1;
  dx /= len;
  dz /= len;

  const v = attacker.prevVel || { x: 0, z: 0 };
  const speed = Math.max(0, v.x * dx + v.z * dz);
  if (speed < CONFIG.combat.spikeMinSpeed) return null;

  return {
    car: victim,
    spikes: n,
    speed,
    /* 撞击点取 受害方质心 朝 施动方 偏出去一个车身, 也就是车头/车尾那一面 */
    point: { x: pb.x - dx * 1.15, y: pb.y + 0.15, z: pb.z - dz * 1.15 },
  };
}

/*
 * 撞人对人.
 *
 * 撞击的伤害原来只走 铁刺 与 推土铲 两条零件路径, 人是不受伤的 ——
 * 于是一台撞角车贴着对手撞了十几秒, 对手驾驶员还是满血;
 * 而 车被打烂之后 撞上去也毫无意义, 这与 一吨铁撞上来 的直觉完全相反.
 *
 * 这里按 沿两车连线的接近速度 结算一次人体伤害:
 * 门槛以下 (挤在一起互相顶) 不算, 门槛以上 线性增长.
 * 施动方 也要吃一份, 但打折 —— 撞人的那位至少是正面对着方向盘.
 *
 * 结算的是 人的血量, 不是零件: 撞击打烂车身由结构伤害负责, 这一条只管人.
 */
function ramRiderHitOf(a, b, cls) {
  const C = CONFIG.combat;
  const pa = a.chassis.translation();
  const pb = b.chassis.translation();
  let dx = pb.x - pa.x;
  let dz = pb.z - pa.z;
  const len = Math.hypot(dx, dz);
  if (len < 1e-4) return null;
  dx /= len;
  dz /= len;

  const va = a.prevVel || { x: 0, z: 0 };
  const vb = b.prevVel || { x: 0, z: 0 };
  /* 两车沿连线的接近速度之和: 一台静止一台冲 12 与 两台各冲 6 是同一件事 */
  const closing = Math.max(0, va.x * dx + va.z * dz - (vb.x * dx + vb.z * dz));
  if (closing < C.ramRiderMinSpeed) return null;

  const raw = (closing - C.ramRiderMinSpeed) * C.ramRiderPerSpeed;
  if (raw <= 0) return null;

  const hits = [];
  /*
   * 撞击伤害也吃难度的攻击力倍率.
   * 大师档是靠 更快的车 + 更狠的炮 压人, 若撞击这条路径漏掉倍率,
   * 它撞你一下反而与普通档一样, 于是 大师 只是 更快的普通.
   */
  const amp = (car) => (car && car.spec && car.spec.damageScale) || 1;
  const push = (car, amount) => {
    if (!car || !car.rider || !car.rider.alive || amount <= 0) return;
    /* 撞击点取 人的位置: 表现层要从这里冒血花与震动 */
    const rc = riderWorldOf(car);
    hits.push({ car, amount, point: rc, dir: { x: dx, z: dz } });
  };

  if (cls.mutual) {
    /* 对撞: 两边都是受击方, 各按对方的攻击力吃一份 */
    push(a, raw * amp(b));
    push(b, raw * amp(a));
  } else if (cls.victim) {
    push(cls.victim, raw * amp(cls.attacker));
    push(cls.attacker, raw * (C.ramRiderAttackerScale || 0) * amp(cls.victim));
  }

  return hits.length ? { hits } : null;
}

/*
 * 碾压判定.
 *
 * 只在 车与车之间 做, 且只算 两只车都在场 的座位. 判据三条:
 * 1. 人的躯干点落在 车身本地包围盒 的横向范围内 (再放宽 0.3 米,
 *    因为人可能是 挂在车边上的半截);
 * 2. 竖直方向没有飞在车顶上方的高处 (1.4 米以下);
 * 3. 两车沿 车→人 方向的接近速度超过门槛.
 *
 * 与 contact-force 那条路径不重叠: 同一帧已经由撞击路径扣过血的受害车
 * 直接跳过, 于是不会出现 一次冲撞扣两份 的重复账.
 */
function crushHitsOf(physics, cars, ramHits) {
  const C = CONFIG.combat;
  const out = [];
  const rammed = new Set();
  for (const rh of ramHits) {
    for (const h of rh.hits) rammed.add(h.car);
  }

  for (let i = 0; i < cars.length; i++) {
    const a = cars[i];
    if (!a.bounds || a.submerged) continue;
    if (a.rider && !a.rider.alive) continue;

    for (let j = 0; j < cars.length; j++) {
      if (i === j) continue;
      const b = cars[j];
      if (!b.rider || !b.rider.alive) continue;
      /* 同队不碾压: 队友开过去顶多把人推开 */
      if (sameSide(physics.match, a, b)) continue;
      /*
       * 只对 被打光的车 做几何碾压.
       *
       * 完整车的驾驶员缩在车架里, 撞他该走 contact-force 那条路径 ——
       * 那条路径会按完整度打折. 这条路径如果对完整车也生效, 一次 18 米每秒
       * 的冲撞会在 撞击伤害 之上再叠一份全额的碾压, 一撞就把满血人打掉八成.
       */
      if (structureRatio(b) > 0.5) continue;
      if (rammed.has(b)) continue;

      const r = riderWorldOf(b);
      const t = a.chassis.translation();
      const q = a.chassis.rotation();
      /* 世界坐标差 → 车身本地坐标 */
      const local = { x: 0, y: 0, z: 0 };
      rotateVec({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, r.x - t.x, r.y - t.y, r.z - t.z, local);

      const B = a.bounds;
      /*
       * 包围盒往前放宽一格半.
       *
       * 车架只要还留着一块, 两个刚体就会在 车头与人 之间停住, 人的点
       * 永远落在 车头再往前二十厘米 的位置 —— 严格按车身包围盒量,
       * 车头顶着人推也判不出碾压. 放宽到车头前一米二, 才是 压过去.
       */
      if (local.x < B.minX - 0.5 || local.x > B.maxX + 0.5) continue;
      if (local.z < B.minZ - 0.5 || local.z > B.maxZ + 1.2) continue;
      if (local.y < -1.4 || local.y > B.maxY + 0.5) continue;

      let dx = r.x - t.x;
      let dz = r.z - t.z;
      const len = Math.hypot(dx, dz);

      const va = a.prevVel || { x: 0, z: 0 };
      const vb = b.prevVel || { x: 0, z: 0 };

      /*
       * 人正压在车底时 连线的方向 没有意义 (dx, dz 都趋零).
       * 那种姿态恰恰是最标准的碾压, 所以按两车的相对速度直接量.
       */
      let closing;
      if (len < 0.4) {
        closing = Math.hypot(va.x - vb.x, va.z - vb.z);
      } else {
        dx /= len;
        dz /= len;
        closing = (va.x - vb.x) * dx + (va.z - vb.z) * dz;
      }
      if (closing < C.crushMinSpeed) continue;

      const key = `x${i}|${j}`;
      if (physics.cooldown.has(key)) continue;
      physics.cooldown.set(key, C.crushCooldown);

      const amount = Math.min(
        C.crushMax,
        (closing - C.crushMinSpeed) * C.crushPerSpeed
      );
      if (amount <= 0) continue;

      out.push({
        car: b,
        amount,
        point: r,
        dir: len < 1e-4 ? { x: 0, z: 0 } : { x: dx, z: dz },
      });
    }
  }
  return out;
}

/* 驾驶员的世界坐标: 与 weapons.riderWorld 同一套换算, 这里只需要一个点 */function riderWorldOf(car) {
  const local = riderLocalPos(car.rider);
  const q = car.chassis.rotation();
  const t = car.chassis.translation();
  const out = { x: 0, y: 0, z: 0 };
  rotateVec(q, local.x, local.y, local.z, out);
  out.x += t.x;
  out.y += t.y;
  out.z += t.z;
  return out;
}

/*
 * 结算撞击对驾驶员的伤害.
 *
 * 人体护盾按 车体完整度 打折 (见 damage.riderProtect): 一台完整的车,
 * 人缩在车架里, 撞一下就掉一点血; 一台只剩架子的车, 撞一下就是直接送走.
 * 这正是 先拆车再撞 的收益所在.
 */
function applyRamRider(physics, hit) {
  for (const h of hit.hits) {
    const scale = riderProtect(h.car);
    const result = damageRider(h.car.rider, 'crash', h.amount * scale, physics.clock || 0);
    if (result.damage <= 0) continue;
    h.car.rider.lastHit = { x: h.dir.x, y: 0.3, z: h.dir.z };

    /* 记进 承受伤害, 于是结算页的账 与 屏幕上的血条 是同一本 */
    h.car.stats.taken += result.damage;

    pushEvent(physics, {
      type: 'crash',
      def: null,
      point: h.point,
      normal: { x: h.dir.x, y: 0.2, z: h.dir.z },
      car: h.car,
      part: null,
      damage: result.damage,
      destroyed: false,
      splash: false,
      rider: true,
      killed: result.killed,
    });

    if (result.killed) {
      pushEvent(physics, {
        type: 'riderDown',
        def: null,
        point: h.point,
        normal: { x: h.dir.x, y: 0.2, z: h.dir.z },
        car: h.car,
        part: null,
        damage: 0,
        destroyed: false,
        splash: false,
        rider: true,
        killer: null,
      });
    }
  }
}

/*
 * 施加铁刺伤害.
 *
 * 只打撞击点附近的几块, 不是整车掉血. 刺扎的是车头那一面,
 * 于是 从侧面蹭过去 与 正面怼进去 造成的破坏完全不同, 这符合直觉.
 */
function applySpikeHit(physics, hit) {
  const C = CONFIG.combat;
  const total = (hit.speed - C.spikeMinSpeed) * C.spikeDamagePerSpeed * hit.spikes;
  if (total <= 0) return;
  damageNear(physics, hit.car, hit.point, total, C.spikeRadius, '铁刺');
}

/*
 * 推土铲.
 *
 * 一次结算里做两件事, 顺序不能反:
 * 1. 先抬: 给受害方一个 打在铲口高度上的竖直冲量. 这一下是 掀翻 的全部来源 ——
 *    轮胎的抓地力只在水平方向对抗, 竖直冲量它拦不住.
 * 2. 再磨: 铲口附近的零件吃一点伤害, 量只有铁刺的三分之一.
 *
 * 抬升量随 超出门槛的速度 线性增加. 低速顶上去抬不动 (铲子插不进车底),
 * 高速冲进去才会真的把前轴撬起来 —— 这条梯度与 撞木桶 同源.
 *
 * 冲量必须用 applyImpulseAtPoint 打在 车头偏上, 不能打在质心:
 * 打在质心上整车只是竖直平移一下, 落地后原地弹一下就完了, 不会翻.
 */
function applyPlowHit(physics, hit) {
  const C = CONFIG.combat;
  const car = hit.car;
  const over = hit.speed - C.plowMinSpeed;
  if (over <= 0) return;

  const lift = over * C.plowLiftPerSpeed;
  const push = lift * C.plowPushRatio;
  if (car.chassis.applyImpulseAtPoint) {
    car.chassis.applyImpulseAtPoint(
      { x: hit.dir.x * push, y: lift, z: hit.dir.z * push },
      hit.point,
      true
    );
  }

  const total = over * (C.plowDamagePerSpeed || 0) * hit.plows;
  if (total > 0) damageNear(physics, car, hit.point, total, C.plowRadius || 1.5, '推土铲');
}

/*
 * 撞击点附近的零件按距离分摊伤害.
 *
 * 铁刺与推土铲共用这一段: 两者都是 撞击点周围的局部破坏,
 * 差别只在 总量怎么算 与 抬不抬车. 抽出来是因为这一段里的
 * 权重 / 事件 / 断裂三步一旦写两遍, 迟早会有一边漏掉 breakPart.
 */
function damageNear(physics, car, point, total, radius, label) {
  const near = [];
  const v = { x: 0, y: 0, z: 0 };
  for (const part of car.parts.blocks) {
    if (part.dead || part.detached || !part.local) continue;
    worldOf(car, part.local, v);
    const d = Math.hypot(v.x - point.x, v.y - point.y, v.z - point.z);
    if (d > radius) continue;
    near.push({ part, d });
  }

  /* 撞到的地方一块都没有, 说明刺扎在了空气里, 不结算 */
  if (near.length === 0) return 0;

  /* 按到撞击点的距离分权重, 越近吃得越多 */
  let wsum = 0;
  for (const n of near) {
    n.w = 1 / (0.35 + n.d);
    wsum += n.w;
  }

  let dealt = 0;
  for (const n of near) {
    const amount = ((total * n.w) / wsum) * (car.modeGuard || 1);
    const result = applyDamage(n.part, 'he', amount);
    if (result.damage <= 0) continue;
    dealt += result.damage;
    pushEvent(physics, {
      type: 'he',
      def: { type: 'he', name: label, damage: amount, fxSize: 0.5, fxLife: 0.16 },
      point,
      normal: { x: 0, y: 1, z: 0 },
      car,
      part: n.part,
      damage: result.damage,
      destroyed: result.destroyed,
      splash: false,
    });
    if (result.destroyed) breakPart(physics, car, n.part);
  }
  return dealt;
}

/*
 * 对一个点周围的车结算伤害.
 *
 * 与 damageNear 的分工: damageNear 只打一台车的零件, 回答 这一块吃多少;
 * 这里回答 这一圈里有谁, 于是 爆炸 / 过载核心 / 圈外 都能用同一套.
 * 两种伤害必须都发: 零件不吃就只是掉漆, 人不吃就只是空车.
 *
 * 衰减按 到爆炸点的距离 线性给到五成: 贴着炸吃满, 站在边缘吃一半.
 * 不给零, 因为 半径内一滴血不掉 读起来像判定漏了.
 */
function damageAround(physics, point, radius, total, label, opts = {}) {
  const cars = physics.cars || [];
  let dealt = 0;
  for (const car of cars) {
    if (!car || car === opts.except) continue;
    if (!car.rider || !car.rider.alive) continue;
    const c = car.chassis.translation();
    const d = Math.hypot(c.x - point.x, c.y - point.y, c.z - point.z);
    if (d > radius) continue;
    const fall = 1 - Math.min(1, d / radius) * 0.5;
    dealt += damageNear(physics, car, point, total * fall, radius, label);
    if (opts.rider) hurtRiderAt(physics, car, opts.rider * fall, point, 'blast');
  }
  return dealt;
}

/*
 * 直接扣一台车上那个人的血.
 *
 * 与 applyRamRider 的区别只在 判据来源: 那边是 两车撞了, 这边是 模式说该扣.
 * 表现的账必须记在同一处 (stats.taken / 事件 / 倒下), 否则结算页的
 * 承受伤害 会少一块, 而屏幕上明明是掉了血的.
 */
function hurtRiderAt(physics, car, amount, point, kind = 'mode', opts = {}) {
  if (!car || !car.rider || !car.rider.alive || amount <= 0) return null;
  /*
   * 装甲挡不挡得住, 由伤害来源决定.
   * 外面的弹片与撞击该挡 (riderProtect); 贴在车上的过载核心与 圈外的场地
   * 是从内部/脚下开始的, 挡不住 —— 否则 圈外每秒掉 5% 会被装甲削到 1%,
   * 缩圈就变成一个可以无视的装饰.
   */
  const scale = (opts.ignoreProtect ? 1 : riderProtect(car)) * (car.modeGuard || 1);
  const result = damageRider(car.rider, kind, amount * scale, physics.clock || 0);
  if (result.damage <= 0) return result;
  car.stats.taken += result.damage;

  const p = point || car.chassis.translation();
  pushEvent(physics, {
    type: 'crash',
    def: null,
    point: { x: p.x, y: p.y, z: p.z },
    normal: { x: 0, y: 1, z: 0 },
    car,
    part: null,
    damage: result.damage,
    destroyed: false,
    splash: false,
    rider: true,
    killed: result.killed,
  });
  if (result.killed) {
    pushEvent(physics, {
      type: 'riderDown',
      def: null,
      point: { x: p.x, y: p.y, z: p.z },
      normal: { x: 0, y: 1, z: 0 },
      car,
      part: null,
      damage: 0,
      destroyed: false,
      splash: false,
      rider: true,
      killer: null,
    });
  }
  /* 模式层需要知道 谁挨打了 (充能被中断 / 记一笔) */
  if (physics.modeState && physics.modeState.impl.onHurt) {
    const seat = (physics.cars || []).indexOf(car);
    if (seat >= 0) physics.modeState.impl.onHurt(physics.modeState, seat, result.damage);
  }
  return result;
}

/*
 * 把一次撞击翻译成 推土铲 的抬升.
 *
 * 三个条件同时成立才算数, 少一个都不该抬:
 * 1. 施动方 (被撞的一方装满了铲子也不会把撞它的人掀起来);
 * 2. 沿撞击方向的车速超过门槛;
 * 3. 施动方身上至少有一把 铲口朝着撞击方向 的活铲子 ——
 *    装反的铲子只是配重, 这一条让 朝向 变成真的有意义.
 */
function plowHitOf(cls) {
  const { attacker, victim } = cls;
  if (!attacker || !victim) return null;

  const pa = attacker.chassis.translation();
  const pb = victim.chassis.translation();
  let dx = pb.x - pa.x;
  let dz = pb.z - pa.z;
  const len = Math.hypot(dx, dz) || 1;
  dx /= len;
  dz /= len;

  const v = attacker.prevVel || { x: 0, z: 0 };
  const speed = Math.max(0, v.x * dx + v.z * dz);
  if (speed < CONFIG.combat.plowMinSpeed) return null;

  const q = attacker.chassis.rotation();
  const d = { x: 0, y: 0, z: 0 };
  let plows = 0;
  for (const p of attacker.parts.blocks) {
    if (p.slot !== 'plow' || p.dead || p.detached) continue;
    const rot = ((p.rot || 0) % 4 + 4) % 4;
    const lx = rot === 1 ? -1 : rot === 3 ? 1 : 0;
    const lz = rot === 0 ? 1 : rot === 2 ? -1 : 0;
    rotateVec(q, lx, 0, lz, d);
    if (d.x * dx + d.z * dz > 0.35) plows++;
  }
  if (plows === 0) return null;

  return {
    car: victim,
    plows,
    speed,
    dir: { x: dx, z: dz },
    /*
     * 作用点取 受害方朝施动方那一面、比质心高 0.38 的位置.
     * 高度是关键: 打在质心上整车只是被竖直顶一下, 打在车头偏上才会被撬起来.
     */
    point: { x: pb.x - dx * 1.0, y: pb.y + 0.38, z: pb.z - dz * 1.0 },
  };
}

/* 车身本地坐标 转 世界坐标 */
function worldOf(car, local, out) {
  const q = car.chassis.rotation();
  const t = car.chassis.translation();
  const ix = q.w * local.x + q.y * local.z - q.z * local.y;
  const iy = q.w * local.y + q.z * local.x - q.x * local.z;
  const iz = q.w * local.z + q.x * local.y - q.y * local.x;
  const iw = -q.x * local.x - q.y * local.y - q.z * local.z;
  out.x = ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y + t.x;
  out.y = iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z + t.y;
  out.z = iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x + t.z;
  return out;
}

/*
 * 车沿 指向木桶 方向的接近速度.
 *
 * 用积分前采样的速度, 而不是接触之后的速度: 接触之后车已经被弹开了,
 * 读到的是结果, 判据就永远不成立.
 */
function approachSpeed(car, prop) {
  const v = car.prevVel || { x: 0, z: 0 };
  const a = car.chassis.translation();
  const b = prop.body ? prop.body.translation() : a;
  let dx = b.x - a.x;
  let dz = b.z - a.z;
  const len = Math.hypot(dx, dz) || 1;
  dx /= len;
  dz /= len;
  return Math.max(0, v.x * dx + v.z * dz);
}

/*
 * 判断这次接触里谁撞谁.
 *
 * 用两车质心连线作参照: 谁沿连线的接近速度大, 谁就是施动方.
 * 对方静止时施动方接近速度为正, 受击方为零, 判定明确;
 * 迎面各冲一半时两者接近速度接近相等, 差值落在容差内, 判为互撞.
 *
 * 侧向擦碰时两者接近速度都接近零, 差值也小, 同样归入互撞, 这是可接受的.
 */
function classifyImpact(a, b) {
  const pa = a.chassis.translation();
  const pb = b.chassis.translation();
  let dx = pb.x - pa.x;
  let dz = pb.z - pa.z;
  const len = Math.hypot(dx, dz);

  if (len < 1e-4) return { attacker: null, victim: null, mutual: true };
  dx /= len;
  dz /= len;

  const va = a.prevVel || { x: 0, z: 0 };
  const vb = b.prevVel || { x: 0, z: 0 };

  /* 各自沿 指向对方 方向的接近速度, 正值表示正在逼近 */
  const aIn = va.x * dx + va.z * dz;
  const bIn = -(vb.x * dx + vb.z * dz);
  const diff = aIn - bIn;

  if (Math.abs(diff) < CONFIG.combat.mutualMargin) {
    return { attacker: null, victim: null, mutual: true };
  }
  return diff > 0
    ? { attacker: a, victim: b, mutual: false }
    : { attacker: b, victim: a, mutual: false };
}
