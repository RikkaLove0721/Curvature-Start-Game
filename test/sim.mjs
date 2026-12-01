/*
 * 无渲染数值仿真: 验证悬挂稳定性, 动力, 转向不翻车, 以及 AI 追击.
 * 运行: node test/sim.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { AIDriver, upOf, yawOf } from '../src/ai.js';
import { CONFIG } from '../src/config.js';
import { spawnHeight, WHEEL } from '../src/vehicle-spec.js';
import { compile, starterBlueprint, analyze } from '../src/parts.js';

await RAPIER.init();

const DT = CONFIG.fixedDt;
const IDLE = { steer: 0, throttle: 0, brake: false };
const problems = [];

function speedKmh(c) {
  const v = c.linvel();
  return Math.hypot(v.x, v.z) * 3.6;
}
function dist(a, b) {
  const p = a.translation();
  const q = b.translation();
  return Math.hypot(p.x - q.x, p.z - q.z);
}

/* ---------- A. 平地静置 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true, enemy: false });
  const car = p.player;
  let lo = Infinity;
  let hi = -Infinity;

  for (let i = 0; i < 180; i++) {
    stepPhysics(p, [IDLE]);
    const y = car.chassis.translation().y;
    if (i > 90) {
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
  }

  const settled = car.chassis.translation().y;
  let contacts = 0;
  for (let i = 0; i < 4; i++) if (car.vehicle.wheelIsInContact(i)) contacts++;
  const susp = car.spec.wheels.map((_, i) => (car.vehicle.wheelSuspensionLength(i) ?? -1).toFixed(3));
  const compression = car.spec.wheel.suspensionRestLength - parseFloat(susp[0]);

  console.log('=== A. 平地静置 3s ===');
  console.log(`  车体原点高度 ${settled.toFixed(3)} (理论 ${spawnHeight().toFixed(3)})`);
  console.log(`  后半程抖动 ${(hi - lo).toFixed(4)}  接地 ${contacts}/4`);
  console.log(`  悬挂长度 ${susp.join(' / ')}  静态压缩 ${(compression / car.spec.wheel.suspensionRestLength * 100).toFixed(0)}%`);

  if (hi - lo > 0.02) problems.push('静止时车身抖动');
  if (contacts < 4) problems.push('有轮子没接地');
  if (compression > 0.16) problems.push('悬挂偏软, 静态压缩过大');
  if (compression < 0.02) problems.push('悬挂过硬, 几乎没有行程');
}

/* ---------- B. 平地全油门 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true, enemy: false });
  const car = p.player;
  for (let i = 0; i < 90; i++) stepPhysics(p, [IDLE]);

  const marks = [];
  for (let i = 0; i < 300; i++) {
    stepPhysics(p, [{ steer: 0, throttle: 1, brake: false }]);
    if ((i + 1) % 30 === 0) marks.push(`${((i + 1) * DT).toFixed(1)}s:${speedKmh(car.chassis).toFixed(0)}`);
  }

  console.log('\n=== B. 平地全油门 5s ===');
  console.log(`  ${marks.join('  ')}`);
  console.log(`  末速 ${speedKmh(car.chassis).toFixed(1)} km/h`);

  if (parseFloat(marks[0].split(':')[1]) < 8) problems.push('起步加速太慢');
  if (upOf(car.chassis.rotation()) < 0.95) problems.push('直线加速时车身后仰异常');
}

/* ---------- C. 平地中速转向 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true, enemy: false });
  const car = p.player;
  for (let i = 0; i < 90; i++) stepPhysics(p, [IDLE]);
  for (let i = 0; i < 90; i++) stepPhysics(p, [{ steer: 0, throttle: 1, brake: false }]);

  const startYaw = yawOf(car.chassis.rotation());
  let minUp = 1;
  let maxSpeed = 0;

  for (let i = 0; i < 180; i++) {
    stepPhysics(p, [{ steer: 1, throttle: 0.6, brake: false }]);
    minUp = Math.min(minUp, upOf(car.chassis.rotation()));
    maxSpeed = Math.max(maxSpeed, speedKmh(car.chassis));
  }

  const turned = (Math.abs(yawOf(car.chassis.rotation()) - startYaw) * 180) / Math.PI;
  const roll = (Math.acos(Math.min(1, minUp)) * 180) / Math.PI;
  console.log('\n=== C. 中速持续左转 3s ===');
  console.log(`  转过 ${turned.toFixed(0)} 度  最高时速 ${maxSpeed.toFixed(0)} km/h  最大侧倾 ${roll.toFixed(1)} 度`);

  if (minUp < 0.8) problems.push('中速转向仍然侧翻');
  if (turned < 60) problems.push('转向无效或灵敏度过低');
}

/* ---------- D. 高速转向 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true, enemy: false });
  const car = p.player;
  for (let i = 0; i < 90; i++) stepPhysics(p, [IDLE]);
  for (let i = 0; i < 300; i++) stepPhysics(p, [{ steer: 0, throttle: 1, brake: false }]);

  const v = speedKmh(car.chassis);
  let minUp = 1;
  for (let i = 0; i < 150; i++) {
    stepPhysics(p, [{ steer: -1, throttle: 1, brake: false }]);
    minUp = Math.min(minUp, upOf(car.chassis.rotation()));
  }

  const roll = (Math.acos(Math.min(1, minUp)) * 180) / Math.PI;
  console.log('\n=== D. 极速转向 2.5s ===');
  console.log(`  入弯 ${v.toFixed(0)} km/h  最大侧倾 ${roll.toFixed(1)} 度`);

  if (minUp < 0.7) problems.push('极速转向侧翻 应更多靠侧滑');
}

/* ---------- E. 刹车 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true, enemy: false });
  const car = p.player;
  for (let i = 0; i < 90; i++) stepPhysics(p, [IDLE]);
  for (let i = 0; i < 180; i++) stepPhysics(p, [{ steer: 0, throttle: 1, brake: false }]);

  const before = speedKmh(car.chassis);
  let stopAt = null;
  for (let i = 0; i < 180; i++) {
    stepPhysics(p, [{ steer: 0, throttle: 0, brake: true }]);
    if (stopAt === null && speedKmh(car.chassis) < 2) stopAt = (i + 1) * DT;
  }

  console.log('\n=== E. 刹车 ===');
  console.log(`  ${before.toFixed(0)} km/h 到停住 ${stopAt ? stopAt.toFixed(2) + 's' : '超过 3s'}`);
  if (!stopAt) problems.push('刹车刹不停');
}

/* ---------- F. 真实地形直线 8s ---------- */
{
  const p = createPhysics(RAPIER, { enemy: false });
  const car = p.player;
  for (let i = 0; i < 90; i++) stepPhysics(p, [IDLE]);

  let minUp = 1;
  let flips = 0;
  for (let i = 0; i < 480; i++) {
    stepPhysics(p, [{ steer: 0, throttle: 0.75, brake: false }]);
    const u = upOf(car.chassis.rotation());
    minUp = Math.min(minUp, u);
    if (u < 0.2) flips++;
  }

  const t = car.chassis.translation();
  console.log('\n=== F. 真实地形前进 8s ===');
  console.log(`  到达 (${t.x.toFixed(0)}, ${t.y.toFixed(1)}, ${t.z.toFixed(0)})  最低 upY ${minUp.toFixed(3)}  翻覆帧 ${flips}`);

  if (minUp < -0.3) problems.push('地形上完全翻车');
}

