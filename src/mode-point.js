/* @file src/mode-point.js | 站点争夺: 三个站点, 停车占点, 占领后持续计分 | 见 .agents/MAP.md */
/*
 * 站点争夺.
 *
 * 场上三个站点, 车停进圈里 (速度压到接近零) 连停三秒把它占下来.
 * 占下来之后每持有一秒计一次分, 圈里站着对面的人就把充能压回去 ——
 * 于是 三个点 天然分成 守一个、抢一个、偷袭一个 的三件事.
 *
 * 为什么夺旗之后不生成炮塔:
 * 炮塔是 占点之后场上多一个不动的射手. 车是可以被撞、被打掉零件、
 * 被打瘸的, 炮塔只会站在那儿点名, 于是它把 抢点 的收益从 位置 变成
 * 一台免费火力, 之后所有人都在等炮塔打完. 这一版不要炮塔, 占点的回报
 * 只给分与地形优势.
 *
 * 为什么不按 按键 占领: 与曲率核心同一条理由 —— 驾驶态的按键已经排满,
 * 而 停住 本身在载具上是个有风险的动作, 人机也做得到.
 */

import { makeRng, sideSetup, isAlive, findDry, flatSpeed } from './mode-help.js';

export const POINT = {
  /* 站点半径 */
  radius: 8.5,
  /* 占领需要连停多久 */
  capture: 3.2,
  /* 算作 停住 的最大速度 */
  maxSpeed: 3.2,
  /* 占领一次得分 */
  captureScore: 12,
  /* 每持有一秒得分 */
  holdScore: 1.4,
  /* 没有人在圈里时, 充能每分钟漏掉多少 (按 每秒 计) */
  decay: 0.9,
  /* 队伍数固定为二时 (组队) 三个点仍按三处摆 */
};

/* 从出生垫里挑三个互相离得最远的点: 三条路, 不是三个角挤在一起 */
function pickSpread(pads, n) {
  const out = [pads[0]];
  while (out.length < n && out.length < pads.length) {
    let best = null;
    let bd = -1;
    for (const p of pads) {
      if (out.includes(p)) continue;
      let d = Infinity;
      for (const q of out) d = Math.min(d, Math.hypot(p.x - q.x, p.z - q.z));
      if (d > bd) {
        bd = d;
        best = p;
      }
    }
    if (!best) break;
    out.push(best);
  }
  return out;
}

