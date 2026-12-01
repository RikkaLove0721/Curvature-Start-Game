/* @file src/horde.js | 末日危机的丧尸场: 刷新 / 扑车 / 撕咬 / 中弹 | 见 .agents/MAP.md */
/*
 * 丧尸场.
 *
 * 丧尸不是车, 也不是驾驶员: 它们没有刚体, 只是一组 (位置 / 血量 / 状态)
 * 的数据. 这样做的理由和弹丸一样 —— 十几只丧尸各自建一套刚体与射线悬挂,
 * 换不来比 纯数据 + 每帧球体判定 更好的观感, 却会把求解器拖慢.
 *
 * 状态机只有三段:
 *   run    在地上跑向最近的车
 *   ride   已经爬上那台车, 每 biteEvery 秒咬一口
 *   dead   被打死, 已经从场上摘掉
 *
 * 这一层不碰物理也不碰渲染: 咬人只发事件 (咬哪台车的哪个座位),
 * 真正的扣血由 physics 用 damageNear 结算, 扣多少由下面这张表决定.
 */

export const HORDE = {
  /* 第一波与之后每一波的间隔 (秒) */
  firstWave: 4,
  waveEvery: 6,
  /* 一波几只 */
  waveSize: 2,
  maxAlive: 12,
  /* 丧尸跑速. 车比它快得多, 于是它们靠 刷在附近 而不是靠追 */
  speed: 4.2,
  /* 刷在离目标车多远的位置 */
  spawnNear: [12, 26],
  hp: 130,
  /* 爬上车身的距离 */
  climbRange: 1.9,
  /*
   * 一台车上最多挂几只.
   *
   * 不设上限时, 一波波刷出来的丧尸会全部叠在同一台车上: 实测 23 秒里
   * 九只同时咬一台车, 每秒两百多伤害, 两分钟内没人能活到 最后幸存.
   * 上限之外的那几只留在车边绕圈扑咬, 压力还在, 但不会瞬间融化.
   */
  rideMax: 3,
  biteEvery: 1.25,
  bitePart: 16,
  biteRider: 5,
  /* 中弹判定球 (胸口) 与半径 */
  hitY: 0.52,
  hitRadius: 0.42,
  /* 打死一只补的油与弹: 比例, 相对各自上限 */
  refuel: 0.34,
  refill: 0.28,
};

let nextId = 1;

/*
 * 爬到车上的落点: 车顶这一层里离座椅最远的一块.
 *
 * 两个约束都在这里:
 * - 落点必须落在真的 车顶 上, 于是它按每一台车自己的方块算, 不写死坐标
 *   (轻骑与重装差着好几格, 写死的偏移会让人挂在一米开外的空气里);
 * - 落点不能压在座椅上. 丧尸站在驾驶舱正上方时, 玩家看到的是 驾驶员变成了
 *   绿色的怪物, 而不是 有人爬上来了.
 *
 * 方块坐标就是物理层用的那一套 (以车身原点为中心, 米), 于是 y 直接给
 * 脚底: 块的顶面 = y + h/2.
 */
function rideSpotFor(car, rand, used) {
  const blocks = (car.parts && car.parts.blocks) || [];
  const r = typeof rand === 'function' ? rand : Math.random;
  const solid = blocks.filter((b) => b.slot !== 'wheel' && !b.dead && !b.detached);
  if (!solid.length) return { x: 0, y: 0.5, z: 0 };

  /*
   * 运行时方块只带 local (块心的米坐标) 与 cell, 没有 w/h.
   * 一格 0.5 米, 于是块顶 = local.y + 0.25.
   */
  const pos = (b) =>
    b.local || { x: (b.cell ? b.cell.x : 0) * 0.5, y: (b.cell ? b.cell.y : 0) * 0.5, z: (b.cell ? b.cell.z : 0) * 0.5 };

  let top = -Infinity;
  for (const b of solid) top = Math.max(top, pos(b).y + 0.25);
  const ring = solid.filter((b) => pos(b).y + 0.25 >= top - 0.26);

  const seat = solid.find((b) => b.slot === 'seat');
  const seatPos = seat ? pos(seat) : null;
  const taken = (used || []).map((u) => ({ x: u.x, z: u.z }));

  /*
   * 挑落点: 离座椅越远越好, 离已经趴着的那几只越远越好.
   *
   * 车顶这一层只有十来个位置, 不推开的话第二只会和第一只站在同一格上,
   * 看上去是一只丧尸在抽搐, 而不是两只在咬.
   */
  let best = null;
  let bestScore = -Infinity;
  for (const b of ring) {
    const p = pos(b);
    const dSeat = seatPos ? Math.hypot(p.x - seatPos.x, p.z - seatPos.z) : 0;
    let dUsed = 2;
    for (const u of taken) dUsed = Math.min(dUsed, Math.hypot(p.x - u.x, p.z - u.z));
    if (taken.length && dUsed < 0.62) continue;
    const score = Math.min(dUsed, 1.4) * 2 + dSeat + r() * 0.3;
    if (score > bestScore) {
      bestScore = score;
      best = b;
    }
  }
  if (!best) best = ring[0];
  const bp = pos(best);
  return { x: bp.x, y: bp.y + 0.25, z: bp.z };
}

