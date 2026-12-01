/* @file src/mode-hunt.js | 追猎: 一台车被标成猎人, 追杀其余人, 打倒猎人则接管 | 见 .agents/MAP.md */
/*
 * 追猎.
 *
 * 场上永远有且只有一台 猎人: 它的伤害 / 推力 / 防御都上一个台阶,
 * 每打倒一个人记一笔分. 其余人只能躲, 活着的每一秒都算一点分.
 *
 * 为什么把 猎物 反过来做成 猎人:
 * 猎物版里 被选中的人 只能跑, 四个人追一个, 被追的那位一整局都在倒车;
 * 而 猎人 版把压力交给剩下的人 —— 他们必须合作把它打掉, 或者各自找掩体,
 * 于是同一套 AI 第一次需要读 谁最危险, 而不是 谁离我最近.
 *
 * 为什么猎人死了由凶手接管:
 * 猎人是一个 强身份, 不是一条命. 没有接管的话, 四个人只要集火一次
 * 就永久安全了; 有了接管, 杀掉猎人的人当场变成新的威胁,
 * 于是 补最后一刀 也要自己掂量.
 *
 * 为什么复活三秒而不是直接出局:
 * 一个人倒下就出局的话, 四个人不到一分钟就只剩一个,
 * 而 猎人在空场上找人 是这局最没意思的十秒.
 */

import { makeRng, isAlive } from './mode-help.js';

export const HUNT = {
  /* 存活方每活一秒涨多少分 */
  surviveScore: 0.8,
  /* 猎人每打倒一个人拿多少分 */
  killScore: 10,
  /* 猎人被打倒、凶手接管这个身份时拿多少分 */
  takeScore: 8,
  /* 开局给猎人几秒 还没被标记 的宽限 */
  grace: 3,
  /* 猎人的三个强化: 推力 / 入伤 (越小越硬) / 出伤 */
  thrust: 1.55,
  guard: 0.5,
  damage: 1.75,
};

