/*
 * 武器与分块受损的验收.
 * 覆盖四层: 纯伤害模型, 弹道与命中判定, 炮位与弹药, 打瘸之后的物理后果.
 * 运行: node test/weapons.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { AIDriver, upOf } from '../src/ai.js';
import { CONFIG } from '../src/config.js';
import { WEAPONS, breakPart } from '../src/weapons.js';
import { applyDamage, makePart, mobility, structureRatio, wheelState } from '../src/damage.js';
import { compile, starterBlueprint, placeCell } from '../src/parts.js';
import { normalizeBindings } from '../src/power.js';
import { riderLocalPos } from '../src/rider.js';

await RAPIER.init();

const DT = CONFIG.fixedDt;
const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };
/* 开火 = 点亮这门炮挂的引擎键 (引擎1 = Shift, 下标 0). 鼠标左键已经不再是开火键 */
const FIRE = { steer: 0, throttle: 0, brake: false, engines: [true] };
const problems = [];
const line = (s) => console.log(s);

/* 弹种键 (ap / he / mg) 与武器键 (ap / bomb / mg) 不是一套字, 这里统一一次 */
const typeOf = (weaponKey) => WEAPONS[weaponKey].type;

/* 只装某一种炮的车, 用于把 一条火力通道 单独拎出来测 */
function soloSpec(parts) {
  const bp = starterBlueprint();
  /* 起始蓝图自带一门炮, 先拆掉, 免得测机枪时混进穿甲弹 */
  const cells = [...bp.keys()];
  for (const k of cells) {
    const c = bp.get(k);
    if (c.kind === 'gun') bp.delete(k);
  }
  for (const [x, y, z, kind] of parts) placeCell(bp, x, y, z, kind);
  /* 出厂接线: 这里测的是火力本身, 不是配对交互. 新放的炮默认未配对 */
  normalizeBindings(bp);
  return compile(bp, { id: 'player' });
}

function totalBlockHp(car) {
  return car.parts.blocks.reduce((s, b) => s + (b.dead ? 0 : b.hp), 0);
}

/* ---------- A. 三种弹的定位 ---------- */
{
  const hullAp = WEAPONS.ap.damage * 1.4;
  const hullBomb = WEAPONS.bomb.damage * 0.62;
  const wheelAp = WEAPONS.ap.damage * 0.6;
  const wheelBomb = WEAPONS.bomb.damage * 1.7;
  const woodMg = WEAPONS.mg.damage * 1.5;
  const hullMg = WEAPONS.mg.damage * 0.35;

  line('=== A. 三种弹克什么 ===');
  line(`  穿甲对装甲 ${hullAp.toFixed(1)}  炸弹对装甲 ${hullBomb.toFixed(1)}`);
  line(`  穿甲对车轮 ${wheelAp.toFixed(1)}  炸弹对车轮 ${wheelBomb.toFixed(1)}`);
  line(`  机枪对木架 ${woodMg.toFixed(1)}  机枪对装甲 ${hullMg.toFixed(1)}`);

  if (hullAp <= hullBomb) problems.push('穿甲弹打装甲不比炸弹炮强');
  if (wheelBomb <= wheelAp) problems.push('炸弹炮打轮胎不比穿甲弹强');
  if (woodMg <= hullMg) problems.push('机枪对木支架并不比对装甲更有效');
  if (WEAPONS.ap.damage === WEAPONS.bomb.damage) problems.push('三种弹的伤害完全相同, 弹种没有区分');
  if (WEAPONS.mg.damage * 3 >= WEAPONS.ap.damage) problems.push('机枪单发伤害太高, 连发会压过穿甲弹');
}

