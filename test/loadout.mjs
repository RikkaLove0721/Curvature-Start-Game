/*
 * 新武器与护盾/维修/烟雾的验收.
 *
 * 这一套对应的都是 一个新的机制, 于是每一项都验 机制本身 而不是数字:
 * - 激光: 光柱穿透整台车, 会过热, 过热之后彻底不工作;
 * - 电子护盾: 挡住飞进来的弹 (包括自己的), 扣的是能量, 能量归零就破盾;
 * - 电磁炮: 命中之后对方全部引擎熄火, 车不动, 炮也不响;
 * - 烟雾器: 按住会在身后留下雾团, 雾团自己胀开;
 * - 维修器: 修最近的一块受损方块, 打爆的修不回来, 没有引擎就不转;
 * - 气炮 / 高射炮: 一个靠击退, 一个靠 45 度仰角.
 *
 * 运行: node test/loadout.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import {
  createBlueprint,
  placeCell,
  compile,
  starterBlueprint,
} from '../src/parts.js';
import { normalizeBindings } from '../src/power.js';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { CONFIG } from '../src/config.js';
import { WEAPONS } from '../src/guns.js';
import { aimDirRot, elevCapOf, engineAlive, triggered } from '../src/weapons.js';
import { engineFactor } from '../src/powertrain.js';
import { smokeCover } from '../src/smoke.js';
import { applyDamage } from '../src/damage.js';

await RAPIER.init();

const IDLE = { steer: 0, throttle: 0, brake: false, engines: [] };
const FIRE = { steer: 0, throttle: 0, brake: false, engines: [true] };
const problems = [];
const line = (s) => console.log(s);
const bad = (s) => problems.push(s);

/* 一台只有车架 / 引擎 / 座椅 / 四轮的车: 用来当靶子, 它不会还手 */
function bareShell(paint) {
  const bp = createBlueprint();
  for (let x = -1; x <= 1; x++) for (let z = -2; z <= 2; z++) placeCell(bp, x, 0, z, 'frame');
  placeCell(bp, 0, 1, -1, 'engine');
  placeCell(bp, 0, 1, 2, 'seat', 0);
  placeCell(bp, 2, 0, 2, 'steer', 0, 's');
  placeCell(bp, -2, 0, 2, 'steer', 0, 's');
  placeCell(bp, 2, 0, -2, 'drive', 0, 's');
  placeCell(bp, -2, 0, -2, 'drive', 0, 's');
  if (paint) paint(bp);
  normalizeBindings(bp);
  return bp;
}

/* 一台带指定武器的车. 武器都放在车头正前方, 于是它朝 +Z 打 */
function armed(kind, extra) {
  return bareShell((bp) => {
    placeCell(bp, 0, 1, 3, kind);
    if (extra) extra(bp);
  });
}

const yawQuat = (yaw) => ({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });

/* 把两台车面对面摆好: 玩家朝 +Z, 目标朝 -Z, 相距 dist */
function facing(physics, dist) {
  const y = physics.player.chassis.translation().y;
  physics.player.chassis.setTranslation({ x: 0, y, z: 0 }, true);
  physics.player.chassis.setRotation(yawQuat(0), true);
  physics.enemy.chassis.setTranslation({ x: 0, y, z: dist }, true);
  physics.enemy.chassis.setRotation(yawQuat(Math.PI), true);
  for (const car of [physics.player, physics.enemy]) {
    car.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
    car.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }
}

const liveHp = (car) => {
  let n = 0;
  for (const p of car.parts.blocks) if (!p.dead && !p.detached) n += p.hp;
  return n;
};

