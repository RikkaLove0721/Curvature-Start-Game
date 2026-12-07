/*
 * AI 战斗验收: 还手, 人格, 难度, 失能后的行为改变.
 *
 * M5 的三条验收各自对应这里的若干段:
 * - 人格可识别  -> D 段, 三种站位的稳态距离必须落进互不重叠的区间
 * - 难度只动三个旋钮 -> A 段, 结构上直接检查配置的键集合
 * - 失能后改行为 -> E 段, 轮子掉光之后不许再跑, 但炮还得响
 *
 * 运行: node test/ai.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { AIDriver, yawOf, upOf } from '../src/ai.js';
import { CONFIG, DIFFICULTY, PERSONALITIES } from '../src/config.js';
import { enemyPreset } from '../src/vehicle-spec.js';
import { compileEnemy, enemyCarKey, enemyBlueprint, ENEMY_KEYS } from '../src/enemy-cars.js';
import { gunsOf } from '../src/powertrain.js';
import { compile } from '../src/parts.js';

await RAPIER.init();

const DT = CONFIG.fixedDt;
const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };
const problems = [];

function line(t) {
  console.log(t);
}

function gap(a, b) {
  const p = a.translation();
  const q = b.translation();
  return Math.hypot(p.x - q.x, p.z - q.z);
}

/* 建一个干净的场地, 可选替换敌方预设车 */
function arena(difficulty = 'normal') {
  return createPhysics(RAPIER, {
    flat: true,
    enemySpec: enemyPreset(DIFFICULTY[difficulty].car),
  });
}

/*
 * 跑一段战斗. 返回开火数, 命中数, 末段平均距离与位移.
 *
 * 玩家一律不动: 这一套检查的是 AI 自己会不会打, 混进玩家操作只会让
 * 失败原因变得不可归因.
 */
function fight(p, ai, steps, opts = {}) {
  /*
   * 玩家默认完全不动. 但 被撞飞 这件事会污染距离判据:
   * 一台很重的敌方车撞上来, 静止的靶车会被推出上百米, 于是
   * 末段距离 变成 玩家飞了多远, 而不是 AI 压不压得住距离.
   * 需要测距离的段落传 playerInput: 手刹, 与真实玩家被撞后的第一反应一致.
   */
  const playerInput = opts.playerInput || IDLE;
  const total = () => p.enemy.weapon.slots.reduce((s, x) => s + x.ammo, 0);
  const gunTotal = () => p.enemy.weapon.slots
    .filter((x) => x.weapon !== 'shield')
    .reduce((s, x) => s + x.ammo, 0);
  const start = p.enemy.chassis.translation();
  let hits = 0;
  let selfHits = 0;
  let fired = 0;
  let gunShots = 0;
  let shieldFrames = 0;
  let prevAmmo = total();
  let prevGun = gunTotal();
  let closest = Infinity;
  const tail = [];

  for (let i = 0; i < steps; i++) {
    const inp = ai.update(DT);
    stepPhysics(p, [playerInput, inp]);
    for (const ev of p.pendingHits) {
      if (ev.car === p.enemy) selfHits++;
      else if (ev.car === p.player && !ev.splash) hits++;
    }
    p.pendingHits.length = 0;

    const sum = total();
    if (sum < prevAmmo) fired += prevAmmo - sum;
    prevAmmo = sum;

    /*
     * 护盾的能量也算 弹药, 直接拿总弹药差 会把 撑盾 记成 开炮.
     * 要分别看 火炮真的打了几发, 与 盾真的开了几帧.
     */
    const gunSum = gunTotal();
    if (gunSum < prevGun) gunShots += prevGun - gunSum;
    prevGun = gunSum;
    if (p.enemy.shield && p.enemy.shield.active) shieldFrames++;

    if (opts.killGun && i === 0) for (const b of p.enemy.parts.blocks) if (b.slot === 'gun') b.dead = true;

    const d = gap(p.enemy.chassis, p.player.chassis);
    if (d < closest) closest = d;
    if (i >= steps - 240) tail.push(d);
  }

  const end = p.enemy.chassis.translation();
  return {
    fired,
    gunShots,
    shieldFrames,
    hits,
    selfHits,
    ammo: p.enemy.weapon.slots.map((s) => `${s.weapon}:${s.ammo}`).join(' '),
    kept: tail.reduce((s, v) => s + v, 0) / Math.max(1, tail.length),
    closest,
    moved: Math.hypot(end.x - start.x, end.z - start.z),
  };
}

