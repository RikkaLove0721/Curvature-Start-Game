/*
 * 曲率机制的验收.
 *
 * 这个机制有三层, 分别要验:
 * 1. 状态机 (curvature.js): 充能只认速度, 启动有门槛, 耗尽自动结束并进过载;
 * 2. 手感 (physics): 曲率态下同样的打舵能转出大得多的航向变化, 而炮打不出去;
 * 3. 代价与收益 (physics + weapons): 车体持续掉血, 掠过的弹真的会偏.
 *
 * 运行: node test/curvature.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createBlueprint, placeCell, compile } from '../src/parts.js';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { CONFIG } from '../src/config.js';
import { WEAPONS } from '../src/guns.js';
import { createCurve, canStartCurve, stepCurve, bendVelocity } from '../src/curvature.js';
import { normalizeBindings } from '../src/power.js';

await RAPIER.init();

const IDLE = { steer: 0, throttle: 0, brake: false, fire: false, boost: false, curve: false };
const GO = { ...IDLE, throttle: 1 };
const TURN = { ...IDLE, throttle: 1, steer: 1 };
const problems = [];
const line = (s) => console.log(s);
const bad = (s) => problems.push(s);

function shell(paint) {
  const bp = createBlueprint();
  for (let x = -1; x <= 1; x++) for (let z = -2; z <= 2; z++) placeCell(bp, x, 0, z, 'frame');
  placeCell(bp, 0, 1, -1, 'engine');
  placeCell(bp, 0, 1, 2, 'seat', 0);
  placeCell(bp, 2, 0, 2, 'steer', 0, 's');
  placeCell(bp, -2, 0, 2, 'steer', 0, 's');
  placeCell(bp, 2, 0, -2, 'drive', 0, 's');
  placeCell(bp, -2, 0, -2, 'drive', 0, 's');
  if (paint) paint(bp);
  /* 出厂接线: 这里测的是曲率本身, 不是配对交互 */
  normalizeBindings(bp);
  return bp;
}

function world(bp, opts = {}) {
  return createPhysics(RAPIER, {
    playerSpec: compile(bp || shell(), { id: 'player' }),
    enemySpec: compile(shell(), { id: 'enemy' }),
    flat: true,
    barrels: false,
    ...opts,
  });
}

/* 航向角 (绕 Y 的偏航), 用来量化 转了多少 */
function yawOf(car) {
  const q = car.chassis.rotation();
  return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
}

/* ---------- A. 状态机 ---------- */
{
  line('\n=== A. 状态机 ===');
  const c = createCurve();
  if (c.charge !== 0 || c.active) bad('新车的曲率状态不是空的');

  /* 静止不充: 一百秒不动, 槽必须还是 0 */
  for (let i = 0; i < 100; i++) stepCurve(c, 0.1, { speed: 0, maxSpeed: 24, powered: true, hold: false });
  line(`  静止 10s 后充能 ${c.charge.toFixed(3)}`);
  if (c.charge > 0.001) bad('停着不动也在充能');

  /* 半速充能明显慢于满速 */
  const half = createCurve();
  const full = createCurve();
  for (let i = 0; i < 60; i++) {
    stepCurve(half, 0.1, { speed: 12, maxSpeed: 24, powered: true, hold: false });
    stepCurve(full, 0.1, { speed: 24, maxSpeed: 24, powered: true, hold: false });
  }
  line(`  6s 后 半速 ${half.charge.toFixed(2)} / 满速 ${full.charge.toFixed(2)}`);
  if (!(full.charge > half.charge * 2)) bad('半速充能没有被平方衰减拉开差距');

  /* 门槛: 不满就按不动 */
  const low = createCurve();
  low.charge = CONFIG.curve.minToStart * 0.5;
  const evLow = stepCurve(low, 0.02, { speed: 20, maxSpeed: 24, powered: true, hold: true });
  line(`  门槛 ${CONFIG.curve.minToStart} · 半格槽按下 → active ${low.active}`);
  if (low.active || evLow.started) bad('充能不足也启动成功了');

  /* 够门槛就能启动, 松手立刻退出并进过载 */
  const ok = createCurve();
  ok.charge = 1;
  if (!canStartCurve(ok)) bad('满槽却判定不能启动');
  const evOn = stepCurve(ok, 0.02, { speed: 20, maxSpeed: 24, powered: true, hold: true });
  if (!ok.active || !evOn.started) bad('满槽按下没有启动');
  stepCurve(ok, 0.02, { speed: 20, maxSpeed: 24, powered: true, hold: false });
  line(`  松手之后 active ${ok.active} 过载 ${ok.overload.toFixed(2)}s`);
  if (ok.active) bad('松手之后曲率态没有退出');
  if (!(ok.overload > 0)) bad('退出之后没有进过载');

  /* 耗尽也会结束 */
  const drain = createCurve();
  drain.charge = 0.6;
  stepCurve(drain, 0.02, { speed: 0, maxSpeed: 24, powered: true, hold: true });
  let guard = 0;
  while (drain.active && guard++ < 2000) {
    stepCurve(drain, 0.02, { speed: 0, maxSpeed: 24, powered: true, hold: true });
  }
  line(`  半格槽持续按住: ${(guard * 0.02).toFixed(2)}s 后耗尽`);
  if (drain.active) bad('充能耗尽之后曲率态没有结束');

  /* 角度弯曲的三角函数: 90 度应该把 +Z 转到 +X */
  const b = bendVelocity(0, 1, Math.PI / 2);
  line(`  速度 (0,1) 转 90° → (${b.x.toFixed(2)}, ${b.z.toFixed(2)})`);
  if (Math.abs(b.x - 1) > 0.001 || Math.abs(b.z) > 0.001) bad('bendVelocity 的旋转方向不对');
}

