/*
 * 第二档模式验收: 站点争夺 / 追猎 / 一二三木头人 / 护送情报箱.
 *
 * 这四个与第一档同一套钩子, 于是验收也按 段 走, 每段只验这个模式独有的那条规则:
 * - A 注册与场地: 四个实现都在册, 木头人自带场地, 六座与五人机的上限
 * - B 站点争夺: 停住才充能, 双方同时站进去谁也占不了, 占领后按秒计分
 * - C 追猎: 猎物活着涨分, 打倒猎物的人接管并且拿分
 * - D 木头人: 红灯移动掉血, 红灯停住不掉, 冲线即胜, 三段灯序
 * - E 情报箱: 撞一下箱子会动, 顶进别人基地判胜, 顶进自己基地不算
 * - F 快照: 四个模式的私有状态都能过线还原
 * - G 六座: 六个座位都有车, 出生点不重叠
 *
 * 运行: node test/modes2.mjs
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
  modeSnapshot,
  applyModeSnapshot,
  MODE_IMPLS,
} from '../src/modes.js';
import { POINT } from '../src/mode-point.js';
import { HUNT } from '../src/mode-hunt.js';
import { REDLIGHT } from '../src/mode-redlight.js';
import { INTEL } from '../src/mode-intel.js';
import { MODES, getMode, MAX_SEATS, MAX_BOTS } from '../src/rules.js';
import { createMatch } from '../src/match.js';
import { getArena, pickSeatSpawns } from '../src/arenas.js';
import { PRESETS } from '../src/vehicle-spec.js';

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

function build(modeId, opts = {}) {
  const seats = opts.seats || 2;
  const names = Array.from({ length: seats }, (_, i) => `座${i + 1}`);
  const modeState = createModeState(modeId, {
    seats,
    names,
    arenaRadius: 100,
    seed: opts.seed || 7,
    team: !!opts.team,
    teams: names.map((_, i) => (opts.team ? (i % 2 ? 'blue' : 'red') : '')),
  });
  const match = createMatch({
    mode: modeId,
    team: !!opts.team,
    timeLimit: opts.timeLimit || 0,
    seats: names.map((n, i) => ({ name: n, team: opts.team ? (i % 2 ? 'blue' : 'red') : '' })),
  });
  const p = createPhysics(RAPIER, { flat: true, match, modeState });
  return { p, st: modeState, match };
}

function park(p, i, x, z, vy = 0) {
  const car = p.cars[i];
  car.chassis.setTranslation({ x, y: 0.9, z }, true);
  car.chassis.setLinvel({ x: 0, y: 0, z: vy }, true);
}

function run(p, steps, inputs = IDLE) {
  const list = p.cars.map(() => inputs);
  for (let i = 0; i < steps; i++) stepPhysics(p, list);
}

/* ---------- A. 注册与场地 ---------- */
{
  line('\n=== A. 注册与场地 ===');
  const ids = ['point', 'hunt', 'redlight', 'intel'];
  for (const id of ids) {
    check(hasModeImpl(id), `${id} 没有实现`);
    const m = MODES.find((x) => x.id === id);
    check(!!m, `${id} 不在模式表里`);
    check(m && m.net === true, `${id} 应该联机可用`);
  }
  const rl = getMode('redlight');
  line(`  木头人场地 ${rl.arena}`);
  check(rl.arena === 'redlight', '木头人要锁在自己的场地上');
  const arena = getArena('redlight');
  check(arena.id === 'redlight', 'redlight 场地取不到');
  check(arena.spawnLine && arena.spawnLine.length === 6, '木头人要有六条出生线');
  const ia = getArena('intel');
  check(getMode('intel').arena === 'intel', '情报箱要锁在自己的开阔场地上');
  check(ia.id === 'intel' && ia.barriers.length === 0, '情报箱场地不能有掩体挡路');
  check(ia.spawnPads && ia.spawnPads.length >= 4, '情报箱场地要够多出生垫');
  line(`  上限 ${MAX_SEATS} 座 / ${MAX_BOTS} 台人机`);
  check(MAX_SEATS === 6, '座位上限应为 6');
  check(MAX_BOTS === 5, '人机上限应为 5');
  check(Object.keys(MODE_IMPLS).length === 8, '实现数应为 8');

  /* 娱乐 / 竞技 分档与枪械倍率 */
  for (const m of MODES) {
    check(m.cat === 'casual' || m.cat === 'competitive', `${m.id} 缺少娱乐 / 竞技分档`);
    check(typeof m.gun === 'number' && m.gun > 0 && m.gun <= 1, `${m.id} 的枪械倍率不合法`);
  }
  const comp = MODES.filter((m) => m.cat === 'competitive');
  line(`  竞技 ${comp.map((m) => `${m.id}×${m.gun}`).join(' ')}`);
  check(comp.length === 5, '竞技档应有 5 个模式');
  check(comp.every((m) => m.gun <= 0.4), '竞技模式的枪械伤害要大幅降低');
  check(getMode('point').team === true && getMode('intel').team === true, '站点与情报箱要默认组队');
  check(getMode('bomb').gun < 0.5 && getMode('bump').gun < 0.5, '炸弹车与碰碰的枪械伤害要压低');
}