export function createHorde(opts = {}) {
  return {
    list: [],
    timer: 0,
    wave: 0,
    spawned: 0,
    killed: 0,
    events: [],
    /* 已经咬出来的总伤害, 结算页可以报一句 */
    bitten: 0,
    seed: opts.seed || Math.random,
  };
}

function nearestCar(cars, z) {
  let best = null;
  let bd = Infinity;
  cars.forEach((car, seat) => {
    if (!car || !car.rider || !car.rider.alive) return;
    const t = car.chassis.translation();
    const d = Math.hypot(t.x - z.x, t.z - z.z);
    if (d < bd) {
      bd = d;
      best = { car, seat, dist: d };
    }
  });
  return best;
}

/*
 * 一只丧尸.
 *
 * yaw 只是渲染层的朝向, phase 是走路时上下颠的相位 —— 两者都不是物理事实,
 * 但少了它们, 一群丧尸就是一群平移的方块.
 */
function makeZombie(x, z, y, rand) {
  return {
    id: nextId++,
    x,
    y,
    z,
    yaw: rand() * Math.PI * 2,
    phase: rand() * Math.PI * 2,
    hp: HORDE.hp,
    state: 'run',
    seat: -1,
    bite: 0,
    /* 爬到车上的局部落点, 在 ride 态才有意义 */
    local: null,
  };
}

/*
 * 刷一波.
 *
 * 刷在 某台活着的车附近 而不是固定出生点: 车开得比丧尸快, 从场地另一头
 * 跑过来只会让玩家看见一排远处的小点. 近处出现才有 被围 的压力.
 */
function spawnWave(h, ctx) {
  const cars = ctx.cars || [];
  const rand = ctx.rand || h.seed;
  const live = cars.filter((c) => c && c.rider && c.rider.alive);
  if (live.length === 0) return;
  for (let n = 0; n < HORDE.waveSize; n++) {
    if (h.list.length >= HORDE.maxAlive) return;
    const anchor = live[Math.floor(rand() * live.length)];
    const t = anchor.chassis.translation();
    const ang = rand() * Math.PI * 2;
    const dist = HORDE.spawnNear[0] + rand() * (HORDE.spawnNear[1] - HORDE.spawnNear[0]);
    const x = t.x + Math.cos(ang) * dist;
    const z = t.z + Math.sin(ang) * dist;
    const ground = ctx.ground ? ctx.ground(x, z) : 0;
    const zombie = makeZombie(x, z, ground, rand);
    zombie.y = ground;
    h.list.push(zombie);
    h.spawned++;
    h.events.push({ type: 'spawn', zombie });
  }
  h.wave++;
}

/*
 * 推进一帧.
 *
 * ctx: { cars, dt, ground(x,z), rand }
 * 咬人只发事件, 不扣血: 扣血要读零件, 那是物理层的事.
 */
export function stepHorde(h, ctx) {
  const dt = ctx.dt || 0;
  h.events.length = 0;
  const rand = ctx.rand || h.seed;

  h.timer += dt;
  if (h.wave === 0 ? h.timer >= HORDE.firstWave : h.timer >= HORDE.waveEvery) {
    h.timer = 0;
    spawnWave(h, ctx);
  }

  /* 每台车上已经挂了几只: 上限只在这里读一次, 不逐只重数全场 */
  const rides = [];
  for (const z of h.list) {
    if (z.state === 'ride' && z.seat >= 0) rides[z.seat] = (rides[z.seat] || 0) + 1;
  }

  for (const z of h.list) {
    if (z.state === 'dead') continue;
    z.phase += dt * (z.state === 'run' ? 8 : 12);

    if (z.state === 'ride') {
      const car = ctx.cars[z.seat];
      if (!car || !car.rider || !car.rider.alive || car.blown) {
        /* 车没了, 掉回地上继续找下一台 */
        z.state = 'run';
        z.seat = -1;
        z.local = null;
        continue;
      }
      z.bite -= dt;
      if (z.bite <= 0) {
        z.bite = HORDE.biteEvery;
        h.bitten += HORDE.bitePart;
        h.events.push({ type: 'bite', zombie: z, seat: z.seat });
      }
      continue;
    }

    const near = nearestCar(ctx.cars, z);
    if (!near) continue;
    const t = near.car.chassis.translation();
    const dx = t.x - z.x;
    const dz = t.z - z.z;
    const d = Math.hypot(dx, dz) || 1e-6;

    if (near.dist <= HORDE.climbRange && (rides[near.seat] || 0) < HORDE.rideMax) {
      z.state = 'ride';
      z.seat = near.seat;
      const used = h.list
        .filter((v) => v !== z && v.state === 'ride' && v.seat === near.seat && v.local)
        .map((v) => v.local);
      z.local = rideSpotFor(near.car, rand, used);
      z.bite = HORDE.biteEvery * 0.35;
      rides[near.seat] = (rides[near.seat] || 0) + 1;
      h.events.push({ type: 'climb', zombie: z, seat: near.seat });
      continue;
    }

    /*
     * 车顶已经挂满了 (或还没走到): 留在一圈外绕着扑.
     * 一直往里挤会全部叠在车边一个点上, 看起来像一个人.
     */
    const step = HORDE.speed * dt;
    const ux = dx / d;
    const uz = dz / d;
    if (near.dist <= HORDE.climbRange) {
      /* 绕着车转, 同时被推回半径 2.2 米 */
      const push = (HORDE.climbRange + 0.3 - d) / (HORDE.climbRange + 0.3);
      z.x += (-uz * 0.85 + ux * push) * step * 0.7;
      z.z += (ux * 0.85 + uz * push) * step * 0.7;
      z.yaw = Math.atan2(dx, dz) + Math.PI * 0.5;
    } else {
      /* 直线扑向目标, 快到的时候稍微收一下, 免得在车边绕圈 */
      z.x += ux * step * (d < 4 ? 0.8 : 1);
      z.z += uz * step * (d < 4 ? 0.8 : 1);
      z.yaw = Math.atan2(dx, dz);
    }
    if (ctx.ground) z.y = ctx.ground(z.x, z.z);
  }

  /* 摘掉已经判死的: 事件在这一步已经发过了 */
  if (h.list.some((z) => z.state === 'dead')) {
    h.list = h.list.filter((z) => z.state !== 'dead');
  }
}