/* ---------- B. 转向: 曲率态能转出大得多的角 ---------- */
{
  line('\n=== B. 曲率转向 ===');

  const run = (useCurve) => {
    const p = world();
    /* 先跑到极速, 再开始打舵 */
    for (let i = 0; i < 240; i++) stepPhysics(p, [GO, IDLE]);
    if (useCurve) {
      p.player.curve.charge = 1;
      p.player.curve.active = true;
    }
    const y0 = yawOf(p.player);
    const input = { ...TURN, curve: useCurve };
    for (let i = 0; i < 72; i++) stepPhysics(p, [input, IDLE]);
    let d = Math.abs(yawOf(p.player) - y0);
    if (d > Math.PI) d = Math.PI * 2 - d;
    return { deg: (d * 180) / Math.PI, p };
  };

  const plain = run(false);
  const curved = run(true);
  line(`  正常转向 1.2s 转了 ${plain.deg.toFixed(0)}°`);
  line(`  曲率态 1.2s 转了 ${curved.deg.toFixed(0)}°`);
  if (!(curved.deg > plain.deg * 2)) bad('曲率态没有比正常转向明显更灵活');

  /* 低速不该能靠曲率原地打转 */
  const slow = world();
  slow.player.curve.charge = 1;
  slow.player.curve.active = true;
  const ys = yawOf(slow.player);
  for (let i = 0; i < 60; i++) stepPhysics(slow, [{ ...IDLE, steer: 1, curve: true }, IDLE]);
  let ds = Math.abs(yawOf(slow.player) - ys);
  if (ds > Math.PI) ds = Math.PI * 2 - ds;
  line(`  静止起步时曲率转向 ${((ds * 180) / Math.PI).toFixed(0)}° (应当接近 0)`);
  if (ds > 0.35) bad('低速时曲率仍在原地转车');
}

/* ---------- C. 代价: 炮闩锁死 / 车体掉血 / 油耗翻倍 ---------- */
{
  line('\n=== C. 代价 ===');
  const bp = shell((b) => placeCell(b, 0, 1, 3, 'gun', 0));
  const p = world(bp);
  p.player.curve.charge = 1;
  p.player.curve.active = true;

  const hp0 = p.player.parts.blocks.reduce((s, x) => s + (x.dead ? 0 : x.hp), 0);
  const fuel0 = p.player.fuel.value;
  for (let i = 0; i < 120; i++) stepPhysics(p, [{ ...GO, engines: [true], curve: true }, IDLE]);
  const hp1 = p.player.parts.blocks.reduce((s, x) => s + (x.dead ? 0 : x.hp), 0);
  const fuel1 = p.player.fuel.value;

  line(`  按住开火 2s: 打出去 ${p.player.stats.shots} 发 (应当 0)`);
  line(`  车体 ${hp0.toFixed(0)} → ${hp1.toFixed(0)} (掉 ${(hp0 - hp1).toFixed(0)})`);
  line(`  油量 ${fuel0.toFixed(0)} → ${fuel1.toFixed(0)}`);
  if (p.player.stats.shots !== 0) bad('曲率态里炮还能开火');
  if (!(hp0 - hp1 > 10)) bad('曲率态没有对车体造成可见的伤害');
  if (!(fuel0 - fuel1 > 5)) bad('曲率态没有额外烧油');

  /* 对手的车不该被这群自伤波及 */
  const ehp = p.enemy.parts.blocks.reduce((s, x) => s + (x.dead ? 0 : x.hp), 0);
  if (p.enemy.stats.taken !== 0) bad('曲率自伤打到对面车上去了');
  void ehp;

  /* 退出之后能恢复开火 */
  p.player.curve.active = false;
  p.player.curve.overload = 0;
  for (let i = 0; i < 120; i++) stepPhysics(p, [{ ...GO, engines: [true] }, IDLE]);
  line(`  退出后 2s: 打出去 ${p.player.stats.shots} 发`);
  if (p.player.stats.shots < 1) bad('退出曲率之后炮还是打不响');

  /* 过载: 同样一秒油门, 出力减半的车跑得更近 */
  const accel = (overload) => {
    const w = world();
    w.player.curve.overload = overload;
    const t0 = w.player.chassis.translation();
    for (let i = 0; i < 60; i++) stepPhysics(w, [GO, IDLE]);
    const t1 = w.player.chassis.translation();
    return Math.hypot(t1.x - t0.x, t1.z - t0.z);
  };
  const normal = accel(0);
  const tired = accel(CONFIG.curve.overloadSeconds);
  line(`  1s 起步: 正常 ${normal.toFixed(1)}m / 过载 ${tired.toFixed(1)}m`);
  if (!(tired < normal * 0.92)) bad('过载没有让引擎明显变弱');
}

