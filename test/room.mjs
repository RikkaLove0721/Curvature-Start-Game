/*
 * 多人死斗验收: 房间规则数据 + 四台车的世界 + 活到最后才算赢.
 *
 * 这些断言都不需要 DOM: 房间卡只是把一份名单交给 main, 真正决定 谁生谁死
 * 的是 physics. 于是这里直接照 main 的方式组一份四座名单, 跑一遍完整对局.
 *
 * 运行: node test/room.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { starterBlueprint, compile } from '../src/parts.js';
import { compileEnemy } from '../src/enemy-cars.js';
import { WHEEL } from '../src/vehicle-spec.js';
import { MODES, HP_TIERS, MAX_SEATS, getHpTier } from '../src/rules.js';
import { ARENAS, spawnsOf } from '../src/arenas.js';

await RAPIER.init();

const DT = 1 / 60;
const IDLE = { steer: 0, throttle: 0, brake: true, engines: [], curve: false, spread: 0 };
const problems = [];

function line(t) {
  console.log(t);
}

function specFor(i, bot) {
  if (bot) return compileEnemy('hunter', null);
  return compile(starterBlueprint(), { id: `seat${i}`, name: `玩家${i}`, wheel: WHEEL });
}

function buildWorld(count, playerIndex = 0) {
  const specs = [];
  for (let i = 0; i < count; i++) {
    specs.push({ spec: { ...specFor(i, i > 0), id: `seat${i}`, name: i === 0 ? '你' : `人机${i}` }, name: i === 0 ? '你' : `人机${i}`, bot: i > 0 });
  }
  return createPhysics(RAPIER, { specs, playerIndex, arena: ARENAS[0] });
}

/* ---------- A. 规则数据 ---------- */
{
  line('\n=== A. 规则表 ===');
  if (!MODES.length) problems.push('模式表是空的');
  if (MODES[0].id !== 'dm') problems.push('默认模式不是死斗');
  const tiers = Object.entries(HP_TIERS);
  line(`  模式 ${MODES.map((m) => m.name).join(' / ')} · 强度 ${tiers.map(([, t]) => t.name).join(' / ')}`);
  if (tiers.length !== 3) problems.push(`造物强度不是三档 (${tiers.length})`);
  const scales = tiers.map(([, t]) => t.scale);
  for (let i = 1; i < scales.length; i++) {
    if (scales[i] <= scales[i - 1]) problems.push('造物强度的血量倍率没有递增');
  }
  if (MAX_SEATS !== 6) problems.push('座位上限不是六人');
  if (getHpTier('不存在').scale !== HP_TIERS.standard.scale) problems.push('查不到的强度没有退回标准档');
}

/* ---------- B. 出生点 ---------- */
{
  line('\n=== B. 出生点 ===');
  for (const a of ARENAS) {
    const list = spawnsOf(a);
    if (list.length < 4) problems.push(`${a.name} 只有 ${list.length} 个出生点`);
    /* 固定出生线是并排起跑, 间距本来就窄 (六米一格), 不按 随机出生 的间距要求 */
    if (!a.spawnLine) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const d = Math.hypot(list[i].x - list[j].x, list[i].z - list[j].z);
          if (d < 8) problems.push(`${a.name} 的出生点 ${i} 与 ${j} 只隔 ${d.toFixed(1)} 米`);
        }
      }
    }
    line(`  ${a.name} · ${list.map((p) => `(${p.x},${p.z})`).join(' ')}`);
  }
}

/* ---------- C. 四台车的世界 ---------- */
{
  line('\n=== C. 四座世界 ===');
  const p = buildWorld(4, 2);
  if (p.cars.length !== 4) problems.push(`四座名单只建出 ${p.cars.length} 台车`);
  if (p.player !== p.cars[2]) problems.push('playerIndex 没有指到本地那台车');
  if (p.cars.some((c, i) => c.seatIndex !== i)) problems.push('座位号没有按顺序写进车上');
  const names = p.cars.map((c) => c.name);
  if (names.some((n) => !n)) problems.push('有车没有名字');
  line(`  座位 ${p.cars.map((c) => c.seatIndex).join(',')} · 名字 ${names.join(' / ')}`);

  const pts = p.cars.map((c) => c.chassis.translation());
  let minGap = Infinity;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      minGap = Math.min(minGap, Math.hypot(pts[i].x - pts[j].x, pts[i].z - pts[j].z));
    }
  }
  line(`  开局最近两台车相距 ${minGap.toFixed(1)} 米`);
  if (minGap < 8) problems.push(`四台车开局挤在一起 (${minGap.toFixed(1)} 米)`);

  /* 人机要有补给补偿, 否则一局没打完就没油 */
  if (!p.cars[1].extraOilMakers) problems.push('人机没有制油补偿');
  if (p.cars[0].extraOilMakers) problems.push('玩家被人机补偿污染了');

  p.world.free();
}

/* ---------- D. 活到最后 ---------- */
{
  line('\n=== D. 死斗判定 ===');
  const p = buildWorld(4, 0);
  const inputs = p.cars.map(() => IDLE);

  /* 先倒两个, 还剩两个站着: 不该结束 */
  p.cars[0].rider.alive = false;
  p.cars[1].rider.alive = false;
  stepPhysics(p, inputs);
  line(`  两个人倒下 · outcome ${p.outcome ? '有' : '无'}`);
  if (p.outcome) problems.push('还剩两个人时不该结束');

  /* 再倒一个, 只剩 3 号: 3 号赢, 本地玩家已经出局 */
  p.cars[2].rider.alive = false;
  stepPhysics(p, inputs);
  if (!p.outcome) problems.push('只剩一个人时没有结束');
  else {
    line(`  只剩 ${p.outcome.winner && p.outcome.winner.seatIndex} 号 · 平局 ${p.outcome.draw}`);
    if (p.outcome.draw) problems.push('只剩一个人却判了平局');
    if (!p.outcome.winner || p.outcome.winner !== p.cars[3]) problems.push('赢家不是最后活着的那台车');
    if (!p.outcome.playerLost) problems.push('本地玩家已经出局, playerLost 却是假');
  }

  p.world.free();
}

/* ---------- E. 同归于尽 ---------- */
{
  line('\n=== E. 同归于尽 ===');
  const p = buildWorld(2, 0);
  p.cars[0].rider.alive = false;
  p.cars[1].rider.alive = false;
  stepPhysics(p, [IDLE, IDLE]);
  line(`  outcome ${p.outcome ? (p.outcome.draw ? '平局' : '有人赢') : '无'}`);
  if (!p.outcome || !p.outcome.draw) problems.push('两个人都倒下时该判平局');
  p.world.free();
}

line(problems.length ? `\n问题:\n  ${problems.join('\n  ')}` : '\n全部通过');
process.exit(problems.length ? 1 : 0);
