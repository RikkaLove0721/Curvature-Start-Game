/*
 * 补给组件与护盾的验收: 弹药箱 / 制油机 / 制弹机 / 完整度护盾 / 撞击伤人 / 地图补给.
 *
 * 这一套全是 新机制 的数值口径与边界, 所以每一项都从 拆掉组件 或 换一台车 开始,
 * 而不是只读配置数字. 运行: node test/support.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import {
  compile,
  starterBlueprint,
  placeCell,
  PARTS,
  PART_ORDER,
} from '../src/parts.js';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { CONFIG } from '../src/config.js';
import { wheelProtect, riderProtect, structureRatio } from '../src/damage.js';
import { makerRate, regenAmmo } from '../src/guns.js';
import { stepFuel } from '../src/powertrain.js';
import { stepPickups } from '../src/pickups.js';
import { normalizeBindings, bindGun, gunOf, nearestGun, ammoMakerCells } from '../src/power.js';

await RAPIER.init();

const DT = CONFIG.fixedDt;
const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };
const GO = { steer: 0, throttle: 1, brake: false, fire: false };
const problems = [];
const line = (s) => console.log(s);

/*
 * 一台只带指定补给的起始车: 起始蓝图自带一门炮与一只油箱.
 *
 * 制弹机默认 未配对 —— 之所以要在这里显式接线, 是因为 放下就自动接最近的炮
 * 曾经让 别的炮 凭空多出一台供弹机 (面板上写着 由 1 台制弹机供弹, 而玩家
 * 从没连过它). 接线现在只由玩家点出来, 测试也一样.
 */
function withParts(extra, pairAll = true) {
  const bp = starterBlueprint();
  for (const [x, y, z, kind] of extra) placeCell(bp, x, y, z, kind);
  normalizeBindings(bp);
  if (pairAll) {
    for (const m of ammoMakerCells(bp)) {
      const g = nearestGun(bp, m);
      if (g) bindGun(m, g);
    }
  }
  return bp;
}

const slotsOf = (spec) => (spec.weapon ? spec.weapon.slots : []);

/* ---------- A. 弹药箱: 总量随箱子涨, 每门炮的份额随炮数缩 ---------- */
{
  const plain = compile(starterBlueprint(), { id: 'player' });
  const one = compile(withParts([[-1, 1, 3, 'ammoBox']]), { id: 'player' });
  const two = compile(withParts([[-1, 1, 3, 'ammoBox'], [-1, 1, 2, 'ammoBox']]), { id: 'player' });
  /* 两箱两炮: 同一份总量被摊到两条火力通道上 */
  const twoGuns = compile(
    withParts([[-1, 1, 3, 'ammoBox'], [-1, 1, 2, 'ammoBox'], [0, 0, 4, 'gun']]),
    { id: 'player' }
  );

  const a0 = slotsOf(plain)[0].ammo;
  const a1 = slotsOf(one)[0].ammo;
  const a2 = slotsOf(two)[0].ammo;
  const g2 = slotsOf(twoGuns).map((s) => s.ammo);

  line('\n=== A. 弹药箱 ===');
  line(`  无箱 ${a0} 发   一箱 ${a1}   两箱 ${a2}`);
  line(`  两箱两炮 每门 ${g2.join(' / ')} 发   (总 ${g2.reduce((s, n) => s + n, 0)})`);

  const perBox = CONFIG.support.ammoPerBox;
  if (a1 !== a0 + perBox) problems.push('一个弹药箱没有给整门炮加满一份份额');
  if (a2 !== a0 + perBox * 2) problems.push('弹药箱的收益不是线性叠加');
  if (!(g2[0] < a2)) problems.push('炮数变多之后每门分到的弹药没有变少');
  if (g2.reduce((s, n) => s + n, 0) !== 2 * a0 + perBox * 2) {
    problems.push('两炮分弹药之后总量不对, 说明份额不是按炮数平分的');
  }
  if (slotsOf(two)[0].maxAmmo !== a2) problems.push('弹药上限没有跟着箱子一起涨');
}