/* ---------- D. 收益: 弹道被扭开 ---------- */
{
  line('\n=== D. 弹道透镜 ===');

  /*
   * 一台车停在原点, 一发穿甲弹从 -Z 方向飞过来, 瞄准线可以偏开一点.
   * 曲率关着时正中应该命中; 开着时应该被扭开.
   * 弹道是手搓的, 不走炮口 —— 这样只测透镜, 不掺散布与后坐力.
   *
   * 命中判据用 stats.taken 而不是车体血量: 曲率态自己也在掉结构血,
   * 用血量差会把 自伤 算成 挨打.
   */
  const shoot = (curving, offset = 0) => {
    const p = world();
    const target = p.player;
    if (curving) {
      target.curve.charge = 1;
      target.curve.active = true;
    }
    const t = target.chassis.translation();
    const def = WEAPONS.ap;
    p.projectiles.push({
      id: 9001,
      owner: p.enemy,
      type: def.type,
      weapon: def.key,
      def,
      x: t.x + offset,
      y: t.y + 0.15,
      z: t.z - 16,
      vx: 0,
      vy: 0,
      vz: def.speed,
      life: 2,
    });
    let dev = 0;
    for (let i = 0; i < 24; i++) {
      /* 目标车必须一直按住曲率: 状态机是 松手即停, 给 IDLE 会立刻退出 */
      stepPhysics(p, [{ ...IDLE, curve: !!curving }, IDLE]);
      const shot = p.projectiles[0];
      if (!shot) break;
      /* 偏离 原本那条直线 多少 */
      dev = Math.max(dev, Math.abs(shot.x - (t.x + offset)));
    }
    return { taken: target.stats.taken, dev };
  };

  const straight = shoot(false);
  const bent = shoot(true);
  const graze = shoot(true, 6.5);
  line(`  无曲率正中: 偏移 ${straight.dev.toFixed(2)}m  挨打 ${straight.taken.toFixed(0)}`);
  line(`  有曲率正中: 偏移 ${bent.dev.toFixed(2)}m  挨打 ${bent.taken.toFixed(0)}`);
  line(`  有曲率偏 6.5m 掠过（场外）: 偏移 ${graze.dev.toFixed(2)}m  挨打 ${graze.taken.toFixed(0)}`);

  if (!(straight.taken > 0)) bad('对照组都没打中, 这个测试没有意义');
  if (!(straight.dev < 0.2)) bad('没有曲率时弹道自己就歪了');
  if (!(bent.dev > straight.dev + 1.2)) bad('曲率场没有把弹道扭开');
  if (bent.taken > 0) bad('被扭开的弹还是打中了');
  /* 场只在车边一圈: 六米半外掠过的弹必须完全不受影响 */
  if (graze.dev > 0.2) bad('曲率场伸得太远, 整场弹道都不可信了');

  /* 把透镜关掉再打一次, 落点必须与 无曲率 一致 */
  const saved = CONFIG.curve.lensAccel;
  CONFIG.curve.lensAccel = 0;
  const off = shoot(true);
  CONFIG.curve.lensAccel = saved;
  line(`  曲率开着但透镜关: 偏移 ${off.dev.toFixed(2)}m  挨打 ${off.taken.toFixed(0)}`);
  if (off.dev > 0.05) bad('透镜关掉了弹道还在偏');
}

void CONFIG;

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');
process.exitCode = problems.length ? 1 : 0;
