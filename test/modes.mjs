/*
 * 玩法模式验收: 钩子层 / 炸弹车 / 钢铁碰碰 / 曲率核心 / 缩圈.
 *
 * 这一批模式与 死斗 / 歼灭战 / 末日危机 不是同一类东西, 验收口径也不同:
 * 老三个只验 胜负与计分, 这里每一个都有自己的计时器与世界物, 于是分段验:
 * - A 钩子层: 注册表, 未知模式退化成 null, 老三个模式不带 modeState
 * - B 炸弹车: 预警 -> 有人持有 -> 撞人传递 -> 到时爆炸 -> 有人掉血
 * - C 钢铁碰碰: 够狠的碰撞记分, 慢慢蹭不给分, 到目标分收局
 * - D 曲率核心: 停在圈里三秒加冕, 推力倍率生效, 到期收回
 * - E 缩圈: 圈逐步收缩到下限, 圈外持续掉血, 圈内不掉
 * - F 老模式不变: 死斗 + 无模式时 stepPhysics 不多做任何事
 *
 * 运行: node test/modes.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { CONFIG } from '../src/config.js';
import {
  createModeState,
  hasModeImpl,
  stepMode,
  modeOver,
  modeHud,
  modeRows,
  MODE_IMPLS,
} from '../src/modes.js';
import { BOMB } from '../src/mode-bomb.js';
import { BUMP } from '../src/mode-bump.js';
import { CORE } from '../src/mode-core.js';
import { RING } from '../src/mode-ring.js';
import { createBombard, stepBombard } from '../src/bombard.js';
import { MODES, getMode } from '../src/rules.js';
import { createMatch } from '../src/match.js';

await RAPIER.init();

const DT = CONFIG.fixedDt;
const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };
const problems = [];

function line(t) {
  console.log(t);
}

function check(cond, msg) {
  if (!cond) problems.push(msg);
}

/* 两个座位的干净场地: 玩家 + 一台人机车, 都不动 */
function build(modeId, opts = {}) {
  const modeState = createModeState(modeId, {
    seats: 2,
    names: ['甲', '乙'],
    arenaRadius: 100,
    seed: 7,
  });
  const match = createMatch({
    mode: modeId,
    timeLimit: opts.timeLimit || 0,
    seats: [{ name: '甲' }, { name: '乙' }],
  });
  const p = createPhysics(RAPIER, { flat: true, match, modeState });
  return { p, st: modeState, match };
}

/* 让两车贴在一起: 直接搬刚体, 比开过去快也不会翻 */
function park(p, ax, az, bx, bz) {
  p.cars[0].chassis.setTranslation({ x: ax, y: 0.9, z: az }, true);
  p.cars[0].chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  p.cars[1].chassis.setTranslation({ x: bx, y: 0.9, z: bz }, true);
  p.cars[1].chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
}

function run(p, steps, inputs = IDLE) {
  for (let i = 0; i < steps; i++) stepPhysics(p, [inputs, inputs]);
}

/* ---------- A. 钩子层 ---------- */
{
  line('\n=== A. 钩子层 ===');
  const ids = Object.keys(MODE_IMPLS);
  line(`  注册 ${ids.length} 个: ${ids.join(' / ')}`);
  check(ids.length === 8, '模式实现应有 8 个 (第一档 4 个 + 第二档 4 个)');
  for (const id of ids) check(hasModeImpl(id), `注册表里查不到 ${id}`);

  const none = createModeState('dm', { seats: 2 });
  check(none === null, '死斗不该有模式状态');
  check(createModeState('nope') === null, '未知模式应退化成 null');

  const st = createModeState('bomb', { seats: 3, names: ['a', 'b', 'c'] });
  check(st && st.scores.length === 3, '模式状态要按座位数建分表');

  /*
   * 玩法模式 4 个必须都有实现, 否则房间卡能选到一局空壳.
   * 它们已经联机可用 (net: true, 私有状态随快照下发), 于是这里先按 id 取实现,
   * 再单独断言 不再有 local 标记 —— 后者才是 联机置灰 被解禁的证据.
   */
  const playIds = ['bomb', 'bump', 'core', 'ring', 'point', 'hunt', 'redlight', 'intel'];
  const playable = MODES.filter((m) => playIds.includes(m.id));
  line(`  玩法模式 ${playable.length} 个`);
  check(playable.length === 8, '玩法模式应有 8 个');
  for (const m of playable) {
    check(hasModeImpl(m.id), `玩法模式 ${m.id} 没有实现`);
    check(getMode(m.id).id === m.id, `${m.id} 在模式表里取不到`);
    check(m.net === true, `${m.id} 应该是联机可用的 (net: true)`);
    check(!m.local, `${m.id} 不该再带 local 标记`);
  }
  check(MODES.filter((m) => m.local).length === 0, '规则表里不该还有 local 模式');
}

