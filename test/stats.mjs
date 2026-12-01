/*
 * 对局统计的验收.
 *
 * 统计只服务结算页上的三行数字, 但它极容易算错口径:
 * 命中率的分母是 打出去的弹 还是 打中的弹, 溅射算不算命中, 打人算不算伤害.
 * 这三条只要错一条, 玩家就会看到 命中率 600% 或者 赢了但伤害 0.
 * 所以这里逐条把口径钉住, 而不只是看 数字有没有变大.
 *
 * 运行: node test/stats.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { CONFIG } from '../src/config.js';
import { WEAPONS } from '../src/weapons.js';
import { applyDamage } from '../src/damage.js';
import { compile, starterBlueprint, placeCell } from '../src/parts.js';
import { normalizeBindings } from '../src/power.js';

await RAPIER.init();

const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };
const FIRE = { steer: 0, throttle: 0, brake: false, engines: [true] };
const line = (s) => console.log(s);
const problems = [];

/* 只留一门指定炮的车, 免得起始蓝图自带的炮混进统计 */
function soloSpec(kind) {
  const bp = starterBlueprint();
  for (const k of [...bp.keys()]) {
    const c = bp.get(k);
    if (c.kind === 'gun' || c.kind === 'mortar' || c.kind === 'mg') bp.delete(k);
  }
  placeCell(bp, 0, 0, 3, kind);
  /* 出厂接线: 新放的炮默认未配对, 统计测试要它真的能响 */
  normalizeBindings(bp);
  return compile(bp, { id: 'player' });
}

/* ---------- A. 初始账本是干净的 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true });
  const s = p.player.stats;
  line('=== A. 开局账本 ===');
  line(`  开火 ${s.shots}  命中 ${s.hits}  造成 ${s.dealt}  承受 ${s.taken}  掉块 ${s.blocksLost}`);

  if (!s) problems.push('车辆没有 stats 字段');
  for (const k of ['shots', 'hits', 'dealt', 'taken', 'blocksLost']) {
    if (s[k] !== 0) problems.push(`开局 ${k} 不是 0, 账本没有随新一局重置`);
  }
  /* 两台车各自一本账, 共用对象会把两边的数字搅在一起 */
  if (p.player.stats === p.enemy.stats) problems.push('两台车共用同一个 stats 对象');
}

/* ---------- B. 命中率的分母是开火数, 不是命中数 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true });
  for (let i = 0; i < 90; i++) stepPhysics(p, [IDLE, IDLE]);

  /* 把敌车搬到正前方十四米, 与 weapons 测试里同一套摆位 */
  const pt = p.player.chassis.translation();
  const et = p.enemy.chassis.translation();
  p.enemy.chassis.setTranslation({ x: pt.x, y: et.y, z: pt.z - 14 }, true);
  p.enemy.chassis.setRotation({ x: 0, y: 1, z: 0, w: 0 }, true);
  p.enemy.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  p.enemy.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);

  let shotsFired = 0;
  for (let i = 0; i < 200; i++) {
    const before = p.player.stats.shots;
    stepPhysics(p, [i % 40 === 0 ? FIRE : IDLE, IDLE]);
    if (p.player.stats.shots > before) shotsFired += p.player.stats.shots - before;
    p.pendingHits.length = 0;
  }

  const s = p.player.stats;
  line('\n=== B. 打了若干发 ===');
  line(`  开火 ${s.shots}  命中 ${s.hits}  造成 ${s.dealt.toFixed(0)}`);

  if (shotsFired === 0) problems.push('测试没有真的打出弹');
  if (s.shots !== shotsFired) problems.push('开火数与实际发射次数不一致');
  /*
   * 命中数不得超过开火数: 这是命中率不破 100% 的唯一保证.
   * 溅射如果也计命中, 一发爆破弹炸到六块就会立刻越过这条线.
   */
  if (s.hits > s.shots) problems.push('命中数超过开火数, 溅射被重复计入命中');
  if (s.dealt <= 0) problems.push('打中了但没有统计伤害');
  /* 挨打的那一边必须同时被记上, 否则两边账本对不上 */
  if (p.enemy.stats.taken <= 0) problems.push('命中敌人但敌人的承受伤害仍为 0');
}

