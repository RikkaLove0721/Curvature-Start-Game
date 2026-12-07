/*
 * 原地复位的验收.
 *
 * 覆盖四层:
 *   A 翻车之后能扶正: 位置不动, 朝向回到原本的车头方向
 *   B 油 / 弹药 / 血量 / 零件损伤 / 出生点 一概不变
 *   C 没翻车时按 R 什么都不做 (不能变成一脚免费的急刹)
 *   D 车已经炸了就不再扶
 *   E 两秒前摇 + 两秒后摇: 前摇不扶正, 后摇锁油门, 连按不重开计时
 *
 * 运行: node test/upright.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createPhysics, stepPhysics, uprightCar, requestUpright } from '../src/physics.js';
import { CONFIG } from '../src/config.js';
import { compile, starterBlueprint } from '../src/parts.js';

await RAPIER.init();

const IDLE = { steer: 0, throttle: 0, brake: false, engines: [false] };
const problems = [];
const line = (s) => console.log(s);
const bad = (s) => problems.push(s);

/* 车顶朝上的世界 Y 分量, 与 physics 里那条判据同一口径 */
function upY(q) {
  return 1 - 2 * (q.x * q.x + q.z * q.z);
}
function yawOf(q) {
  return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.x * q.x + q.y * q.y));
}

function makeCar() {
  const p = createPhysics(RAPIER, {
    playerSpec: compile(starterBlueprint(), { id: 'p' }),
    flat: true,
    barrels: false,
    enemy: false,
  });
  for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE]);
  return p;
}

/*
 * 侧滚一百八十度 (绕车身 Z 轴), 同时带一个偏航.
 * 这一种翻法和实战里被炮弹掀翻最接近: 车顶朝下, 车头方向不变.
 * q = (sin(yaw/2), 0, cos(yaw/2), 0)
 */
function flip(p, car, yaw) {
  const h = yaw / 2;
  car.chassis.setRotation({ x: Math.sin(h), y: 0, z: Math.cos(h), w: 0 }, true);
  void p;
}

/* ---------- A. 翻车 → 原地扶正 ---------- */
{
  line('=== A. 原地扶正 ===');
  const p = makeCar();
  const car = p.player;
  const yaw0 = 0.6;
  car.chassis.setRotation(
    { x: 0, y: Math.sin(yaw0 / 2), z: 0, w: Math.cos(yaw0 / 2) },
    true
  );
  for (let i = 0; i < 10; i++) stepPhysics(p, [IDLE]);
  const before = car.chassis.translation();
  flip(p, car, yaw0);
  car.chassis.setLinvel({ x: 2.5, y: 1.2, z: -1.5 }, true);
  car.chassis.setAngvel({ x: 0.4, y: 1.8, z: 0.9 }, true);

  line(`  复位前 up=${upY(car.chassis.rotation()).toFixed(2)}`);
  const ok = uprightCar(car, p);
  const after = car.chassis.translation();
  const up = upY(car.chassis.rotation());
  const yaw = yawOf(car.chassis.rotation());
  const lv = car.chassis.linvel();
  const av = car.chassis.angvel();
  line(`  复位后 up=${up.toFixed(3)}  yaw=${yaw.toFixed(2)} (期望 ${yaw0.toFixed(2)})`);
  line(`  位置 x ${before.x.toFixed(3)} → ${after.x.toFixed(3)}, z ${before.z.toFixed(3)} → ${after.z.toFixed(3)}`);

  if (!ok) bad('翻车之后 uprightCar 没有动作');
  if (up < 0.999) bad('复位之后车身没有正过来');
  if (Math.abs(after.x - before.x) > 1e-4 || Math.abs(after.z - before.z) > 1e-4) {
    bad('复位挪动了车的位置, 不是原地复位');
  }
  if (Math.abs(yaw - yaw0) > 1e-3) bad(`复位之后车头方向变了: ${yaw.toFixed(3)} vs ${yaw0.toFixed(3)}`);
  if (Math.hypot(lv.x, lv.y, lv.z) > 1e-6) bad('复位没有清掉线速度');
  if (Math.hypot(av.x, av.y, av.z) > 1e-6) bad('复位没有清掉角速度');

  const ground = p.terrain.heightAt(after.x, after.z);
  const ride = car.spec.rideHeight || 0;
  line(`  离地高度 y=${after.y.toFixed(2)}  地面 ${ground.toFixed(2)}  悬挂 ${ride.toFixed(2)}`);
  if (after.y < ground + ride - 1e-3) bad('复位之后车架被塞进地面');

  /* 扶正之后还能开: 全油门一秒半, 至少要走出两米 */
  const s0 = car.chassis.translation();
  for (let i = 0; i < 90; i++) stepPhysics(p, [{ ...IDLE, throttle: 1 }]);
  const s1 = car.chassis.translation();
  const moved = Math.hypot(s1.x - s0.x, s1.z - s0.z);
  line(`  扶正后全油门 1.5s 位移 ${moved.toFixed(2)} m`);
  if (moved < 2) bad('复位之后车开不动');
}