/* ---------- B. 油量: 取消自动回油, 制油机是唯一来源 ---------- */
{
  /* 没有制油机, 松开油门也要掉油 —— 这一条就是 取消自动恢复 的断言 */
  const dry = createPhysics(RAPIER, {
    flat: true,
    enemy: false,
    playerSpec: compile(starterBlueprint(), { id: 'player' }),
  });
  const f0 = dry.player.fuel.value;
  for (let i = 0; i < 120; i++) stepPhysics(dry, [IDLE]);
  const fIdle = dry.player.fuel.value;

  const makerSpec = compile(withParts([[-1, 1, 3, 'oilMaker'], [-1, 1, 2, 'oilMaker']]), {
    id: 'player',
  });
  const wet = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: makerSpec });
  wet.player.fuel.value = 20;
  for (let i = 0; i < 120; i++) stepPhysics(wet, [IDLE]);
  const fMaker = wet.player.fuel.value;

  /* 满油门顶速: 有制油机也追不上消耗, 于是 猛踩油门还是要烧干 */
  const hard = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: makerSpec });
  hard.player.fuel.value = hard.player.fuel.cap;
  for (let i = 0; i < 600; i++) stepPhysics(hard, [GO]);
  const fHard = hard.player.fuel.value;

  /*
   * 单位油耗直接量: 顶速满油门跑一秒, 掉多少油.
   * 这条比 跑十秒看剩多少 稳 —— 十秒里的车速取决于加速, 而这一条只量曲线.
   * 油箱给 60 (基础容量), 否则 value 会被上限夹住, 量到的是夹取量而不是消耗.
   */
  const stub = {
    fuel: { value: 60, cap: 60 },
    parts: { blocks: [] },
    weapon: { slots: [] },
  };
  const P = CONFIG.powertrain;
  stepFuel(stub, { throttle: 1 }, 24, 1);
  const burnPerSecond = 60 - stub.fuel.value;
  const idleStub = { fuel: { value: 60, cap: 60 }, parts: { blocks: [], wheels: [] } };
  stepFuel(idleStub, { throttle: 0 }, 0, 1);
  const idlePerSecond = 60 - idleStub.fuel.value;

  line('\n=== B. 油量 ===');
  line(`  无制油机 静止 2s  ${f0.toFixed(1)} → ${fIdle.toFixed(1)}`);
  line(`  两台制油机 20 起 2s → ${fMaker.toFixed(1)}`);
  line(`  两台制油机 满油门 10s  满箱 ${hard.player.fuel.cap.toFixed(0)} → ${fHard.toFixed(1)}`);
  line(`  24 m/s 满油门 ${burnPerSecond.toFixed(2)}/秒   静止 ${idlePerSecond.toFixed(2)}/秒`);

  if (!(fIdle < f0 - 0.1)) problems.push('松开油门仍在自动回油, 取消自动恢复没生效');
  if (!(fMaker > 20.5)) problems.push('制油机没有回油, 或者回得太慢看不出');
  if (!(fHard < hard.player.fuel.cap * 0.96)) problems.push('满油门跑十秒几乎不掉油, 油量约束太软');
  /* 旧版顶速满油门约 2.5/秒, 现在要明显更快 */
  if (!(burnPerSecond > 4)) problems.push('油耗没有变快, 顶速满油门仍然不到 4/秒');
}