/* ---------- A. 难度旋钮与三档结构 ---------- */
{
  const allowed = ['key', 'name', 'car', 'spread', 'reactDelay', 'passive'];
  const levels = ['dummy', 'normal', 'master'];
  line('\n=== A. 难度三档: 木桩 / 普通 / 大师 ===');

  for (const k of levels) {
    const d = DIFFICULTY[k];
    const extra = Object.keys(d).filter((x) => !allowed.includes(x));
    line(
      `  ${k.padEnd(7)} 极速 ${d.car.maxSpeed}  每轮力 ${d.car.forcePerWheel}  散布 ${d.spread}  延迟 ${d.reactDelay}s`
    );
    if (extra.length) problems.push(`难度 ${k} 出现了额外旋钮: ${extra.join(',')}`);
  }

  const e = DIFFICULTY.dummy;
  const n = DIFFICULTY.normal;
  const h = DIFFICULTY.master;
  if (!(e.spread > n.spread && n.spread > h.spread)) problems.push('准头没有随难度单调变好');
  if (!(e.reactDelay > n.reactDelay && n.reactDelay > h.reactDelay)) problems.push('反应延迟没有随难度单调变短');
  if (!(e.car.maxSpeed < n.car.maxSpeed && n.car.maxSpeed < h.car.maxSpeed)) {
    problems.push('预设车没有随难度单调变强');
  }
  /* 木桩必须是真木桩, 大师必须真的加生命与攻击 */
  if (!e.passive) problems.push('木桩档没有标记为 passive');
  if (!(h.car.partHpScale > 1 && h.car.riderHpScale > 1 && h.car.damageScale > 1)) {
    problems.push('大师档没有把 生命 / 驾驶员血量 / 攻击力 抬起来');
  }
  if (!(n.spread < 0.08 && n.reactDelay < 0.32)) problems.push('普通档没有比改造前更强');

  /* 配置写了不等于真的装上了: 建三台车出来称一下 */
  const mass = {};
  for (const k of levels) {
    const p = arena(k);
    mass[k] = p.enemy.chassis.mass();
    p.world.free();
  }
  line(`  敌车质量 ${levels.map((k) => `${k} ${mass[k].toFixed(0)}kg`).join('   ')}`);
  if (!(mass.dummy < mass.normal && mass.normal < mass.master)) {
    problems.push('难度档位没有真正装到敌车上');
  }
}

/* ---------- B. AI 会还手 ---------- */
{
  const p = arena('normal');
  const ai = new AIDriver(p.enemy, p.player, { personality: 'skirmisher', difficulty: 'normal' });
  const r = fight(p, ai, 1200);

  line('\n=== B. AI 还手 ===');
  line(`  20s 开火 ${r.fired} 发  命中玩家 ${r.hits} 发  误伤自己 ${r.selfHits} 次`);
  line(`  剩余弹药 ${JSON.stringify(r.ammo)}`);

  if (r.fired <= 0) problems.push('AI 一发都没打');
  if (r.hits <= 0) problems.push('AI 打出去的炮弹一发没中');
  if (r.selfHits > 0) problems.push('AI 打到了自己');
}