/* ---------- B. 打爆一个零件需要几发 ---------- */
{
  const shots = (weaponKey, slot) => {
    const part = makePart('block', slot, 0);
    const type = typeOf(weaponKey);
    const dmg = WEAPONS[weaponKey].damage;
    let n = 0;
    while (!part.dead && n < 60) {
      applyDamage(part, type, dmg);
      n++;
    }
    return n;
  };

  line('\n=== B. 打爆一个零件需要几发 ===');
  line(`  车轮 穿甲 ${shots('ap', 'wheel')} 发 / 炸弹 ${shots('bomb', 'wheel')} 发 / 机枪 ${shots('mg', 'wheel')} 发`);
  line(`  装甲 穿甲 ${shots('ap', 'hull')} 发 / 炸弹 ${shots('bomb', 'hull')} 发 / 机枪 ${shots('mg', 'hull')} 发`);
  line(`  木架 穿甲 ${shots('ap', 'woodFrame')} 发 / 机枪 ${shots('mg', 'woodFrame')} 发`);

  if (shots('ap', 'hull') >= shots('bomb', 'hull')) problems.push('炸弹炮拆装甲不比穿甲弹慢, 定位反了');
  if (shots('mg', 'hull') < 20) problems.push('机枪拆装甲太快, 数量优势变成了无脑解');
  if (shots('ap', 'woodFrame') !== 1) problems.push('木支架不是一枪就穿, 轻量化没有代价');
}

/* ---------- C. 打掉全部驱动轮后动不了 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true });
  for (let i = 0; i < 120; i++) stepPhysics(p, [IDLE, IDLE]);

  for (const part of p.enemy.parts.wheels) {
    applyDamage(part, 'he', 999);
    breakPart(p, p.enemy, part);
  }

  const before = p.enemy.chassis.translation();
  const x0 = before.x;
  const z0 = before.z;
  for (let i = 0; i < 240; i++) stepPhysics(p, [IDLE, { steer: 0, throttle: 1, brake: false, fire: false }]);
  const after = p.enemy.chassis.translation();
  const moved = Math.hypot(after.x - x0, after.z - z0);

  const w = wheelState(p.enemy);
  line('\n=== C. 轮子全掉之后全油门 4s ===');
  line(`  存活车轮 ${w.alive} / ${w.total}  机动性 ${mobility(p.enemy).toFixed(2)}  位移 ${moved.toFixed(2)} m`);

  if (w.alive !== 0) problems.push('测试里轮子没有全部打掉');
  if (moved > 1.0) problems.push('驱动轮全掉之后车还能跑');
}

/* ---------- D. 掉一个轮子还能开, 掉到只剩一只就趴窝 ---------- */
{
  /*
   * 这一段原来用三轮预设车测 掉一半仍然能动, 判据是 位移 > 3 米.
   * 三轮车掉两个就只剩一只轮子, 而现在的规则是 只剩一只轮不给驱动力,
   * 于是旧断言必然失败 —— 不是功能退化, 是判据过期.
   *
   * 新判据按 四轮拼装车 写, 因为玩家与改造后的敌方都是四轮:
   * 掉一个必须还能歪着开 (否则一次命中就废掉一台车, 太陡);
   * 再掉一个就基本爬不动 (否则轮胎打爆了还在冲锋, 就是玩家报的那个 bug).
   */
  const drive = (kill) => {
    const p = createPhysics(RAPIER, {
      playerSpec: compile(starterBlueprint(), { id: 'player' }),
      flat: true,
      barrels: false,
      enemy: false,
    });
    for (let i = 0; i < 90; i++) stepPhysics(p, [IDLE]);
    for (const k of kill) {
      const part = p.player.parts.wheels[k];
      applyDamage(part, 'he', 999);
      breakPart(p, p.player, part);
    }
    const t0 = p.player.chassis.translation();
    for (let i = 0; i < 180; i++) stepPhysics(p, [{ steer: 0, throttle: 1, brake: false, fire: false }]);
    const t1 = p.player.chassis.translation();
    return {
      moved: Math.hypot(t1.x - t0.x, t1.z - t0.z),
      upY: upOf(p.player.chassis.rotation()),
      alive: p.player.parts.wheels.filter((w) => !w.dead).length,
    };
  };

  const one = drive([0]);
  const two = drive([0, 1]);

  line('\n=== D. 掉轮之后全油门 3s (四轮拼装车) ===');
  line(`  掉一个  存活 ${one.alive}  位移 ${one.moved.toFixed(2)} m  upY ${one.upY.toFixed(3)}`);
  line(`  掉两个  存活 ${two.alive}  位移 ${two.moved.toFixed(2)} m  upY ${two.upY.toFixed(3)}`);

  if (one.moved < 3) problems.push('掉一个轮子就基本开不动了, 失能梯度太陡');
  if (two.moved > one.moved * 0.5) problems.push('掉两个轮子还能跑出掉一个的一半以上, 轮胎打爆没有后果');
  if (one.upY < 0.4) problems.push('掉轮之后立刻翻车');
}

