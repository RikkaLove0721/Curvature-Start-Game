/*
 * 新造物的验收: 旗帜 / 履带轮 / 防弹窗 / 火枪.
 *
 * 这四件各自改变一条规则, 所以每一件都要验 规则本身, 而不只是 数据存在:
 * - 旗帜: 极轻, 每格自带颜色, 且颜色可以被改;
 * - 履带: 相邻同尺寸成组, 组越大每块越耐打, 出力比轮子低, 起伏地形再低;
 * - 防弹窗: 对穿甲与爆破的倍率明显低于装甲;
 * - 火枪: 射程短、射速高、弹种是 fire.
 *
 * 运行: node test/gear.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createBlueprint, placeCell, analyze, compile, setCellColor, groupTracks, PARTS } from '../src/parts.js';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { multiplierOf, hpOf, applyDamage } from '../src/damage.js';
import { WEAPONS, WEAPON_FOR_SLOT } from '../src/guns.js';
import { CONFIG } from '../src/config.js';
import { normalizeBindings, trackBelts, unbindBelt } from '../src/power.js';

await RAPIER.init();

const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };
const GO = { steer: 0, throttle: 1, brake: false, fire: false };
const problems = [];
const line = (s) => console.log(s);

/* 一台能跑的最小车. paint 里加自己的零件 */
function shell(paint) {
  const bp = createBlueprint();
  for (let x = -1; x <= 1; x++) for (let z = -2; z <= 1; z++) placeCell(bp, x, 0, z, 'frame');
  placeCell(bp, 0, 1, -1, 'engine');
  placeCell(bp, 0, 0, 2, 'seat', 0);
  paint(bp);
  /* 出厂接线: 这些验收测的是造物本身, 不是配对交互 */
  normalizeBindings(bp);
  return bp;
}

/* ---------- A. 旗帜 ---------- */
{
  line('\n=== A. 旗帜 ===');
  const bp = shell((b) => {
    placeCell(b, 0, 1, -2, 'flag');
    placeCell(b, 1, 0, 1, 'steer', 0, 's');
    placeCell(b, -1, 0, 1, 'steer', 0, 's');
    placeCell(b, 1, 0, -2, 'drive', 0, 's');
    placeCell(b, -1, 0, -2, 'drive', 0, 's');
  });

  const cell = bp.get('0,1,-2') || [...bp.values()].find((c) => c.kind === 'flag');
  const a = analyze(bp);
  const colors = PARTS.flag.flagColors;
  line(`  密度 ${PARTS.flag.density} kg/m³  格数 ${a.count}  默认色 #${cell.color.toString(16)}  可选色 ${colors.length}`);

  if (PARTS.flag.density > 60) problems.push('旗帜不够轻');
  if (colors.length !== 7) problems.push('旗帜不是七种颜色');
  if (!colors.includes(cell.color)) problems.push('旗帜默认色不在七色表里');

  /* 换色 */
  const ok = setCellColor(bp, cell.x, cell.y, cell.z, colors[3]);
  const after = [...bp.values()].find((c) => c.kind === 'flag');
  line(`  换色 ${ok} → #${after.color.toString(16)}`);
  if (!ok || after.color !== colors[3]) problems.push('旗帜换色没生效');

  /* 非法色要被拒 */
  if (setCellColor(bp, cell.x, cell.y, cell.z, 0x123456)) problems.push('旗帜接受了不在色表里的颜色');

  /* 编译后颜色必须带到方块上 */
  const spec = compile(bp, { id: 'player' });
  const flagBlock = spec.blocks.find((b) => b.slot === 'flag');
  line(`  编译后 flag 方块色 #${flagBlock.color.toString(16)}`);
  if (flagBlock.color !== colors[3]) problems.push('编译时丢了旗帜的颜色');
}

