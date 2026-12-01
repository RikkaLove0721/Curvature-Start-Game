/*
 * 准头验收: 弹道解算, 线性脱靶门限, 短程武器.
 *
 * 这三条是同一件事的三个面:
 * - 慢弹要解仰角, 否则炸弹炮在三十米就落在地上, 高射炮带着 45 度出厂
 *   仰角从目标头顶飞过去;
 * - 开火门限按 距离 × 角度 折算成米, 而不是一个固定角度 ——
 *   十五度的偏角在五米上还能打中, 在三十米上必然脱靶;
 * - 短程武器要按自己的射程推进到能打到的位置, 不能沿用 人格的远距离站位.
 *
 * 为了让 准头 单独可测, 敌车的轮子全部拆掉: 它变成一座固定炮台,
 * 只解算与开火, 不移动. 这样 命中率 的变化只来自弹道与门限,
 * 不会混进 站位漂移 的运气.
 *
 * 运行: node test/aim.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { AIDriver, yawOf } from '../src/ai.js';
import { CONFIG, DIFFICULTY } from '../src/config.js';
import { compileEnemy } from '../src/enemy-cars.js';

await RAPIER.init();

/*
 * 关掉后坐力.
 *
 * 炮台场景把轮子都拆了, 车本来应该一动不动. 但后坐力作用在炮口,
 * 会对车体产生一个力矩 —— 没有轮子抵消时, 连打几炮车就被自己的后坐力
 * 转偏几度, 后面的炮弹全部从同一个方向溜过去. 这不是 AI 的准头问题,
 * 是 固定炮台 这个夹具在动. 关掉后坐力, 夹具才真的固定.
 */
CONFIG.weapons.recoilScale = 0;

const DT = CONFIG.fixedDt;
const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };
const problems = [];

function line(t) {
  console.log(t);
}

/*
 * 固定炮台场景.
 *
 * place 把玩家摆在敌方正前方 dist 米, 再绕车头偏 offsetRad.
 * 偏角用 弧度 给: 十五度是 0.26, 与旧版 fireAngle 的典型值一样.
 */
function turret(key, { dist, offsetRad = 0, difficulty = 'master' } = {}) {
  const p = createPhysics(RAPIER, {
    flat: true,
    enemySpec: compileEnemy(key, DIFFICULTY[difficulty].car),
  });
  const ai = new AIDriver(p.enemy, p.player, { personality: 'gunner', difficulty });
  for (const w of p.enemy.parts.wheels) w.dead = true;
  p.enemy.makerBaseline = 0;
  for (const s of p.enemy.weapon.slots) {
    s.makers = 0;
    s.ammo = Math.min(s.maxAmmo ?? s.ammo, 40);
  }

  const e = p.enemy.chassis.translation();
  const yaw = yawOf(p.enemy.chassis.rotation());
  const a = yaw + offsetRad;
  p.player.chassis.setTranslation(
    { x: e.x + Math.sin(a) * dist, y: e.y, z: e.z + Math.cos(a) * dist },
    true
  );
  p.player.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  return { p, ai };
}

/* 跑一段, 统计开火数与命中数. 命中按 弹药减少 与 命中事件 各自记账 */
function run(p, ai, steps) {
  const ammo = () => p.enemy.weapon.slots.reduce((s, x) => s + x.ammo, 0);
  let prev = ammo();
  let fired = 0;
  let hits = 0;
  for (let i = 0; i < steps; i++) {
    stepPhysics(p, [IDLE, ai.update(DT)]);
    for (const ev of p.pendingHits) if (ev.car === p.player) hits++;
    p.pendingHits.length = 0;
    const sum = ammo();
    if (sum < prev) fired += prev - sum;
    prev = sum;
  }
  return { fired, hits, up: 1 };
}

/* ---------- A. 慢弹: 炸弹炮与高射炮 ---------- */
{
  line('\n=== A. 慢弹的仰角补偿 ===');
  const cases = [
    ['bomb', 30],
    ['aa', 35],
  ];
  for (const [key, dist] of cases) {
    const { p, ai } = turret(key, { dist });
    const r = run(p, ai, 900);
    line(`  ${key.padEnd(5)} ${dist}m  开火 ${r.fired.toFixed(0)}  命中 ${r.hits}`);
    if (!(r.fired > 0)) problems.push(`${key} 在 ${dist}m 一发都没开`);
    if (!(r.hits > 0)) problems.push(`${key} 在 ${dist}m 全部打偏, 仰角补偿没生效`);
    p.world.free();
  }
}

/* ---------- B. 线性门限: 偏角开火要看距离 ---------- */
{
  line('\n=== B. 开火门限按 距离 × 角度 折算成米 ===');
  /*
   * 三十米、偏十五度 = 横向差七点八米, 远超车宽.
   * 旧版按角度判门限, 这个位置会开火; 新版必须一枪不发.
   * 再把玩家挪到正前方, 同一台炮台应当立刻恢复开火.
   */
  const { p, ai } = turret('ap', { dist: 30, offsetRad: 15 * Math.PI / 180 });
  const off = run(p, ai, 240);
  line(`  15 度偏角 4s: 开火 ${off.fired}`);
  if (off.fired !== 0) problems.push(`偏角 15 度、距离 30m 仍然开火, 门限还在按角度判`);

  const e = p.enemy.chassis.translation();
  const yaw = yawOf(p.enemy.chassis.rotation());
  p.player.chassis.setTranslation(
    { x: e.x + Math.sin(yaw) * 30, y: e.y, z: e.z + Math.cos(yaw) * 30 },
    true
  );
  const on = run(p, ai, 300);
  line(`  摆正之后 5s: 开火 ${on.fired}  命中 ${on.hits}`);
  if (!(on.fired > 0)) problems.push('摆正之后仍然不开火, 门限收得太死');
  if (!(on.hits > 0)) problems.push('摆正之后开火却打不中');
  p.world.free();
}

/* ---------- C. 短程武器: 射程内的目标必须打得到 ---------- */
{
  line('\n=== C. 短程武器 ===');
  for (const [key, dist] of [['flamer', 6], ['air', 10]]) {
    const { p, ai } = turret(key, { dist });
    const r = run(p, ai, 600);
    line(`  ${key.padEnd(6)} ${dist}m  开火 ${r.fired.toFixed(0)}  命中 ${r.hits}`);
    if (!(r.fired > 0)) problems.push(`${key} 在 ${dist}m 不开火, 射程没有参与开火判定`);
    if (!(r.hits > 0)) problems.push(`${key} 在 ${dist}m 打不中`);
    p.world.free();
  }
}

/* ---------- 结论 ---------- */
line('\n=== 结论 ===');
if (problems.length === 0) {
  line('  全部通过');
} else {
  for (const x of problems) line(`  [失败] ${x}`);
  process.exitCode = 1;
}
