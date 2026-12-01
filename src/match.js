/* @file src/match.js | 对局规则机: 计分 / 复活 / 判胜 / 全场最佳 | 见 .agents/MAP.md */
/*
 * 对局规则机.
 *
 * 物理层只回答 这一块打没打坏 / 这个人倒没倒, 它不知道 这局怎么算赢.
 * 歼灭战与末日危机都需要 分数 / 计时 / 复活 这三样东西, 而死斗不需要,
 * 于是把它们单独放在这里: 纯数据 + 纯函数, 不引 three 也不引 rapier,
 * 能在 node 里按 造一台假车 的方式把胜负判一遍.
 *
 * 一条约定: 这里只累加, 不改车.
 * 复活 这件事由 physics.respawnCar 做, 规则机只给出 respawn 事件与座位号.
 */

/* 计分口径. 伤害按点算, 击杀与丧尸单独给一笔 */
export const MATCH = {
  damageScore: 1,
  killScore: 60,
  zombieScore: 25,
  /* 复活等待 (秒). 与 MODES 里的 respawn 一致, 这里留一份兜底 */
  respawnDelay: 3,
};

/*
 * teams 是按座位排的队伍 id 数组; 空字符串表示 没分队.
 * 组队关闭时它仍然存在, 只是不参与判定 —— 于是玩家在房间里切开关
 * 不会把已经分好的队伍冲掉.
 */
export function createMatch(cfg = {}) {
  const seats = cfg.seats || [];
  return {
    mode: cfg.mode || 'dm',
    team: !!cfg.team,
    bombard: !!cfg.bombard,
    timeLimit: Math.max(0, cfg.timeLimit || 0),
    /*
     * 复活等待. 0 表示这局不复活.
     *
     * 由调用方按 模式定义 填进来: 玩法模式 (站点 / 追猎 / 情报) 各自要 3 秒,
     * 死斗与木头人是 0. 不在这里按 mode 名硬写, 否则每加一个模式都要改这里.
     */
    respawn: Math.max(0, cfg.respawn || 0),
    clock: 0,
    teams: seats.map((s) => s.team || ''),
    names: seats.map((s) => s.name || ''),
    scores: seats.map(() => 0),
    kills: seats.map(() => 0),
    deaths: seats.map(() => 0),
    zombieKills: seats.map(() => 0),
    /* 上一帧读到的累计伤害, 用来把 stats.dealt 的增量翻成分数 */
    lastDealt: seats.map(() => 0),
    /* 还活着的座位. 每帧按 rider.alive 重写, 突变的那一刻才计死亡 */
    alive: seats.map(() => true),
    /* 复活倒计时, 0 表示不在等 */
    respawnAt: seats.map(() => 0),
    over: false,
    result: null,
    /* 本步产生的事件: down / respawn / kill */
    events: [],
  };
}

export function seatName(m, seat) {
  return (m && m.names[seat]) || `座位 ${seat + 1}`;
}

/*
 * 这一队是不是自己人.
 *
 * 三种情形写在同一个函数里, 于是伤害入口只需要问一句:
 * - 末日危机: 车手之间一律免伤 (丧尸不是车, 走自己的通道);
 * - 组队开启: 同队免伤;
 * - 其余: 全员敌对.
 */
export function sameSide(m, a, b) {
  if (!m || !a || !b || a === b) return false;
  if (m.mode === 'horde') return true;
  if (!m.team) return false;
  const ta = m.teams[a.seatIndex | 0];
  const tb = m.teams[b.seatIndex | 0];
  return !!ta && ta === tb;
}

/* 结算页与全场最佳的名字后缀: 组队时写成 名字（红队） */
export function teamSuffix(m, seat) {
  if (!m || !m.team) return '';
  const id = m.teams[seat | 0];
  if (!id) return '';
  const names = { red: '红队', yellow: '黄队', blue: '蓝队', green: '绿队' };
  return `（${names[id] || id}）`;
}

/*
 * 推进一帧.
 *
 * cars 与 seats 同序. 这一层刻意不读 physics, 只读三样:
 * stats.dealt (分数增量), rider.alive (死亡), lastHitBy (击杀归属).
 */