/* ---------- B. 履带: 分组 ---------- */
{
  line('\n=== B. 履带分组 ===');
  const bp = shell((b) => {
    placeCell(b, 0, 1, 2, 'gun', 0);
    /* 左侧四节连成一条, 右侧两节, 再单独一个大号: 应当分成三组 */
    for (const z of [1, 0, -1, -2]) placeCell(b, 2, 0, z, 'track', 0, 's');
    for (const z of [1, 0]) placeCell(b, -2, 0, z, 'track', 0, 's');
    placeCell(b, 0, 0, -3, 'track', 0, 'l');
  });
  const spec = compile(bp, { id: 'player' });
  const tracks = spec.wheels.filter((w) => w.track);
  const groups = new Map();
  for (const w of tracks) groups.set(w.trackGroup, (groups.get(w.trackGroup) || 0) + 1);
  line(`  履带 ${tracks.length} 节  组 ${groups.size}  各组大小 ${[...groups.values()].join('/')}`);

  if (groups.size !== 3) problems.push('履带没有按 相邻 + 同尺寸 正确分组');

  /* 大号单独成组: 尺寸不同不该连 */
  const lone = tracks.find((w) => w.size === 'l');
  if (lone.trackCount !== 1) problems.push('不同尺寸的履带被连成了一组');

  /* 纯函数也要能单独跑 */
  const fp = groupTracks(tracks);
  if (fp.length !== 3) problems.push('groupTracks 与 compile 的结果不一致');
}

/* ---------- C. 履带: 组越大越耐打 ---------- */
{
  line('\n=== C. 履带共享生命 ===');
  const mk = (n) => {
    const bp = shell((b) => {
      placeCell(b, 0, 1, 2, 'gun', 0);
      const zs = [1, 0, -1, -2];
      for (let i = 0; i < n; i++) placeCell(b, 2, 0, zs[i], 'track', 0, 's');
      for (let i = 0; i < n; i++) placeCell(b, -2, 0, zs[i], 'track', 0, 's');
    });
    return compile(bp, { id: 'player' });
  };

  const one = mk(1);
  const four = mk(4);
  const p1 = createPhysics(RAPIER, { playerSpec: one, flat: true, barrels: false, enemy: false });
  const p4 = createPhysics(RAPIER, { playerSpec: four, flat: true, barrels: false, enemy: false });
  const hp1 = p1.player.parts.wheels[0].maxHp;
  const hp4 = p4.player.parts.wheels[0].maxHp;

  line(`  单节履带 ${hp1.toFixed(0)} HP   四节履带 ${hp4.toFixed(0)} HP`);
  if (!(hp4 > hp1 * 2)) problems.push('履带组变大之后每块没有明显变耐打');
}

/* ---------- D. 履带: 比轮子慢, 起伏更慢 ---------- */
{
  line('\n=== D. 履带速度 ===');
  const run = (kind, rough) => {
    const bp = shell((b) => {
      placeCell(b, 0, 1, 2, 'gun', 0);
      if (kind === 'track') {
        for (const x of [2, -2]) for (const z of [1, 0, -1, -2]) placeCell(b, x, 0, z, 'track', 0, 's');
      } else {
        placeCell(b, 2, 0, 1, 'steer', 0, 's');
        placeCell(b, -2, 0, 1, 'steer', 0, 's');
        placeCell(b, 2, 0, -2, 'drive', 0, 's');
        placeCell(b, -2, 0, -2, 'drive', 0, 's');
      }
    });
    const spec = compile(bp, { id: 'player' });
    const p = createPhysics(RAPIER, { playerSpec: spec, rough, barrels: false, enemy: false });
    const t0 = p.player.chassis.translation();
    for (let i = 0; i < 150; i++) stepPhysics(p, [GO]);
    const t1 = p.player.chassis.translation();
    return Math.hypot(t1.x - t0.x, t1.z - t0.z);
  };

  const wFlat = run('wheel', false);
  const tFlat = run('track', false);
  const wRough = run('wheel', true);
  const tRough = run('track', true);
  line(`  平地 轮 ${wFlat.toFixed(1)}m / 履带 ${tFlat.toFixed(1)}m`);
  line(`  起伏 轮 ${wRough.toFixed(1)}m / 履带 ${tRough.toFixed(1)}m`);

  if (!(tFlat < wFlat * 0.8)) problems.push('履带在平地上不比轮子慢');
  /* 履带在起伏地形上的相对损失要大于轮子 */
  if (!(tRough / wRough < tFlat / wFlat)) problems.push('履带的地形适应性没有比轮子更差');
}