/* ---------- B. 炸弹车 ---------- */
{
  line('\n=== B. 炸弹车 ===');
  const { p, st } = build('bomb');
  park(p, 0, 0, 0, 30);

  check(st.holder === -1, '开局不该已经有人持有');
  run(p, Math.ceil(BOMB.warn / DT) + 2);
  line(`  ${BOMB.warn} 秒预警后持有者 座位 ${st.holder}`);
  check(st.holder >= 0, '预警结束后要有人持有');
  check(st.fuse > BOMB.fuse - 1, '计时应从满格开始');

  /*
   * 接手的三秒: 先被压到四分之一速, 之后换成一路加速.
   * 这两段必须都在 持有者身上 能读到, 否则 传锅 只剩纯惩罚.
   */
  st.lock = BOMB.lock;
  run(p, 3);
  const holderCar = p.cars[st.holder];
  line(`  接手 ${st.lock.toFixed(1)}s: 速度 ${(holderCar.modeSlow || 1).toFixed(2)}, 推力 ${(holderCar.modeThrust || 1).toFixed(2)}`);
  check(holderCar.modeSlow === BOMB.slow, '接手的三秒要大幅减速');
  check((holderCar.modeThrust || 1) === 1, '锁定期间不该同时给加速');
  st.lock = 0.01;
  run(p, 3);
  line(`  锁定结束: 速度 ${(holderCar.modeSlow || 1).toFixed(2)}, 推力 ${(holderCar.modeThrust || 1).toFixed(2)}`);
  check((holderCar.modeSlow || 1) === 1, '锁定结束后要恢复速度');
  check(holderCar.modeThrust === BOMB.boost, '锁定结束后要持续加速');
  st.lock = BOMB.lock;

  /* 锁定期间撞人: 传不出去 */
  const a = st.holder === 0 ? p.cars[0] : p.cars[1];
  const b = st.holder === 0 ? p.cars[1] : p.cars[0];
  const before = st.holder;
  const imp = { a, b, force: 5000, attacker: a, victim: b };
  st.impl.onImpact(st, p, imp);
  line(`  锁定 ${BOMB.lock}s 内撞人: 持有者 ${before} -> ${st.holder}`);
  check(st.holder === before, '锁定期间不该传出去');

  /* 锁定结束再撞: 传过去 */
  st.lock = 0;
  st.impl.onImpact(st, p, imp);
  line(`  锁定结束后撞人: 持有者 ${before} -> ${st.holder}`);
  check(st.holder !== before, '锁定结束后撞人应该传过去');
  check(st.lock > 0, '接手的人要被重新锁定');

  /* 直接烧到爆炸 */
  st.lock = 0;
  st.holder = 0;
  st.fuse = 0.02;
  const hpBefore = p.cars[0].rider.hp;
  run(p, 4);
  const hpAfter = p.cars[0].rider.hp;
  line(`  爆炸: 持有者血量 ${hpBefore.toFixed(0)} -> ${hpAfter.toFixed(0)}`);
  check(hpAfter < hpBefore, '持有者要被炸掉一大截血');
  /*
   * 装甲挡不住这一下 (ignoreProtect). 否则 holdeLoss 0.75 会被 riderProtect
   * 削成 0.5 以下, 挨过一次的核心再落到你头上就死不了, 甩锅的代价没了
   */
  check(hpAfter <= hpBefore * 0.4, '持有者自爆要按比例真掉 (装甲不挡)');
  check(st.holder === -1, '爆炸后核心要回到 待落 状态');
  check(st.burned[0], '挨过炸的人要被记下来');

  /* 撞到别人的传递记分 */
  const st2 = build('bomb').st;
  st2.holder = 0;
  st2.lock = 0;
  const p2 = build('bomb').p;
  const s0 = st2.scores[0];
  st2.impl.onImpact(st2, p2, { a: p2.cars[0], b: p2.cars[1], force: 4000 });
  line(`  传出去得分 ${s0} -> ${st2.scores[0]}`);
  check(st2.scores[0] > s0, '甩锅应该记分');
}

