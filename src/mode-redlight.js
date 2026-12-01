/* @file src/mode-redlight.js | 一二三木头人: 红灯移动即挨枪与轰炸, 绿灯冲线 | 见 .agents/MAP.md */
/*
 * 一二三木头人.
 *
 * 一条直道. 木头人背对着跑, 喊完 一二三 就转头; 转头的那几秒里谁还在动,
 * 谁就挨一枪, 车底再落一发. 绿灯是唯一的推进窗口, 红灯是唯一的安全窗口 ——
 * 于是每一轮都要选一件事: 踩油门往前挪, 还是停在原地开炮.
 *
 * 为什么红灯允许开炮:
 * 如果红灯连炮都不许开, 红灯就退化成 双方一起罚站, 一局里一半时间
 * 没有任何输入. 允许开炮之后红灯变成 射击窗口: 你可以停在掩体后点名,
 * 也可以赌一把挪到下一个掩体 —— 这一把赌注就是模式的名字.
 * 判据只看 车速, 因为摄像头看得见的是车在动, 不是炮口在冒烟.
 *
 * 为什么不再给灯序提示:
 * 真实的一二三木头人里没有人替你看木头人转没转身. 提示条一撤,
 * 玩家与 AI 都只剩一条线索: 别人动了之后有没有被炸. 于是 AI 的行为
 * 写成 看别人动而且没挨炸就跟, 长时间没人动就自己猛冲一次 ——
 * 这条逻辑与玩家能看到的证据完全一致, 人机不再偷看 phase.
 *
 * 为什么惩罚是 掉血 + 落弹:
 * 只扣人的血时, 车被炸烂 这件事只发生在中弹那一瞬间, 红灯里多踩半秒
 * 几乎没有代价; 补上一发落在车底的炮弹, 代价才落在 这一局还能不能开 上.
 */

import { makeRng, isAlive, flatSpeed } from './mode-help.js';

export const REDLIGHT = {
  /* 起点与终点 (与 arenas 里的 redlight 图一致) */
  startZ: 74,
  finishZ: -66,
  /* 冲线的横向宽度, 与场地同宽 */
  halfWidth: 30,
  /* 绿灯时长区间 */
  green: [4.6, 6.4],
  /* 转身预警 (已经开始转头, 这一秒还在动还能停下) */
  warn: 0.9,
  /* 红灯时长区间 */
  red: [2.2, 3.2],
  /* 红灯下算 动了 的速度 */
  maxFreeSpeed: 2.6,
  /* 被发现之后每多久结算一次 */
  tick: 0.75,
  /* 每次扣多少 (占最大血的比例): 三到四次出局 */
  damage: 0.26,
  /* 落弹: 半径 / 对车的伤害 / 对人的伤害 */
  shellRadius: 5.5,
  shellDamage: 150,
  shellRider: 16,
  /* 冲线得分 */
  finishScore: 40,
  /*
   * AI 的观察窗. 全是秒, 与 phase 无关:
   * - 看到别人动、且这一秒内没人挨炸, 就跟 0.7 秒
   * - 全场安静 2.4 秒, 就自己冲 1.8 秒
   */
  seeGo: 0.7,
  seeShell: 1.0,
  quiet: 2.4,
  dash: 1.8,
  dashCooldown: 3.2,
};