/* ---------- E. 防弹窗 ---------- */
{
  line('\n=== E. 防弹窗 ===');
  const apGlass = multiplierOf('ap', 'glass');
  const apHull = multiplierOf('ap', 'hull');
  const heGlass = multiplierOf('he', 'glass');
  const heHull = multiplierOf('he', 'hull');
  line(`  穿甲 玻璃 ${apGlass} / 装甲 ${apHull}   爆破 玻璃 ${heGlass} / 装甲 ${heHull}`);
  line(`  血量 玻璃 ${hpOf('glass').toFixed(0)} / 装甲 ${hpOf('hull').toFixed(0)}`);

  if (!(apGlass < apHull * 0.5)) problems.push('防弹窗对穿甲没有明显减伤');
  if (!(heGlass < heHull)) problems.push('防弹窗对爆破没有减伤');
  /* 它是 轻 而 脆, 不是 又轻又硬 */
  if (!(hpOf('glass') < hpOf('hull') * 0.3)) problems.push('防弹窗血量太厚, 会取代装甲');
  if (!(PARTS.glass.density < PARTS.hull.density * 0.3)) problems.push('防弹窗不够轻');
}

/* ---------- F. 火枪 ---------- */
{
  line('\n=== F. 火枪 ===');
  const def = WEAPONS[WEAPON_FOR_SLOT.flamer];
  const ap = WEAPONS.ap;
  line(`  ${def.name} 伤害 ${def.damage} 射程 ${def.range}m 间隔 ${def.cooldown}s 弹量 ${def.ammoPer}`);

  if (!def) problems.push('火枪没有对应的武器数据');
  if (def.type !== 'fire') problems.push('火枪的弹种不是 fire');
  if (!(def.range <= ap.range * 0.15)) problems.push('火枪射程不够短');
  if (!(def.cooldown < ap.cooldown * 0.2)) problems.push('火枪射速不够高');

  /* 真开一枪: 必须出 fire 弹丸 */
  const bp = shell((b) => {
    placeCell(b, 0, 1, 2, 'flamer', 0);
    placeCell(b, 2, 0, 1, 'steer', 0, 's');
    placeCell(b, -2, 0, 1, 'steer', 0, 's');
    placeCell(b, 2, 0, -2, 'drive', 0, 's');
    placeCell(b, -2, 0, -2, 'drive', 0, 's');
  });
  const spec = compile(bp, { id: 'player' });
  const p = createPhysics(RAPIER, { playerSpec: spec, flat: true, barrels: false, enemy: false });
  for (let i = 0; i < 30; i++) stepPhysics(p, [{ ...IDLE, engines: [true] }]);
  const fireShots = p.projectiles.filter((s) => s.type === 'fire').length;
  line(`  按住 0.5s: 开火 ${p.player.stats.shots} 发, 场上火焰弹丸 ${fireShots}`);
  if (p.player.stats.shots < 3) problems.push('火枪按住之后没有连续出弹');
  if (fireShots === 0) problems.push('火枪打出的不是火焰弹');
}

/* ---------- G. 炮位开关与仰角 ---------- */
{
  line('\n=== G. 开关与仰角 ===');
  const bp = shell((b) => {
    placeCell(b, 0, 1, 2, 'gun', 0);
    placeCell(b, 2, 0, 1, 'steer', 0, 's');
    placeCell(b, -2, 0, 1, 'steer', 0, 's');
    placeCell(b, 2, 0, -2, 'drive', 0, 's');
    placeCell(b, -2, 0, -2, 'drive', 0, 's');
  });
  const spec = compile(bp, { id: 'player' });
  const p = createPhysics(RAPIER, { playerSpec: spec, flat: true, barrels: false, enemy: false });
  const slot = p.player.weapon.slots[0];

  if (slot.enabled !== true) problems.push('炮位默认不是开着的');
  slot.enabled = false;
  for (let i = 0; i < 60; i++) stepPhysics(p, [{ ...IDLE, engines: [true] }]);
  const shotsOff = p.player.stats.shots;
  line(`  关掉之后开火 ${shotsOff} 发`);
  if (shotsOff !== 0) problems.push('关掉的炮还在开火');

  slot.enabled = true;
  /*
   * 偏角上限收到 15 度 (CONFIG.weapons.elevLimit): 炮是焊在车上的,
   * 不能当高射炮用. 这里要验两件事 —— 拉到上限确实抬了弹道,
   * 以及超出上限的值会被夹回去 (而不是照 45 度打出去).
   */
  slot.elev = Math.PI / 4;
  for (let i = 0; i < 60; i++) stepPhysics(p, [{ ...IDLE, engines: [true] }]);
  const last = p.projectiles[p.projectiles.length - 1];
  const limit = CONFIG.weapons.elevLimit;
  line(`  仰角 45° (上限 ${((limit * 180) / Math.PI).toFixed(0)}°) 时弹丸垂直分量 ${last.vy.toFixed(1)} (水平 ${last.vz.toFixed(1)})`);
  if (!(last.vy > 4)) problems.push('仰角没有抬高弹道');
  if (!(last.vy < 30)) problems.push('仰角没有被夹到 15 度以内, 还能打到天上');
}