/*
 * 中弹.
 *
 * 返回 true 表示这一发打在丧尸身上 (已经结算掉), 于是弹丸不再往下走.
 * 打死时发 kill 事件, 带座位号: 补油补弹与加分都由主循环按这个号来做.
 */
export function hurtZombie(h, zombie, amount, seat) {
  if (!zombie || zombie.state === 'dead') return;
  zombie.hp -= Math.max(0, amount);
  if (zombie.hp > 0) return;
  zombie.state = 'dead';
  zombie.killedBy = seat;
  h.killed++;
  h.events.push({ type: 'kill', zombie, seat });
}

/* 射线与一只丧尸求交: 取最近的. 与车轮 / 人同一套 球求交 */
export function nearestZombie(h, cars, ox, oy, oz, dx, dy, dz, limit) {
  if (!h || !h.list.length) return null;
  let best = null;
  const p = { x: 0, y: 0, z: 0 };
  for (const z of h.list) {
    if (z.state === 'dead') continue;
    /* 趴在车上时它的位置要跟车的姿态走, 于是先算一次世界坐标 */
    zombieWorld(z, cars || [], p);
    const cy = p.y + HORDE.hitY;
    const toi = raySphere(ox, oy, oz, dx, dy, dz, p.x, cy, p.z, HORDE.hitRadius);
    if (toi < 0 || toi > limit) continue;
    if (!best || toi < best.toi) best = { zombie: z, toi };
  }
  return best;
}

function raySphere(ox, oy, oz, dx, dy, dz, cx, cy, cz, r) {
  const mx = ox - cx;
  const my = oy - cy;
  const mz = oz - cz;
  const b = mx * dx + my * dy + mz * dz;
  const c = mx * mx + my * my + mz * mz - r * r;
  if (c > 0 && b > 0) return -1;
  const disc = b * b - c;
  if (disc < 0) return -1;
  let t = -b - Math.sqrt(disc);
  if (t < 0) t = 0;
  return t;
}

/* 场上还活着的丧尸数 */
export function hordeAlive(h) {
  return h ? h.list.filter((z) => z.state !== 'dead').length : 0;
}

/*
 * 一只丧尸在世界里的位置.
 *
 * 趴在车上时要乘上车的四元数 —— 但这一层不引 three, 于是做法是:
 * 把车身四元数当作参数传进来, 用 Rodrigues 公式转一下.
 */
export function zombieWorld(z, cars, out = { x: 0, y: 0, z: 0 }) {
  if (z.state === 'ride' && z.seat >= 0 && cars[z.seat]) {
    const car = cars[z.seat];
    const t = car.chassis.translation();
    const q = car.chassis.rotation();
    const l = z.local || { x: 0, y: 0.55, z: 0 };
    const p = rotate(q, l.x, l.y, l.z);
    out.x = t.x + p.x;
    out.y = t.y + p.y;
    out.z = t.z + p.z;
    return out;
  }
  out.x = z.x;
  out.y = z.y;
  out.z = z.z;
  return out;
}

/* 四元数旋转一个向量 (与 physics / weapons 里那份同一个公式) */
function rotate(q, x, y, z) {
  const ix = q.w * x + q.y * z - q.z * y;
  const iy = q.w * y + q.z * x - q.x * z;
  const iz = q.w * z + q.x * y - q.y * x;
  const iw = -q.x * x - q.y * y - q.z * z;
  return {
    x: ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
    y: iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
    z: iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x,
  };
}