/* ---------- G. 平地 撞角 追击静止目标 ---------- */
/*
 * 这一组是 M2 的物理验收: 追击, 撞击节奏, 不被掀翻, 撞击归属.
 * 统一指定 撞角 人格 —— 它才是那个把冲撞当主要手段的人格.
 * 射手型人格的站位由 test/ai.mjs 的 D 段单独验收.
 */
{
  const p = createPhysics(RAPIER, { flat: true });
  const ai = new AIDriver(p.enemy, p.player, { personality: 'brawler' });
  const start = dist(p.enemy.chassis, p.player.chassis);

  let caught = null;
  let impacts = 0;
  let closest = Infinity;
  for (let i = 0; i < 900; i++) {
    const hits = stepPhysics(p, [IDLE, ai.update(DT)]);
    for (const h of hits) {
      if (h.a === p.enemy || h.b === p.enemy) ai.notifyImpact();
    }
    impacts += hits.length;
    const d = dist(p.enemy.chassis, p.player.chassis);
    closest = Math.min(closest, d);
    if (caught === null && d < 4) caught = (i + 1) * DT;
  }

  const end = dist(p.enemy.chassis, p.player.chassis);
  console.log('\n=== G. 平地 AI 追击静止目标 15s ===');
  console.log(`  起始距离 ${start.toFixed(1)}m  首次接触 ${caught ? caught.toFixed(2) + 's' : '未追上'}`);
  console.log(`  最近距离 ${closest.toFixed(1)}m  结束距离 ${end.toFixed(1)}m  撞击 ${impacts} 次`);
  console.log(`  追击车 upY ${upOf(p.enemy.chassis.rotation()).toFixed(3)}`);

  if (!caught) problems.push('AI 在平地上追不到静止目标');
  if (caught && caught > 9) problems.push('AI 追击过慢');
  if (impacts < 2) problems.push('撞击次数过少, 碰撞反馈与冲撞节奏不足');
}