/* ---------- C. 炮打烂了就哑火 ---------- */
{
  const p = arena('normal');
  const ai = new AIDriver(p.enemy, p.player, { personality: 'skirmisher', difficulty: 'normal' });
  for (const b of p.enemy.parts.blocks) if (b.slot === 'gun') b.dead = true;
  const r = fight(p, ai, 900);

  line('\n=== C. 炮被打烂 ===');
  line(`  存活炮数 ${gunsOf(p.enemy)}  开火 ${r.fired} 发  弹药 ${JSON.stringify(r.ammo)}`);

  if (gunsOf(p.enemy) !== 0) problems.push('测试没有把炮全部打掉');
  if (r.fired !== 0) problems.push('炮已全部摧毁却还在开火');
}

/* ---------- D. 三种人格的站位互不重叠 ---------- */
{
  line('\n=== D. 三种人格的站位 ===');
  /*
   * 撞角人格的判据不能只看平均距离.
   *
   * 它的稳态是 冲上去撞开, 被反弹推出去, 再冲 的循环, 于是末段距离在
   * 4 到 10 米之间来回摆, 平均值只是这个循环的中点. 只卡平均值会惩罚
   * 一个其实工作正常的循环; 真正该问的是 它到底有没有贴到过身上.
   *
   * 所以撞角看两件事: 最近必须贴到 4 米内, 平均不超过 10.
   * 另外两种人格是围绕某个距离保持, 平均值本身就是判据.
   */
  const expect = { brawler: [0, 10], skirmisher: [7, 14], gunner: [15, 27] };
  const closestOf = {};

  for (const key of Object.keys(PERSONALITIES)) {
    let sum = 0;
    let near = Infinity;
    const runs = 3;
    for (let i = 0; i < runs; i++) {
      const p = arena('normal');
      const ai = new AIDriver(p.enemy, p.player, { personality: key, difficulty: 'normal' });
      const r = fight(p, ai, 1800);
      sum += r.kept;
      near = Math.min(near, r.closest);
    }
    const kept = sum / runs;
    closestOf[key] = near;
    const [lo, hi] = expect[key];
    line(`  ${key.padEnd(11)} 平均 ${kept.toFixed(1)}m  最近 ${near.toFixed(1)}m  期望 ${lo}~${hi}m`);
    if (kept < lo || kept > hi) problems.push(`${key} 的平均距离 ${kept.toFixed(1)} 不在 ${lo}~${hi}`);
    if (key === 'brawler' && near > 4) problems.push(`撞角没有真的贴上对手 (最近 ${near.toFixed(1)}m)`);
  }

  /* 人格可识别的最低要求: 撞角必须比绕猎贴得更近 */
  if (!(closestOf.brawler < closestOf.skirmisher)) {
    problems.push('撞角的最近距离没有小于绕猎, 两种人格分不出来');
  }
}