/* ---------- B. 各种状态不变 ---------- */
{
  line('\n=== B. 状态不变 ===');
  const p = makeCar();
  const car = p.player;

  car.fuel.value = 9.5;
  car.rider.hp = 40;
  const part = car.parts.blocks.find((b) => b.maxHp > 100) || car.parts.blocks[0];
  part.hp = part.maxHp * 0.37;
  const slot = car.weapon && car.weapon.slots[0];
  if (slot) slot.ammo = 3;
  const spawnBefore = { ...car.spawn };
  const partsBefore = car.parts.blocks.map((b) => b.hp);
  const shots = car.stats.shots;

  flip(p, car, 0.2);
  const ok = uprightCar(car, p);

  line(`  ok=${ok}  油 ${car.fuel.value}  人血 ${car.rider.hp}  弹药 ${slot ? slot.ammo : '-'}`);
  if (!ok) bad('第二组翻车没有扶正');
  if (car.fuel.value !== 9.5) bad('复位改动了油量');
  if (car.rider.hp !== 40) bad('复位改动了驾驶员血量');
  if (slot && slot.ammo !== 3) bad('复位改动了弹药');
  if (car.spawn.x !== spawnBefore.x || car.spawn.y !== spawnBefore.y || car.spawn.z !== spawnBefore.z) {
    bad('复位改动了出生点');
  }
  if (car.stats.shots !== shots) bad('复位改动了统计');
  const hpSame = car.parts.blocks.every((b, i) => b.hp === partsBefore[i]);
  if (!hpSame) bad('复位改动了零件血量');
}

/* ---------- C. 没翻车时不动作 ---------- */
{
  line('\n=== C. 正立时按 R ===');
  const p = makeCar();
  const car = p.player;
  const before = car.chassis.translation();
  car.chassis.setLinvel({ x: 3, y: 0, z: 2 }, true);
  const ok = uprightCar(car, p);
  const after = car.chassis.translation();
  const lv = car.chassis.linvel();
  line(`  ok=${ok}  速度 (${lv.x.toFixed(1)}, ${lv.z.toFixed(1)})`);
  if (ok) bad('车没翻也执行了复位');
  if (Math.hypot(after.x - before.x, after.z - before.z) > 1e-6) bad('没翻车时复位挪动了车');
  if (Math.abs(lv.x - 3) > 1e-6 || Math.abs(lv.z - 2) > 1e-6) bad('没翻车时复位清了速度, 变成免费急刹');
}

/* ---------- D. 车已经炸了 ---------- */
{
  line('\n=== D. 残骸不扶 ===');
  const p = makeCar();
  const car = p.player;
  flip(p, car, 0);
  car.blown = true;
  car.wrecked = true;
  const ok = uprightCar(car, p);
  line(`  ok=${ok}  up=${upY(car.chassis.rotation()).toFixed(2)}`);
  if (ok) bad('已经炸掉的车还被扶正了');
}