/* ---------- H. 真实地形 AI 追击移动目标 ---------- */
{
  const p = createPhysics(RAPIER);
  const ai = new AIDriver(p.enemy, p.player, { personality: 'brawler' });

  let minUp = 1;
  let stalls = 0;
  let impacts = 0;
  let closest = Infinity;
  let lastEscape = 0;

  for (let i = 0; i < 900; i++) {
    /* 玩家持续绕圈, 给 AI 制造持续的转向压力 */
    const playerInput = { steer: 0.4, throttle: 0.45, brake: false };
    const hits = stepPhysics(p, [playerInput, ai.update(DT)]);
    for (const h of hits) {
      if (h.a === p.enemy || h.b === p.enemy) ai.notifyImpact();
    }
    impacts += hits.length;
    closest = Math.min(closest, dist(p.enemy.chassis, p.player.chassis));
    minUp = Math.min(minUp, upOf(p.enemy.chassis.rotation()));
    if (ai.escape > 0 && lastEscape <= 0) stalls++;
    lastEscape = ai.escape;
  }

  console.log('\n=== H. 真实地形 AI 追击绕圈目标 15s ===');
  console.log(`  最近距离 ${closest.toFixed(1)}m  结束距离 ${dist(p.enemy.chassis, p.player.chassis).toFixed(1)}m`);
  console.log(`  触发自救 ${stalls} 次  撞击 ${impacts} 次  AI upY ${upOf(p.enemy.chassis.rotation()).toFixed(3)}`);

  if (minUp < -0.3) problems.push('AI 在地形上翻车');
  if (stalls > 12) problems.push('AI 频繁卡死');
  if (closest > 16) problems.push('AI 在地形上完全跟不上目标');
}