/* ---------- B. 站点争夺 ---------- */
{
  line('\n=== B. 站点争夺 ===');
  const { p, st } = build('point');
  park(p, 0, 0, 70);
  park(p, 1, 0, -70);
  stepMode(st, p, DT);
  line(`  站点 ${st.points.map((q) => `${q.key}(${q.x.toFixed(0)},${q.z.toFixed(0)})`).join(' ')}`);
  check(st.points.length === 3, '应摆三个站点');
  check(st.ready, '首步之后站点要就位');

  const a = st.points[0];
  park(p, 0, a.x, a.z);
  const scoreBefore = st.scores[0];
  run(p, Math.ceil((POINT.capture + 1) / DT));
  line(`  停 ${POINT.capture}s: 归属 ${a.owner} 分 ${scoreBefore.toFixed(0)} -> ${st.scores[0].toFixed(0)}`);
  check(a.owner === 0, '停住三秒应该占下这个点');
  check(st.scores[0] > scoreBefore + POINT.captureScore - 1, '占领与持有都要计分');

  /*
   * 守着自己点不该再涨充能.
   * 涨的话地上那圈抢夺弧会一直画满, 看起来像 自家点正在被抢.
   */
  const held = a.charge[0];
  run(p, Math.ceil(1.2 / DT));
  line(`  守住自家点 1.2s: 充能 ${held.toFixed(2)} -> ${a.charge[0].toFixed(2)}`);
  check(a.charge[0] <= held + 1e-6, '占方站在自己点里不该再充能');

  /* 对面站进来: 充能重新涨, 满格就翻过去 */
  park(p, 0, 0, 70);
  park(p, 1, a.x, a.z);
  run(p, Math.ceil((POINT.capture + 1) / DT));
  line(`  对面停 ${POINT.capture}s: 归属 ${a.owner}`);
  check(a.owner === 1, '对面停满三秒应把点抢过去');

  /* 对手一起站进去: 谁也别想占 */
  const b = st.points[1];
  a.owner = -1;
  a.charge.fill(0);
  park(p, 0, b.x, b.z);
  park(p, 1, b.x + 1, b.z);
  run(p, Math.ceil((POINT.capture + 1) / DT));
  line(`  双方同站: 归属 ${b.owner}`);
  check(b.owner === -1, '双方同时站进去不该被任何一方占下');

  /* HUD */
  b.owner = 0;
  b.charge[0] = 0;
  const hud = modeHud(st, p);
  line(`  页脚 ${hud.text} · ${hud.sub}`);
  check(!!hud.text, '站点要有页脚读数');
  check(modeRows(st, p).length === 2, '结算行要按座位数出');
}