/* ---------- C. 制弹机: 就近配对, 补到上限, 多台摊薄 ---------- */
{
  const spec = compile(withParts([[1, 1, 3, 'ammoMaker'], [-1, 1, 3, 'ammoMaker']]), { id: 'player' });
  const p = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: spec });
  const slot = p.player.weapon.slots[0];
  const makers = slot.makers;

  /* 打空一半, 跑两秒, 看补回来多少 */
  slot.ammo = 0;
  const before = slot.ammo;
  for (let i = 0; i < 120; i++) stepPhysics(p, [IDLE]);
  const after = slot.ammo;

  /* 补到上限就停: 差一发时跑两秒, 应当正好停在上限上 */
  slot.ammo = slot.maxAmmo - 1;
  for (let i = 0; i < 120; i++) stepPhysics(p, [IDLE]);
  const capped = slot.ammo;

  const r1 = makerRate(1, CONFIG.support.ammoRate, CONFIG.support.ammoPairExponent);
  const r4 = makerRate(4, CONFIG.support.ammoRate, CONFIG.support.ammoPairExponent);

  /* 两门炮, 两台制弹机放在不同侧: 应该各自配到最近的那一门 */
  const split = compile(
    withParts([[0, 0, 4, 'gun'], [0, 1, 4, 'ammoMaker'], [0, 0, 2, 'ammoMaker']]),
    { id: 'player' }
  );
  const sp = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: split });
  const pairCounts = sp.player.weapon.slots.map((s) => s.makers);

  line('\n=== C. 制弹机 ===');
  line(`  起始车旁边 ${makers} 台   空弹 0 → ${after.toFixed(2)} (2s)   ${capped.toFixed(1)} / 上限 ${slot.maxAmmo}`);
  line(`  1 台 ${r1.toFixed(2)} 发/秒   4 台 ${r4.toFixed(2)} 发/秒, 平均每台 ${(r4 / 4).toFixed(2)}`);
  line(`  两台炮各自配到 ${pairCounts.join(' / ')} 台`);

  if (makers !== 2) problems.push('制弹机没有按最近距离配到那门炮');
  if (!(after > 1)) problems.push('制弹机两秒没补出弹药');
  if (capped > slot.maxAmmo + 1e-6) problems.push('补弹没有在上限处停住');
  if (!(r4 / 4 < r1)) problems.push('堆制弹机之后平均恢复速度没有下降');
  if (!(pairCounts[0] >= 1 && pairCounts[1] >= 1)) problems.push('两台炮没有各自分到制弹机');
  if (regenAmmo(p.player, 0) !== 0) problems.push('dt 为 0 时补弹不该有产出');
}

/* ---------- D. 完整度护盾: 车越完整, 轮胎与人越难打 ---------- */
{
  const p = createPhysics(RAPIER, {
    flat: true,
    enemy: false,
    playerSpec: compile(starterBlueprint(), { id: 'player' }),
  });
  const car = p.player;
  const wFull = wheelProtect(car);
  const rFull = riderProtect(car);

  /* 一半血: 护盾按比例减半 */
  for (const b of car.parts.blocks) b.hp = b.maxHp * 0.5;
  const wHalf = wheelProtect(car);

  /* 全灭: 回到没有护盾 */
  for (const b of car.parts.blocks) {
    b.hp = 0;
    b.dead = true;
  }
  const wDead = wheelProtect(car);
  const rDead = riderProtect(car);
  const ratio = structureRatio(car);

  line('\n=== D. 完整度护盾 ===');
  line(`  满血 轮胎 ×${wFull.toFixed(2)}  人物 ×${rFull.toFixed(2)}`);
  line(`  半血 轮胎 ×${wHalf.toFixed(2)}`);
  line(`  全毁 (完整度 ${(ratio * 100).toFixed(0)}%) 轮胎 ×${wDead.toFixed(2)}  人物 ×${rDead.toFixed(2)}`);

  const C = CONFIG.combat.protect;
  if (Math.abs(wFull - (1 - C.wheel)) > 0.02) problems.push('满血车的轮胎减伤与配置不一致');
  if (!(rFull < wFull)) problems.push('人对减伤的要求应该比轮胎更高');
  if (!(wHalf > wFull && wHalf < wDead)) problems.push('护盾没有随完整度线性变化');
  if (Math.abs(wDead - 1) > 0.02) problems.push('车体归零之后轮胎仍带着护盾');
  if (Math.abs(rDead - 1) > 0.02) problems.push('车体归零之后人物仍带着护盾');
}

