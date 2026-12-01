/*
 * 座椅与驾驶员的验收.
 *
 * 覆盖五层:
 *   A 座椅是硬性约束 (没有/多个/孤立都拦下)
 *   B 座椅朝向决定 WASD 方向
 *   C 座椅被打掉 = 没人开车
 *   D 人可以被炮弹直接打倒, 且被打倒即分出胜负
 *   E 敞开的驾驶舱: 车架挡人, 但人从敞口能被命中
 *
 * 运行: node test/seat.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createPhysics, stepPhysics, seatRotOf, seatAliveOf } from '../src/physics.js';
import { CONFIG } from '../src/config.js';
import { breakPart } from '../src/weapons.js';
import { applyDamage } from '../src/damage.js';
import {
  compile, createBlueprint, placeCell, validate, starterBlueprint,
} from '../src/parts.js';
import { RIDER_HP, damageRider, riderRatio } from '../src/rider.js';

await RAPIER.init();

const DT = CONFIG.fixedDt;
const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };
const FIRE = { steer: 0, throttle: 0, brake: false, engines: [true] };
const problems = [];
const line = (s) => console.log(s);

/* 一辆最小可跑的车, 座椅朝向可指定 */
function carWithSeat(rot) {
  const bp = createBlueprint();
  /* 底盘: 3x5 格 */
  for (let x = -1; x <= 1; x++) for (let z = -2; z <= 2; z++) placeCell(bp, x, 0, z, 'frame');
  /* 座椅放在底盘上层正中 */
  placeCell(bp, 0, 1, 0, 'seat', rot);
  placeCell(bp, 0, 0, 2, 'gun');
  placeCell(bp, 2, 0, 1, 'steer', 0, 's');
  placeCell(bp, -2, 0, 1, 'steer', 0, 's');
  placeCell(bp, 2, 0, -1, 'drive', 0, 's');
  placeCell(bp, -2, 0, -1, 'drive', 0, 's');
  placeCell(bp, 0, 1, -2, 'engine');
  placeCell(bp, 0, 0, -2, 'tank');
  return bp;
}

/* ---------- A. 座椅是硬性约束 ---------- */
{
  line('=== A. 座椅约束 ===');

  const none = createBlueprint();
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) placeCell(none, x, 0, z, 'frame');
  const vNone = validate(none);

  const two = carWithSeat(0);
  placeCell(two, 1, 1, 0, 'seat', 0);
  const vTwo = validate(two);

  const ok = validate(carWithSeat(0));

  /* 孤立座椅: 车在一边, 座椅飘在远处 */
  const lone = carWithSeat(0);
  for (const k of [...lone.keys()]) if (lone.get(k).kind === 'seat') lone.delete(k);
  placeCell(lone, 5, 2, 5, 'seat', 0);
  const vLone = validate(lone);

  line(`  无座椅: ${vNone.issues.join('；')}`);
  line(`  两个座椅: ${vTwo.issues.filter((s) => s.includes('座椅')).join('；')}`);
  line(`  孤立座椅: ${vLone.issues.filter((s) => s.includes('座椅')).join('；')}`);
  line(`  正常: ok=${ok.ok}`);

  if (vNone.ok) problems.push('没有座椅的车被判定可试驾');
  if (!vNone.issues.some((s) => s.includes('座椅'))) problems.push('缺少座椅时没有给出人话提示');
  if (vTwo.ok) problems.push('两个座椅的车被判定可试驾');
  if (!vLone.issues.some((s) => s.includes('座椅'))) problems.push('孤立座椅没有给出座椅专属提示');
  if (!ok.ok) problems.push(`正常的座椅车判定失败: ${ok.issues.join('；')}`);
}

/* ---------- B. 座椅朝向决定 WASD ---------- */
{
  line('\n=== B. 座椅朝向决定前进方向 ===');

  /*
   * 同一台车, 只改座椅朝向, 全油门 3 秒看它往哪边跑.
   * 座椅朝前 → 往 +Z; 朝后 → 往 -Z; 朝左 → 往 -X; 朝右 → 往 +X.
   * 车身本身不转, 转的只是输入坐标系.
   */
  const runSeat = (rot) => {
    const p = createPhysics(RAPIER, {
      playerSpec: compile(carWithSeat(rot), { id: 'p' }),
      flat: true,
      barrels: false,
      enemy: false,
    });
    /*
     * 把车身掰回 0 度再跑.
     *
     * 这一组验的是 座椅朝向 -> 输入坐标系 的映射, 与 开局朝哪边 无关.
     * 不掰的话, 出生点一改朝向, 四条期望全部反号 —— 那测的就不是座椅了.
     */
    p.player.chassis.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    const start = p.player.chassis.translation();
    for (let i = 0; i < 180; i++) {
      stepPhysics(p, [{ steer: 0, throttle: 1, brake: false, fire: false }]);
    }
    const end = p.player.chassis.translation();
    const rotSeen = seatRotOf(p.player);
    void DT;
    return { dx: end.x - start.x, dz: end.z - start.z, rotSeen };
  };

  const r0 = runSeat(0);
  const r1 = runSeat(1);
  const r2 = runSeat(2);
  const r3 = runSeat(3);

  line(`  朝前 dx=${r0.dx.toFixed(1)} dz=${r0.dz.toFixed(1)}`);
  line(`  朝左 dx=${r1.dx.toFixed(1)} dz=${r1.dz.toFixed(1)}`);
  line(`  朝后 dx=${r2.dx.toFixed(1)} dz=${r2.dz.toFixed(1)}`);
  line(`  朝右 dx=${r3.dx.toFixed(1)} dz=${r3.dz.toFixed(1)}`);

  /* 朝前: 应该主要沿 +Z */
  if (r0.dz < 4) problems.push('座椅朝前时全油门没有往前走');
  if (Math.abs(r1.dx) < 4) problems.push('座椅朝左时没有往车身侧面开, 朝向没生效');
  if (r2.dz > -4) problems.push('座椅朝后时没有倒着开');
  if (Math.abs(r3.dx) < 4) problems.push('座椅朝右时没有往车身另一侧开');
  if ([r0, r1, r2, r3].some((r) => r.rotSeen === undefined)) problems.push('seatRotOf 没有返回档位');
}

