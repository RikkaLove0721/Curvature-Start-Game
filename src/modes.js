/* @file src/modes.js | 玩法模式调度: 钩子表 / 每步推进 / 撞击分发 / 结算组表 | 见 .agents/MAP.md */
/*
 * 玩法模式的钩子层.
 *
 * 死斗 / 歼灭战 / 末日危机 三套的规则曾经直接写在 match.js 与 physics.js 里,
 * 因为它们的差别只有 有没有计时 与 复活几秒 两个比特, 模式本身是 数据.
 * 到了 炸弹车 / 钢铁碰碰 / 曲率核心 / 缩圈 这一批, 每个模式都有自己的
 * 计时器, 自己的世界物, 自己的得分口径 —— 再用 if 串下去, match.js 会变成
 * 一张谁也读不懂的分支表.
 *
 * 于是加这一层: 一个模式 = 一个对象, 只实现它自己那几件事.
 *   create(opts)            造状态
 *   step(st, physics, dt)   每步推进
 *   onImpact(st, p, imp)    车与车的撞击 (可选)
 *   onHurt(st, seat, amount) 谁掉了血 (可选)
 *   tactics(st, p, seat)    AI 该往哪开 (可选, 返回 {x, z, hold})
 *   hud(st)                 给 HUD 的一行读数 (可选)
 *   over(st, p)             该收局了没有 (可选, 返回 {winnerSeat, reason})
 *
 * 这一层不引 three 也不引 rapier, 于是能在 node 里按 造一台假车 直接断言.
 * 它同样不 import physics.js: 需要物理层的能力时走 physics.util 那几个口子,
 * 否则 physics → modes → physics 会绕成环.
 */

import { bombMode } from './mode-bomb.js';
import { bumpMode } from './mode-bump.js';
import { coreMode } from './mode-core.js';
import { huntMode } from './mode-hunt.js';
import { intelMode } from './mode-intel.js';
import { pointMode } from './mode-point.js';
import { redlightMode } from './mode-redlight.js';
import { ringMode } from './mode-ring.js';

/* 模式 id → 实现. rules.js 里的 local 模式都必须在这里有一行 */
export const MODE_IMPLS = {
  bomb: bombMode,
  bump: bumpMode,
  core: coreMode,
  /* 第二档: 站点争夺 / 追猎 / 一二三木头人 / 护送情报箱 */
  point: pointMode,
  hunt: huntMode,
  redlight: redlightMode,
  intel: intelMode,
  ring: ringMode,
};

export function hasModeImpl(id) {
  return !!MODE_IMPLS[id];
}

export function createModeState(id, opts = {}) {
  const impl = MODE_IMPLS[id];
  if (!impl) return null;
  const st = impl.create(opts) || {};
  st.id = id;
  st.impl = impl;
  st.seats = opts.seats || 0;
  /* 每个模式自己记分, 结算时按这张表组 rows */
  if (!Array.isArray(st.scores)) st.scores = new Array(st.seats).fill(0);
  return st;
}

/* 每步推进 + 顺手把 AI 的目标点写回车上 (physics 之后的 ai 每一步都读它) */
export function stepMode(st, physics, dt) {
  if (!st) return;
  st.impl.step(st, physics, dt);
  const cars = physics.cars || [];
  for (let i = 0; i < cars.length; i++) {
    const car = cars[i];
    if (!car) continue;
    car.modeGoto = st.impl.tactics ? st.impl.tactics(st, physics, i) : null;
  }
}

export function onModeImpact(st, physics, imp) {
  if (!st || !st.impl.onImpact) return;
  st.impl.onImpact(st, physics, imp);
}

export function modeHud(st, physics) {
  if (!st || !st.impl.hud) return null;
  return st.impl.hud(st, physics);
}

export function modeOver(st, physics) {
  if (!st || !st.impl.over) return null;
  return st.impl.over(st, physics);
}

/*
 * 结算行.
 *
 * 结算页要的是 rankingOf 那一套字段. 新模式不走 match.scores,
 * 于是这里按 模式分 / 击杀 / 死亡 现组一份, 排序口径与 match.rankingOf 一致.
 */
export function modeRows(st, physics) {
  const cars = physics.cars || [];
  const m = physics.match;
  const rows = cars.map((car, seat) => ({
    seat,
    name: st.names && st.names[seat] ? st.names[seat] : `座位 ${seat + 1}`,
    score: Math.round(st.scores[seat] || 0),
    kills: m ? m.kills[seat] || 0 : 0,
    deaths: m ? m.deaths[seat] || 0 : 0,
    zombieKills: 0,
    alive: !!(car && car.rider && car.rider.alive),
    detail: st.impl.detail ? st.impl.detail(st, seat) : '',
  }));
  rows.sort((a, b) =>
    b.score - a.score ||
    b.kills - a.kills ||
    a.deaths - b.deaths ||
    a.seat - b.seat
  );
  return rows;
}

