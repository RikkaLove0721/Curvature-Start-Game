/* @file src/mode-ring.js | 缩圈: 安全圈逐步收缩, 圈外持续掉血, 圈内补给 | 见 .agents/MAP.md */
/*
 * 缩圈.
 *
 * 安全圈从整张图一路收到二十米. 圈外不是瞬间死, 是 每秒掉几个百分点 的
 * 持续损耗 —— 于是玩家永远有 再打十秒就走 的余地, 而拖到最后一刻会真的死.
 *
 * 为什么复用 bombard 的半径而不是另写一套:
 * 轰炸区已经是 一个圆 + 一个时间轴, 缩圈只是把 这个圆会消失 换成 这个圆会缩小.
 * 圈心固定在场心, 不随机漂移 —— 漂移会让 站在哪 变成猜谜,
 * 而缩圈要考的是 什么时候走, 不是 猜它往哪走.
 */

export const RING = {
  /* 开局给多久原地试探 */
  grace: 20,
  /* 之后每隔多久收一次 */
  period: 26,
  /* 每次收到上一段的多少 (乘性收缩, 越往后收得越慢, 末期不会一步缩到零) */
  shrink: 0.74,
  /* 收到这里为止 */
  floor: 20,
  /* 圈外每秒掉多少 (占最大血的比例). 场地伤害, 装甲挡不住 */
  outDps: 0.06,
  /* 圈内每秒回多少 (占最大血的比例), 让 待在外面换血 有一点回报 */
  inRegen: 0.012,
  /* 圈外每秒额外扣的油 (占油箱的比例) */
  outFuel: 0.02,
  /*
   * 站在圈里每秒得分: 缩圈要奖励 位置感, 但只在圈真的收小之后才算.
   *
   * 按 圈收了多大比例 折算权重 (整张图时 0, 收到 floor 时 1).
   * 不折算的话开局所有人都在圈里, 三台车同时匀速涨分, 名册上是一片并列,
   * 分数就等于 谁先进场 的时间戳 —— 这条读数没有信息量.
   */
  holdScore: 1.2,
};

export const ringMode = {
  create(opts) {
    const seats = opts.seats || 0;
    return {
      names: opts.names || [],
      scores: new Array(seats).fill(0),
      arenaRadius: opts.arenaRadius || 100,
      radius: opts.arenaRadius || 100,
      timer: RING.grace,
      stage: 0,
      clock: 0,
      hurtTick: new Array(seats).fill(0),
    };
  },

  step(st, physics, dt) {
    st.clock += dt;
    const cars = physics.cars || [];

    /* 收缩节奏 */
    if (st.radius > RING.floor) {
      st.timer -= dt;
      if (st.timer <= 0) {
        const next = Math.max(RING.floor, st.radius * RING.shrink);
        st.radius = next;
        st.stage++;
        st.timer = RING.period;
        physics.util.event({
          type: 'ringShrink',
          point: { x: 0, y: 0, z: 0 },
          radius: next,
          stage: st.stage,
        });
      }
    }

    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      if (!car || !car.rider || !car.rider.alive) continue;
      const p = car.chassis.translation();
      const d = Math.hypot(p.x, p.z);
      if (d <= st.radius) {
        /* 圈内: 缓慢回血, 记位置分 (权重随圈子收小而上升) */
        const span = Math.max(1, st.arenaRadius - RING.floor);
        const held = Math.max(0, Math.min(1, (st.arenaRadius - st.radius) / span));
        st.scores[i] += RING.holdScore * held * dt;
        if (car.rider.hp < car.rider.maxHp) {
          car.rider.hp = Math.min(car.rider.maxHp, car.rider.hp + car.rider.maxHp * RING.inRegen * dt);
        }
        st.hurtTick[i] = 0;
      } else {
        /*
         * 圈外: 每 0.5 秒结一次血.
         * 逐帧扣血会让血条在浮点上颤, 而且 掉血事件 会每帧刷一条;
         * 半秒一跳的节奏更像 中毒, 表现层也只需要半秒一次的提示.
         */
        st.hurtTick[i] += dt;
        if (st.hurtTick[i] >= 0.5) {
          st.hurtTick[i] -= 0.5;
          const point = { x: p.x, y: p.y, z: p.z };
          physics.util.hurtRider(car, car.rider.maxHp * RING.outDps * 0.5, point, 'ring', {
            ignoreProtect: true,
          });
          if (car.fuel !== undefined) {
            car.fuel = Math.max(0, car.fuel - RING.outFuel * 0.5);
          }
        }
      }
    }
  },

  /* AI: 圈外就往圈心开, 圈内离边太近也往中间收一点 */
  tactics(st, physics, seat) {
    const cars = physics.cars || [];
    const me = cars[seat];
    if (!me || !me.rider || !me.rider.alive) return null;
    const p = me.chassis.translation();
    const d = Math.hypot(p.x, p.z);
    if (d < st.radius * 0.72) return null;
    return { x: 0, z: 0, hold: false };
  },

  hud(st) {
    const left = st.radius > RING.floor ? Math.max(0, st.timer) : 0;
    return {
      text: `安全圈 ${st.radius.toFixed(0)}m`,
      sub: left > 0 ? `${left.toFixed(0)} 秒后收缩 · 圈外挨炸` : '已收到最小, 圈外掉血且持续轰炸',
      urgent: left > 0 && left < 5,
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
    return `圈内 ${Math.round(st.scores[seat] || 0)}`;
  },

  /*
   * 圈外轰炸的落点也要过线.
   *
   * 客机不跑物理, 轰炸区在它那儿一帧都不会推进 —— 只发 半径 的话,
   * 客机会被看不见的炮弹打掉血. 于是把 剩余预警时间 一起发过去,
   * 客机只负责按这份表画圈 (真正扣血仍在房主那台机器上).
   */
  net(st) {
    const b = st.bombard;
    if (!b || !b.strikes) return [];
    return b.strikes.map((s) => [Math.round(s.x * 10) / 10, Math.round(s.z * 10) / 10, Math.round(s.t * 100) / 100]);
  },

  applyNet(st, d) {
    if (!Array.isArray(d)) return;
    st.strikes = d.map((a) => ({ x: a[0] || 0, z: a[1] || 0, t: a[2] || 0 }));
  },
};