/* ---------- C. 追猎 ---------- */
{
  line('\n=== C. 追猎 ===');
  const { p, st } = build('hunt');
  park(p, 0, 0, 0);
  park(p, 1, 0, 20);
  stepMode(st, p, DT);
  stepMode(st, p, DT);
  line(`  开局猎人 座位 ${st.hunter}`);
  check(st.hunter >= 0 && st.hunter < 2, '开局要抽出一个猎人');

  const hunter = st.hunter;
  const rest = 1 - hunter;
  /* 猎人三个强化都在身上 */
  const hc = p.cars[hunter];
  line(`  猎人强化 推力 ${(hc.modeThrust || 1).toFixed(2)} 防御 ${(hc.modeGuard || 1).toFixed(2)} 出伤 ${(hc.modeDamage || 1).toFixed(2)}`);
  check((hc.modeThrust || 1) > 1.2, '猎人推力要提升');
  check((hc.modeGuard || 1) < 0.8, '猎人入伤要降低 (防御提升)');
  check((hc.modeDamage || 1) > 1.2, '猎人出伤要提升');

  /* 存活方活着涨分 */
  st.clock = HUNT.grace + 1;
  const before = st.scores[rest];
  run(p, 60);
  line(`  幸存 ${st.hunterClock.toFixed(1)}s, 分 ${before.toFixed(1)} -> ${st.scores[rest].toFixed(1)}`);
  check(st.hunterClock > 0.5, '猎人身份存活时间要涨');
  check(st.scores[rest] > before + 0.3, '幸存者活着要涨分');

  /* 猎人追最近的人, 幸存者往反方向跑 */
  const th = st.impl.tactics(st, p, hunter);
  const tr = st.impl.tactics(st, p, rest);
  check(th && th.hold === false, '猎人要给出追击点');
  check(tr && tr.hold === false, '幸存者要给出逃跑点');

  /* 猎人击杀记分 */
  const killBefore = st.scores[hunter];
  p.cars[rest].rider.alive = false;
  p.cars[rest].lastHitBy = hunter;
  stepMode(st, p, DT);
  line(`  猎人击杀: 分 ${killBefore.toFixed(0)} -> ${st.scores[hunter].toFixed(0)}`);
  check(st.scores[hunter] >= killBefore + HUNT.killScore - 0.01, '猎人击杀要记分');
  check(st.kills[hunter] === 1, '击杀数要记账');

  /* 猎人倒下: 凶手接管身份并拿接管分 */
  p.cars[rest].rider.alive = true;
  const takeBefore = st.scores[rest];
  p.cars[hunter].rider.alive = false;
  p.cars[hunter].lastHitBy = rest;
  stepMode(st, p, DT);
  line(`  猎人倒下: 新猎人 ${st.hunter}, 凶手分 ${takeBefore.toFixed(0)} -> ${st.scores[rest].toFixed(0)}`);
  check(st.hunter === rest, '打倒猎人的人要接管身份');
  check(st.scores[rest] >= takeBefore + HUNT.takeScore - 0.01, '接管要拿分');
  check(st.hunterClock < 0.2, '接管后存活计时清零');
}

/* ---------- D. 一二三木头人 ---------- */
{
  line('\n=== D. 一二三木头人 ===');
  const { p, st } = build('redlight');
  park(p, 0, 0, 40);
  park(p, 1, 20, 40);
  stepMode(st, p, DT);
  line(`  开局灯序 ${st.phase} 计时 ${st.timer.toFixed(1)}s`);
  check(st.phase === 0, '开局是绿灯');

  /* 红灯里开动: 掉血 */
  st.phase = 2;
  st.timer = 6;
  for (let i = 0; i < st.reveal.length; i++) st.reveal[i] = 0;
  park(p, 0, 0, 40, 8);
  const hp0 = p.cars[0].rider.hp;
  for (let i = 0; i < Math.ceil((REDLIGHT.tick * 2.2) / DT); i++) {
    /* 车会被物理拖动, 这里每步重新踩住速度, 模拟 一直在动 */
    p.cars[0].chassis.setLinvel({ x: 0, y: 0, z: 8 }, true);
    stepPhysics(p, [IDLE, IDLE]);
  }
  line(`  红灯移动: 血量 ${hp0.toFixed(0)} -> ${p.cars[0].rider.hp.toFixed(0)}, 被抓 ${st.caught[0]}`);
  check(p.cars[0].rider.hp < hp0, '红灯移动要挨枪');
  check(st.caught[0] >= 2, '每次发现都要记账');

  /* 落弹: 挨枪时车底也要挨一发 */
  check(st.shelled[0] === true, '红灯被抓要落一发炮弹');

  /* 红灯里停住: 不掉血 */
  st.phase = 2;
  st.timer = 6;
  park(p, 1, 20, 40, 0);
  const hp1 = p.cars[1].rider.hp;
  run(p, 60);
  line(`  红灯停住: 血量 ${hp1.toFixed(0)} -> ${p.cars[1].rider.hp.toFixed(0)}`);
  check(p.cars[1].rider.hp >= hp1 - 0.01, '停住不该挨枪');

  /* 灯序: 绿灯 -> 转身 -> 红灯 -> 绿灯 */
  st.phase = 0;
  st.timer = 0.001;
  stepMode(st, p, DT);
  check(st.phase === 1, '绿灯之后是转身');
  st.timer = 0.001;
  stepMode(st, p, DT);
  check(st.phase === 2, '转身之后是红灯');
  st.timer = 0.001;
  stepMode(st, p, DT);
  check(st.phase === 0, '红灯之后回到绿灯');

  /* HUD 不给提示: 不写灯色, 不写倒计时 */
  const hud = modeHud(st, p);
  line(`  页脚 ${hud.text} · ${hud.sub}`);
  check(!/绿灯|红灯|转身|\d+(\.\d+)?s/.test(hud.text + hud.sub), '木头人的页脚不该透灯序与倒计时');

  /* 冲线 */
  park(p, 0, 0, REDLIGHT.finishZ - 2);
  run(p, 2);
  line(`  冲线: won=${st.won} 分 ${st.scores[0].toFixed(0)}`);
  check(st.won === 0, '过终点线要判胜');
  const ov = modeOver(st, p);
  check(ov && ov.winnerSeat === 0, '结算要给冲线的人');

  /*
   * AI 只认 观察: 没人动时停, 有人动过就跟, 长时间安静就自己冲.
   * 这三条与 phase 无关 —— 把 phase 设成红灯, 只要观察窗成立, AI 仍然会走.
   */
  const st2 = build('redlight').st;
  const p2 = build('redlight').p;
  stepMode(st2, p2, DT);
  const t0 = st2.impl.tactics(st2, p2, 0);
  check(t0 && t0.hold === true, '开局没人动时 AI 要停住');
  st2.phase = 2;
  st2.clock = 9;
  st2.aiGoUntil = 10;
  const t1 = st2.impl.tactics(st2, p2, 0);
  check(t1 && t1.hold === false, '看到别人动且没挨炸时 AI 要跟上 (与灯色无关)');
  st2.aiGoUntil = 0;
  st2.aiDashUntil = 12;
  const t2 = st2.impl.tactics(st2, p2, 0);
  check(t2 && t2.hold === false, '长时间没人动时 AI 要自己猛冲一次');
}