/* ---------- E. 开炮能打中正前方的车 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true });
  for (let i = 0; i < 120; i++) stepPhysics(p, [IDLE, IDLE]);

  const pt = p.player.chassis.translation();
  const et = p.enemy.chassis.translation();
  p.enemy.chassis.setTranslation({ x: pt.x, y: et.y, z: pt.z - 14 }, true);
  p.enemy.chassis.setRotation({ x: 0, y: 1, z: 0, w: 0 }, true);
  p.enemy.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  p.enemy.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);

  const hpBefore = totalBlockHp(p.enemy);
  const slot = p.player.weapon.slots[0];
  const ammoBefore = slot.ammo;

  let hits = 0;
  let maxLive = 0;

  for (let i = 0; i < 90; i++) {
    stepPhysics(p, [i === 0 ? FIRE : { ...FIRE, engines: [] }, IDLE]);
    maxLive = Math.max(maxLive, p.projectiles.length);
    while (p.pendingHits.length) {
      const ev = p.pendingHits.pop();
      if (ev.car === p.enemy) hits++;
    }
  }

  const hpAfter = totalBlockHp(p.enemy);
  const ammo = slot.ammo;

  line('\n=== E. 正前方十四米开一炮 ===');
  line(`  弹药 ${WEAPONS[slot.weapon].name} ${ammoBefore} → ${ammo}  同行弹丸峰值 ${maxLive}`);
  line(`  命中 ${hits} 次  敌方方块总血 ${hpBefore.toFixed(0)} → ${hpAfter.toFixed(0)}`);

  if (ammo !== ammoBefore - 1) problems.push('开火没有扣弹药');
  if (maxLive > 1) problems.push('单发射击产生了多发弹丸');
  if (hits < 1) problems.push('正前方十四米的敌车打不中');
  if (hpAfter >= hpBefore) problems.push('命中之后敌方没有掉血');
}

/* ---------- F. 炸弹炮会波及邻近零件 ---------- */
{
  const spec = soloSpec([[0, 0, 3, 'mortar']]);
  const p = createPhysics(RAPIER, { flat: true, playerSpec: spec });
  for (let i = 0; i < 120; i++) stepPhysics(p, [IDLE, IDLE]);

  const pt = p.player.chassis.translation();
  const et = p.enemy.chassis.translation();
  p.enemy.chassis.setTranslation({ x: pt.x, y: et.y, z: pt.z - 12 }, true);
  p.enemy.chassis.setRotation({ x: 0, y: 1, z: 0, w: 0 }, true);

  const hurt = new Set();
  for (let i = 0; i < 90; i++) {
    stepPhysics(p, [i === 0 ? FIRE : { ...FIRE, engines: [] }, IDLE]);
    while (p.pendingHits.length) {
      const ev = p.pendingHits.pop();
      /* 命中人时 part 为 null: 人不是零件, 这一条是 0.10.0 加座椅之后的新情况 */
      if (ev.car === p.enemy && ev.part) hurt.add(`${ev.part.kind}${ev.part.index}`);
    }
  }

  line('\n=== F. 炸弹炮一发波及的零件数 ===');
  line(`  被波及 ${hurt.size} 个零件`);

  if (hurt.size < 2) problems.push('炸弹炮没有产生溅射, 与穿甲弹没有区别');
}