/* ---------- C. 钢铁碰碰 ---------- */
{
  line('\n=== C. 钢铁碰碰 ===');
  const { p, st } = build('bump');
  park(p, 0, 0, 0, 3);

  /* 安全圈: 开局整张图, 按节拍收到十几米 */
  const br0 = st.radius;
  st.timer = 0.01;
  run(p, 4);
  line(`  碰碰安全圈 ${br0.toFixed(0)} -> ${st.radius.toFixed(0)} (下限 ${BUMP.floor})`);
  check(st.radius < br0, '碰碰的圈要收缩');
  check(st.radius >= BUMP.floor - 0.01, '碰碰的圈不该收到下限以下');

  /* 圈外掉血: 站在圈外等别人撞完应该明确亏本 */
  st.radius = 20;
  park(p, 0, 0, 0, 60);
  const outHp0 = p.cars[1].rider.hp;
  run(p, 45);
  line(`  碰碰圈外 0.75s: 血量 ${outHp0.toFixed(0)} -> ${p.cars[1].rider.hp.toFixed(0)}`);
  check(p.cars[1].rider.hp < outHp0, '圈外要掉血');
  st.radius = 100;
  park(p, 0, 0, 0, 3);
  /* 收缩与圈外伤害都不该记分: 这里从干净账本开始验碰撞 */
  st.scores.fill(0);
  st.hits.fill(0);
  st.cool.clear();

  /* 轻碰: 不够狠, 不给分 */
  st.impl.onImpact(st, p, { a: p.cars[0], b: p.cars[1], force: BUMP.minForce - 1 });
  line(`  蹭一下 (力 ${BUMP.minForce - 1}): 分 ${st.scores[0]}`);
  check(st.scores[0] === 0, '低于门槛的接触不该给分');

  /* 狠撞: 给攻方记分 */
  st.impl.onImpact(st, p, {
    a: p.cars[0], b: p.cars[1], force: BUMP.minForce * 4, attacker: p.cars[0], victim: p.cars[1],
  });
  line(`  狠撞一下: 分 ${st.scores[0]}`);
  check(st.scores[0] === BUMP.hitScore, '够狠的碰撞要给攻方记分');

  /* 冷却: 同一对车一秒内不重复记 */
  st.impl.onImpact(st, p, {
    a: p.cars[0], b: p.cars[1], force: BUMP.minForce * 4, attacker: p.cars[0], victim: p.cars[1],
  });
  line(`  连着再撞: 分 ${st.scores[0]} (冷却 ${BUMP.pairCooldown}s)`);
  check(st.scores[0] === BUMP.hitScore, '冷却期间不该重复记分');

  /* 到目标分收局 */
  st.scores[1] = BUMP.target;
  const ov = modeOver(st, p);
  line(`  先到 ${BUMP.target} 分: ${ov ? `座位 ${ov.winnerSeat} 胜 (${ov.reason})` : '没收局'}`);
  check(ov && ov.winnerSeat === 1 && ov.reason === 'target', '到目标分要立刻收局');

  const hud = modeHud(st, p);
  check(hud && hud.text.includes(String(BUMP.target)), '碰碰的 HUD 要写到目标分');
}

/* ---------- D. 曲率核心 ---------- */
{
  line('\n=== D. 曲率核心 ===');
  const { p, st } = build('core');
  park(p, 0, 0, 40, 40);
  run(p, 2);

  /* 直接把核心摆上场: 不等 22 秒 */
  st.core = { x: 0, z: 0, left: CORE.life, born: 0 };
  st.timer = 0;

  /* 站在圈外的人不该涨充能 */
  run(p, 30);
  line(`  圈外车充能 ${st.charge[1].toFixed(2)}`);
  check(st.charge[1] === 0, '圈外不该充能');

  /* 把 0 号车摆进圈心, 停住 */
  p.cars[0].chassis.setTranslation({ x: 0, y: 0.9, z: 0 }, true);
  p.cars[0].chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  st.charge[0] = 0;
  const boostBefore = p.cars[0].modeThrust || 1;
  run(p, Math.ceil(CORE.chargeTime / DT) + 3);
  line(`  停满 ${CORE.chargeTime}s: 加成到 ${st.boostUntil[0].toFixed(1)}s, 推力 ${(p.cars[0].modeThrust || 1).toFixed(2)}`);
  check(st.boostUntil[0] > st.clock, '停满三秒要拿到加成');
  check((p.cars[0].modeThrust || 1) > boostBefore, '加成期间推力要放大');
  check(st.scores[0] >= CORE.crownScore, '加冕要记分');
  check(st.core === null, '核心被吃掉后应该消失');

  /* 到期收回 */
  st.clock = st.boostUntil[0] + 0.1;
  st.boostUntil[0] = 0;
  run(p, 2);
  line(`  到期后推力 ${(p.cars[0].modeThrust || 1).toFixed(2)}`);
  check((p.cars[0].modeThrust || 1) === 1, '到期要把推力收回来');
}

