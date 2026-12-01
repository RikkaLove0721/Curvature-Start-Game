/* @file src/obstacles.js | 木桶与水泥墩 | 见 .agents/MAP.md */
/*
 * 场地障碍: 木桶.
 *
 * 木桶不是静态装饰, 它与方块走同一套逻辑:
 * 有碰撞体, 有自己的血量, 能被撞飞, 能被炮弹打烂, 打烂之后掉一地碎木片.
 *
 * 生成用固定种子的拒绝采样. 这一点是刻意的:
 * 随机布置如果每次不同, 某一次 "AI 卡住 / 车一开局就翻" 就永远复现不了.
 */
import { CONFIG } from './config.js';
import { makePart, applyDamage } from './damage.js';
import { pushEvent } from './events.js';
import { barrierHp } from './arenas.js';

function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

function quatFromYaw(yaw) {
  return { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
}

/*
 * 在场地内撒一圈木桶.
 *
 * 拒绝采样: 随机点 与 已有木桶间距不足 或 离出生点太近 就丢掉重来,
 * 试够次数还放不下就收工 —— 与其把场地塞满, 不如少放几个.
 */
export function spawnProps(physics, opts = {}) {
  const O = CONFIG.obstacles;
  const B = O.barrel;
  const RAPIER = physics.RAPIER;
  const world = physics.world;
  const rand = rng(opts.seed ?? O.seed);
  /*
   * 木桶要落在 地面上, 不是落在 y = 0 上.
   * 海岛与高原的地面不在 0, 按 0 摆桶会让它们半截埋进坡里或者浮在海面上.
   * 水面上不放桶: 一只漂着的木桶既不该有碰撞体, 也不该能捡.
   */
  const ground = opts.ground || (() => 0);
  const waterLevel = opts.waterLevel;

  const limit = CONFIG.world.arena - 8;
  const avoid = (opts.avoid || physics.cars.map((c) => c.spawn)).map((s) => ({
    x: s.x,
    z: s.z,
    r: O.minFromSpawn,
  }));

  const placed = [];
  const count = opts.count ?? O.count;

  for (let n = 0; n < count; n++) {
    const large = O.largeEvery > 0 && n % O.largeEvery === O.largeEvery - 1;
    const radius = large ? B.radius * B.largeScale : B.radius;
    const height = large ? B.height * B.largeScale : B.height;

    let spot = null;
    for (let tries = 0; tries < 60; tries++) {
      const x = (rand() * 2 - 1) * limit;
      const z = (rand() * 2 - 1) * limit;
      if (Math.hypot(x, z) > limit) continue;
      if (waterLevel !== undefined && waterLevel !== null && ground(x, z) < waterLevel - 0.05) continue;

      let ok = true;
      for (const a of avoid) {
        if (Math.hypot(x - a.x, z - a.z) < a.r) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      for (const p of placed) {
        if (Math.hypot(x - p.x, z - p.z) < O.minGap) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      spot = { x, z };
      break;
    }
    if (!spot) continue;

    placed.push(spot);

    const yaw = rand() * Math.PI * 2;
    const y0 = ground(spot.x, spot.z);
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(spot.x, y0 + height / 2 + 0.03, spot.z)
        .setRotation(quatFromYaw(yaw))
        .setLinearDamping(0.12)
        .setAngularDamping(0.55)
        .setCcdEnabled(true)
    );

    const collider = world.createCollider(
      RAPIER.ColliderDesc.cylinder(height / 2, radius)
        .setDensity(B.density)
        .setFriction(B.friction)
        .setRestitution(B.restitution)
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(CONFIG.combat.contactForceThreshold),
      body
    );

    const part = makePart('prop', 'barrel');
    const prop = {
      id: physics.nextPropId++,
      kind: 'barrel',
      part,
      body,
      collider,
      radius,
      height,
      large,
      spawn: { x: spot.x, y: height / 2 + 0.03, z: spot.z, yaw },
      dead: false,
    };
    part.prop = prop;

    physics.props.push(prop);
    physics.partByCollider.set(collider.handle, { car: null, part, prop });
    physics.propByCollider.set(collider.handle, prop);
  }

  return placed;
}

/*
 * 炸药桶.
 *
 * 它曾经是车上一块 会被流弹点着 的零件, 现在改成 场地随机生成物:
 * 数量少 (七只), 摆得离出生点远, 任何人打到它或者撞到它都会炸.
 *
 * 与木桶的区别写在三处:
 * - 血量极薄 (26): 任何一发都能引爆, 它不是一个要 打穿 的东西;
 * - 撞击门槛低 (5 m/s): 蹭一下也炸, 于是 绕开它 是驾驶的一部分;
 * - 爆心在场上而不是车上, 于是 谁引爆的都不重要, 站在旁边的人一起挨.
 */
export function spawnExplosives(physics, opts = {}) {
  const E = CONFIG.explosive;
  const RAPIER = physics.RAPIER;
  const world = physics.world;
  const rand = rng((opts.seed ?? CONFIG.obstacles.seed) + 977);
  const limit = CONFIG.world.arena - 12;
  const avoid = (opts.avoid || physics.cars.map((c) => c.spawn)).map((s) => ({
    x: s.x,
    z: s.z,
    r: E.minFromSpawn,
  }));

  const placed = [];
  const near = (physics.props || [])
    .filter((p) => !p.dead)
    .map((p) => ({ x: p.spawn.x, z: p.spawn.z }));
  const count = opts.count ?? E.count;

  for (let n = 0; n < count; n++) {
    let spot = null;
    for (let tries = 0; tries < 60; tries++) {
      const x = (rand() * 2 - 1) * limit;
      const z = (rand() * 2 - 1) * limit;
      if (Math.hypot(x, z) > limit) continue;
      if (physics.water && physics.water.isWaterAt(x, z)) continue;
      if (avoid.some((a) => Math.hypot(x - a.x, z - a.z) < a.r)) continue;
      if (placed.some((p) => Math.hypot(x - p.x, z - p.z) < E.minGap)) continue;
      /* 与木桶也拉开一点: 一只炸药桶藏在一堆木桶里看不出是它 */
      if (near.some((p) => Math.hypot(x - p.x, z - p.z) < 2.4)) continue;
      spot = { x, z };
      break;
    }
    if (!spot) continue;
    placed.push(spot);

    const y = (physics.terrain && physics.terrain.heightAt
      ? physics.terrain.heightAt(spot.x, spot.z)
      : 0) + E.height / 2 + 0.03;

    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(spot.x, y, spot.z)
        .setRotation(quatFromYaw(rand() * Math.PI * 2))
        .setLinearDamping(0.15)
        .setAngularDamping(0.6)
        .setCcdEnabled(true)
    );

    const collider = world.createCollider(
      RAPIER.ColliderDesc.cylinder(E.height / 2, E.radius)
        .setDensity(E.density)
        .setFriction(0.7)
        .setRestitution(0.14)
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(CONFIG.combat.contactForceThreshold),
      body
    );

    const part = makePart('prop', 'explosive');
    part.hp = E.hp;
    part.maxHp = E.hp;

    const prop = {
      id: physics.nextPropId++,
      kind: 'explosive',
      part,
      body,
      collider,
      radius: E.radius,
      height: E.height,
      spawn: { x: spot.x, y, z: spot.z },
      dead: false,
    };
    part.prop = prop;

    physics.props.push(prop);
    physics.partByCollider.set(collider.handle, { car: null, part, prop });
    physics.propByCollider.set(collider.handle, prop);
  }

  return placed;
}

/*
 * 水泥墩.
 *
 * 与木桶共用 反查表 + 伤害 + 摧毁 这一整套, 差别只有两点:
 * 它是固定刚体 (打不飞, 只能打穿), 以及碎掉时不掉木片而是扬一片灰.
 *
 * 固定刚体是掩体的关键: 动态的话几炮下去就被推平了, 掩体变成一次性道具,
 * 而玩家记住的 那堵墙能藏人 就不成立了.
 */
export function spawnBarriers(physics, list = [], ground = () => 0) {
  const RAPIER = physics.RAPIER;
  const world = physics.world;
  const B = CONFIG.obstacles.barrier;

  for (const b of list) {
    /*
     * 落地高度取 四角最低的地面.
     *
     * 坡上摆一堵六米长的墙, 如果只按中心点算高度, 低的那一头会悬空 ——
     * 低机位看过去就是一排浮在半空的混凝土, 掩体立刻不可信.
     * 按最低角落地, 高的那一头自然埋进土里, 看上去像浇在地里的.
     */
    const yaw = b.yaw || 0;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    let base = ground(b.x, b.z);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const lx = (sx * b.w) / 2;
        const lz = (sz * b.d) / 2;
        const wx = b.x + lx * cy + lz * sy;
        const wz = b.z - lx * sy + lz * cy;
        base = Math.min(base, ground(wx, wz));
      }
    }
    const y = base + b.h / 2 - B.sink;
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed()
        .setTranslation(b.x, y, b.z)
        .setRotation(quatFromYaw(yaw))
    );

    const collider = world.createCollider(
      RAPIER.ColliderDesc.cuboid(b.w / 2, b.h / 2, b.d / 2)
        .setDensity(B.density)
        .setFriction(B.friction)
        .setRestitution(B.restitution),
      body
    );

    const part = makePart('prop', b.kind || 'barrier');
    /* 血量按体积给: 大墙耐打, 矮墩三四发就塌; 楼与碉堡另有 hp 覆盖 */
    part.hp = barrierHp(b);
    part.maxHp = part.hp;

    const prop = {
      id: physics.nextPropId++,
      kind: b.kind || 'barrier',
      part,
      body,
      collider,
      w: b.w,
      h: b.h,
      d: b.d,
      yaw: b.yaw || 0,
      radius: Math.max(b.w, b.d) / 2,
      height: b.h,
      /* 掩体是静的, 表现层据此跳过每帧同步 */
      fixed: true,
      spawn: { x: b.x, y, z: b.z, yaw: b.yaw || 0 },
      dead: false,
    };
    part.prop = prop;

    physics.props.push(prop);
    physics.partByCollider.set(collider.handle, { car: null, part, prop });
    physics.propByCollider.set(collider.handle, prop);
    physics.barriers.push(prop);
  }
}