/* ---------- A. 激光: 穿透, 扣能量, 会过热 ---------- */
{
  const spec = compile(armed('laser'), { id: 'player' });
  const p = createPhysics(RAPIER, {
    playerSpec: spec,
    enemySpec: compile(bareShell(), { id: 'enemy' }),
    flat: true,
    barrels: false,
  });
  facing(p, 9);
  const slot = p.player.weapon.slots[0];
  const ammo0 = slot.ammo;
  const hp0 = liveHp(p.enemy);

  let damaged = 0;
  let beamSeen = false;
  for (let i = 0; i < 90; i++) {
    stepPhysics(p, [FIRE, IDLE]);
    if (slot.beam) beamSeen = true;
    damaged = p.enemy.parts.blocks.filter((b) => b.hp < b.maxHp).length;
  }

  line('\n=== A. 激光 ===');
  line(`  光柱出现 ${beamSeen}  被打到的方块 ${damaged} 块  目标掉血 ${(hp0 - liveHp(p.enemy)).toFixed(0)}`);
  line(`  能量 ${ammo0.toFixed(0)} → ${slot.ammo.toFixed(1)}  热量 ${slot.heat.toFixed(2)}  过热 ${slot.overheated}`);

  if (!beamSeen) bad('激光按下去没有光柱');
  if (damaged < 2) bad('激光没有穿透, 只伤到了一块');
  if (!(hp0 - liveHp(p.enemy) > 0)) bad('激光没有造成伤害');
  if (!(slot.ammo < ammo0 - 1)) bad('激光不扣能量');
  if (!slot.overheated) bad('激光一直按着不过热');

  /* 过热之后按着也不该再出光柱 */
  const cells = p.enemy.parts.blocks.reduce((s, b) => s + b.hp, 0);
  for (let i = 0; i < 30; i++) stepPhysics(p, [FIRE, IDLE]);
  const stillOn = !!slot.beam;
  const after = p.enemy.parts.blocks.reduce((s, b) => s + b.hp, 0);
  line(`  过热后继续按住 还有光柱 ${stillOn}  目标掉血 ${(cells - after).toFixed(1)}`);
  if (stillOn) bad('过热锁死之后激光还在工作');
  if (after < cells - 0.01) bad('过热锁死之后激光还在造成伤害');
}

/* ---------- B. 电子护盾: 吸收弹, 扣能量, 破盾 ---------- */
{
  const spec = compile(armed('shield'), { id: 'player' });
  const p = createPhysics(RAPIER, {
    playerSpec: spec,
    enemySpec: compile(bareShell(), { id: 'enemy' }),
    flat: true,
    barrels: false,
  });
  facing(p, 14);
  const slot = p.player.weapon.slots[0];
  const hp0 = liveHp(p.player);

  /* 先撑起来 */
  for (let i = 0; i < 10; i++) stepPhysics(p, [FIRE, IDLE]);
  const up = !!p.player.shield;
  const r = p.player.shield ? p.player.shield.radius : 0;

  /* 从外面往车里推一发穿甲弹 */
  const t = p.player.chassis.translation();
  p.projectiles.push({
    id: p.nextShotId++,
    owner: p.enemy,
    type: 'ap',
    weapon: 'ap',
    def: WEAPONS.ap,
    x: t.x,
    y: t.y + 0.4,
    z: t.z + 6,
    vx: 0,
    vy: 0,
    vz: -70,
    life: 1,
  });
  const before = slot.ammo;
  for (let i = 0; i < 40; i++) stepPhysics(p, [FIRE, IDLE]);

  line('\n=== B. 电子护盾 ===');
  line(`  罩子 ${up}  半径 ${r.toFixed(2)}m  能量 ${before.toFixed(0)} → ${slot.ammo.toFixed(0)}`);
  line(`  车体掉血 ${(hp0 - liveHp(p.player)).toFixed(0)}  场上残留弹丸 ${p.projectiles.length}`);

  if (!up) bad('按住护盾键没有撑起罩子');
  if (!(r > 1)) bad('护盾半径没有按车身大小生成');
  if (!(slot.ammo < before - 10)) bad('护盾没有按吸收的伤害扣能量');
  if (hp0 - liveHp(p.player) > 0.01) bad('护盾开着时车体还是被打到了');
  if (p.projectiles.length !== 0) bad('护盾没有把飞进来的那一发吃掉');

  /* 开盾期间炮闩锁死 */
  const shots = p.projectiles.length;
  for (let i = 0; i < 60; i++) stepPhysics(p, [FIRE, IDLE]);
  if (p.projectiles.length > shots) bad('护盾开着的时候还能开炮');
}

