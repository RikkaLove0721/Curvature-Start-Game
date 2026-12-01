/* @file src/bombard.js | 轰炸区: 导弹落点排程 | 见 .agents/MAP.md */
/*
 * 轰炸区.
 *
 * 这一层只排 什么时候 落在哪: 一根计时器加一张落点表.
 * 真正扣血 / 掀车在 physics 里, 预警圈与爆炸在 scene 里 ——
 * 排程不需要认识刚体, 于是它能在 node 里按 时间轴 断言一遍.
 *
 * 落点用的是 警告 → 落弹 两段: 先在地上画一圈红环, 1.6 秒后炸.
 * 没有预警的随机轰炸只是在惩罚开车, 而不是在制造 该挪窝了 的压力.
 */

export const BOMBARD = {
  /* 开局第一枚与之后每一枚的间隔 (秒) */
  first: 3.2,
  every: 4.4,
  /* 预警时间: 红环亮起到爆炸 */
  warn: 1.5,
  /* 杀伤半径. 比一发炸弹炮大得多, 这是 区域 而不是 一发 */
  radius: 8.5,
  /* 落在半径以内视为直中, 伤害按距离衰减 */
  damage: 230,
  /* 冲击冲量: 大到能把整台车掀起来 */
  impulse: 26000,
  lift: 0.85,
  /* 落点离场心最远的比例: 边缘是空气墙, 炸在那儿没有意义 */
  spread: 0.72,
};

export function createBombard(opts = {}) {
  return {
    timer: opts.first || BOMBARD.first,
    first: opts.first || BOMBARD.first,
    every: opts.every || BOMBARD.every,
    warn: opts.warn || BOMBARD.warn,
    blastRadius: opts.blastRadius || BOMBARD.radius,
    damage: opts.damage || BOMBARD.damage,
    strikes: [],
    fired: 0,
    events: [],
    rand: opts.rand || Math.random,
    radius: opts.radius || CONFIG_ARENA_RADIUS,
    /*
     * 落点禁区: 返回一个最小半径, 落点只在这个半径之外抽.
     * 缩圈的 圈外持续轰炸 靠它 —— 圈里落弹的话, 躲进安全区反而更危险.
     */
    zone: opts.zone || null,
  };
}

/* 不引 config, 这里给一个与 CONFIG.world.arena 一致的默认值; 调用方可覆盖 */
const CONFIG_ARENA_RADIUS = 100;

/*
 * 推进一帧.
 *
 * ctx: { dt, rand, arenaRadius }
 * 每枚落点是一个 { x, z, t }:
 *   t 是 还要等多久炸, 从 warn 开始递减.
 */
export function stepBombard(b, ctx = {}) {
  const dt = ctx.dt || 0;
  const rand = ctx.rand || b.rand;
  const radius = (ctx.arenaRadius || b.radius || CONFIG_ARENA_RADIUS) * BOMBARD.spread;
  b.events.length = 0;

  b.timer -= dt;
  if (b.timer <= 0) {
    const inner = b.zone ? Math.max(0, Math.min(radius, b.zone())) : 0;
    const span = Math.max(0, radius - inner);
    /*
     * 安全圈还盖着整个可落弹区时, 圈外没有地方可炸 —— 这一拍空过.
     * 硬落一发在 72 米边界上就变成 圈里挨炸, 与这条规则正好相反.
     */
    if (span <= 0.5) {
      b.timer = 1;
    } else {
      b.timer = b.every || BOMBARD.every;
      const ang = rand() * Math.PI * 2;
      const r = inner + Math.sqrt(rand()) * span;
      const strike = {
        id: ++b.fired,
        x: Math.cos(ang) * r,
        z: Math.sin(ang) * r,
        t: b.warn || BOMBARD.warn,
      };
      b.strikes.push(strike);
      b.events.push({ type: 'warn', strike });
    }
  }

  for (const s of b.strikes) s.t -= dt;

  const due = b.strikes.filter((s) => s.t <= 0);
  if (due.length) {
    b.strikes = b.strikes.filter((s) => s.t > 0);
    for (const s of due) b.events.push({ type: 'hit', strike: s });
  }
}

/* 预警圈要画多大 / 还剩多少: 直接读 strikes, 不改状态 */
export function strikeProgress(s, warn = BOMBARD.warn) {
  return Math.max(0, Math.min(1, 1 - s.t / warn));
}