/* ---------- E. 两秒前摇 + 两秒后摇 ---------- */
{
  line('\n=== E. 前摇后摇 ===');
  const p = makeCar();
  const car = p.player;
  flip(p, car, 0.3);

  const started = requestUpright(car, p);
  line(`  按 R: started=${started} phase=${car.uprightPhase} timer=${car.uprightTimer}`);
  if (!started) bad('翻车之后按 R 没有进入前摇');
  if (car.uprightPhase !== 'windup') bad('按 R 之后不是前摇阶段');
  if (Math.abs(car.uprightTimer - CONFIG.reset.windup) > 1e-6) bad('前摇不是两秒');
  const again = requestUpright(car, p);
  line(`  前摇中再按 R: ${again} timer=${car.uprightTimer}`);
  if (again) bad('连按 R 把前摇重开了');
  if (Math.abs(car.uprightTimer - CONFIG.reset.windup) > 1e-6) bad('连按 R 刷新了前摇计时');

  /* 前摇 1.9 秒: 车还躺着, 也不该被 throttle 开走 */
  let steps = Math.round((CONFIG.reset.windup - 0.1) / CONFIG.fixedDt);
  for (let i = 0; i < steps; i++) stepPhysics(p, [{ ...IDLE, throttle: 1 }]);
  line(`  前摇 ${(steps * CONFIG.fixedDt).toFixed(2)}s: up=${upY(car.chassis.rotation()).toFixed(2)} phase=${car.uprightPhase}`);
  if (car.uprightPhase !== 'windup') bad('前摇还没走完就扶正了');
  if (upY(car.chassis.rotation()) > 0.5) bad('前摇期间车身已经自己正过来了');

  /* 补满前摇: 扶正, 进入后摇 */
  for (let i = 0; i < 8; i++) stepPhysics(p, [{ ...IDLE, throttle: 1 }]);
  line(`  前摇结束: up=${upY(car.chassis.rotation()).toFixed(3)} phase=${car.uprightPhase} timer=${car.uprightTimer.toFixed(2)}`);
  if (upY(car.chassis.rotation()) < 0.999) bad('前摇结束没有扶正');
  if (car.uprightPhase !== 'recover') bad('扶正之后没有进入后摇');

  /* 后摇一秒: 全油门也不动 */
  const r0 = car.chassis.translation();
  steps = Math.round(1.0 / CONFIG.fixedDt);
  for (let i = 0; i < steps; i++) stepPhysics(p, [{ ...IDLE, throttle: 1 }]);
  const r1 = car.chassis.translation();
  const moved = Math.hypot(r1.x - r0.x, r1.z - r0.z);
  line(`  后摇 1.0s 全油门位移 ${moved.toFixed(3)} m`);
  if (car.uprightPhase !== 'recover') bad('后摇一秒就结束了');
  if (moved > 0.25) bad('后摇期间油门没有被锁');

  /* 走完后摇: 操控交还, 车能开走 */
  for (let i = 0; i < 75; i++) stepPhysics(p, [{ ...IDLE, throttle: 1 }]);
  if (car.uprightPhase) bad('后摇走完没有解除锁定');
  const s0 = car.chassis.translation();
  for (let i = 0; i < 90; i++) stepPhysics(p, [{ ...IDLE, throttle: 1 }]);
  const s1 = car.chassis.translation();
  const moved2 = Math.hypot(s1.x - s0.x, s1.z - s0.z);
  line(`  后摇结束再全油门 1.5s 位移 ${moved2.toFixed(2)} m`);
  if (moved2 < 2) bad('后摇结束之后车开不动');
}

/* ---------- F. 侧躺但没完全底朝天也能按 R ---------- */
{
  line('\n=== F. 侧躺门限 ===');
  const tilt = (car, deg) => {
    const h = (deg * Math.PI) / 180 / 2;
    car.chassis.setRotation({ x: 0, y: 0, z: Math.sin(h), w: Math.cos(h) }, true);
  };

  const p1 = makeCar();
  tilt(p1.player, 50);
  const ok50 = requestUpright(p1.player, p1);
  line(`  侧倾 50 度: up=${upY(p1.player.chassis.rotation()).toFixed(2)} 按 R=${ok50}`);
  if (!ok50) bad('侧倾 50 度已经卡住, 按 R 却不认');

  const p2 = makeCar();
  tilt(p2.player, 30);
  const ok30 = requestUpright(p2.player, p2);
  line(`  侧倾 30 度: up=${upY(p2.player.chassis.rotation()).toFixed(2)} 按 R=${ok30}`);
  if (ok30) bad('侧倾 30 度还正常行驶, 不该白给一次复位');
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');
process.exitCode = problems.length ? 1 : 0;