/* ---------- E. 失能之后改变行为 ---------- */
{
  const p = arena('normal');
  const ai = new AIDriver(p.enemy, p.player, { personality: 'skirmisher', difficulty: 'normal' });

  /* 先让它打一会儿, 车头已经咬住玩家, 这样 还能不能开枪 才有意义 */
  fight(p, ai, 600);

  /*
   * 把玩家搬到敌方正前方十米.
   *
   * 没有轮子的车拐不了弯, 炮口就是车头, 于是它只可能打到射界里的东西.
   * 要验证 失能之后还会还击, 就必须保证目标在射界里 ——
   * 否则测的是 运气 而不是行为.
   */
  const e = p.enemy.chassis.translation();
  const yaw = yawOf(p.enemy.chassis.rotation());
  p.player.chassis.setTranslation(
    { x: e.x + Math.sin(yaw) * 10, y: e.y, z: e.z + Math.cos(yaw) * 10 },
    true
  );
  p.player.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);

  for (const w of p.enemy.parts.wheels) w.dead = true;

  /*
   * 关掉制弹机再记开火数.
   * 制弹机每秒补弹药, 与 0.85 秒冷却的炮打出去的速度差不多,
   * 不关的话 末弹药减初弹药 会被补弹抵消, 甚至变成负数,
   * 读出来像 没开火, 其实每一秒都在响.
   */
  p.enemy.makerBaseline = 0;
  for (const s of p.enemy.weapon.slots) s.makers = 0;

  const ammoSum = () => p.enemy.weapon.slots.reduce((s, x) => s + x.ammo, 0);
  const before = ammoSum();
  let tailFrom = null;
  let drift = 0;
  for (let i = 0; i < 420; i++) {
    stepPhysics(p, [IDLE, ai.update(DT)]);
    p.pendingHits.length = 0;
    const t = p.enemy.chassis.translation();
    if (i === 360) tailFrom = { x: t.x, z: t.z };
    if (tailFrom) drift = Math.hypot(t.x - tailFrom.x, t.z - tailFrom.z);
  }

  const firedAfter = before - ammoSum();
  const v = p.enemy.chassis.linvel();

  line('\n=== E. 轮子全掉之后 ===');
  line(`  姿态 ${ai.stance}  末段 1s 位移 ${drift.toFixed(2)}m  失能后开火 ${firedAfter} 发`);
  line(`  末速度 ${Math.hypot(v.x, v.z).toFixed(2)} m/s`);

  if (ai.stance !== 'wounded') problems.push('轮子全掉之后姿态没有切到 wounded');
  if (drift > 1.5) problems.push(`轮子全掉之后还在跑, 末段 1s 位移 ${drift.toFixed(1)}m`);
  if (firedAfter <= 0) problems.push('失能之后完全不会还击, 又变回木桩了');
}

/* ---------- F. 打空弹药就停火 ---------- */
{
  const p = arena('normal');
  const ai = new AIDriver(p.enemy, p.player, { personality: 'gunner', difficulty: 'master' });
  for (const s of p.enemy.weapon.slots) s.ammo = 0;
  /*
   * 关掉制弹机再测.
   *
   * 敌方预设车默认带一台等效制弹机 (见 physics.createPhysics), 否则
   * 打空弹的对手只会绕着玩家干瞪眼. 但这一节要验的是 弹药为零 → 停火,
   * 于是先把它关掉, 否则 0.85 发每秒 会在一秒多之后把弹药补回来.
   */
  p.enemy.makerBaseline = 0;
  for (const s of p.enemy.weapon.slots) s.makers = 0;
  const r = fight(p, ai, 600);

  line('\n=== F. 弹药打空 ===');
  line(`  开火 ${r.fired} 发  场上弹丸 ${p.projectiles.length} 发`);

  if (r.fired !== 0) problems.push('弹药为零却还在开火');
}

/* ---------- G. 三台敌方车都能开能打 ---------- */
{
  line('\n=== G. 敌方车实战 (蓝图编译) ===');
  /*
   * 敌方从一张写死的预设换成了三台拼装车, 于是必须确认:
   * 每台都能开起来, 都能开火, 都不会在急弯翻车, 都能把距离压到射程内.
   *
   * 这几条以前不成立过一次: 铁猎手是长轴距双引擎, 一局里只开了一炮
   * (AI 的油门跟不上它的加速度, 距离从 18 米涨到 52 米); 游荡者第一版
   * 是两宽的车身, 急弯直接侧翻. 车型不是摆着看的数据, 它必须能打完一局.
   */
  for (const key of ENEMY_KEYS) {
    const p = createPhysics(RAPIER, {
      flat: true,
      enemySpec: compileEnemy(key, DIFFICULTY.normal.car),
    });
    const ai = new AIDriver(p.enemy, p.player, { personality: 'gunner', difficulty: 'normal' });
    const r = fight(p, ai, 900, { playerInput: { steer: 0, throttle: 0, brake: true, fire: false } });
    const up = upOf(p.enemy.chassis.rotation());

    line(`  ${key.padEnd(9)} 位移 ${r.moved.toFixed(1)}m  开火 ${r.gunShots.toFixed(1)}  命中 ${r.hits}  末段距离 ${r.kept.toFixed(1)}m  up ${up.toFixed(2)}`);

    if (!(r.moved > 5)) problems.push(`${key} 开不起来, 位移只有 ${r.moved.toFixed(1)}m`);
    if (!(r.gunShots > 0)) problems.push(`${key} 一炮都没开`);
    if (up < 0.8) problems.push(`${key} 翻车了 (up ${up.toFixed(2)})`);
    if (!(r.kept < 35)) problems.push(`${key} 压不住距离, 末段还有 ${r.kept.toFixed(1)}m`);
    if (!p.enemy.spec.seat) problems.push(`${key} 没有座椅, 人没地方坐`);
  }
}