/* ---------- E. 护送情报箱 ---------- */
{
  line('\n=== E. 护送情报箱 ===');
  const { p, st } = build('intel');
  park(p, 0, 0, 0);
  park(p, 1, 40, 40);
  stepMode(st, p, DT);
  line(`  箱子 (${st.crate.x.toFixed(1)},${st.crate.z.toFixed(1)}), 基地 ${st.bases.map((b) => `${b.side}(${b.x.toFixed(0)},${b.z.toFixed(0)})`).join(' ')}`);
  /* 箱子不能压在谁的车顶上: 从中心往外找的时候要避开所有出生点 */
  let clear = true;
  for (const car of p.cars) {
    const t = car.spawn || car.chassis.translation();
    if (Math.hypot(t.x - st.crate.x, t.z - st.crate.z) < 5) clear = false;
  }
  check(clear, '箱子开局不该压在车上');
  check(Math.hypot(st.crate.x, st.crate.z) < 40, '箱子开局要在场中一带');
  check(st.bases.length === 2, '两方两个基地');

  /* AI: 已经站在 箱子背面 时直接往基地开; 站在 箱子与基地之间 时先绕到背面 */
  {
    const enemy = st.bases.find((b) => b.side !== st.sideOf[0]);
    const dx = enemy.x - st.crate.x;
    const dz = enemy.z - st.crate.z;
    const dl = Math.hypot(dx, dz) || 1;
    const ux = dx / dl;
    const uz = dz / dl;

    /* 背面 (远离基地的那一侧): 目标要贴在箱子后沿, 跟着箱子走 */
    park(p, 0, st.crate.x - ux * 8, st.crate.z - uz * 8);
    const back = st.impl.tactics(st, p, 0);
    const backAlong = (back.x - st.crate.x) * ux + (back.z - st.crate.z) * uz;
    const backSide = Math.abs((back.x - st.crate.x) * -uz + (back.z - st.crate.z) * ux);
    line(`  站在箱子背面: 目标在箱子后 ${(-backAlong).toFixed(1)}m, 侧偏 ${backSide.toFixed(1)}m`);
    check(back && back.hold === false, '情报箱模式要给 AI 一个目标点');
    check(backAlong < -1 && backAlong > -5, '站在箱子背面时 AI 目标要贴着箱子后沿');
    check(backSide < 1, '站在箱子背面时 AI 目标不该偏到侧面');

    /* 正面 (已经越到基地那一侧): 先绕到 箱子背后 + 侧面, 目标不是直接冲基地 */
    park(p, 0, st.crate.x + ux * 8, st.crate.z + uz * 8);
    p.cars[0].intelPhase = '';
    p.cars[0].intelSide = 0;
    const front = st.impl.tactics(st, p, 0);
    const frontAlong = (front.x - st.crate.x) * ux + (front.z - st.crate.z) * uz;
    line(`  站在箱子正面: 目标在箱子后 ${(-frontAlong).toFixed(1)}m (先绕到背面)`);
    check(frontAlong < -5, '站在箱子正面时 AI 目标要绕到箱子背后');
  }

  /* 撞一下: 箱子动, 归属换成撞的人 */
  const base = st.bases.find((b) => b.side !== st.sideOf[0]);
  const dirX = base.x - st.crate.x;
  const dirZ = base.z - st.crate.z;
  const dl = Math.hypot(dirX, dirZ) || 1;
  st.crate.x = dirX / dl + 0;
  st.crate.z = dirZ / dl + 0;
  st.crate.vx = 0;
  st.crate.vz = 0;
  park(p, 0, st.crate.x - 2.0, st.crate.z);
  st.pushCd[0] = 0;
  const pushes = st.pushes[0];
  const score0 = st.scores[0];
  stepMode(st, p, DT * 2);
  line(`  撞一下: 归属 ${st.lastSeat}, 推 ${pushes} -> ${st.pushes[0]}, 箱子速度 ${st.crate.vx.toFixed(1)}`);
  check(st.lastSeat === 0, '撞了箱子要记成 最近推它的人');
  check(st.pushes[0] > pushes, '有效接触要计数');
  check(st.scores[0] > score0, '推得动就有分');
  check(Math.hypot(st.crate.vx, st.crate.vz) > 0.5, '箱子要被撞出去');

  /* 顶进别人基地: 胜 */
  st.crate.x = base.x;
  st.crate.z = base.z;
  st.crate.vx = 0;
  st.crate.vz = 0;
  st.lastSeat = 0;
  stepMode(st, p, DT);
  line(`  顶进对方基地: won=${st.won}`);
  check(st.won === 0, '顶进对方基地要判胜');
  const ov = modeOver(st, p);
  check(ov && ov.winnerSeat === 0, '结算要给推入的人');

  /* 顶进自己基地: 不算 */
  const st2 = build('intel').st;
  const p2 = build('intel').p;
  stepMode(st2, p2, DT);
  const own = st2.bases.find((b) => b.side === st2.sideOf[0]);
  st2.crate.x = own.x;
  st2.crate.z = own.z;
  st2.lastSeat = 0;
  st2.won = -1;
  stepMode(st2, p2, DT);
  line(`  顶进自己基地: won=${st2.won}`);
  check(st2.won === -1, '顶进自家基地不该判胜');
}