/* 伤害入口. 与车辆零件同一条路径, 只是摧毁之后走 breakProp */
export function damageProp(physics, prop, type, amount) {
  if (!prop || prop.dead) return { damage: 0, destroyed: false };
  const result = applyDamage(prop.part, type, amount);
  if (result.destroyed) breakProp(physics, prop);
  return result;
}

/*
 * 打烂一个木桶或一面墙.
 *
 * 顺序很重要: 先把碰撞体从反查表里摘掉再删, 因为 handle 一删就读不出来,
 * 之后再想删除映射就只能靠遍历.
 */
export function breakProp(physics, prop) {
  if (!prop || prop.dead) return;
  prop.dead = true;

  const t = prop.body.translation();
  const point = { x: t.x, y: t.y, z: t.z };
  /*
   * 石头类: 水泥墩, 楼, 沙袋, 碉堡, 刺猬, 岩石.
   * 它们碎了都该扬灰而不是掉木片 —— 打穿一栋楼掉出一地木板是最出戏的一帧.
   */
  const stone =
    prop.kind === 'barrier' ||
    prop.kind === 'building' ||
    prop.kind === 'sandbag' ||
    prop.kind === 'bunker' ||
    prop.kind === 'hedgehog' ||
    prop.kind === 'rock';

  if (prop.collider) {
    physics.partByCollider.delete(prop.collider.handle);
    physics.propByCollider.delete(prop.collider.handle);
    physics.world.removeCollider(prop.collider, true);
    prop.collider = null;
  }
  physics.world.removeRigidBody(prop.body);
  prop.body = null;

  if (prop.kind === 'barrel') spawnSplinters(physics, point, prop);

  /*
   * 炸药桶: 打烂它就是引爆它.
   *
   * 只记下爆点, 真正结算溅射的是 weapons.stepBlasts —— 与旧版 车上的炸药桶
   * 走同一条路: 这里不 import weapons (那会成环), 于是传的是 数据.
   */
  if (prop.kind === 'explosive') {
    if (!physics.blasts) physics.blasts = [];
    physics.blasts.push({ car: null, point });
  }

  pushEvent(physics, {
    /*
     * 事件类型区分 木头 与 石料: 表现层要放不同的粒子与声音.
     * 灰土与木屑混在一起, 玩家分不清 打穿的是墙 还是 打穿的是桶.
     */
    type: stone ? 'stone' : prop.kind === 'explosive' ? 'he' : 'wood',
    def: null,
    point,
    normal: { x: 0, y: 1, z: 0 },
    car: null,
    part: prop.part,
    prop,
    damage: prop.part.maxHp,
    destroyed: true,
    splash: false,
  });
}

