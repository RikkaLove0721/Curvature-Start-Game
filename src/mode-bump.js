/* @file src/mode-bump.js | 钢铁碰碰: 撞击计分, 撞爆对手加分, 先到目标分获胜 | 见 .agents/MAP.md */
/*
 * 钢铁碰碰.
 *
 * 这一模式一条新规则都不加, 只把 撞击 这件事从 附带伤害 变成 得分手段:
 * 一次够狠的碰撞给攻方记一分, 把人撞倒记一大笔, 先到目标分的人赢.
 *
 * 为什么门槛按 接触力 而不是 接近速度:
 * 接近速度是 classImpact 算出来的, 它回答的是 这一下算不算数 (要不要扣血),
 * 而 这一下有多狠 在接触力里. 用接触力, 慢慢蹭不会给分, 全速对撞给分,
 * 于是玩家会主动去踩油门而不是贴着对手推.
 *
 * 得分冷了 1.2 秒再记下一笔: 两车顶在一起时接触事件每帧都在冒,
 * 不冷却的话三秒就能刷满一局的分.
 */

export const BUMP = {
  /* 接触力门槛: 低于它只是蹭, 不给分 */
  minForce: 900,
  /* 同一对车的记分冷却 (秒) */
  pairCooldown: 1.2,
  /* 一次有效撞击给攻方多少分 */
  hitScore: 1,
  /* 把人撞倒给多少分 */
  downScore: 5,
  /* 目标分 */
  target: 15,
  /*
   * 安全圈.
   *
   * 碰碰本来是全图乱撞, 加一个缩圈之后 想撞人 得先站得住:
   * 圈一路收到十几米, 最后四个人挤在一小块地上对撞. 不收这么小的话,
   * 圈只是个背景, 谁都能在场边等别人互相撞完.
   */
  grace: 8,
  period: 16,
  shrink: 0.7,
  floor: 13,
  /* 圈外每秒掉多少 (占最大血的比例) / 额外扣油 */
  outDps: 0.08,
  outFuel: 0.03,
};