/* ---------- F. 快照 ---------- */
{
  line('\n=== F. 快照 ===');
  for (const id of ['point', 'hunt', 'redlight', 'intel']) {
    const a = build(id);
    stepMode(a.st, a.p, DT);
    const snap = modeSnapshot(a.st);
    check(Array.isArray(snap) && snap.length === 17, `${id} 快照应有 17 位`);
    const b = build(id);
    const ok = applyModeSnapshot(b.st, snap);
    line(`  ${id} 还原 ${ok ? '成功' : '失败'}`);
    check(ok, `${id} 快照应能还原`);
  }
  /* 站点: 归属要过线 */
  const a = build('point');
  stepMode(a.st, a.p, DT);
  a.st.points[0].owner = 1;
  const snap = modeSnapshot(a.st);
  const b = build('point');
  stepMode(b.st, b.p, DT);
  applyModeSnapshot(b.st, snap);
  check(b.st.points[0].owner === 1, '站点归属要随快照过去');
}

/* ---------- G. 六座 ---------- */
{
  line('\n=== G. 六座 ===');
  const arena = getArena('yard');
  const spawns = pickSeatSpawns(arena, 6, () => 0.37);
  const key = new Set(spawns.map((s) => `${s.x.toFixed(1)},${s.z.toFixed(1)}`));
  line(`  六座出生点 ${spawns.length} 个, 去重后 ${key.size}`);
  check(spawns.length === 6, '六座要出六个出生点');
  check(key.size === 6, '六座不该有两条出生点叠在一起');

  const specs = Array.from({ length: 6 }, (_, i) => ({ spec: PRESETS.player, name: `座${i + 1}`, bot: i > 0 }));
  const p = createPhysics(RAPIER, {
    arena,
    specs,
    playerIndex: 0,
    spawnRand: () => 0.37,
    match: createMatch({ mode: 'dm', seats: specs.map((s) => ({ name: s.name })) }),
  });
  line(`  场上车数 ${p.cars.length}`);
  check(p.cars.length === 6, '六座要建六台车');
  check(p.cars.every((c) => c && c.chassis), '每台车都要有刚体');
}

line('');
if (problems.length) {
  console.log(`失败 ${problems.length} 项:`);
  for (const msg of problems) console.log(`  - ${msg}`);
  process.exit(1);
}
console.log('全部通过');
