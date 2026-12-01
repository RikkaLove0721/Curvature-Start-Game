/* @file src/mode-core.js | 曲率核心: 定点停车充能, 成功者三十秒整车强化 | 见 .agents/MAP.md */
/*
 * 曲率核心.
 *
 * 场地正中周期性落下一枚核心. 想拿它, 车得停进圈里, 速度压到接近零,
 * 连停三秒. 这三秒里车不能动 —— 在载具游戏里, 不能动 就是活靶,
 * 于是 抢核心 天然变成 一个人停、其他人来打断 的小型攻防.
 *
 * 为什么不做按键:
 * 交互键在驾驶态会被 手刹 与 环视 抢走, 再加一个 F 就得重排键位.
 * 用 停在圈里 代替 按 F, 判定条件是 速度 与 位置, 人机也能做,
 * 而且 停 本身在车上是个有风险的动作 —— 它比按键更符合载具.
 *
 * 为什么只强化推力, 不加伤害倍率:
 * 伤害倍率要改每一条伤害入口 (弹道 / 溅射 / 撞击 / 铁刺 / 压人),
 * 漏一条就是一个静态 bug. 推力与回血都在车的两个字段上, 一处生效,
 * 看得见也测得出.
 */

export const CORE = {
  /* 每隔多久落一枚 */
  period: 22,
  /* 一枚核心在场上的存续时间 */
  life: 14,
  /* 抢核心的判定半径 */
  radius: 7,
  /* 充能时允许的最大速度 */
  maxSpeed: 2.5,
  /* 充能需要多久 */
  chargeTime: 3,
  /* 加成持续 */
  boostTime: 30,
  /* 推力倍率 */
  thrust: 1.8,
  /* 每秒回血 */
  regen: 4,
  /* 加冕得分 */
  crownScore: 10,
  /* 强化期间每杀一人得分 */
  killScore: 5,
};