/* 模式统一的小工具: 两台车的水平距离 */
export function flatDist(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/*
 * 联机: 模式状态过线.
 *
 * 客机不 step 物理, 也就不 step 模式 —— 圈不会自己缩, 核心不会自己落,
 * 炸弹不会自己换人. 于是 模式私有状态 必须整份随快照下发, 客机只负责还原,
 * 拿它去画 HUD 与场上标记.
 *
 * 打包成一个定长数组而不是对象, 是跟着 net-battle 一贯的写法:
 * 每秒十几份快照, 字段名占的字节比数值还多.
 * 顺序一旦定下就不许改, 新字段只许往后加 (与快照的 0-12 / 13-20 同一条规矩).
 *
 * 布局: [版本, 模式 id, 时钟, 分数[], 圈半径, 圈计时, 圈阶段,
 *        持有者, 引信, 锁定, 核心 x, 核心 z, 核心剩余, 最好充能, 加成到期[], 挨炸表[],
 *        模式私有 (16, 每个模式自己的 impl.net)]
 *
 * 第 16 位是 0.42 加上的通用槽: 站点 / 猎物 / 灯 / 情报箱 都是模式私有的,
 * 硬塞进上面那串 圈与核心 的字段里会让每个模式都读一份别人的零.
 * 于是交给每个模式自己的 net / applyNet, 老房主的快照没有这一位时整段跳过.
 */
export const MODE_NET = 1;

function r2(v) {
  return Math.round((v || 0) * 100) / 100;
}

export function modeSnapshot(st) {
  if (!st) return null;
  const seats = st.seats || (st.scores ? st.scores.length : 0);
  const core = st.core || null;
  let best = 0;
  if (st.charge) for (let i = 0; i < st.charge.length; i++) best = Math.max(best, st.charge[i] || 0);
  return [
    MODE_NET,
    st.id,
    r2(st.clock || 0),
    (st.scores || []).map((v) => Math.round(v || 0)),
    r2(st.radius || 0),
    r2(st.timer || 0),
    st.stage || 0,
    st.holder == null ? -1 : st.holder,
    r2(st.fuse || 0),
    r2(st.lock || 0),
    core ? r2(core.x) : 0,
    core ? r2(core.z) : 0,
    core ? r2(core.left) : 0,
    r2(best),
    (st.boostUntil || new Array(seats).fill(0)).map(r2),
    (st.burned || new Array(seats).fill(false)).map((b) => (b ? 1 : 0)),
    st.impl && st.impl.net ? st.impl.net(st) : null,
  ];
}

/*
 * 客机还原.
 *
 * 只覆盖 客机真的会读 的字段, 不重建实现对象:
 * 模式自己的推进计时器 (warn / period / rng) 在客机上没有意义,
 * 硬灌一份反而会在下一帧被 step 拉回去 —— 而客机根本不 step.
 */
export function applyModeSnapshot(st, snap) {
  if (!st || !Array.isArray(snap) || snap[0] !== MODE_NET) return false;
  if (snap[1] !== st.id) return false;
  if (typeof snap[2] === 'number') st.clock = snap[2];
  if (Array.isArray(snap[3])) {
    for (let i = 0; i < st.scores.length; i++) st.scores[i] = snap[3][i] || 0;
  }
  if (st.radius !== undefined) st.radius = snap[4];
  if (st.timer !== undefined) st.timer = snap[5];
  if (st.stage !== undefined) st.stage = snap[6];
  if (st.holder !== undefined) st.holder = snap[7];
  if (st.fuse !== undefined) st.fuse = snap[8];
  if (st.lock !== undefined) st.lock = snap[9];
  if (st.core !== undefined) {
    st.core = snap[12] > 0 ? { x: snap[10], z: snap[11], left: snap[12], born: st.clock } : null;
  }
  /*
   * 充能: 客机只画 HUD 与填充盘, 需要的是 有人快拿到了 这个信息.
   * 逐座位还原没有必要 (客机的 AI 不跑), 于是把最好那个人的进度放在 0 号位,
   * 其余置零 —— 填充盘取最大值, 效果与全量下发一致.
   */
  if (st.charge) {
    for (let i = 0; i < st.charge.length; i++) st.charge[i] = 0;
    if (st.charge.length) st.charge[0] = snap[13] || 0;
  }
  if (st.boostUntil && Array.isArray(snap[14])) {
    for (let i = 0; i < st.boostUntil.length; i++) st.boostUntil[i] = snap[14][i] || 0;
  }
  if (st.burned && Array.isArray(snap[15])) {
    for (let i = 0; i < st.burned.length; i++) st.burned[i] = !!snap[15][i];
  }
  /* 第 16 位: 模式私有状态的还原. 老快照没有这一位, 整段跳过 */
  if (snap[16] !== undefined && snap[16] !== null && st.impl && st.impl.applyNet) {
    st.impl.applyNet(st, snap[16]);
  }
  return true;
}