/* ---------- G. AI 被打瘸之后改行为 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true });
  const ai = new AIDriver(p.enemy, p.player);
  for (let i = 0; i < 90; i++) stepPhysics(p, [IDLE, IDLE]);

  const kill = (n) => {
    let left = n;
    for (const part of p.enemy.parts.wheels) {
      if (left === 0) break;
      if (part.dead) continue;
      applyDamage(part, 'he', 999);
      breakPart(p, p.enemy, part);
      left--;
    }
  };

  kill(2);
  ai.update(DT);
  const halfCrippled = ai.crippled;

  kill(2);
  const out = ai.update(DT);

  line('\n=== G. AI 被打瘸 ===');
  line(`  剩两个轮子 判定瘸 ${halfCrippled}  全掉之后 throttle ${out.throttle} brake ${out.brake}`);

  if (halfCrippled) problems.push('只剩两个轮子就被判成瘸, 阈值太松');
  if (out.throttle !== 0 || !out.brake) problems.push('轮子全掉的 AI 还在踩油门');
}

/* ---------- H. 结构完整度 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true });
  const before = structureRatio(p.enemy);
  const part = p.enemy.parts.blocks[0];
  applyDamage(part, 'ap', part.maxHp * 0.5);
  const after = structureRatio(p.enemy);

  line('\n=== H. 结构完整度 ===');
  line(`  初始 ${before.toFixed(3)}  打掉半块之后 ${after.toFixed(3)}`);

  if (Math.abs(before - 1) > 1e-6) problems.push('满血车的结构完整度不是 1');
  if (after >= before) problems.push('受损之后结构完整度没有下降');
}

/* ---------- I. 一门炮被打掉只少一条通道 ---------- */
{
  const spec = soloSpec([
    [0, 0, 3, 'gun'],
    [1, 0, 3, 'gun'],
    [-1, 0, 3, 'gun'],
  ]);
  const p = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: spec });
  for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE, IDLE]);

  const guns = p.player.parts.blocks.filter((b) => b.slot === 'gun');
  const before = p.player.weapon.slots.reduce((s, x) => s + x.ammo, 0);

  breakPart(p, p.player, guns[0]);
  for (let i = 0; i < 30; i++) stepPhysics(p, [{ ...FIRE, fire: true }, IDLE]);
  const afterOne = p.projectiles.length + (before - p.player.weapon.slots.reduce((s, x) => s + x.ammo, 0));

  breakPart(p, p.player, guns[1]);
  breakPart(p, p.player, guns[2]);
  const ammoLeft = p.player.weapon.slots.reduce((s, x) => s + x.ammo, 0);
  p.projectiles.length = 0;
  for (let i = 0; i < 30; i++) stepPhysics(p, [{ ...FIRE, fire: true }, IDLE]);

  line('\n=== I. 三炮车被打掉炮 ===');
  line(`  掉一门后 30 步内共打出 ${afterOne} 发  三门全掉后弹丸 ${p.projectiles.length} 发`);
  line(`  弹药 ${before} → ${ammoLeft}`);

  if (afterOne < 1) problems.push('打掉一门炮之后整台车哑火了');
  if (p.projectiles.length !== 0) problems.push('三门炮全掉仍然能开火');
  if (ammoLeft !== before - afterOne) problems.push('哑火之后仍在扣弹药');
}

/* ---------- J. 多装一门炮 = 多一条火力通道 ---------- */
{
  const shots = (spec, steps) => {
    const p = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: spec });
    for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE, IDLE]);
    const id0 = p.nextShotId;
    for (let i = 0; i < steps; i++) stepPhysics(p, [FIRE, IDLE]);
    return p.nextShotId - id0;
  };

  const one = shots(soloSpec([[0, 0, 3, 'gun']]), 120);
  const two = shots(soloSpec([[0, 0, 3, 'gun'], [1, 0, 3, 'gun']]), 120);

  line('\n=== J. 两秒内的开火数 ===');
  line(`  一门炮 ${one} 发  两门炮 ${two} 发`);

  if (one < 2) problems.push('一门炮两秒打不出两发, 冷却太长');
  if (two < one * 1.5) problems.push('两门炮没有形成轮转, 多装炮等于没装');
  if (two > one * 2.4) problems.push('两门炮的火力超过两倍, 说明有额外通道在偷跑');
}