/* ---------- C. 电磁炮: 命中之后对方全部熄火 ---------- */
{
  const spec = compile(armed('emp'), { id: 'player' });
  const p = createPhysics(RAPIER, {
    playerSpec: spec,
    enemySpec: compile(bareShell(), { id: 'enemy' }),
    flat: true,
    barrels: false,
  });
  facing(p, 10);

  let fired = 0;
  for (let i = 0; i < 240 && p.enemy.empTimer <= 0; i++) {
    stepPhysics(p, [FIRE, IDLE]);
    fired++;
  }
  const emp = p.enemy.empTimer;
  const factor = engineFactor(p.enemy);
  const alive = engineAlive(p.enemy, 0);
  const canFire = triggered(p.enemy, { engines: [true] }, 0);

  line('\n=== C. 电磁炮 ===');
  line(`  ${fired} 步之后命中  熄火 ${emp.toFixed(2)}s  引擎出力系数 ${factor}  炮位能响 ${canFire}`);

  if (!(emp > 0)) bad('电磁炮命中之后没有熄火');
  if (factor !== 0) bad('熄火期间引擎还在出力');
  if (alive) bad('熄火期间引擎仍然算活着');
  if (canFire) bad('熄火期间炮位还能开火');

  /* 熄火会自己结束 */
  for (let i = 0; i < 200; i++) stepPhysics(p, [IDLE, IDLE]);
  if (p.enemy.empTimer > 0) bad('熄火时间不会结束');
  if (engineFactor(p.enemy) !== 1) bad('熄火结束之后引擎没有恢复');
}

/* ---------- D. 烟雾器: 身后留下雾团 ---------- */
{
  const spec = compile(armed('smoke'), { id: 'player' });
  const p = createPhysics(RAPIER, {
    playerSpec: spec,
    enemySpec: compile(bareShell(), { id: 'enemy' }),
    flat: true,
    barrels: false,
  });
  facing(p, 20);
  const slot = p.player.weapon.slots[0];

  for (let i = 0; i < 60; i++) stepPhysics(p, [FIRE, IDLE]);
  const n = p.smoke.clouds.length;
  const r0 = n ? p.smoke.clouds[0].r : 0;

  for (let i = 0; i < 180; i++) stepPhysics(p, [IDLE, IDLE]);
  const r1 = p.smoke.clouds.length ? p.smoke.clouds[0].r : 0;

  /* 一条穿过雾心的视线应当被挡住一大半 */
  const c = p.smoke.clouds[0];
  const cover = c ? smokeCover(p.smoke, c.x - 8, c.y, c.z, c.x + 8, c.y, c.z) : 0;

  line('\n=== D. 烟雾器 ===');
  line(`  雾团 ${n} 团  半径 ${r0.toFixed(2)} → ${r1.toFixed(2)}  视线遮挡 ${(cover * 100).toFixed(0)}%  能量 ${slot.ammo.toFixed(0)}`);

  if (n < 2) bad('烟雾器没有铺出雾团');
  if (!(r1 > r0)) bad('雾团没有胀开');
  if (!(cover > 0.4)) bad('烟雾挡不住视线');
  if (!(slot.ammo < slot.maxAmmo)) bad('烟雾器不扣弹药');
}

/* ---------- E. 维修器: 修最近的受损块, 修不活打爆的 ---------- */
{
  const bp = bareShell((b) => placeCell(b, 1, 1, -1, 'repair'));
  const spec = compile(bp, { id: 'player' });
  const p = createPhysics(RAPIER, { playerSpec: spec, flat: true, barrels: false, enemy: false });
  const car = p.player;

  /* 打伤两块: 一块轻伤, 一块直接打爆 */
  const alive = car.parts.blocks.filter((b) => b.slot === 'frame');
  const hurt = alive[0];
  const killed = alive[1];
  hurt.hp = hurt.maxHp * 0.4;
  applyDamage(killed, 'ap', 9999);
  killed.dead = true;

  const fuel0 = car.fuel.value;
  const hurt0 = hurt.hp;
  for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE]);
  const hurt1 = hurt.hp;

  line('\n=== E. 维修器 ===');
  line(`  受损块 ${hurt0.toFixed(0)} → ${hurt1.toFixed(0)} HP  油 ${fuel0.toFixed(1)} → ${car.fuel.value.toFixed(1)}`);
  line(`  被打爆的那块 血量 ${killed.hp.toFixed(0)}  死亡 ${killed.dead}`);

  if (!(hurt1 > hurt0 + 10)) bad('维修器没有把受损块修回来');
  if (!(car.fuel.value < fuel0)) bad('维修器不烧油');
  if (!killed.dead || killed.hp !== 0) bad('维修器把已经打爆的方块修活了');

  /* 引擎打掉之后它就不转了 */
  for (const b of car.parts.blocks) if (b.slot === 'engine') b.dead = true;
  hurt.hp = hurt.maxHp * 0.4;
  const h2 = hurt.hp;
  for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE]);
  line(`  没有引擎之后 60 步修了 ${(hurt.hp - h2).toFixed(1)} HP`);
  if (hurt.hp > h2 + 0.01) bad('没有引擎的时候维修器还在工作');
}