/* ---------- H. 护盾人机: 会开盾, 盾下会撞, 收盾会开火 ---------- */
{
  line('\n=== H. 护盾人机 ===');

  /*
   * 盾卫标准型: 护盾与火炮分接两台引擎.
   * 判据三条: 盾真的亮过, 炮真的响过, 顶盾时真的贴到人身上.
   * 只测 盾亮过 不够 —— 常开盾也能让它亮, 但那样炮一发都打不出去.
   */
  const p = createPhysics(RAPIER, {
    flat: true,
    enemySpec: compileEnemy('shield', DIFFICULTY.normal.car),
  });
  const ai = new AIDriver(p.enemy, p.player, { personality: 'skirmisher', difficulty: 'normal' });
  const r = fight(p, ai, 1200, { playerInput: { steer: 0, throttle: 0, brake: true, fire: false } });
  line(`  盾卫  盾 ${r.shieldFrames} 帧  开火 ${r.gunShots.toFixed(1)}  命中 ${r.hits}  最近 ${r.closest.toFixed(1)}m`);
  if (!(r.shieldFrames > 60)) problems.push(`盾卫不会开盾 (${r.shieldFrames} 帧)`);
  if (!(r.gunShots > 0)) problems.push('盾卫撑着盾就再也没开过火');
  if (!(r.closest < 7)) problems.push(`盾卫顶盾时没有撞上去 (最近 ${r.closest.toFixed(1)}m)`);

  /*
   * 只有护盾、没有伤害武器的车.
   * 它不是木桩: 开盾, 压上, 用车身撞. 这一条专门防止 AI 把 护盾
   * 当成 没有武器 而直接跳过.
   */
  const bp = enemyBlueprint('shield');
  bp.delete('-1,0,3');
  bp.delete('1,0,3');
  const onlyShield = compile(bp, { id: 'enemy', name: '盾卫测试' });
  const p2 = createPhysics(RAPIER, { flat: true, enemySpec: onlyShield });
  const ai2 = new AIDriver(p2.enemy, p2.player, { personality: 'skirmisher', difficulty: 'normal' });
  const r2 = fight(p2, ai2, 1200, { playerInput: { steer: 0, throttle: 0, brake: true, fire: false } });
  line(`  纯盾  盾 ${r2.shieldFrames} 帧  最近 ${r2.closest.toFixed(1)}m  开火 ${r2.gunShots}`);
  if (!(r2.shieldFrames > 60)) problems.push(`纯护盾车不会开盾 (${r2.shieldFrames} 帧)`);
  if (!(r2.closest < 7)) problems.push(`纯护盾车不会撞人 (最近 ${r2.closest.toFixed(1)}m)`);
  if (r2.gunShots !== 0) problems.push('纯护盾车居然打出了炮弹');
}