/* ---------- K. 机枪弹夹与换弹 ---------- */
{
  const spec = soloSpec([[0, 0, 3, 'mg']]);
  const p = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: spec });
  for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE, IDLE]);

  const slot = p.player.weapon.slots[0];
  const mag = slot.mag;

  let guard = 0;
  while (slot.inMag > 0 && guard++ < 2000) stepPhysics(p, [FIRE, IDLE]);
  /*
   * 打空之后还要等这一发的冷却走完才会开始换弹,
   * 于是这里最多再推进二十步, 换弹才会被真正启动.
   */
  for (let i = 0; i < 20 && slot.reload <= 0; i++) stepPhysics(p, [FIRE, IDLE]);
  const reloading = slot.reload;

  const id0 = p.nextShotId;
  for (let i = 0; i < 30; i++) stepPhysics(p, [FIRE, IDLE]);
  const duringReload = p.nextShotId - id0;

  for (let i = 0; i < 120; i++) stepPhysics(p, [IDLE, IDLE]);
  const afterReload = slot.inMag;

  line('\n=== K. 机枪弹夹 ===');
  line(`  弹夹 ${mag}  打空后 reload ${reloading.toFixed(2)}s  换弹期间打出 ${duringReload} 发`);
  line(`  换弹完成后弹夹 ${afterReload}`);

  if (mag > 0 && duringReload !== 0) problems.push('换弹期间还在出弹');
  if (afterReload !== mag) problems.push('换弹之后弹夹没有补满');
}

/* ---------- L. 后坐力 ---------- */
{
  const kick = (weaponKey) => {
    const spec = soloSpec([[0, 0, 3, WEAPONS[weaponKey].slot]]);
    const p = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: spec });
    for (let i = 0; i < 120; i++) stepPhysics(p, [IDLE, IDLE]);
    const v0 = p.player.chassis.linvel();
    stepPhysics(p, [FIRE, IDLE]);
    const v1 = p.player.chassis.linvel();
    /*
     * 取的是 沿后退方向 的速度增量, 不是世界 z 的增量.
     * 车头朝 -Z, 于是后退是 +Z; 直接把世界 z 交出去的话,
     * 换一次出生朝向, 三条断言会同时反号而看起来像 后坐力消失了.
     */
    return { dz: v1.z - v0.z, vy: v1.y - v0.y };
  };

  const ap = kick('ap');
  const bomb = kick('bomb');
  const mg = kick('mg');

  line('\n=== L. 后坐力 (正数 = 被推离车头方向) ===');
  line(`  穿甲 ${ap.dz.toFixed(3)}  炸弹 ${bomb.dz.toFixed(3)}  机枪 ${mg.dz.toFixed(3)} m/s`);

  if (bomb.dz <= 0) problems.push('炸弹炮开火没有把车往后推');
  if (bomb.dz < 0.25) problems.push('炸弹炮的后坐力太小, 感觉不到');
  if (bomb.dz < ap.dz * 1.5) problems.push('炸弹炮的后坐力没有明显大于穿甲炮');
  if (Math.abs(mg.dz) > Math.abs(ap.dz)) problems.push('机枪的后坐力比炮还大');
}