export const redlightMode = {
  create(opts) {
    const seats = opts.seats || 0;
    return {
      names: opts.names || [],
      scores: new Array(seats).fill(0),
      clock: 0,
      rng: makeRng(opts.seed || 20261203),
      /* 0 绿灯 / 1 转身 / 2 红灯 */
      phase: 0,
      timer: REDLIGHT.green[1],
      /* 每个座位累计被发现几次 */
      caught: new Array(seats).fill(0),
      /* 这一轮里已经扣了几次 */
      reveal: new Array(seats).fill(0),
      /* 这一轮里已经落过弹没有 */
      shelled: new Array(seats).fill(false),
      won: -1,
      /* AI 的观察账本 */
      lastMove: -99,
      lastShell: -99,
      aiGoUntil: 0,
      aiDashUntil: 0,
      aiDashReady: 2.5,
    };
  },

  step(st, physics, dt) {
    st.clock += dt;
    if (st.won >= 0) return;
    const cars = physics.cars || [];

    st.timer -= dt;
    if (st.timer <= 0) {
      st.phase = (st.phase + 1) % 3;
      st.timer = this.duration(st, st.phase);
      for (let i = 0; i < st.reveal.length; i++) {
        st.reveal[i] = 0;
        st.shelled[i] = false;
      }
      physics.util.event({
        type: st.phase === 1 ? 'redlightWarn' : st.phase === 2 ? 'redlightRed' : 'redlightGo',
        point: { x: 0, y: 0, z: REDLIGHT.finishZ },
      });
    }

    /*
     * 观察: 记录 谁在动. 这条账 AI 与玩家看到的是同一份 ——
     * 没有 phase 可读, 只有 车速 与 刚才有没有落弹.
     */
    let anyMoving = false;
    for (let i = 0; i < cars.length; i++) {
      if (!isAlive(cars[i])) continue;
      if (flatSpeed(cars[i]) > REDLIGHT.maxFreeSpeed) {
        anyMoving = true;
        st.lastMove = st.clock;
      }
    }
    if (anyMoving && st.clock - st.lastShell > REDLIGHT.seeShell) {
      st.aiGoUntil = Math.max(st.aiGoUntil, st.clock + REDLIGHT.seeGo);
    }
    if (st.clock > 3 && st.clock - st.lastMove > REDLIGHT.quiet && st.clock >= st.aiDashReady) {
      st.aiDashUntil = st.clock + REDLIGHT.dash;
      st.aiDashReady = st.clock + REDLIGHT.dash + REDLIGHT.dashCooldown;
    }

    /* 红灯: 动就挨枪, 第一次被发现时再落一发 */
    if (st.phase === 2) {
      for (let i = 0; i < cars.length; i++) {
        const car = cars[i];
        if (!isAlive(car)) continue;
        if (flatSpeed(car) <= REDLIGHT.maxFreeSpeed) {
          st.reveal[i] = 0;
          st.shelled[i] = false;
          continue;
        }
        st.reveal[i] += dt;
        while (st.reveal[i] >= REDLIGHT.tick) {
          st.reveal[i] -= REDLIGHT.tick;
          st.caught[i] = (st.caught[i] || 0) + 1;
          const t = car.chassis.translation();
          physics.util.hurtRider(
            car,
            car.rider.maxHp * REDLIGHT.damage,
            { x: t.x, y: t.y + 0.9, z: t.z },
            'redlight',
            { ignoreProtect: true },
          );
          physics.util.event({
            type: 'redlightCaught',
            car,
            point: { x: t.x, y: t.y, z: t.z },
          });
          if (!st.shelled[i]) {
            st.shelled[i] = true;
            st.lastShell = st.clock;
            const point = { x: t.x, y: t.y, z: t.z };
            physics.util.damageAround(point, REDLIGHT.shellRadius, REDLIGHT.shellDamage, '木头人炮弹', {
              rider: REDLIGHT.shellRider,
            });
            physics.util.event({ type: 'modeShell', point, radius: REDLIGHT.shellRadius, car });
          }
        }
      }
    }

    /* 冲线 */
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      if (!isAlive(car)) continue;
      const t = car.chassis.translation();
      if (t.z > REDLIGHT.finishZ || Math.abs(t.x) > REDLIGHT.halfWidth) continue;
      st.won = i;
      st.scores[i] += REDLIGHT.finishScore;
      physics.util.event({ type: 'redlightFinish', car, point: { x: t.x, y: t.y, z: t.z } });
      return;
    }
  },

  duration(st, phase) {
    const r = st.rng();
    if (phase === 0) {
      return REDLIGHT.green[0] + (REDLIGHT.green[1] - REDLIGHT.green[0]) * r;
    }
    if (phase === 2) {
      return REDLIGHT.red[0] + (REDLIGHT.red[1] - REDLIGHT.red[0]) * r;
    }
    return REDLIGHT.warn;
  },

  tactics(st, physics, seat) {
    const cars = physics.cars || [];
    const me = cars[seat];
    if (!isAlive(me) || st.won >= 0) return null;
    const p = me.chassis.translation();

    /*
     * 没有灯序可读: 只看 别人动没动 与 刚才有没有人挨炸.
     * 跟车窗口里前进, 长时间无人动就自己猛冲一次; 其余时间停在原地开炮.
     */
    const go = st.clock < st.aiGoUntil || st.clock < st.aiDashUntil;
    if (!go) return { x: p.x, z: p.z, hold: true };

    const n = Math.max(1, cars.length);
    const lane = (seat - (n - 1) / 2) * 5.5;
    return { x: lane, z: REDLIGHT.finishZ - 12, hold: false };
  },

  hud(st, physics) {
    const cars = (physics && physics.cars) || [];
    const me = physics && physics.player;
    let dist = 0;
    if (me) {
      const t = me.chassis.translation();
      dist = Math.max(0, t.z - REDLIGHT.finishZ);
    }
    const alive = cars.filter(isAlive).length;
    /* 只报 位置与人数: 灯序与倒计时属于 提示, 这一局不给 */
    return {
      text: '一二三木头人',
      sub: st.won >= 0 ? '已经有人冲线' : `离终点 ${dist.toFixed(0)}m · 剩 ${alive} 人`,
    };
  },

  over(st) {
    if (st.won >= 0) return { winnerSeat: st.won, reason: 'finish' };
    return null;
  },

  detail(st, seat) {
    const c = st.caught && st.caught[seat];
    return c ? `被发现 ${c} 次` : '';
  },

  net(st) {
    return [st.phase, Math.round(st.timer * 10) / 10, st.won];
  },

  applyNet(st, d) {
    if (!Array.isArray(d)) return;
    st.phase = d[0] | 0;
    st.timer = d[1] || 0;
    st.won = d[2] === undefined ? -1 : d[2];
  },
};