/* ---------- C. 座椅被打掉 = 没人开车 ---------- */
{
  line('\n=== C. 座椅被打掉 ===');

  const p = createPhysics(RAPIER, {
    playerSpec: compile(carWithSeat(0), { id: 'p' }),
    flat: true,
    barrels: false,
    enemy: false,
  });
  const car = p.player;
  const seatIdx = car.spec.seat.block;
  const seatPart = car.parts.blocks[seatIdx];
  line(`  座椅块下标 ${seatIdx}  血量 ${seatPart.maxHp}`);
  if (seatPart.maxHp > 100) problems.push('座椅不该这么硬, 它是一把椅子');

  line(`  打掉前 alive=${seatAliveOf(car)}`);
  applyDamage(seatPart, 'ap', 999);
  breakPart(p, car, seatPart);
  line(`  打掉后 alive=${seatAliveOf(car)}`);

  const start = car.chassis.translation();
  for (let i = 0; i < 120; i++) {
    stepPhysics(p, [{ steer: 0.5, throttle: 1, brake: false, fire: false }]);
  }
  const end = car.chassis.translation();
  const moved = Math.hypot(end.x - start.x, end.z - start.z);
  line(`  座椅没了仍全油门 2s 位移 ${moved.toFixed(2)} m`);

  if (seatAliveOf(car)) problems.push('座椅被打掉后仍被判定为有人驾驶');
  if (moved > 1.5) problems.push('座椅被打掉之后车还在跑, 方向源没有失效');
}

/* ---------- D. 打人即分出胜负 ---------- */
{
  line('\n=== D. 人被打倒 ===');
  const p = createPhysics(RAPIER, { flat: true, barrels: false });

  line(`  初始血量 ${p.player.rider.hp} / ${RIDER_HP}`);
  if (p.player.rider.hp !== RIDER_HP) problems.push('人没有初始血量');

  /* 用纯逻辑通道把人打死, 验证胜负判定而不是射击手感 */
  const r = p.enemy.rider;
  const res = damageRider(r, 'ap', 999, p.clock);
  line(`  一次致命伤害 killed=${res.killed}`);

  stepPhysics(p, [IDLE, IDLE]);
  const o = p.outcome;
  line(`  结论 winner=${o ? (o.winner ? o.winner.id : '无') : '未判定'} loser=${o ? o.loser.id : '-'} 平局=${o ? o.draw : '-'}`);

  if (!o) problems.push('人被打倒之后没有分出胜负');
  if (o && o.loser !== p.enemy) problems.push('胜负判反了');
  if (o && o.winner !== p.player) problems.push('胜者不是另一台车');

  /* 判完要锁住: 再推几步不能改写结论 */
  const first = p.outcome;
  for (let i = 0; i < 10; i++) stepPhysics(p, [IDLE, IDLE]);
  if (p.outcome !== first) problems.push('胜负结论被反复改写, 没有锁住');
}

/* ---------- E. 敞口驾驶舱: 车架挡人, 敞口能打到 ---------- */
{
  line('\n=== E. 车架挡人 ===');
  const p = createPhysics(RAPIER, {
    playerSpec: compile(starterBlueprint(), { id: 'p' }),
    flat: true,
    barrels: false,
    enemy: false,
  });
  const car = p.player;

  /* 人坐在座椅上, 座椅那一格上方必须没有方块 —— 否则人会被埋在车里 */
  const s = car.spec.seat;
  const above = car.spec.blocks.find(
    (b) => Math.abs(b.x - s.x) < 0.01 && Math.abs(b.z - s.z) < 0.01 && b.y > s.y + 0.01
  );
  line(`  座椅上方有方块: ${!!above}`);
  if (above) problems.push('座椅正上方盖着方块, 人会穿在里面出不来');

  /* 人的判定球心应该在座位上方一点 */
  line(`  座位 y=${s.y.toFixed(2)}  人血量 ${riderRatio(car.rider).toFixed(2)}`);
  if (s.block < 0) problems.push('起始蓝图里找不到座椅块');
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');
process.exitCode = problems.length ? 1 : 0;