/* ---------- M. 击退按弹种与弹速 ---------- */
{
  const push = (weaponKey) => {
    const spec = soloSpec([[0, 0, 3, WEAPONS[weaponKey].slot]]);
    const p = createPhysics(RAPIER, { flat: true, playerSpec: spec });
    for (let i = 0; i < 120; i++) stepPhysics(p, [IDLE, IDLE]);

    const pt = p.player.chassis.translation();
    const et = p.enemy.chassis.translation();
    p.enemy.chassis.setTranslation({ x: pt.x, y: et.y, z: pt.z - 10 }, true);
    p.enemy.chassis.setRotation({ x: 0, y: 1, z: 0, w: 0 }, true);
    p.enemy.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
    p.enemy.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);

    const z0 = p.enemy.chassis.translation().z;
    for (let i = 0; i < 60; i++) {
      stepPhysics(p, [i === 0 ? FIRE : { ...FIRE, engines: [] }, IDLE]);
    }
    /*
     * 返回的是 沿弹道方向被推开多远, 不是 z 的增量.
     * 玩家朝 -Z 开炮, 击退自然也是 -Z; 直接把 z 增量交出去的话,
     * 这个断言会变成 只要打中就算失败, 而它想验的是 推得够不够远.
     */
    return z0 - p.enemy.chassis.translation().z;
  };

  const ap = push('ap');
  const bomb = push('bomb');

  line('\n=== M. 命中后的击退位移 ===');
  line(`  穿甲 ${ap.toFixed(2)} m  炸弹 ${bomb.toFixed(2)} m`);

  if (bomb <= 0.05) problems.push('炸弹炮命中没有把对方推开');
  if (bomb <= ap * 1.5) problems.push('炸弹炮的击退没有明显强于穿甲弹, 冲击力差异没体现');
}

/* ---------- N. 铁刺撞击伤害 ---------- */
{
  const ram = (withSpike) => {
    const bp = starterBlueprint();
    /* 车头两格: 铁刺 与 等重的结构件 对比, 保证只有 刺 这一个变量 */
    placeCell(bp, 1, 0, 3, withSpike ? 'spike' : 'frame');
    placeCell(bp, -1, 0, 3, withSpike ? 'spike' : 'frame');
    const spec = compile(bp, { id: 'player' });
    const p = createPhysics(RAPIER, { flat: true, playerSpec: spec });

    const pt = p.player.chassis.translation();
    p.player.chassis.setTranslation({ x: 0, y: pt.y, z: 16 }, true);
    const et = p.enemy.chassis.translation();
    p.enemy.chassis.setTranslation({ x: 0, y: et.y, z: -4 }, true);
    p.enemy.chassis.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);

    for (let i = 0; i < 240; i++) stepPhysics(p, [IDLE, IDLE]);
    const before = totalBlockHp(p.enemy);
    for (let i = 0; i < 300; i++) {
      stepPhysics(p, [{ steer: 0, throttle: 1, brake: false, fire: false }, IDLE]);
      p.pendingHits.length = 0;
    }
    return before - totalBlockHp(p.enemy);
  };

  const withSpike = ram(true);
  const plain = ram(false);

  line('\n=== N. 铁刺撞人 ===');
  line(`  带刺车头撞过去 对方掉 ${withSpike.toFixed(0)} 血  不带刺 ${plain.toFixed(0)} 血`);

  if (withSpike <= plain + 15) problems.push('铁刺撞击没有额外伤害, 这块零件没有职能');
}

/* ---------- O. 炮位朝向 ---------- */
{
  /*
   * 转过 90 度的炮, 炮口必须在车身侧面, 弹也从侧面出去.
   * 两层验证: 编译后的炮口位置, 与 实弹的落点方向.
   */
  line('\n=== O. 炮位朝向 ===');

  const specRot = (() => {
    const bp = starterBlueprint();
    for (const k of [...bp.keys()]) if (bp.get(k).kind === 'gun') bp.delete(k);
    /* 车头放一门朝右的炮: rot 3 = 朝 +X */
    placeCell(bp, 0, 0, 3, 'gun', 3);
    /* 新放的炮默认未配对, 先给它接上引擎1 */
    normalizeBindings(bp);
    return compile(bp, { id: 'player' });
  })();

  const m = specRot.muzzle;
  line(`  朝右炮的炮口 x=${m.x.toFixed(2)} z=${m.z.toFixed(2)}`);
  if (Math.abs(m.x) < 0.3) problems.push('转过 90 度的炮, 炮口没有移到车身侧面');
  if (m.z > 1.9) problems.push('转过 90 度的炮, 炮口仍在车头前方');

  /* 实弹: 打 60 步, 弹丸应该朝 +X 飞, z 几乎不动 */
  const p = createPhysics(RAPIER, { playerSpec: specRot, flat: true, barrels: false, enemy: false });
  for (let i = 0; i < 3; i++) stepPhysics(p, [IDLE]);
  stepPhysics(p, [FIRE]);
  const shot = p.projectiles[0];
  if (!shot) {
    problems.push('带朝向炮没有打出弹丸');
  } else {
    line(`  弹丸初速 vx=${shot.vx.toFixed(1)} vz=${shot.vz.toFixed(1)}`);
    if (Math.abs(shot.vx) < Math.abs(shot.vz)) {
      problems.push('朝右的炮弹仍然朝车头方向飞');
    }
  }
}

