/*
 * 造物第三期的验收: 推土铲 / 炸药桶 / 火箭助推.
 *
 * 三件东西各自改变一条规则, 于是每一件都要验 规则本身:
 * - 推土铲: 撞击把对方抬起来, 而不是撞退; 铲口装反了就不生效;
 * - 炸药桶: 被打爆就地溅射, 而且连挂它的那台车一起炸;
 * - 助推: 一块只给一次, 不看油量与轮子, 用完那块零件还在但没药了.
 *
 * 运行: node test/gear2.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import {
  createBlueprint,
  placeCell,
  analyze,
  compile,
  PARTS,
  PART_GROUPS,
  ROTATABLE,
} from '../src/parts.js';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { applyDamage, multiplierOf, hpOf } from '../src/damage.js';
import { damageProp } from '../src/obstacles.js';
import { CONFIG } from '../src/config.js';
import { normalizeBindings } from '../src/power.js';

await RAPIER.init();

const IDLE = { steer: 0, throttle: 0, brake: false, fire: false, boost: false };
const GO = { ...IDLE, throttle: 1 };
const problems = [];
const line = (s) => console.log(s);
const bad = (s) => problems.push(s);

/* 一台能跑的车. paint 里补自己的零件 */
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
  /* 出厂接线: 这些验收测的是造物本身, 不是配对交互 */
  normalizeBindings(bp);
  return bp;
}

const hpLeft = (car) => {
  let hp = 0;
  for (const p of car.parts.blocks) if (!p.dead && !p.detached) hp += p.hp;
  return hp;
};

/* 把两台车摆到指定的相对位置, 都朝 +Z */
function arrange(physics, ax, az, bx, bz) {
  const y = physics.player.chassis.translation().y;
  physics.player.chassis.setTranslation({ x: ax, y, z: az }, true);
  physics.player.chassis.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
  physics.player.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  physics.player.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);

  const ey = physics.enemy.chassis.translation().y;
  physics.enemy.chassis.setTranslation({ x: bx, y: ey, z: bz }, true);
  physics.enemy.chassis.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
  physics.enemy.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  physics.enemy.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
}

/* 冲一次, 返回受害方的最大竖直速度 / 最大横滚角速度 / 掉血 */
function ram(plowRot) {
  const bp = shell((b) => {
    if (plowRot !== null) placeCell(b, 0, 0, 3, 'plow', plowRot);
  });
  const victim = compile(shell(), { id: 'enemy' });
  const p = createPhysics(RAPIER, {
    playerSpec: compile(bp, { id: 'player' }),
    enemySpec: victim,
    flat: true,
    barrels: false,
  });

  /*
   * 两台车对着站, 车头同向 +Z; 攻击方在受害方身后 11 米.
   *
   * 原来是 9 米. 整车纵向加速度加上限 (0.6 g) 之后, 9 米站定起步
   * 只到四五米每秒, 铲子确实抬得动对方, 但抬升量落在 1 米每秒的
   * 验收门槛下面. 11 米让攻击方到常规交战速度, 测的还是铲子的
   * 抬升效果, 不是 谁加速快.
   */
  arrange(p, 0, -11, 0, 0);
  const before = hpLeft(p.enemy);

  let maxVy = 0;
  let maxSpin = 0;
  for (let i = 0; i < 150; i++) {
    stepPhysics(p, [GO, IDLE]);
    const v = p.enemy.chassis.linvel();
    const w = p.enemy.chassis.angvel();
    maxVy = Math.max(maxVy, v.y);
    maxSpin = Math.max(maxSpin, Math.abs(w.x));
  }
  const after = hpLeft(p.enemy);
  const own = hpLeft(p.player);

  return { maxVy, maxSpin, lost: before - after, own, victim: p.enemy };
}

/* ---------- A. 推土铲 ---------- */
{
  line('\n=== A. 推土铲 ===');
  const front = ram(0);
  const none = ram(null);
  const back = ram(2);

  line(`  铲口朝前: 抬升 ${front.maxVy.toFixed(2)} m/s  翻转 ${front.maxSpin.toFixed(2)} rad/s  对方掉血 ${front.lost.toFixed(0)}`);
  line(`  没装铲子: 抬升 ${none.maxVy.toFixed(2)} m/s  翻转 ${none.maxSpin.toFixed(2)} rad/s  对方掉血 ${none.lost.toFixed(0)}`);
  line(`  铲口朝后: 抬升 ${back.maxVy.toFixed(2)} m/s  翻转 ${back.maxSpin.toFixed(2)} rad/s  对方掉血 ${back.lost.toFixed(0)}`);

  /* 抬升与翻转必须明显高于 纯撞车 的基线 */
  if (!(front.maxVy > none.maxVy + 1.0)) bad('推土铲没有把对方抬起来');
  if (!(front.maxSpin > none.maxSpin + 0.6)) bad('推土铲没有让对方的车头转起来');
  /* 装反了就是一块配重: 不得白给抬升与伤害 */
  if (back.maxVy > none.maxVy + 0.35) bad('铲口朝后也在抬人, 朝向没有生效');
  if (back.lost > none.lost + 1) bad('铲口朝后也在造成伤害, 朝向没有生效');
  /* 推土铲磨人, 但不是铁刺那种量 */
  if (!(front.lost > 0)) bad('推土铲一点伤害都没有');
  if (front.lost > 60) bad('推土铲的伤害过高, 会取代铁刺');
}

