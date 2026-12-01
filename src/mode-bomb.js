/* @file src/mode-bomb.js | 炸弹车: 过载核心贴到一台车上, 撞人传递, 到时爆炸 | 见 .agents/MAP.md */
/*
 * 炸弹车.
 *
 * 一台车被贴上过载核心, 三十秒后爆. 唯一甩掉它的办法是撞别人:
 * 接触的一瞬间核心跳过去, 接手的人有两秒传不出去, 而且这两秒里被压到
 * 半速 —— 想甩锅的人追得上你, 你追不上别人.
 *
 * 为什么爆炸用 掉血 而不是 直接判死:
 * 一局里要炸好几次, 每次都直接出局的话, 没被选中的人只是在看戏.
 * 掉七成五的血, 意味着 挨过一次的人 下一次再被选中就必死 ——
 * 于是 前面挨过炸的人 会变得比谁都拼命往外传, 这正是想要的节奏.
 */

/* 固定种子的 LCG. 用 Math.random 的话同一份输入跑不出同一局, 断言就无从写起 */
function makeRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export const BOMB = {
  /* 开局预警: 先让所有人看到 有人要被贴了, 再抽人 */
  warn: 3,
  /* 从落到某个人手上开始计时 */
  fuse: 30,
  /* 接手之后传不出去的时长 */
  lock: 3,
  /* 锁定期间的速度倍率: 压到四分之一, 谁都能追上你 */
  slow: 0.25,
  /*
   * 锁定结束之后的速度倍率.
   *
   * 负重的核心一离开车身就变成推力: 三秒站桩换来一路快跑, 于是 接锅
   * 不再是纯惩罚, 而是 先挨三秒、再拿一次追人能力. 不给这一段的活,
   * 中后期所有人只会绕着持有者兜圈, 谁也不肯贴身传锅.
   */
  boost: 1.7,
  /* 爆炸半径与伤害 (按人算, 车上的零件另吃一份) */
  blastRadius: 9,
  blastRider: 40,
  /* 持有者自己吃的那一份, 按最大血的比例 */
  holderLoss: 0.75,
  /* 每传出去一次记多少分 (甩锅也有分) */
  passScore: 2,
  /* 炸到几个人记多少分 */
  boomScore: 6,
};