/* ---------- P. 碾压: 车压到裸露的人 ---------- */
{
  /*
   * 打光车架之后, 人没有碰撞体, 两车也再不会有 contact-force 事件.
   * 旧实现只认那一条路径, 于是一台车从人身上开过去, 一滴血都不掉.
   * 这里验的是 几何碾压 这条路径: 人的点落在车头前方一米内, 车速足够.
   */
  const run = (speed) => {
    const p = createPhysics(RAPIER, { flat: true, barrels: false, enemy: true });
    for (let i = 0; i < 90; i++) stepPhysics(p, [IDLE, IDLE]);

    const a = p.player;
    const b = p.enemy;
    /* 打残但不打光: 车架只剩三成, 人已经露在外面, 车还没到 解体 那一步 */
    for (const blk of b.parts.blocks) blk.hp = blk.maxHp * 0.3;
    const t = a.chassis.translation();
    const q = a.chassis.rotation();
    /* 车身本地 +Z 是世界里的哪个方向: 直接用同一套四元数旋转 (0,0,1) */
    const fwd = { x: 2 * (q.x * q.z + q.w * q.y), y: 2 * (q.y * q.z - q.w * q.x), z: 1 - 2 * (q.x * q.x + q.y * q.y) };

    const rl = riderLocalPos(b.rider);
    /* 人的点放在 车头前 0.9 米, 略低于车心 —— 正是 压在车底 的姿态 */
    const rw = {
      x: t.x + fwd.x * 0.9,
      y: t.y - 0.25,
      z: t.z + fwd.z * 0.9,
    };
    const eFwd = { x: 2 * (q.x * q.z + q.w * q.y), z: 1 - 2 * (q.x * q.x + q.y * q.y) };
    const eSide = { x: 1 - 2 * (q.y * q.y + q.z * q.z), z: 2 * (q.x * q.z - q.w * q.y) };
    b.chassis.setTranslation(
      {
        x: rw.x - (eSide.x * rl.x + eFwd.x * rl.z),
        y: rw.y - rl.y,
        z: rw.z - (eSide.z * rl.x + eFwd.z * rl.z),
      },
      true
    );
    b.chassis.setRotation(q, true);
    b.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
    a.chassis.setLinvel({ x: fwd.x * speed, y: 0, z: fwd.z * speed }, true);

    const before = b.rider.hp;
    for (let i = 0; i < 30; i++) stepPhysics(p, [IDLE, IDLE]);
    return before - b.rider.hp;
  };

  const fast = run(13);
  const slow = run(0.8);

  line('\n=== P. 碾压裸露的驾驶员 ===');
  line(`  十三米每秒压过去掉 ${fast.toFixed(1)} 血   零点八米每秒蹭过去掉 ${slow.toFixed(1)} 血`);

  if (fast < 15) problems.push('车从人身上压过去没有碾压伤害, 打光车架的对手撞不动');
  if (slow > 1) problems.push('慢速蹭到人也扣血, 碾压门槛没有起作用');
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');

process.exitCode = problems.length ? 1 : 0;