/* ---------- F. 气炮与被吹翻, 高射炮的仰角 ---------- */
{
  const air = WEAPONS.air;
  const p = createPhysics(RAPIER, {
    playerSpec: compile(armed('air'), { id: 'player' }),
    enemySpec: compile(bareShell(), { id: 'enemy' }),
    flat: true,
    barrels: false,
  });
  facing(p, 6);
  const slot = p.player.weapon.slots[0];
  /*
   * 记录 命中瞬间的最大竖直速度, 而不是最后一帧的速度:
   * 被吹起来之后车会落回去, 末帧的 vy 往往是负的 —— 那不代表没掀起来.
   */
  let hit = false;
  let maxVy = -9;
  for (let i = 0; i < 180; i++) {
    stepPhysics(p, [FIRE, IDLE]);
    const v = p.enemy.chassis.linvel();
    maxVy = Math.max(maxVy, v.y);
    if (Math.hypot(v.x, v.y, v.z) > 1.5) hit = true;
  }

  line('\n=== F. 气炮与高射炮 ===');
  line(`  气炮命中 ${hit}  最大上抬 ${maxVy.toFixed(2)} m/s  击退基数 ${air.knock}`);
  if (!hit) bad('气炮没有把目标推动');
  if (!(maxVy > 0.8)) bad('气炮没有把目标往上掀, 只是水平推');

  /* 高射炮: 出厂 45 度, 上限 ±15 度 */
  const aaSpec = compile(armed('aa'), { id: 'player' });
  const aaSlot = aaSpec.weapon.slots[0];
  const p2 = createPhysics(RAPIER, { playerSpec: aaSpec, flat: true, barrels: false, enemy: false });
  const dir = aimDirRot(p2.player, aaSlot.rot, {}, aaSlot.elev, elevCapOf(WEAPONS.aa));
  const deg = (Math.atan2(dir.y, Math.hypot(dir.x, dir.z)) * 180) / Math.PI;

  line(`  高射炮出厂仰角 ${((aaSlot.elev * 180) / Math.PI).toFixed(0)}°  实际打出 ${deg.toFixed(0)}°`);
  if (Math.abs(aaSlot.elev - Math.PI / 4) > 0.01) bad('高射炮出厂不是 45 度');
  if (!(WEAPONS.aa.elevLimit >= Math.PI / 12 - 1e-6)) bad('高射炮不能上下调 15 度');
  if (!(deg > 40 && deg < 50)) bad('高射炮打出去的弹道不在 45 度附近');
}

/* ---------- G. 制弹机给护盾补能量 ---------- */
{
  const bp = armed('shield', (b) => placeCell(b, 1, 1, 3, 'ammoMaker'));
  normalizeBindings(bp);
  const spec = compile(bp, { id: 'player' });
  const p = createPhysics(RAPIER, { playerSpec: spec, flat: true, barrels: false, enemy: false });
  const slot = p.player.weapon.slots[0];
  slot.ammo = 100;
  const before = slot.ammo;
  for (let i = 0; i < 120; i++) stepPhysics(p, [IDLE]);

  line('\n=== G. 护盾补能 ===');
  line(`  制弹机 ${slot.makers} 台  能量 ${before} → ${slot.ammo.toFixed(1)}`);
  /*
   * 注意: 这里没有配到炮 —— 按新规则, 制弹机不会自动就近接线,
   * 于是它必须由蓝图显式指定. 这一段同时守着 不自动配对 这条改动.
   */
  if (slot.makers !== 0) bad('制弹机又自动就近配对了');
  if (slot.ammo > before + 1e-6) bad('未配对的制弹机竟然在补能');
}

if (problems.length === 0) {
  line('\n=== 结论 ===');
  line('  全部通过');
} else {
  line('\n=== 结论 ===');
  line('  待调:');
  for (const s of problems) line(`   - ${s}`);
}