/* ---------- B. 地图炸药桶 ---------- */
{
  line('\n=== B. 地图炸药桶 ===');
  /*
   * 它已经不是车上的零件了: 改成场地随机生成物, 打到或者撞到都炸.
   * 于是这一段的验收对象变了 —— 不再是 挂在车上的桶, 而是 场上的一只桶.
   */
  const p = createPhysics(RAPIER, {
    playerSpec: compile(shell(), { id: 'player' }),
    enemySpec: compile(shell(), { id: 'enemy' }),
    flat: true,
    barrels: true,
  });

  const prop = p.props.find((x) => x.kind === 'explosive');
  if (!prop) bad('场上没有生成炸药桶');
  if (prop && prop.part.slot !== 'explosive') bad('炸药桶零件的 slot 不对');

  /* 把对手摆到炸药桶旁边三米, 自己摆到五米外 */
  const t = prop.body.translation();
  arrange(p, t.x, t.z + 5, t.x, t.z - 3);
  const enemyBefore = hpLeft(p.enemy);
  const selfBefore = hpLeft(p.player);

  /* 走 伤害 → 摧毁 这条真实路径: 它自己会把爆炸点入队 */
  const res = prop ? damageProp(p, prop, 'ap', 9999) : { destroyed: false };
  if (!res.destroyed) bad('炸药桶挨一发穿甲弹没有被打爆');
  line(`  打爆之后入队爆炸 ${p.blasts.length} 次`);

  if (p.blasts.length !== 1) bad('炸药桶被打爆没有登记爆炸');

  const enemyMid = hpLeft(p.enemy);
  stepPhysics(p, [IDLE, IDLE]);

  const enemyLost = enemyBefore - hpLeft(p.enemy);
  const selfLost = selfBefore - hpLeft(p.player);
  line(`  对手掉血 ${enemyLost.toFixed(0)}  自己掉血 ${selfLost.toFixed(0)}`);
  line(`  结算前 对手 ${(enemyBefore - enemyMid).toFixed(0)}`);

  if (!(enemyLost > 0)) bad('炸药桶爆炸没有伤到旁边的车');
  if (p.blasts.length !== 0) bad('爆炸结算之后队列没有清空');
}

/* ---------- C. 火箭推进器 (连续) ---------- */
{
  line('\n=== C. 火箭推进器 ===');
  const bp = shell((b) => {
    placeCell(b, 1, 0, -3, 'booster', 0);
    placeCell(b, -1, 0, -3, 'booster', 0);
  });
  const p = createPhysics(RAPIER, {
    playerSpec: compile(bp, { id: 'player' }),
    enemySpec: compile(shell(), { id: 'enemy' }),
    flat: true,
    barrels: false,
  });
  /* 离对手远一点, 免得撞上去干扰测速 */
  arrange(p, 0, 20, 30, -20);

  const boosters = p.player.parts.blocks.filter((x) => x.slot === 'booster');
  line(`  车上推进器 ${boosters.length} 块`);

  const speed = () => {
    const v = p.player.chassis.linvel();
    return Math.hypot(v.x, v.z);
  };
  const fuel0 = p.player.fuel.value;

  /* 按住 0.5 秒: 应该是 持续推进, 不是 一次冲刺 */
  for (let i = 0; i < 30; i++) stepPhysics(p, [{ ...IDLE, engines: [true] }, IDLE]);
  const s1 = speed();
  const fuel1 = p.player.fuel.value;
  line(`  按住 0.5s 后速度 ${s1.toFixed(2)} m/s  油 ${fuel0.toFixed(1)} → ${fuel1.toFixed(1)}  点火 ${p.player.boosts}`);
  if (!(s1 > 2)) bad('推进器按住半秒没有明显加速');
  if (!(fuel1 < fuel0 - 0.5)) bad('推进器没有烧油');
  if (!(boosters[0].heat > 0)) bad('推进器工作时不积热');
  if (p.player.boosts !== boosters.length) bad('按住期间被记成了多次点火');

  /* 松开一秒: 速度不该再涨, 热量要往下走 */
  const heatHot = boosters[0].heat;
  for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE, IDLE]);
  line(`  松开 1s 热量 ${heatHot.toFixed(2)} → ${boosters[0].heat.toFixed(2)}`);
  if (!(boosters[0].heat < heatHot)) bad('松开之后热量没有下降');

  /* 一直按住直到过热: 过热之后即使按着也不该再加速 */
  let guard = 0;
  while (!boosters[0].overheated && guard++ < 600) {
    stepPhysics(p, [{ ...IDLE, engines: [true] }, IDLE]);
  }
  const sHot = speed();
  const heatAtOver = boosters[0].heat;
  for (let i = 0; i < 30; i++) stepPhysics(p, [{ ...IDLE, engines: [true] }, IDLE]);
  line(`  过热 ${boosters[0].overheated}  热量 ${heatAtOver.toFixed(2)}  过热后 0.5s 速度 ${sHot.toFixed(2)} → ${speed().toFixed(2)}`);
  if (!boosters[0].overheated) bad('一直按住没有过热');
  if (speed() > sHot + 0.6) bad('过热锁死之后还在推');

  /* 推进器不会因为用完而被算成损坏零件 */
  if (boosters.some((x) => x.dead)) bad('推进器被算成损坏零件');
  if (p.player.stats.blocksLost !== 0) bad('推进器被记进掉件数');
}