export const huntMode = {
  create(opts) {
    const seats = opts.seats || 0;
    return {
      names: opts.names || [],
      scores: new Array(seats).fill(0),
      clock: 0,
      rng: makeRng(opts.seed || 20261201),
      hunter: -1,
      hunterClock: 0,
      /* 每个座位当了几次猎人 */
      times: new Array(seats).fill(0),
      /* 每个座位打倒了几个 (结算行用) */
      kills: new Array(seats).fill(0),
      /* 上一帧的生死, 用来认 谁倒下了 */
      wasAlive: new Array(seats).fill(true),
    };
  },

  step(st, physics, dt) {
    st.clock += dt;
    const cars = physics.cars || [];

    /*
     * 先结算倒下: 猎人倒下由凶手接管, 其余人倒下给猎人记分.
     * 放在 抽猎人 之前, 于是 这一帧刚倒下的人 不会又被抽成猎人.
     */
    for (let i = 0; i < cars.length; i++) {
      const alive = isAlive(cars[i]);
      if (st.wasAlive[i] && !alive) {
        const killer = cars[i] ? cars[i].lastHitBy : null;
        const valid =
          killer !== null && killer !== undefined &&
          killer >= 0 && killer < cars.length && killer !== i && isAlive(cars[killer]);
        if (i === st.hunter) {
          this.handoff(st, physics, i, valid ? killer : -1);
        } else if (valid) {
          if (killer === st.hunter) {
            st.kills[st.hunter] = (st.kills[st.hunter] || 0) + 1;
            st.scores[st.hunter] += HUNT.killScore;
          }
        }
      }
      st.wasAlive[i] = alive;
    }

    /* 开局 / 猎人位置空着时抽一个还站着的 */
    if (st.hunter < 0 || !isAlive(cars[st.hunter])) {
      const next = this.pick(st, physics, -1);
      if (next < 0) return;
      st.hunter = next;
      st.hunterClock = 0;
      st.times[next] = (st.times[next] || 0) + 1;
      physics.util.event({ type: 'huntTake', car: cars[next], point: cars[next].chassis.translation() });
    }

    /* 存活方按秒涨分; 猎人只拿击杀分, 于是 躲 与 杀 是两条不同的收益 */
    for (let i = 0; i < cars.length; i++) {
      if (i === st.hunter) continue;
      if (isAlive(cars[i])) st.scores[i] += HUNT.surviveScore * dt;
    }

    /*
     * 强化必须每帧重写: 复活 / 接管 / 换人都走同一处,
     * 于是 谁当猎人 这件事只有 st.hunter 一个事实来源.
     */
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      if (!car) continue;
      if (i === st.hunter && isAlive(car)) {
        car.modeThrust = HUNT.thrust;
        car.modeGuard = HUNT.guard;
        car.modeDamage = HUNT.damage;
        car.modeTag = { id: 'hunt', hunter: true };
      } else {
        if (car.modeThrust && car.modeThrust !== 1) car.modeThrust = 1;
        if (car.modeGuard && car.modeGuard !== 1) car.modeGuard = 1;
        if (car.modeDamage && car.modeDamage !== 1) car.modeDamage = 1;
        if (car.modeTag && car.modeTag.id === 'hunt') car.modeTag = null;
      }
    }

    if (st.clock >= HUNT.grace) st.hunterClock += dt;
  },

  /* 换人: 优先给凶手, 没有凶手就随机抽一个活人 */
  handoff(st, physics, deadSeat, killer) {
    const cars = physics.cars || [];
    let next = -1;
    if (killer !== undefined && killer !== null && killer >= 0 && killer < cars.length && killer !== deadSeat && isAlive(cars[killer])) {
      next = killer;
      st.scores[next] += HUNT.takeScore;
    } else {
      next = this.pick(st, physics, deadSeat);
    }
    st.hunter = next;
    st.hunterClock = 0;
    if (next >= 0) {
      st.times[next] = (st.times[next] || 0) + 1;
      physics.util.event({
        type: 'huntTake',
        car: cars[next],
        point: cars[next].chassis.translation(),
      });
    }
    for (const c of cars) if (c && c !== cars[next]) c.modeTag = null;
  },

  pick(st, physics, exclude) {
    const cars = physics.cars || [];
    const pool = [];
    for (let i = 0; i < cars.length; i++) {
      if (i === exclude || !isAlive(cars[i])) continue;
      pool.push(i);
    }
    if (!pool.length) return -1;
    return pool[Math.floor(st.rng() * pool.length) % pool.length];
  },

  tactics(st, physics, seat) {
    const cars = physics.cars || [];
    const me = cars[seat];
    if (!isAlive(me) || st.hunter < 0) return null;
    const hunter = cars[st.hunter];
    if (!hunter || !isAlive(hunter)) return null;
    const p = me.chassis.translation();

    if (seat === st.hunter) {
      /* 猎人追最近的一个: 强身份不必精算, 谁离得近就先吃一发 */
      let best = null;
      let bd = Infinity;
      for (let i = 0; i < cars.length; i++) {
        if (i === seat || !isAlive(cars[i])) continue;
        const q = cars[i].chassis.translation();
        const d = Math.hypot(q.x - p.x, q.z - p.z);
        if (d < bd) {
          bd = d;
          best = q;
        }
      }
      return best ? { x: best.x, z: best.z, hold: false } : null;
    }

    /* 其余人拉开距离: 往背离猎人的方向跑, 二十多米就够把炮口转过来 */
    const hp = hunter.chassis.translation();
    const d = Math.hypot(hp.x - p.x, hp.z - p.z);
    if (d > 26) return null;
    const ux = (p.x - hp.x) / (d || 1);
    const uz = (p.z - hp.z) / (d || 1);
    return { x: p.x + ux * 24, z: p.z + uz * 24, hold: false };
  },

  hud(st, physics) {
    const cars = (physics && physics.cars) || [];
    const hunter = cars[st.hunter];
    const who = hunter && hunter.name ? hunter.name : st.hunter >= 0 ? `座位 ${st.hunter + 1}` : '等待抽签';
    const mine = physics && physics.player && physics.player.seatIndex === st.hunter;
    return {
      text: `追猎 · 猎人 ${who}`,
      sub: st.hunter >= 0
        ? `${mine ? '你是猎人 · 追杀其余人' : '躲开猎人 · 活着就有分'} · ${st.hunterClock.toFixed(1)}s`
        : '即将选出猎人',
      urgent: mine,
    };
  },

  over() {
    return null;
  },

  detail(st, seat) {
    const n = st.times && st.times[seat];
    const k = st.kills && st.kills[seat];
    const bits = [];
    if (n) bits.push(`当猎人 ${n} 次`);
    if (k) bits.push(`击杀 ${k}`);
    return bits.join(' · ');
  },

  net(st) {
    return [st.hunter, Math.round(st.hunterClock * 10) / 10];
  },

  applyNet(st, d) {
    if (!Array.isArray(d)) return;
    st.hunter = d[0];
    st.hunterClock = d[1] || 0;
  },
};