export const coreMode = {
  create(opts) {
    const seats = opts.seats || 0;
    return {
      names: opts.names || [],
      scores: new Array(seats).fill(0),
      /* 当前核心: null 表示没在场 */
      core: null,
      timer: 6,
      /* 每座位的充能进度 */
      charge: new Array(seats).fill(0),
      /* 每座位的加成到期时间 */
      boostUntil: new Array(seats).fill(0),
      /* 上一帧的生死, 用来认 强化期间的击杀 */
      wasAlive: new Array(seats).fill(true),
      clock: 0,
      crowns: new Array(seats).fill(0),
      crowns_boostKills: new Array(seats).fill(0),
    };
  },

  step(st, physics, dt) {
    st.clock += dt;
    const cars = physics.cars || [];
    const alive = (i) => !!(cars[i] && cars[i].rider && cars[i].rider.alive);

    /* 强化到期就收回去 */
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      if (!car) continue;
      if (st.boostUntil[i] > st.clock) {
        car.modeThrust = CORE.thrust;
        car.modeTag = { id: 'core', left: st.boostUntil[i] - st.clock };
        if (alive(i) && car.rider.hp < car.rider.maxHp) {
          car.rider.hp = Math.min(car.rider.maxHp, car.rider.hp + CORE.regen * dt);
        }
      } else if (car.modeThrust && car.modeThrust !== 1) {
        car.modeThrust = 1;
        if (car.modeTag && car.modeTag.id === 'core') car.modeTag = null;
      }
    }

    /* 强化期间的击杀计分 */
    for (let i = 0; i < cars.length; i++) {
      const a = alive(i);
      if (st.wasAlive[i] && !a) {
        const killer = cars[i] && cars[i].lastHitBy;
        if (
          killer !== null && killer !== undefined && killer !== i &&
          killer >= 0 && killer < cars.length &&
          st.boostUntil[killer] > st.clock
        ) {
          st.scores[killer] += CORE.killScore;
        }
        /* 倒下时充能归零 */
        st.charge[i] = 0;
      }
      st.wasAlive[i] = a;
    }

    /* 核心的存续 */
    if (st.core) {
      st.core.left -= dt;
      if (st.core.left <= 0) {
        st.core = null;
        st.timer = CORE.period;
        for (let i = 0; i < st.charge.length; i++) st.charge[i] = 0;
      }
    } else {
      st.timer -= dt;
      if (st.timer <= 0) {
        st.core = { x: 0, z: 0, left: CORE.life, born: st.clock };
        st.timer = 0;
        physics.util.event({ type: 'coreSpawn', point: { x: 0, y: 0, z: 0 } });
      }
    }

    if (!st.core) return;

    /* 充能: 在圈内且几乎停住 */
    for (let i = 0; i < cars.length; i++) {
      if (!alive(i)) { st.charge[i] = 0; continue; }
      const car = cars[i];
      const p = car.chassis.translation();
      const d = Math.hypot(p.x - st.core.x, p.z - st.core.z);
      const v = car.chassis.linvel();
      const speed = Math.hypot(v.x, v.z);
      if (d <= CORE.radius && speed <= CORE.maxSpeed) {
        st.charge[i] += dt;
        if (st.charge[i] >= CORE.chargeTime) {
          st.charge[i] = 0;
          st.boostUntil[i] = st.clock + CORE.boostTime;
          st.scores[i] += CORE.crownScore;
          st.crowns[i] = (st.crowns[i] || 0) + 1;
          /* 核心被吃掉 */
          st.core = null;
          st.timer = CORE.period;
          for (let k = 0; k < st.charge.length; k++) st.charge[k] = 0;
          physics.util.event({
            type: 'coreCrown',
            car,
            point: { x: p.x, y: p.y, z: p.z },
          });
          break;
        }
      } else if (st.charge[i] > 0) {
        /* 走出圈或开动: 进度清零, 不留半格 */
        st.charge[i] = 0;
      }
    }
  },

  /* 挨打就中断充能: 抢核心必须是 有人护着 才能成 */
  onHurt(st, seat) {
    if (seat >= 0 && seat < st.charge.length) st.charge[seat] = 0;
  },

  tactics(st, physics, seat) {
    const cars = physics.cars || [];
    const me = cars[seat];
    if (!me || !me.rider || !me.rider.alive) return null;
    if (!st.core) return null;
    const p = me.chassis.translation();
    const d = Math.hypot(p.x - st.core.x, p.z - st.core.z);
    /* 已经在圈里: 给一个 停在原地 的目标点, 让 ai 自己去收油 */
    if (d < CORE.radius * 0.6) return { x: st.core.x, z: st.core.z, hold: true };
    return { x: st.core.x, z: st.core.z, hold: false };
  },

  hud(st) {
    if (!st.core) {
      return { text: '曲率核心', sub: `${Math.max(0, st.timer).toFixed(0)} 秒后落地` };
    }
    let lead = -1;
    let lc = 0;
    for (let i = 0; i < st.charge.length; i++) {
      if (st.charge[i] > lc) { lc = st.charge[i]; lead = i; }
    }
    const who = lead >= 0 ? (st.names[lead] || `座位 ${lead + 1}`) : '';
    return {
      text: `核心 ${st.core.left.toFixed(0)}s`,
      sub: lead >= 0 ? `${who} 充能 ${Math.round((lc / CORE.chargeTime) * 100)}%` : '停进圈里开始充能',
      urgent: st.core.left < 5,
    };
  },

  over(st, physics) {
    const cars = physics.cars || [];
    const alive = [];
    for (let i = 0; i < cars.length; i++) {
      if (cars[i] && cars[i].rider && cars[i].rider.alive) alive.push(i);
    }
    if (alive.length <= 1 && cars.length > 1) {
      return { winnerSeat: alive.length ? alive[0] : null, reason: 'lastAlive' };
    }
    return null;
  },

  detail(st, seat) {
    return `加冕 ${st.crowns[seat] || 0} 次`;
  },
};