/* ---------- D. 数据与朝向 ---------- */
{
  line('\n=== D. 零件数据 ===');
  const kinds = PART_GROUPS.reduce((a, g) => a.concat(g.items), []);
  const must = [
    'plow', 'booster', 'thruster', 'hullLight', 'hullHeavy',
    'air', 'emp', 'aa', 'laser', 'smoke', 'shield', 'repair',
  ];
  for (const k of must) {
    if (!PARTS[k]) bad(`${k} 不在零件表里`);
    if (!kinds.includes(k)) bad(`${k} 没有出现在建造面板里`);
  }
  /* 炸药桶已经移出零件表, 它现在是地图生成物 */
  if (PARTS.explosive) bad('炸药桶还留在零件表里');
  if (!ROTATABLE.has('plow')) bad('推土铲不能转朝向');
  if (!ROTATABLE.has('booster')) bad('推进器不能转朝向');
  if (!ROTATABLE.has('thruster')) bad('喷射器不能转朝向');

  /* 三档装甲: 质量与血量必须同向递增 */
  const tiers = [PARTS.hullLight, PARTS.hull, PARTS.hullHeavy];
  for (let i = 1; i < tiers.length; i++) {
    if (!(tiers[i].density > tiers[i - 1].density)) bad('装甲三档的质量没有递增');
  }
  if (!(hpOf('hullLight') < hpOf('hull') && hpOf('hull') < hpOf('hullHeavy'))) {
    bad('装甲三档的血量没有递增');
  }
  /* 铲子很重: 它是 掀翻 的代价 */
  if (!(PARTS.plow.density > PARTS.hull.density)) bad('推土铲太轻, 掀翻没有代价');

  /* 蓝图 → 编译: 新零件都要带着自己的 slot 与朝向走到物理层 */
  const bp = shell((b) => {
    placeCell(b, 0, 0, 3, 'plow', 1);
    placeCell(b, 0, 1, -3, 'thruster');
    placeCell(b, 1, 0, -3, 'booster', 2);
    placeCell(b, 2, 0, 3, 'laser');
    placeCell(b, -2, 0, 3, 'shield');
  });
  const a = analyze(bp);
  const spec = compile(bp, { id: 'player' });
  const slots = spec.blocks.map((x) => x.slot);
  line(`  编译后方块 ${a.count} 格, 含 ${['plow', 'thruster', 'booster', 'laser', 'shield'].filter((s) => slots.includes(s)).join('/')}`);
  if (!['plow', 'thruster', 'booster', 'laser', 'shield'].every((s) => slots.includes(s))) {
    bad('新造物没有全部编译进方块表');
  }
  const plowBlock = spec.blocks.find((x) => x.slot === 'plow');
  if (plowBlock.rot !== 1) bad('推土铲的朝向在编译时丢了');

  /* 颜色要一路带到零件上: 碎块按原色染色靠它 */
  const p = createPhysics(RAPIER, { playerSpec: spec, flat: true, barrels: false, enemy: false });
  const pp = p.player.parts.blocks.find((x) => x.slot === 'plow');
  if (pp.color !== plowBlock.color) bad('零件上没有带上原色, 碎块会全是钢灰');
}

void CONFIG;

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');
process.exitCode = problems.length ? 1 : 0;