export function stepMatch(m, cars, dt) {
  if (!m || m.over) return m;
  m.clock += dt;
  m.events.length = 0;

  cars.forEach((car, i) => {
    if (!car) return;

    /* 伤害计分. 复活换了新车之后 stats.dealt 会归零, 于是倒挂时直接对齐 */
    const dealt = (car.stats && car.stats.dealt) || 0;
    const prev = m.lastDealt[i] || 0;
    if (dealt < prev) {
      m.lastDealt[i] = dealt;
    } else if (dealt > prev) {
      if (m.mode === 'annihilation') m.scores[i] += (dealt - prev) * MATCH.damageScore;
      m.lastDealt[i] = dealt;
    }

    const alive = !!(car.rider && car.rider.alive);
    if (m.alive[i] && !alive) {
      m.alive[i] = false;
      m.deaths[i]++;
      m.events.push({ type: 'down', seat: i });

      /*
       * 击杀归属.
       *
       * 只有打人的人 与 被打的人 不在同一方时才计分: 同队误伤不该产出分数,
       * 而且组队模式下同队根本打不掉血, 这一条只是兜底.
       */
      const killer = car.lastHitBy;
      if (
        killer !== null &&
        killer !== undefined &&
        killer !== i &&
        killer >= 0 &&
        killer < cars.length &&
        !sameSide(m, cars[i], cars[killer])
      ) {
        m.kills[killer]++;
        if (m.mode === 'annihilation' || m.mode === 'horde') {
          m.scores[killer] += MATCH.killScore;
        }
        m.events.push({ type: 'kill', seat: killer, victim: i });
      }

      /*
       * 复活排程.
       *
       * 复活时长来自模式定义 (m.respawn). 歼灭战 与 末日危机 在 MODES 里
       * 也写着 3, 于是同一条路走; 死斗与木头人是 0, 倒下即出局.
       */
      if (m.respawn > 0) {
        m.respawnAt[i] = m.clock + m.respawn;
        m.events.push({ type: 'respawnAt', seat: i, at: m.respawnAt[i] });
      }
    } else if (!m.alive[i] && alive) {
      /* 复活成功了 (物理层刚把新车摆上来) */
      m.alive[i] = true;
      m.lastDealt[i] = 0;
    }
  });

  /* 到点的复活. 交给主循环去换车, 这里只把座位号发出去 */
  for (let i = 0; i < m.respawnAt.length; i++) {
    if (m.respawnAt[i] > 0 && m.clock >= m.respawnAt[i]) {
      m.respawnAt[i] = 0;
      m.events.push({ type: 'respawn', seat: i });
    }
  }

  if (m.timeLimit > 0 && m.clock >= m.timeLimit) {
    finish(m, cars, 'time');
    return m;
  }

  /*
   * 末日危机的 最后幸存者.
   *
   * 只剩一个人站着就直接结束, 不必等到时间到 —— 那已经是这局的结论了.
   */
  if (m.mode === 'horde') {
    const alive = cars.filter((c) => c && c.rider && c.rider.alive);
    if (alive.length <= 1 && cars.length > 1) finish(m, cars, 'lastAlive');
  }

  return m;
}

/* 记一笔打丧尸的分. 由 horde 的击杀事件喂进来 */
export function noteZombieKill(m, seat, count = 1) {
  if (!m || m.over) return;
  if (seat === null || seat === undefined || seat < 0) return;
  m.zombieKills[seat] = (m.zombieKills[seat] || 0) + count;
  if (m.mode === 'horde' || m.mode === 'annihilation') {
    m.scores[seat] = (m.scores[seat] || 0) + MATCH.zombieScore * count;
  }
}

/* 排行: 分数高者在前, 同分看击杀, 再看出局次数少的 */
export function rankingOf(m, cars) {
  const rows = cars.map((car, seat) => ({
    seat,
    name: seatName(m, seat),
    score: Math.round(m.scores[seat] || 0),
    kills: m.kills[seat] || 0,
    deaths: m.deaths[seat] || 0,
    zombieKills: m.zombieKills[seat] || 0,
    alive: !!(car && car.rider && car.rider.alive),
  }));
  rows.sort((a, b) =>
    b.score - a.score ||
    b.kills - a.kills ||
    a.deaths - b.deaths ||
    a.seat - b.seat
  );
  return rows;
}

/*
 * 收局.
 *
 * 判胜口径按模式分开:
 * - 末日危机 时间到 且 多人存活: 分高者胜; 只剩一个活人: 那个人胜;
 * - 歼灭战: 分高者胜;
 * - 死斗: 由 physics.outcome 给 winner, 这里不判 (finish 只在限时模式里被叫).
 *
 * 全场最佳与赢家分开算: 歼灭战的最佳是 打得分最多的那台,
 * 而赢家也是分最高的 —— 两者同一个人, 但两个名字的意义不同, 所以都留字段.
 */
export function finish(m, cars, reason = 'time') {
  if (!m || m.over) return m.result;
  const rows = rankingOf(m, cars);
  const alive = rows.filter((r) => r.alive);

  let winnerSeat = null;
  if (m.mode === 'horde' && reason === 'lastAlive' && alive.length === 1) {
    winnerSeat = alive[0].seat;
  } else if (rows.length) {
    winnerSeat = rows[0].seat;
  }

  const draw =
    m.mode !== 'horde' &&
    rows.length > 1 &&
    rows[0].score <= 0 &&
    rows.every((r) => r.score <= 0);

  /* 全场最佳: 歼灭战与末日危机看分, 死斗看赢家 (由主循环另填) */
  const bestSeat = m.mode === 'dm'
    ? winnerSeat
    : rows.length ? rows[0].seat : null;

  m.over = true;
  m.result = {
    mode: m.mode,
    winnerSeat: draw ? null : winnerSeat,
    bestSeat: draw ? null : bestSeat,
    draw,
    reason,
    rows,
    clock: m.clock,
  };
  return m.result;
}