export const pointMode = {
  create(opts) {
    const seats = opts.seats || 0;
    return {
      names: opts.names || [],
      scores: new Array(seats).fill(0),
      captures: new Array(seats).fill(0),
      clock: 0,
      ready: false,
      rng: makeRng(opts.seed || 20261130),
      sideOf: [],
      sideList: [],
      /* 每个点: { key, x, z, owner (方下标, -1 未占), charge[方] } */
      points: [],
    };
  },

  step(st, physics, dt) {
    st.clock += dt;
    if (!st.ready) this.init(st, physics);
    const cars = physics.cars || [];

    for (const p of st.points) {
      const present = new Set();
      for (let i = 0; i < cars.length; i++) {
        const car = cars[i];
        if (!isAlive(car)) continue;
        const t = car.chassis.translation();
        if (Math.hypot(t.x - p.x, t.z - p.z) > POINT.radius) continue;
        if (flatSpeed(car) > POINT.maxSpeed) continue;
        present.add(st.sideOf[i]);
      }

      if (present.size === 1) {
        const side = [...present][0];
        /*
         * 只有 占的人不是自己这一方 时才涨充能.
         *
         * 少了这个条件, 守着自己点的车会把充能一直顶到满格, 地上那圈
         * 抢夺弧就永远画满一圈 —— 看起来像 自己正在被抢, 其实什么都没发生.
         */
        if (p.owner !== side) {
          p.charge[side] = Math.min(POINT.capture, p.charge[side] + dt);
          if (p.charge[side] >= POINT.capture) {
            p.owner = side;
            for (let k = 0; k < p.charge.length; k++) p.charge[k] = 0;
            for (let i = 0; i < cars.length; i++) {
              if (st.sideOf[i] !== side) continue;
              st.scores[i] += POINT.captureScore;
              st.captures[i] = (st.captures[i] || 0) + 1;
            }
            physics.util.event({
              type: 'pointCapture',
              point: { x: p.x, y: 0, z: p.z },
              side,
            });
          }
        }
      } else {
        /* 没人 / 双方都在: 充能往回漏. 两个人一起站进去谁也别想占 */
        for (let s = 0; s < p.charge.length; s++) {
          p.charge[s] = Math.max(0, p.charge[s] - POINT.decay * dt);
        }
      }

      if (p.owner >= 0) {
        for (let i = 0; i < cars.length; i++) {
          if (st.sideOf[i] === p.owner) st.scores[i] += POINT.holdScore * dt;
        }
      }
    }
  },

  init(st, physics) {
    sideSetup(st, physics);
    const arena = physics.arena;
    const pads = (arena && arena.spawnPads) || [];
    let spots;
    if (pads.length >= 3) {
      /*
       * 站点从出生垫里挑最散的三个, 再往场心挪 45%.
       *
       * 直接摆在出生垫上等于 谁一出生就站在自家点里, 三个点会在开局十秒内
       * 各自被最近的那个人白拿. 往场心挪之后三个点都落在中场, 抢点才是一段路.
       */
      spots = pickSpread(pads, 3).map((p) => findDry(physics, p.x * 0.55, p.z * 0.55));
    } else {
      spots = [
        { x: 0, z: -36 },
        { x: -34, z: 20 },
        { x: 34, z: 20 },
      ];
    }
    st.points = spots.map((p, i) => ({
      key: 'ABC'[i],
      x: p.x,
      z: p.z,
      owner: -1,
      charge: new Array(Math.max(1, st.sideList.length)).fill(0),
    }));
    st.ready = true;
  },

  tactics(st, physics, seat) {
    const cars = physics.cars || [];
    const me = cars[seat];
    if (!isAlive(me) || !st.ready || !st.points.length) return null;
    const my = st.sideOf[seat];
    const p = me.chassis.translation();

    let pick = null;
    let bd = Infinity;
    for (const q of st.points) {
      if (q.owner === my) continue;
      const d = Math.hypot(p.x - q.x, p.z - q.z);
      if (d < bd) {
        bd = d;
        pick = q;
      }
    }
    if (!pick) {
      /* 三个点都是自己的: 回中间待命, 别在角落互相顶 */
      return { x: 0, z: 0, hold: false };
    }
    return { x: pick.x, z: pick.z, hold: bd < POINT.radius * 0.55 };
  },

  hud(st, physics) {
    const cars = (physics && physics.cars) || [];
    let mySide = -1;
    if (physics && physics.player && physics.player.seatIndex !== undefined) {
      mySide = st.sideOf[physics.player.seatIndex];
    }
    let mine = 0;
    let enemy = 0;
    let best = 0;
    let bestKey = '';
    for (const p of st.points) {
      if (p.owner === mySide) mine++;
      else if (p.owner >= 0) enemy++;
      if (p.owner !== mySide) {
        let c = 0;
        for (let s = 0; s < p.charge.length; s++) {
          if (s === mySide) continue;
          c = Math.max(c, p.charge[s]);
        }
        if (c > best) {
          best = c;
          bestKey = p.key;
        }
      }
    }
    const sub = cars.length
      ? best > 0.1
        ? `${bestKey} 点 ${Math.round((best / POINT.capture) * 100)}% 敌方充能`
        : `${st.points.length - mine} 个点不在手上`
      : '';
    return {
      text: `站点 ${mine}/${st.points.length}${mySide >= 0 ? ` · 敌 ${enemy}` : ''}`,
      sub,
      urgent: best > POINT.capture * 0.7,
    };
  },

  over() {
    /* 时间到按分走 match 的收局, 站点不设 先到 X 分 */
    return null;
  },

  detail(st, seat) {
    return st.captures && st.captures[seat] ? `占点 ${st.captures[seat]}` : '';
  },

  net(st) {
    return {
      pts: st.points.map((p) => [
        Math.round(p.x * 10) / 10,
        Math.round(p.z * 10) / 10,
        p.owner,
        Math.round(Math.max(0, ...p.charge) * 10) / 10,
      ]),
    };
  },

  applyNet(st, d) {
    if (!d || !Array.isArray(d.pts)) return;
    st.ready = true;
    st.points = d.pts.map((v, i) => {
      const old = st.points[i];
      return {
        key: 'ABC'[i],
        x: v[0],
        z: v[1],
        owner: v[2],
        charge: old ? old.charge : [v[3] || 0],
      };
    });
  },
};
