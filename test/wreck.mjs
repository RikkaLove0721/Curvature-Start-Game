/*
 * 掉血前的那几道门: 开火键 / 制弹机配对 / 车毁 / 人挨打的体积.
 *
 * 这一套对应四个 玩家会直接感觉到 的改动:
 * - 开火只认引擎键 (鼠标左键不再是开火键);
 * - 制弹机只能喂一门炮, 喂谁由玩家在车库点;
 * - 车架打光 = 车毁 (人随车走, 轮子退役, 不再浮在天上);
 * - 人的受击体积盖住躯干与头 (以前只有一个头顶的球, 打胸口不掉血).
 *
 * 运行: node test/wreck.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import {
  compile,
  starterBlueprint,
  placeCell,
  removeCell,
  validate,
  PARTS,
} from '../src/parts.js';
import {
  bindGun,
  gunOf,
  unbindGun,
  normalizeBindings,
  nearestGun,
} from '../src/power.js';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { applyDamage } from '../src/damage.js';
import { breakPart } from '../src/breakage.js';
import { WEAPONS } from '../src/guns.js';
import { riderLocalPos } from '../src/rider.js';
import { CONFIG } from '../src/config.js';

await RAPIER.init();

const IDLE = { steer: 0, throttle: 0, brake: false, engines: [] };
const problems = [];
const line = (s) => console.log(s);
const bad = (s) => problems.push(s);

/*
 * 从车头正前方朝驾驶员打一发弹: 弹丸直接注入, 于是不依赖炮口与朝向.
 * 从 +z 打向 -z 是因为 起始车 的座椅在车头一侧 —— 从车尾打过去会先撞上后车架.
 */
function shootAtRider(p, car, def, dz = 16) {
  const t = car.chassis.translation();
  const local = riderLocalPos(car.rider);
  p.projectiles.push({
    def,
    owner: p.player,
    damage: def.damage,
    life: def.range / def.speed,
    x: t.x + local.x,
    y: t.y + local.y,
    z: t.z + local.z + dz,
    vx: 0,
    vy: 0,
    vz: -def.speed,
  });
  for (let i = 0; i < 40; i++) stepPhysics(p, [IDLE, IDLE]);
}

function slotOf(spec, key) {
  return (spec.weapon ? spec.weapon.slots : []).find((s) => s.weapon === key) || null;
}

/* ---------- A. 开火只认引擎键 ---------- */
{
  const spec = compile(starterBlueprint(), { id: 'player' });
  const p = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: spec });
  const slot = p.player.weapon.slots[0];

  /* 只有 fire 标记, 没有引擎键: 一炮都不该响 */
  const before = p.player.stats.shots;
  for (let i = 0; i < 90; i++) stepPhysics(p, [{ ...IDLE, fire: true }, IDLE]);
  const byMouse = p.player.stats.shots - before;

  /* 点亮引擎1 (Shift, 下标 0): 应当开火 */
  const mid = p.player.stats.shots;
  for (let i = 0; i < 90; i++) stepPhysics(p, [{ ...IDLE, engines: [true] }, IDLE]);
  const byEngine = p.player.stats.shots - mid;

  line('\n=== A. 开火键 ===');
  line(`  只按鼠标 (fire:true)  ${byMouse} 发   按引擎1 (Shift)  ${byEngine} 发`);
  if (byMouse !== 0) bad('鼠标左键仍然能开火');
  if (byEngine <= 0) bad('引擎键开不了火');
  if (!(slot.ammo < slot.maxAmmo)) bad('开火之后弹药没有减少');
}

