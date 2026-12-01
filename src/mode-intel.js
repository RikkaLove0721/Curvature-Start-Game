/* @file src/mode-intel.js | 护送情报箱: 撞箱子把它顶进别人的基地 | 见 .agents/MAP.md */
/*
 * 护送情报箱.
 *
 * 场地正中一只情报箱, 谁都能撞. 箱子本身没有轮子也没有炮, 它只认动能:
 * 车撞上去, 箱子沿车头方向滑出去. 把它顶进任何一方的基地, 顶进去的
 * 那一方就赢.
 *
 * 为什么不做 抢占 / 打断:
 * 孤高旅斗里的护送是 站在箱子边上读条, 读条被打断就重来. 那套读条在
 * 载具上是反的 —— 车停着读条最安全, 于是双方都把车停在箱子旁边等,
 * 一局变成两堆车对着停. 这一版不要读条: 箱子只在被撞的那一下动,
 * 于是 怎么撞、从哪个角度撞 才是全部的操作.
 *
 * 基地按 方 分, 组队时同队共用一个基地: 两车接力把箱子推过去,
 * 比一个人从头推到尾更像 护送.
 */

import { makeRng, sideSetup, sideMembers, isAlive, findDry } from './mode-help.js';

export const INTEL = {
  /* 箱子半径 (车头判定用) */
  r: 1.5,
  /* 车中心到箱子中心多近算撞上 */
  touch: 4.0,
  /* 一次接触给的初速: 基数 + 车速的倍数 */
  pushBase: 3.2,
  pushSpeed: 0.85,
  /* 摩擦: 每秒保留多少速度 */
  drag: 2.4,
  /* 基地半径 */
  baseR: 7,
  /* 顶进基地的得分 */
  goalScore: 30,
  /* 每次有效触碰的得分 (推得动就有分, 不至于白干) */
  touchScore: 0.4,
};