/* ---------- E. 撞击伤人: 残破车的驾驶员几乎一定被撞下去 ---------- */
{
  function ram(victimIntact, speed) {
    /* 用同一套世界: 造一台对手车放在玩家前面, 然后让玩家高速撞上去 */
    const world = createPhysics(RAPIER, {
      flat: true,
      playerSpec: compile(starterBlueprint(), { id: 'player' }),
      enemySpec: compile(starterBlueprint(), { id: 'foe' }),
    });
    const a = world.player;
    const b = world.enemy;
    const t = a.chassis.translation();
    b.chassis.setTranslation({ x: t.x, y: t.y, z: t.z - 5 }, true);
    b.chassis.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    b.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
    a.chassis.setLinvel({ x: 0, y: 0, z: -speed }, true);

    if (!victimIntact) {
      /* 先把对手打成一堆破铁: 完整度 0, 护盾应当归零 */
      for (const blk of b.parts.blocks) {
        blk.hp = 0;
        blk.dead = true;
      }
    }

    const hpBefore = b.rider.hp;
    for (let i = 0; i < 90; i++) stepPhysics(world, [IDLE, IDLE]);
    return { before: hpBefore, after: b.rider.hp, intact: victimIntact, v: speed };
  }

  const intactFast = ram(true, 18);
  const wreckFast = ram(false, 18);
  const intactSlow = ram(true, 5);

  line('\n=== E. 撞击伤人 ===');
  line(`  完整车 ${intactFast.v} m/s  ${intactFast.before} → ${intactFast.after.toFixed(0)}`);
  line(`  残破车 ${wreckFast.v} m/s  ${wreckFast.before} → ${wreckFast.after.toFixed(0)}`);
  line(`  完整车 ${intactSlow.v} m/s  ${intactSlow.before} → ${intactSlow.after.toFixed(0)}`);

  const dIntact = intactFast.before - intactFast.after;
  const dWreck = wreckFast.before - wreckFast.after;
  const dSlow = intactSlow.before - intactSlow.after;

  if (!(dIntact > 8)) problems.push('高速撞击对完整车的人几乎没伤害');
  if (!(dWreck > dIntact * 1.8)) problems.push('残破车被撞时人没有吃到成倍的伤害, 护盾没跟上完整度');
  if (!(dWreck > 60)) problems.push('残破车被撞一下居然没被打掉大半条命, 撞人的威胁太弱');
  if (dSlow > 3) problems.push('低速顶一下也会伤人, 撞击门槛失效');
}

/* ---------- F. 地图补给: 能刷新, 能被捡到, 捡完会重生 ---------- */
{
  const p = createPhysics(RAPIER, {
    flat: true,
    barrels: true,
    enemy: false,
    playerSpec: compile(starterBlueprint(), { id: 'player' }),
  });
  const store = p.pickups;
  const count = store ? store.list.length : 0;

  /* 把车挪到第一个补给上, 应当被捡走 */
  const item = store.list[0];
  const f0 = (p.player.fuel.value = 10);
  p.player.chassis.setTranslation({ x: item.x, y: item.y + 1, z: item.z }, true);
  const evs = stepPickups(p, DT);
  const got = p.player.fuel.value - f0;

  /* 重生: 把计时器推到底, 应该重新出现 (或在别处出现) */
  item.timer = 0.01;
  stepPickups(p, DT);

  line('\n=== F. 地图补给 ===');
  line(`  场上 ${count} 个   捡到 ${evs.length} 次, 油量 +${got.toFixed(0)}`);
  line(`  重生后 active=${item.active}`);

  if (count < 4) problems.push('地图补给太少, 开局找不到东西可捡');
  if (evs.length !== 1) problems.push('开过去没有捡起补给');
  if (!(got > 30)) problems.push('油桶回油量太低, 对不起绕路');
  if (!item.active) problems.push('补给没有重生');
  if (!store.list.every((x) => Math.abs(x.x) <= CONFIG.world.arena && Math.abs(x.z) <= CONFIG.world.arena)) {
    problems.push('补给被刷到场地之外');
  }
}

/* ---------- G. 零件表与面板 ---------- */
{
  const newParts = ['ammoBox', 'oilMaker', 'ammoMaker'];
  line('\n=== G. 零件表 ===');
  for (const k of newParts) {
    const def = PARTS[k];
    line(`  ${def.name}  密度 ${def.density}  在面板 ${PART_ORDER.includes(k) ? '是' : '否'}`);
    if (!def) problems.push(`零件表缺 ${k}`);
    /* 补给件必须真的重: 这是它们的定价 */
    if (def && def.density < 800) problems.push(`${def.name} 太轻, 补给件应当用重量换续航`);
  }
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');

process.exitCode = problems.length ? 1 : 0;