/* ---------- C. 溅射算伤害但不重复计命中 ---------- */
{
  const spec = soloSpec('mortar');
  const p = createPhysics(RAPIER, { flat: true, playerSpec: spec });
  for (let i = 0; i < 90; i++) stepPhysics(p, [IDLE, IDLE]);

  const pt = p.player.chassis.translation();
  const et = p.enemy.chassis.translation();
  /* 十二米: 落在炸弹炮射程内, 且爆点会同时覆盖敌车多块零件 */
  p.enemy.chassis.setTranslation({ x: pt.x, y: et.y, z: pt.z - 12 }, true);
  p.enemy.chassis.setRotation({ x: 0, y: 1, z: 0, w: 0 }, true);
  p.enemy.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  p.enemy.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);

  for (let i = 0; i < 240; i++) {
    stepPhysics(p, [i === 0 ? FIRE : IDLE, IDLE]);
    p.pendingHits.length = 0;
  }

  const s = p.player.stats;
  line('\n=== C. 一发爆破弹 ===');
  line(`  开火 ${s.shots}  命中 ${s.hits}  造成 ${s.dealt.toFixed(0)}`);

  if (s.shots < 1) problems.push('炸弹炮没有打出去');
  if (s.hits > s.shots) problems.push('一发炸弹记了多次命中, 命中率会破表');
  if (s.dealt <= WEAPONS.bomb.damage) problems.push('溅射伤害没有进统计, 只记了直击那一块');
}

/* ---------- D. 掉零件与打人都要进账 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true });
  for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE, IDLE]);

  const lostBefore = p.enemy.stats.blocksLost;
  /*
   * 预设车的槽位是 body/cabin/trim/box/gun, 没有 frame 也没有 hull,
   * 所以按 slot 找会拿到 undefined, 后面的 breakPart 会被自己的卫兵挡掉,
   * 测试于是假失败. 取实际装着的那一块.
   */
  const part = p.enemy.parts.blocks[3];
  applyDamage(part, 'ap', 9999);
  /* 直接走武器层的断块入口, 与实弹命中是同一条路径 */
  const { breakPart } = await import('../src/weapons.js');
  breakPart(p, p.enemy, part);

  const afterFirst = p.enemy.stats.blocksLost;
  line('\n=== D. 掉一块零件 ===');
  line(`  掉块 ${lostBefore} → ${afterFirst}  dead ${part.dead}  碰撞体 ${part.collider && part.collider.isEnabled ? part.collider.isEnabled() : '--'}`);

  if (afterFirst <= lostBefore) problems.push('零件被打掉但没有记进 blocksLost');
  if (!part.dead) problems.push('零件血量归零后没有标记为 dead');
  if (part.collider && typeof part.collider.isEnabled === 'function' && part.collider.isEnabled()) {
    problems.push('零件断了但碰撞体还开着, 车会撞到空气');
  }

  /*
   * 同一条路径再走一遍不该再记一块.
   * 真实对局里同一发弹的直击与溅射会先后打到同一块零件,
   * 少了这道去重, 一发爆破弹能把掉块数报成六七块.
   */
  breakPart(p, p.enemy, part);
  line(`  重复调用之后 ${p.enemy.stats.blocksLost}`);
  if (p.enemy.stats.blocksLost !== afterFirst) problems.push('同一块零件重复断裂被重复计数');
}

/* ---------- E. 时间戳能推出用时 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true });
  const steps = 300;
  for (let i = 0; i < steps; i++) stepPhysics(p, [IDLE, IDLE]);
  const expect = steps * CONFIG.fixedDt;

  line('\n=== E. 局内时钟 ===');
  line(`  clock ${p.clock.toFixed(2)}s  期望 ${expect.toFixed(2)}s`);

  if (Math.abs(p.clock - expect) > 0.05) problems.push('clock 与步数×步长不一致, 结算的用时会是错的');
}

line('\n=== 结论 ===');
if (problems.length === 0) {
  line('  全部通过');
} else {
  for (const p of problems) line(`  × ${p}`);
  process.exitCode = 1;
}