/* ---------- E. 缩圈 ---------- */
{
  line('\n=== E. 缩圈 ===');
  const { p, st } = build('ring');
  park(p, 0, 0, 80, 0);

  const r0 = st.radius;
  check(Math.abs(r0 - 100) < 0.01, '开局圈应是整张图');

  /* 连推两次收缩 */
  st.timer = 0.01;
  run(p, 4);
  const r1 = st.radius;
  st.timer = 0.01;
  run(p, 4);
  const r2 = st.radius;
  line(`  圈半径 ${r0.toFixed(0)} -> ${r1.toFixed(0)} -> ${r2.toFixed(0)} (下限 ${RING.floor})`);
  check(r1 < r0 && r2 < r1, '圈要一次比一次小');
  check(r2 >= RING.floor - 0.01, '圈不该收到下限以下');

  /* 圈外掉血, 圈内不掉 */
  st.radius = 30;
  park(p, 0, 0, 80, 0);
  const outHp0 = p.cars[1].rider.hp;
  const inHp0 = p.cars[0].rider.hp;
  run(p, 150);
  const outHp1 = p.cars[1].rider.hp;
  const inHp1 = p.cars[0].rider.hp;
  line(`  5 秒: 圈外 ${outHp0.toFixed(0)} -> ${outHp1.toFixed(0)}, 圈内 ${inHp0.toFixed(0)} -> ${inHp1.toFixed(0)}`);
  check(outHp1 < outHp0, '圈外要掉血');
  check(inHp1 >= inHp0, '圈内不该掉血');
  /*
   * 掉血速度要够狠: 场地伤害绕开装甲, 按最大血每秒 RING.outDps.
   * 2.5 秒至少掉 8% —— 十几秒不进屋就该躺, 否则缩圈只是背景动画
   */
  check(outHp0 - outHp1 >= outHp0 * 0.08, '圈外掉血太慢, 缩圈就没惩罚');

  const hud = modeHud(st, p);
  check(hud && hud.text.includes('安全圈'), '缩圈的 HUD 要写到安全圈半径');

  /*
   * 位置分只在圈收小之后才给.
   * 整张图时所有人都在圈里, 若无脑按秒涨分, 名册上三台车永远并列 ——
   * 那条读数就成了 谁先进场 的时间戳.
   */
  const r3 = build('ring');
  const st3 = r3.st;
  const p3 = r3.p;
  park(p3, 0, 0, 10, 0);
  run(p3, 60);
  const early = st3.scores[0];
  st3.radius = RING.floor;
  run(p3, 60);
  const late = st3.scores[0] - early;
  line(`  位置分: 整张图时 1 秒 ${early.toFixed(2)}, 收到 ${RING.floor}m 时 1 秒 ${late.toFixed(2)}`);
  check(early < 0.2, '开局不该给位置分');
  check(late > early * 4, '圈收小之后位置分要明显变高');

  /* 收到下限之后不再缩, 但仍在掉血 */
  st.radius = RING.floor;
  st.timer = 0.01;
  run(p, 4);
  check(Math.abs(st.radius - RING.floor) < 0.01, '到下限后不再收缩');

  /* 圈外轰炸: 落点必须落在给定半径之外 */
  let outside = true;
  for (let i = 0; i < 8; i++) {
    const b = createBombard({ first: 0.01, every: 10, warn: 1, radius: 100, zone: () => 55 });
    b.timer = 0;
    stepBombard(b, { dt: 0.02, arenaRadius: 100 });
    const s = b.strikes[0];
    if (!s || Math.hypot(s.x, s.z) < 54) outside = false;
  }
  const b = createBombard({ first: 0.01, every: 10, warn: 1, radius: 100, zone: () => 55 });
  b.timer = 0;
  stepBombard(b, { dt: 0.02, arenaRadius: 100 });
  const s = b.strikes[0];
  line(`  圈外轰炸落点 ${s ? Math.hypot(s.x, s.z).toFixed(1) : '--'}m (禁区 55m)`);
  check(outside, '圈外轰炸不该把弹落在安全圈里');
}

/* ---------- F. 老模式不受影响 ---------- */
{
  line('\n=== F. 老模式 ===');
  const p = createPhysics(RAPIER, { flat: true });
  line(`  无 match / 无模式: modeState=${p.modeState}`);
  check(p.modeState === null, '老路径不该凭空长出模式状态');
  run(p, 60);
  check(p.outcome === null, '两台车都活着时不该收局');

  /* 模式分数要能组出结算行 */
  const st = createModeState('bump', { seats: 2, names: ['甲', '乙'] });
  st.scores[1] = 9;
  const rows = modeRows(st, p);
  line(`  结算行: ${rows.map((r) => `${r.name}=${r.score}`).join(' ')}`);
  check(rows[0].seat === 1, '结算行要按分数降序');
}

line('\n=== 结论 ===');
if (problems.length === 0) {
  line('  全部通过');
} else {
  for (const p of problems) line(`  × ${p}`);
  process.exitCode = 1;
}