export const bombMode = {
  create(opts) {
    const seats = opts.seats || 0;
    return {
      rng: makeRng(opts.seed || 20261129),
      names: opts.names || [],
      warn: BOMB.warn,
      holder: -1,
      lastHolder: -1,
      fuse: BOMB.fuse,
      lock: 0,
      /* 本轮已经挨过炸的人: 下一轮抽人时优先给没挨过的人 */
      burned: new Array(seats).fill(false),
      boomAt: 0,
      scores: new Array(seats).fill(0),
    };
  },

  step(st, physics, dt) {
    const cars = physics.cars || [];
    const alive = (i) => !!(cars[i] && cars[i].rider && cars[i].rider.alive);

    /* 持有者倒下: 核心跟着掉地, 立刻换人 */
    if (st.holder >= 0 && !alive(st.holder)) {
      st.holder = -1;
      st.warn = 1.5;
      st.fuse = BOMB.fuse;
    }

    if (st.holder < 0) {
      st.warn -= dt;
      if (st.warn <= 0) {
        const pool = [];
        for (let i = 0; i < cars.length; i++) {
          if (i === st.lastHolder || !alive(i)) continue;
          /* 上一轮没挨过炸的人权重更高: 不让同一个人连着两轮被贴 */
          pool.push(i, i, i);
          if (!st.burned[i]) pool.push(i, i);
        }
        if (!pool.length) for (let i = 0; i < cars.length; i++) if (alive(i)) pool.push(i);
        if (!pool.length) return;
        const pick = pool[Math.floor(st.rng() * pool.length) % pool.length];
        st.lastHolder = pick;
        st.holder = pick;
        st.fuse = BOMB.fuse;
        st.lock = BOMB.lock;
        physics.util.event({ type: 'bombAttach', car: cars[pick], point: cars[pick].chassis.translation() });
      }
      /* 还在预警: 把人机也放出来追人, 免得它们站着等 */
      return;
    }

    st.fuse -= dt;
    if (st.lock > 0) st.lock -= dt;

    const holder = cars[st.holder];
    if (holder) {
      holder.modeSlow = st.lock > 0 ? BOMB.slow : 1;
      holder.modeThrust = st.lock > 0 ? 1 : BOMB.boost;
      holder.modeTag = { id: 'bomb', left: Math.max(0, st.fuse), lock: Math.max(0, st.lock) };
    }
    /* 其余人速度恢复正常 (上一轮可能有人被锁过) */
    for (let i = 0; i < cars.length; i++) {
      if (i === st.holder || !cars[i]) continue;
      if (cars[i].modeSlow && cars[i].modeSlow !== 1) cars[i].modeSlow = 1;
      if (cars[i].modeThrust && cars[i].modeThrust !== 1) cars[i].modeThrust = 1;
      if (cars[i].modeTag && cars[i].modeTag.id === 'bomb') cars[i].modeTag = null;
    }

    if (st.fuse <= 0) {
      st.boomAt = physics.clock || 0;
      const p = holder.chassis.translation();
      const point = { x: p.x, y: p.y, z: p.z };

      /* 爆炸: 零件吃一份, 人吃一份, 半径外不吃 */
      physics.util.damageAround(point, BOMB.blastRadius, 260, '过载爆炸', { rider: BOMB.blastRider });

      /* 持有者自己按最大血的比例掉. 核心贴在车上, 装甲挡不住 */
      if (holder.rider && holder.rider.alive) {
        physics.util.hurtRider(holder, holder.rider.maxHp * BOMB.holderLoss, point, 'bomb', {
          ignoreProtect: true,
        });
      }

      /* 炸到几个人 (除持有者) 就记几分 */
      let hit = 0;
      for (let i = 0; i < cars.length; i++) {
        if (i === st.holder || !alive(i)) continue;
        const c = cars[i].chassis.translation();
        if (Math.hypot(c.x - point.x, c.z - point.z) <= BOMB.blastRadius) hit++;
      }
      st.scores[st.holder] += hit * BOMB.boomScore;
      st.burned[st.holder] = true;

      physics.util.event({ type: 'bombBoom', point, radius: BOMB.blastRadius, car: holder });

      st.holder = -1;
      st.warn = 2.5;
      st.fuse = BOMB.fuse;
      st.lock = 0;
    }
  },

  /* 撞上就传: 只有持有者能传出去, 而且要在锁定结束之后 */
  onImpact(st, physics, imp) {
    if (st.holder < 0 || st.lock > 0) return;
    const cars = physics.cars || [];
    let from = -1;
    let to = -1;
    if (imp.a === cars[st.holder]) { from = st.holder; to = cars.indexOf(imp.b); }
    else if (imp.b === cars[st.holder]) { from = st.holder; to = cars.indexOf(imp.a); }
    if (from < 0 || to < 0 || to === from) return;
    if (!cars[to] || !cars[to].rider || !cars[to].rider.alive) return;

    st.lastHolder = from;
    st.holder = to;
    st.lock = BOMB.lock;
    st.scores[from] += BOMB.passScore;
    if (cars[from]) {
      cars[from].modeSlow = 1;
      cars[from].modeThrust = 1;
    }

    physics.util.event({
      type: 'bombPass',
      car: cars[to],
      from: cars[from],
      point: cars[to].chassis.translation(),
    });
  },

  /*
   * AI: 持有者追最近的人 (甩锅), 其余人躲开持有者.
   * 只给目标点, 不给开火指令 —— 开火仍由 ai.js 自己决定, 于是 追人 与 打人
   * 是两件事, 不会因为模式把炮关掉.
   */
  tactics(st, physics, seat) {
    const cars = physics.cars || [];
    const me = cars[seat];
    if (!me || !me.rider || !me.rider.alive) return null;
    const p = me.chassis.translation();

    if (seat === st.holder) {
      let best = null;
      let bd = Infinity;
      for (let i = 0; i < cars.length; i++) {
        const c = cars[i];
        if (i === seat || !c || !c.rider || !c.rider.alive) continue;
        const q = c.chassis.translation();
        const d = Math.hypot(q.x - p.x, q.z - p.z);
        if (d < bd) { bd = d; best = q; }
      }
      return best ? { x: best.x, z: best.z, hold: false } : null;
    }

    const h = cars[st.holder];
    if (!h || !h.rider || !h.rider.alive) return null;
    const hp = h.chassis.translation();
    const d = Math.hypot(hp.x - p.x, hp.z - p.z);
    /* 已经在十二米外就正常打, 不必继续跑 */
    if (d > 12) return null;
    const ux = (p.x - hp.x) / (d || 1);
    const uz = (p.z - hp.z) / (d || 1);
    return { x: p.x + ux * 14, z: p.z + uz * 14, hold: false };
  },

  hud(st, physics) {
    const cars = (physics && physics.cars) || [];
    /*
     * 名字必须与房间卡一致 (炸弹车). 这里原来写成 过载核心, 而 过载核心 是
     * 另一个模式 (曲率核心) 的旧称呼 —— 页脚一出现就分不清自己在打哪一局.
     */
    if (st.holder < 0) return { text: '炸弹车', sub: '即将锁定目标' };
    const c = cars[st.holder];
    const who = c && c.name ? c.name : `座位 ${st.holder + 1}`;
    return {
      text: `炸弹车 ${st.fuse.toFixed(1)}s`,
      sub: st.lock > 0 ? `${who} · 刚接手, 还传不出去` : `${who} · 撞谁传谁`,
      urgent: st.fuse < 8,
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
    return st.burned[seat] ? '挨过炸' : '';
  },
};