/* 木桶 / 炸药桶 / 水泥墩: 木片只从木桶上崩, 其余两种崩的不是木头 */
function spawnSplinters(physics, point, prop) {
  const RAPIER = physics.RAPIER;
  const rand = rng(prop.id * 7919 + 13);
  const n = prop.large ? 7 : 5;

  for (let i = 0; i < n; i++) {
    const w = 0.05 + rand() * 0.08;
    const h = prop.height * (0.22 + rand() * 0.3);
    const d = 0.035;

    const body = physics.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(
          point.x + (rand() - 0.5) * prop.radius * 1.4,
          point.y + (rand() - 0.5) * prop.height * 0.5,
          point.z + (rand() - 0.5) * prop.radius * 1.4
        )
        .setRotation(quatFromYaw(rand() * 6.28))
        .setLinearDamping(0.2)
        .setAngularDamping(0.6)
        .setCcdEnabled(true)
    );
    physics.world.createCollider(
      RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2)
        .setDensity(160)
        .setFriction(0.8)
        .setRestitution(0.12),
      body
    );
    const a = rand() * Math.PI * 2;
    const sp = 1.2 + rand() * 3.4;
    body.setLinvel({ x: Math.cos(a) * sp, y: 1.4 + rand() * 2.6, z: Math.sin(a) * sp }, true);
    body.setAngvel({ x: (rand() - 0.5) * 8, y: (rand() - 0.5) * 8, z: (rand() - 0.5) * 8 }, true);

    physics.splinters.push({ id: physics.nextSplinterId++, body, w, h, d });
  }

  while (physics.splinters.length > 28) {
    const old = physics.splinters.shift();
    physics.world.removeRigidBody(old.body);
    old.removed = true;
  }
}