/* ---------- B. 制弹机手动配对: 只喂一门 ---------- */
{
  const bp = starterBlueprint();
  /* 起始车自带一门炮 (0,0,3). 再加一门机枪与一台制弹机 */
  placeCell(bp, 1, 1, 3, 'mg');
  placeCell(bp, 0, 1, 3, 'ammoMaker');
  normalizeBindings(bp);

  const maker = bp.get('0,1,3');
  const gunA = bp.get('0,0,3');
  const gunB = bp.get('1,1,3');

  const autoNear = gunOf(bp, maker);
  const autoKey = autoNear ? `${autoNear.x},${autoNear.y},${autoNear.z}` : 'none';

  /* 手动改配到另一门炮: 只该有一条线 */
  const okBind = bindGun(maker, gunB);
  const afterBind = gunOf(bp, maker);
  const oneLine = afterBind === gunB;

  const spec = compile(bp, { id: 'player' });
  const apSlot = slotOf(spec, 'ap');
  const mgSlot = slotOf(spec, 'mg');

  /* 取消配对 */
  const okUnbind = unbindGun(maker);
  const spec2 = compile(bp, { id: 'player' });

  /* 删掉被喂的那门炮: 配对必须一起断掉 */
  bindGun(maker, gunB);
  removeCell(bp, gunB.x, gunB.y, gunB.z);
  const afterDelete = maker.gunPair;
  const warn = validate(bp).warnings.join(' | ');

  /*
   * 新放下的机器 不自动接线.
   *
   * 旧版在这里 就近默认配对, 结果是玩家给 A 炮配机器, 最近的却是 B 炮 ——
   * B 炮的卡片上于是凭空出现 由 1 台制弹机供弹. 现在默认未配对,
   * 面板给橙色提示, 接线只由玩家点出来.
   */
  const bp2 = starterBlueprint();
  placeCell(bp2, 0, 0, -1, 'mg');
  placeCell(bp2, 1, 0, -1, 'ammoMaker');
  const autoM = bp2.get('1,0,-1');
  const near = nearestGun(bp2, autoM);
  const autoOk = gunOf(bp2, autoM) === null && !!near;

  line('\n=== B. 制弹机配对 ===');
  line(`  放下时默认接 ${autoKey || '未配对'}   手动改配 ${afterBind === gunB ? '成功' : '失败'}`);
  line(`  编译后 灭火炮 ${mgSlot ? mgSlot.makers : 0} 台 · 火炮 ${apSlot ? apSlot.makers : 0} 台`);
  line(`  取消配对 ${okUnbind ? '成功' : '失败'}   删炮之后配对 ${afterDelete}`);
  line(`  警告: ${warn || '(无)'}`);

  if (autoNear !== null) bad('放下制弹机时仍然自动接了最近的炮');
  if (!okBind || !oneLine) bad('手动改配没有生效, 或者一台机器接了不止一门炮');
  if (!mgSlot || mgSlot.makers !== 1) bad('改配之后被喂的那门炮没有拿到制弹机');
  if (!apSlot || apSlot.makers !== 0) bad('原来的炮没有松开, 一台机器喂了两门炮');
  if (!okUnbind || gunOf(bp, maker) !== null) bad('取消配对没有把线断开');
  if (afterDelete !== null) bad('删炮之后制弹机还留着一条指向空格子的配对');
  if (!/没配对武器/.test(warn)) bad('未配对的制弹机没有进警告');
  if (!autoOk) bad('新放下的制弹机应当未配对, 且附近确实有一门炮');
  if (spec2.weapon && slotOf(spec2, 'mg') && slotOf(spec2, 'mg').makers !== 0) {
    bad('取消配对之后还在补弹');
  }
}

/* ---------- C. 车毁: 人随车走, 轮子退役 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true });
  for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE, IDLE]);
  const car = p.enemy;
  const riderBefore = car.rider.alive;

  /* 把对面的方块全部打爆 */
  for (const b of car.parts.blocks) {
    if (b.dead || b.detached) continue;
    const r = applyDamage(b, 'ap', 9999);
    if (r.destroyed) breakPart(p, car, b);
  }
  for (let i = 0; i < 30; i++) stepPhysics(p, [IDLE, IDLE]);

  const live = car.parts.blocks.filter((b) => !b.dead && !b.detached).length;
  const retired = car.parts.wheels.filter((w) => w.retired).length;

  line('\n=== C. 车毁 ===');
  line(`  方块打光后 存活 ${live} 块 · 轮子退役 ${retired}/${car.parts.wheels.length}`);
  line(`  人 ${riderBefore ? '活着' : '已死'} → ${car.rider.alive ? '活着' : '倒下'} · 结算 ${p.outcome ? '已出' : '没出'}`);

  if (live !== 0) bad('测试没有把方块打光');
  if (car.rider.alive) bad('车架打光了人还活着 (会浮在半空)');
  if (!car.wrecked) bad('没有标记 车毁');
  if (retired !== car.parts.wheels.length) bad('车毁之后还有轮子挂着');
  if (!p.outcome || p.outcome.playerLost !== false) bad('车毁没有判负');
}

/* ---------- D. 人挨打的体积: 打胸口要掉血 ---------- */
{
  /* 两边都用蓝图车: 预设车的驾驶员缩在密闭车体里, 从侧面本来就打不到 */
  const p = createPhysics(RAPIER, {
    flat: true,
    playerSpec: compile(starterBlueprint(), { id: 'player' }),
    enemySpec: compile(starterBlueprint(), { id: 'foe' }),
  });
  for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE, IDLE]);
  const car = p.enemy;

  const hp0 = car.rider.hp;
  shootAtRider(p, car, WEAPONS.mg);
  const hpChest = car.rider.hp;

  /* 座椅被打掉之后, 人仍然坐在残骸上, 仍然该挨打 */
  const seat = car.parts.blocks.find((b) => b.slot === 'seat');
  let seatGone = '无座椅格';
  if (seat) {
    const r = applyDamage(seat, 'ap', 9999);
    if (r.destroyed) breakPart(p, car, seat);
    seatGone = seat.dead ? '已打掉' : '还在';
  }
  const hp1 = car.rider.hp;
  shootAtRider(p, car, WEAPONS.mg);
  const hp2 = car.rider.hp;

  line('\n=== D. 人挨打的体积 ===');
  line(`  打胸口 ${hp0.toFixed(0)} → ${hpChest.toFixed(1)}`);
  line(`  座椅${seatGone}之后再打 ${hp1.toFixed(1)} → ${hp2.toFixed(1)}`);
  if (!(hpChest < hp0)) bad('瞄准胸口打不掉血 (受击球仍然只盖着头顶)');
  if (!(hp2 < hp1)) bad('座椅被打掉之后人就打不着了');
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');
process.exitCode = problems.length ? 1 : 0;
void PARTS;
void CONFIG;