/* ---------- H. 履带: 整条是一件 ---------- */
{
  line('\n=== H. 履带整条 ===');
  const mk = (pair) => {
    const bp = shell((b) => {
      for (const x of [2, -2]) for (const z of [1, 0, -1, -2]) placeCell(b, x, 0, z, 'track', 0, 's');
    });
    /* shell 出厂接线会把两条都挂上引擎1, 这里按需拆掉其中一条 */
    if (!pair) unbindBelt(trackBelts(bp)[1]);
    return bp;
  };

  /* 1. 一条履带只占一个配对名额: 两条履带 = 两个名额, 不是八节 = 八个 */
  const halfBp = mk(false);
  const a = analyze(halfBp);
  line(`  履带 ${a.beltCount} 条  未挂引擎 ${a.beltUnbound} 条   总格数 ${a.count}`);
  if (a.beltCount !== 2) problems.push('两条并排的履带没有分成两条');
  if (a.beltUnbound !== 1) problems.push('拆一条的配对, 另一条跟着变了 (名额不是按条算的)');

  /* 2. 没挂引擎的那条不出力 */
  const run = (pair) => {
    const spec = compile(mk(pair), { id: 'player' });
    const p = createPhysics(RAPIER, { playerSpec: spec, flat: true, barrels: false, enemy: false });
    const t0 = p.player.chassis.translation();
    for (let i = 0; i < 150; i++) stepPhysics(p, [GO]);
    const t1 = p.player.chassis.translation();
    return { p, d: Math.hypot(t1.x - t0.x, t1.z - t0.z) };
  };
  const half = run(false);
  const full = run(true);
  line(`  半挂 ${half.d.toFixed(1)}m / 全挂 ${full.d.toFixed(1)}m`);
  if (!(half.d < full.d * 0.8)) problems.push('未挂引擎的履带还在出力');

  /* 3. 整条共用一份血: 打一节, 同条其余一起掉; 另一条不动 */
  const wheels = full.p.player.parts.wheels;
  if (wheels[0].pool !== wheels[1].pool) problems.push('同一条履带的两节不是同一个血池');
  if (wheels[0].pool === wheels[4].pool) problems.push('两条不同的履带共用了一个血池');

  const hpA = wheels[0].hp;
  const hpOther = wheels[4].hp;
  applyDamage(wheels[0], 'ap', 120);
  line(`  打一节: ${hpA.toFixed(0)} -> ${wheels[0].hp.toFixed(0)}   同条 ${wheels[1].hp.toFixed(0)}   另一条 ${wheels[4].hp.toFixed(0)}`);
  if (!(wheels[1].hp === wheels[0].hp)) problems.push('打一节没有扣到整条的血');
  if (!(wheels[4].hp === hpOther)) problems.push('打了这一条, 另一条也跟着掉血');

  /* 4. 池空: 整条一起死, 一步之内整条一起退役 */
  applyDamage(wheels[0], 'ap', wheels[0].maxHp * 4);
  if (wheels.slice(0, 4).some((w) => !w.dead)) problems.push('血池空了但还有几节没判死');
  if (wheels.slice(4).some((w) => w.dead)) problems.push('血池空了把另一条也打死了');
  for (let i = 0; i < 4; i++) stepPhysics(full.p, [{ ...IDLE, engines: [true] }]);
  if (wheels.slice(0, 4).some((w) => !w.retired)) problems.push('池空之后整条没有一起退役');
  line(`  池空: ${wheels.slice(0, 4).map((w) => (w.retired ? 'R' : '-')).join('')} | ${wheels.slice(4).map((w) => (w.retired ? 'R' : '-')).join('')}`);
}

void CONFIG;

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');
process.exitCode = problems.length ? 1 : 0;