/* ---------- I. 目标在侧前方时主动转向瞄准 ---------- */
{
  line('\n=== I. 主动瞄准 ===');
  /*
   * 把目标搬到车头侧前方 69 度, 18 米.
   * 旧版 AI 到了站位距离就把转向清零倒车, 车头停在最后一段行驶方向上,
   * 炮口差二十度, 一枪不开. 这一条要求它在 5 秒内自己把车头拧过来并开火.
   */
  const p = arena('normal');
  const ai = new AIDriver(p.enemy, p.player, { personality: 'skirmisher', difficulty: 'normal' });
  for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE, ai.update(DT)]);
  p.pendingHits.length = 0;

  const e = p.enemy.chassis.translation();
  const yaw = yawOf(p.enemy.chassis.rotation());
  const ang = yaw + 1.2;
  p.player.chassis.setTranslation(
    { x: e.x + Math.sin(ang) * 18, y: e.y, z: e.z + Math.cos(ang) * 18 },
    true
  );
  p.player.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  for (let i = 0; i < 30; i++) stepPhysics(p, [IDLE, ai.update(DT)]);
  p.pendingHits.length = 0;

  const ammo = () => p.enemy.weapon.slots.reduce((s, x) => s + x.ammo, 0);
  let prev = ammo();
  let shots = 0;
  let first = -1;
  for (let i = 0; i < 360; i++) {
    stepPhysics(p, [IDLE, ai.update(DT)]);
    p.pendingHits.length = 0;
    const sum = ammo();
    if (sum < prev) {
      shots += prev - sum;
      if (first < 0) first = i;
    }
    prev = sum;
  }

  line(`  侧前方 18m: 开火 ${shots.toFixed(1)} 发  首发第 ${first} 帧  末误差 ${ai.aimErr.toFixed(2)}rad`);
  if (first < 0 || first > 300) problems.push(`侧前方目标 5 秒内没有开火 (首发 ${first} 帧)`);
  if (!(shots > 0)) problems.push('侧前方目标一发都没打');
}

/* ---------- J. 人机翻车复位与玩家同一条路径 ---------- */
{
  line('\n=== J. 人机翻车复位 ===');
  /*
   * 旧版人机翻够 1.8 秒直接 resetCar: 回出生点, 顺手补到四分之一箱油.
   * 同一次翻车, 玩家要原地等两秒前摇再等两秒后摇, 人机却瞬移回满血出生点,
   * 这条捷径必须堵掉.
   *
   * 现在人机先挣扎 1.8 秒, 再 requestUpright: 位置原地, 油量不动,
   * 扶正后仍有后摇. 判据看三件事: 没回出生点, 车真的正过来, 进入了后摇.
   */
  const p = arena('normal');
  const ai = new AIDriver(p.enemy, p.player, { personality: 'skirmisher', difficulty: 'normal' });
  for (let i = 0; i < 30; i++) stepPhysics(p, [IDLE, ai.update(DT)]);

  const car = p.enemy;
  const e = car.chassis.translation();
  car.chassis.setTranslation({ x: e.x + 12, y: e.y, z: e.z + 3 }, true);
  car.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);

  const before = car.chassis.translation();
  car.chassis.setRotation({ x: 1, y: 0, z: 0, w: 0 }, true);

  /* 1.8 秒挣扎 + 2.0 秒前摇, 再跑 0.4 秒落到后摇里 */
  for (let i = 0; i < 252; i++) stepPhysics(p, [IDLE, ai.update(DT)]);

  const after = car.chassis.translation();
  const moved = Math.hypot(after.x - before.x, after.z - before.z);
  const up = upOf(car.chassis.rotation());
  line(`  复位后 up=${up.toFixed(3)}  位移 ${moved.toFixed(2)}m  阶段 ${car.uprightPhase}`);

  if (moved > 0.6) problems.push(`人机复位把人机传送走了 ${moved.toFixed(2)}m`);
  if (up < 0.9) problems.push(`人机复位之后车没有正过来 (up ${up.toFixed(2)})`);
  if (car.uprightPhase !== 'recover') {
    problems.push(`人机复位没有走完后摇 (阶段 ${car.uprightPhase || '空'})`);
  }
}

/* ---------- 结论 ---------- */
line('\n=== 结论 ===');
if (problems.length === 0) {
  line('  全部通过');
} else {
  for (const p of problems) line(`  [失败] ${p}`);
  process.exitCode = 1;
}