/* ---------- I. 被撞后的稳定性 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true });
  const ai = new AIDriver(p.enemy, p.player, { personality: 'brawler' });

  let minUp = 1;
  let impacts = 0;
  for (let i = 0; i < 900; i++) {
    const hits = stepPhysics(p, [IDLE, ai.update(DT)]);
    for (const h of hits) {
      if (h.a === p.enemy || h.b === p.enemy) ai.notifyImpact();
    }
    impacts += hits.length;
    minUp = Math.min(minUp, upOf(p.player.chassis.rotation()));
  }

  const tilt = (Math.acos(Math.min(1, minUp)) * 180) / Math.PI;
  console.log('\n=== I. 玩家静止承受连续冲撞 15s ===');
  console.log(`  撞击 ${impacts} 次  最大倾斜 ${tilt.toFixed(0)} 度  upY ${minUp.toFixed(3)}`);

  if (minUp < 0.2) problems.push('玩家静止时会被 AI 撞翻');
  if (tilt > 70) problems.push('承受冲撞后倾覆角度过大');
}

/* ---------- J. 撞击角色归属 ---------- */
{
  /* 场景一: AI 全速撞静止玩家, 所有撞击都该判成 AI 撞人 */
  const p = createPhysics(RAPIER, { flat: true });
  const ai = new AIDriver(p.enemy, p.player, { personality: 'brawler' });

  let total = 0;
  let enemyAsAttacker = 0;
  let playerAsVictim = 0;
  let playerAsAttacker = 0;
  let mutualCount = 0;

  for (let i = 0; i < 900; i++) {
    const hits = stepPhysics(p, [IDLE, ai.update(DT)]);
    for (const h of hits) {
      total++;
      if (h.attacker === p.enemy) enemyAsAttacker++;
      if (h.attacker === p.player) playerAsAttacker++;
      if (h.victim === p.player) playerAsVictim++;
      if (h.mutual) mutualCount++;
      ai.notifyImpact();
    }
  }

  /* 场景二: 玩家全速撞静止敌车, 反向验证不该判成敌车撞人 */
  const q = createPhysics(RAPIER, { flat: true });
  /* 车头朝 -Z, 所以把敌车摆在 -Z 侧, 玩家一脚油门就撞上去 */
  q.enemy.chassis.setTranslation({ x: 0, y: 1.1, z: -16 }, true);
  q.enemy.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  q.player.chassis.setTranslation({ x: 0, y: 1.1, z: 0 }, true);

  let ramTotal = 0;
  let ramPlayerAsAttacker = 0;
  let enemyAsAttacker2 = 0;
  const RAM = { steer: 0, throttle: 1, brake: false };

  for (let i = 0; i < 420; i++) {
    const hits = stepPhysics(q, [RAM, IDLE]);
    for (const h of hits) {
      ramTotal++;
      if (h.attacker === q.player) ramPlayerAsAttacker++;
      if (h.attacker === q.enemy) enemyAsAttacker2++;
    }
  }

  console.log('\n=== J. 撞击角色归属 ===');
  console.log(`  AI 撞静止玩家 ${total} 次: 判 AI 撞人 ${enemyAsAttacker}, 判玩家被撞 ${playerAsVictim}, 互撞 ${mutualCount}, 反向误判 ${playerAsAttacker}`);
  console.log(`  玩家撞静止敌车 ${ramTotal} 次: 判玩家撞人 ${ramPlayerAsAttacker}, 误判为敌车撞人 ${enemyAsAttacker2}`);

  if (total === 0) problems.push('撞击归属测试没有产生撞击');
  if (playerAsAttacker > 0) problems.push('AI 撞静止玩家时被误判成玩家撞人');
  if (total > 0 && enemyAsAttacker < total - mutualCount) problems.push('AI 撞静止玩家时归属判定不完整');
  if (ramTotal === 0) problems.push('玩家冲撞测试没有产生撞击');
  if (enemyAsAttacker2 > 0) problems.push('玩家撞静止敌车时被误判成敌车撞人');
}

/* ---------- K. 拼装车能开 ---------- */
{
  const bp = starterBlueprint();
  const info = analyze(bp);
  const spec = compile(bp, { id: 'player', name: '自造车', wheel: WHEEL });
  const p = createPhysics(RAPIER, { flat: true, playerSpec: spec });

  let maxSpeed = 0;
  let minUp = 1;
  let turned = 0;

  for (let i = 0; i < 240; i++) {
    stepPhysics(p, [{ steer: 0, throttle: 1, brake: false }]);
    maxSpeed = Math.max(maxSpeed, speedKmh(p.player.chassis));
    minUp = Math.min(minUp, upOf(p.player.chassis.rotation()));
  }

  const startYaw = yawOf(p.player.chassis.rotation());
  for (let i = 0; i < 120; i++) {
    stepPhysics(p, [{ steer: 0.8, throttle: 0.5, brake: false }]);
    minUp = Math.min(minUp, upOf(p.player.chassis.rotation()));
  }
  turned = Math.abs(((yawOf(p.player.chassis.rotation()) - startYaw) * 180) / Math.PI);

  const t = p.player.chassis.translation();

  console.log('\n=== K. 拼装车能开 ===');
  console.log(`  质量 ${info.mass.toFixed(0)}kg  格数 ${info.count}  轮子 ${info.wheels}`);
  console.log(`  最高时速 ${maxSpeed.toFixed(0)} km/h  转过 ${turned.toFixed(0)} 度  最小 upY ${minUp.toFixed(3)}`);
  console.log(`  终点 (${t.x.toFixed(1)}, ${t.y.toFixed(2)}, ${t.z.toFixed(1)})`);

  if (maxSpeed < 40) problems.push('拼装车加速明显弱于预设车');
  if (turned < 40) problems.push('拼装车转向失效');
  if (minUp < 0.85) problems.push('拼装车在平地转向时翻覆');
  if (t.y < -1) problems.push('拼装车掉穿地面');
}

console.log('\n=== 结论 ===');
console.log(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');