export const bumpMode = {
  create(opts) {
    const seats = opts.seats || 0;
    return {
      names: opts.names || [],
      scores: new Array(seats).fill(0),
      /* 每对车的下一次可记分时间, 键是 小座位|大座位 */
      cool: new Map(),
      /* 上一帧的生死, 用来认 谁把谁撞倒了 */
      wasAlive: new Array(seats).fill(true),
      hits: new Array(seats).fill(0),
      rammed: new Array(seats).fill(0),
      clock: 0,
      /* 安全圈: 与缩圈同一个形状, 但收得更小 */
      arenaRadius: opts.arenaRadius || 100,
      radius: opts.arenaRadius || 100,
      timer: BUMP.grace,
      stage: 0,
      hurtTick: new Array(seats).fill(0),
    };
  },

  step(st, physics, dt) {
    st.clock += dt;
    const cars = physics.cars || [];

    /* 收缩节奏 */
    if (st.radius > BUMP.floor) {
      st.timer -= dt;
      if (st.timer <= 0) {
        st.radius = Math.max(BUMP.floor, st.radius * BUMP.shrink);
        st.stage++;
        st.timer = BUMP.period;
        physics.util.event({
          type: 'ringShrink',
          point: { x: 0, y: 0, z: 0 },
          radius: st.radius,
          stage: st.stage,
          bump: true,
        });
      }
    }

    /*
     * 圈外掉血.
     *
     * 与缩圈同一条 半秒一跳 的节奏: 逐帧扣血会让血条发抖, 事件也会每帧刷一条.
     * 碰碰的圈外惩罚比缩圈更硬 (每秒 8%), 因为这一局的分数全在 撞 上,
     * 站在圈外等别人撞完 应该是明确亏本的.
     */
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      if (!car || !car.rider || !car.rider.alive) continue;
      const p = car.chassis.translation();
      if (Math.hypot(p.x, p.z) <= st.radius) {
        st.hurtTick[i] = 0;
        continue;
      }
      st.hurtTick[i] += dt;
      if (st.hurtTick[i] >= 0.5) {
        st.hurtTick[i] -= 0.5;
        physics.util.hurtRider(car, car.rider.maxHp * BUMP.outDps * 0.5, { x: p.x, y: p.y, z: p.z }, 'bump', {
          ignoreProtect: true,
        });
        if (car.fuel !== undefined) car.fuel = Math.max(0, car.fuel - BUMP.outFuel * 0.5);
      }
    }

    /* 撞倒人: lastHitBy 已经由规则机之外的撞击路径写好, reason 里不区分手段 */
    for (let i = 0; i < cars.length; i++) {
      const alive = !!(cars[i] && cars[i].rider && cars[i].rider.alive);
      if (st.wasAlive[i] && !alive) {
        const killer = cars[i] && cars[i].lastHitBy;
        if (
          killer !== null && killer !== undefined && killer !== i &&
          killer >= 0 && killer < cars.length &&
          !physics.util.sameSide(physics, cars[i], cars[killer])
        ) {
          st.scores[killer] += BUMP.downScore;
          st.rammed[killer] = (st.rammed[killer] || 0) + 1;
        }
      }
      st.wasAlive[i] = alive;
    }
  },

  onImpact(st, physics, imp) {
    if (!imp || !imp.a || !imp.b) return;
    if (imp.force < BUMP.minForce) return;
    const cars = physics.cars || [];
    const ia = cars.indexOf(imp.a);
    const ib = cars.indexOf(imp.b);
    if (ia < 0 || ib < 0 || ia === ib) return;
    if (physics.util.sameSide(physics, imp.a, imp.b)) return;

    const key = ia < ib ? `${ia}|${ib}` : `${ib}|${ia}`;
    const until = st.cool.get(key) || 0;
    if (st.clock < until) return;
    st.cool.set(key, st.clock + BUMP.pairCooldown);

    /*
     * 攻方是谁: 撞击分类给的是 主动撞人的那一方; 对撞 (mutual) 时两边都算.
     * 分类拿不到时退回 看谁的速度更快 —— 分不出攻守就两边都给,
     * 这比 谁都不给 好: 玩家看到的是 我明明撞上了却没分.
     */
    const cls = imp.classify || imp;
    let attacker = null;
    let mutual = false;
    if (cls.mutual) mutual = true;
    else if (cls.attacker) attacker = cls.attacker;

    if (mutual) {
      st.scores[ia] += BUMP.hitScore;
      st.scores[ib] += BUMP.hitScore;
      st.hits[ia]++;
      st.hits[ib]++;
      physics.util.event({ type: 'bumpHit', car: imp.a, other: imp.b, point: imp.a.chassis.translation(), mutual: true });
    } else if (attacker) {
      const seat = cars.indexOf(attacker);
      if (seat >= 0) {
        st.scores[seat] += BUMP.hitScore;
        st.hits[seat]++;
        physics.util.event({ type: 'bumpHit', car: attacker, other: attacker === imp.a ? imp.b : imp.a, point: attacker.chassis.translation() });
      }
    }
  },

  /* 碰碰车的 AI 只要一件事: 追最近的人撞. 与撞角人格同一条路, 于是不用另写 */
  tactics(st, physics, seat) {
    const cars = physics.cars || [];
    const me = cars[seat];
    if (!me || !me.rider || !me.rider.alive) return null;
    const p = me.chassis.translation();

    /* 圈外先回圈: 追人追到圈外, 分数还没撞到就先把血掉光 */
    const d0 = Math.hypot(p.x, p.z);
    if (d0 > st.radius * 0.82) return { x: 0, z: 0, hold: false };

    let best = null;
    let bd = Infinity;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (i === seat || !c || !c.rider || !c.rider.alive) continue;
      if (physics.util.sameSide(physics, me, c)) continue;
      const q = c.chassis.translation();
      const d = Math.hypot(q.x - p.x, q.z - p.z);
      if (d < bd) { bd = d; best = q; }
    }
    return best ? { x: best.x, z: best.z, hold: false } : null;
  },

  hud(st) {
    const list = st.scores
      .map((s, i) => ({ i, s }))
      .sort((a, b) => b.s - a.s);
    const top = list[0];
    const second = list[1];
    const name = (i) => (st.names[i] ? st.names[i] : `座位 ${i + 1}`);
    return {
      text: `撞分 ${Math.round(top ? top.s : 0)} / ${BUMP.target}`,
      sub: second
        ? `${name(top.i)} 领跑 · ${name(second.i)} 追 ${Math.round(second.s)} · 圈 ${st.radius.toFixed(0)}m`
        : `${name(top ? top.i : 0)} 领跑 · 圈 ${st.radius.toFixed(0)}m`,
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
    /* 先到目标分: 直接收局, 不等计时 */
    for (let i = 0; i < st.scores.length; i++) {
      if (st.scores[i] >= BUMP.target) {
        return { winnerSeat: i, reason: 'target' };
      }
    }
    return null;
  },

  detail(st, seat) {
    return `撞中 ${st.hits[seat] || 0} · 撞倒 ${st.rammed[seat] || 0}`;
  },
};