export const intelMode = {
  create(opts) {
    const seats = opts.seats || 0;
    return {
      names: opts.names || [],
      scores: new Array(seats).fill(0),
      clock: 0,
      ready: false,
      rng: makeRng(opts.seed || 20261202),
      sideOf: [],
      sideList: [],
      crate: null,
      bases: [],
      lastSeat: -1,
      pushCd: new Array(seats).fill(0),
      pushes: new Array(seats).fill(0),
      won: -1,
      rest: { x: 0, z: 0 },
    };
  },

  init(st, physics) {
    sideSetup(st, physics);
    const cars = physics.cars || [];
    /* 箱子落在场中, 但不能压在谁的车顶上: 从中心往外找一个离所有车都够远的干点 */
    const spot = this.placeCrate(physics, cars);
    st.rest = { x: spot.x, z: spot.z };
    st.crate = { x: spot.x, z: spot.z, vx: 0, vz: 0 };

    st.bases = st.sideList.map((key, side) => {
      const members = sideMembers(st, side);
      const seat = members.length ? members[0] : 0;
      const car = cars[seat];
      const s = car && car.spawn ? car.spawn : { x: 0, z: 40 };
      let dx = s.x - st.crate.x;
      let dz = s.z - st.crate.z;
      let d = Math.hypot(dx, dz);
      if (d < 2) {
        /* 出生点正好与箱子重合 (干净场地里的默认出生点): 按方号给一个方向 */
        const ang = -Math.PI / 2 + (side / Math.max(1, st.sideList.length)) * Math.PI * 2;
        dx = Math.cos(ang);
        dz = Math.sin(ang);
        d = 1;
      }
      /* 基地摆在 出生点再往外一点: 车一出生就站在自家门口, 不会一开局就把自家门顶开 */
      const p = findDry(physics, s.x + (dx / d) * 14, s.z + (dz / d) * 14);
      return { side, x: p.x, z: p.z, r: INTEL.baseR };
    });
    st.ready = true;
  },

  /* 场中优先; 中心被车占着就沿一圈往外找一个离车都超过七米的干点 */
  placeCrate(physics, cars) {
    for (const r of [0, 8, 14, 20, 26, 32]) {
      const n = r === 0 ? 1 : 12;
      for (let a = 0; a < n; a++) {
        const ang = (a / n) * Math.PI * 2;
        const x = Math.cos(ang) * r;
        const z = Math.sin(ang) * r;
        const w = physics.water;
        if (w && w.isWaterAt && w.isWaterAt(x, z)) continue;
        let clear = true;
        for (const car of cars) {
          const t = car && car.spawn ? car.spawn : car && car.chassis.translation();
          if (!t) continue;
          if (Math.hypot(t.x - x, t.z - z) < 7) {
            clear = false;
            break;
          }
        }
        if (clear) return { x, z };
      }
    }
    return findDry(physics, 0, 0);
  },

  step(st, physics, dt) {
    st.clock += dt;
    if (!st.ready) this.init(st, physics);
    const cars = physics.cars || [];
    const c = st.crate;
    if (!c || st.won >= 0) return;

    for (let i = 0; i < st.pushCd.length; i++) st.pushCd[i] = Math.max(0, st.pushCd[i] - dt);

    /* 箱子自己滑: 指数阻尼, 撞一下就滑一段, 停下就停在原地 */
    const damp = Math.exp(-INTEL.drag * dt);
    c.vx *= damp;
    c.vz *= damp;
    c.x += c.vx * dt;
    c.z += c.vz * dt;

    /* 出界就弹回来 */
    const rad = Math.hypot(c.x, c.z);
    if (rad > 92) {
      const ux = c.x / rad;
      const uz = c.z / rad;
      c.x = ux * 92;
      c.z = uz * 92;
      c.vx = -ux * Math.abs(c.vx) * 0.4;
      c.vz = -uz * Math.abs(c.vz) * 0.4;
    }
    /* 掉进水里就回到场中: 箱子不是车, 不该有 沉底 这个结局 */
    if (physics.water && physics.water.isWaterAt && physics.water.isWaterAt(c.x, c.z)) {
      c.x = st.rest.x;
      c.z = st.rest.z;
      c.vx = 0;
      c.vz = 0;
      physics.util.event({ type: 'intelReset', point: { x: c.x, y: 0, z: c.z } });
    }

    /* 车撞箱子 */
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      if (!isAlive(car)) continue;
      const t = car.chassis.translation();
      const dx = c.x - t.x;
      const dz = c.z - t.z;
      const d = Math.hypot(dx, dz);
      if (d > INTEL.touch) continue;
      const v = car.chassis.linvel();
      const speed = Math.hypot(v.x, v.z);
      const nx = d > 0.01 ? dx / d : 0;
      const nz = d > 0.01 ? dz / d : 1;
      const mag = INTEL.pushBase + speed * INTEL.pushSpeed;
      c.vx = nx * mag + v.x * 0.55;
      c.vz = nz * mag + v.z * 0.55;
      /* 别让车和箱子叠在同一格里: 箱子被挤出去一点, 车不会被顶住 */
      const sep = (INTEL.touch - d) * 0.5;
      c.x += nx * sep;
      c.z += nz * sep;

      if (st.pushCd[i] <= 0) {
        st.pushCd[i] = 0.45;
        st.lastSeat = i;
        st.pushes[i] = (st.pushes[i] || 0) + 1;
        st.scores[i] += INTEL.touchScore;
        physics.util.event({ type: 'intelPush', car, point: { x: c.x, y: 0.6, z: c.z } });
      }
    }

    /* 进基地: 顶进去的那一方赢 */
    for (const b of st.bases) {
      if (Math.hypot(c.x - b.x, c.z - b.z) > b.r) continue;
      if (st.lastSeat < 0) continue;
      if (st.sideOf[st.lastSeat] === b.side) continue;
      st.won = st.lastSeat;
      st.scores[st.won] += INTEL.goalScore;
      physics.util.event({ type: 'intelGoal', car: cars[st.won], point: { x: b.x, y: 1, z: b.z } });
      return;
    }
  },

  tactics(st, physics, seat) {
    const cars = physics.cars || [];
    const me = cars[seat];
    if (!isAlive(me) || !st.ready || st.won >= 0 || !st.crate) return null;
    const c = st.crate;
    const my = st.sideOf[seat];
    const p = me.chassis.translation();

    /* 最近的 别人家 基地 */
    let base = null;
    let bd = Infinity;
    for (const b of st.bases) {
      if (b.side === my) continue;
      const d = Math.hypot(c.x - b.x, c.z - b.z);
      if (d < bd) {
        bd = d;
        base = b;
      }
    }
    if (!base) return null;

    const dx = base.x - c.x;
    const dz = base.z - c.z;
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len;
    const uz = dz / len;
    const along = (p.x - c.x) * ux + (p.z - c.z) * uz;

    /*
     * 站到箱子的背面再顶.
     *
     * 目标直接写 基地 会让 AI 从自家那一侧把箱子往回顶. 先判断自己
     * 在 箱子→基地 这条线的哪一边, 在这一侧就先绕到线的另一侧.
     */
    if (along > -2) {
      const px = -uz;
      const pz = ux;
      const sgn = (p.x - c.x) * px + (p.z - c.z) * pz >= 0 ? 1 : -1;
      return { x: c.x + px * 13 * sgn, z: c.z + pz * 13 * sgn, hold: false };
    }
    return { x: base.x, z: base.z, hold: false };
  },

  hud(st, physics) {
    if (!st.crate) return { text: '护送情报箱', sub: '箱子即将落地' };
    const c = st.crate;
    let best = Infinity;
    for (const b of st.bases) {
      best = Math.min(best, Math.hypot(c.x - b.x, c.z - b.z));
    }
    const who = st.lastSeat >= 0 && st.names[st.lastSeat] ? st.names[st.lastSeat] : '';
    return {
      text: `情报箱 · 最近基地 ${Math.max(0, best - 7).toFixed(0)}m`,
      /* 页脚只有一行, 规则写在模式说明里, 这里只说此刻的状态 */
      sub: st.won >= 0 ? '已送达' : who ? `${who} 在推` : '撞它才动',
      urgent: best < 12,
    };
  },

  over(st) {
    if (st.won >= 0) return { winnerSeat: st.won, reason: 'intel' };
    return null;
  },

  detail(st, seat) {
    return st.pushes && st.pushes[seat] ? `推 ${st.pushes[seat]} 次` : '';
  },

  net(st) {
    const c = st.crate || { x: 0, z: 0 };
    return [
      Math.round(c.x * 10) / 10,
      Math.round(c.z * 10) / 10,
      st.lastSeat,
      st.won,
      st.bases.map((b) => [
        Math.round(b.x * 10) / 10,
        Math.round(b.z * 10) / 10,
        b.side,
      ]),
    ];
  },

  applyNet(st, d) {
    if (!Array.isArray(d)) return;
    st.crate = { x: d[0], z: d[1], vx: 0, vz: 0 };
    st.lastSeat = d[2];
    st.won = d[3];
    if (Array.isArray(d[4])) {
      st.bases = d[4].map((v) => ({ x: v[0], z: v[1], side: v[2], r: INTEL.baseR }));
    }
    st.ready = true;
  },
};
