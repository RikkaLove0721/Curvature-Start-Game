/*
 * 拼装数据模型的数值验收.
 * 不依赖物理引擎, 只验证 质量, 重心, 连通性, 校验与人话提示.
 */
import {
  PARTS,
  starterBlueprint,
  analyze,
  validate,
  compile,
  createBlueprint,
  placeCell,
  removeCell,
  CELL,
} from '../src/parts.js';
import { PRESETS, makeSpec, WHEEL } from '../src/vehicle-spec.js';
import { WEAPONS, totalAmmo } from '../src/guns.js';
import { CONFIG } from '../src/config.js';

const problems = [];
const line = (s) => console.log(s);

/* ---------- A. 起始蓝图 ---------- */
const bp = starterBlueprint();
const a = analyze(bp);

line('=== A. 起始蓝图 ===');
line(`  格数 ${a.count}  质量 ${a.mass.toFixed(0)} kg  重心 (${a.com.x.toFixed(2)}, ${a.com.y.toFixed(2)}, ${a.com.z.toFixed(2)})`);
line(`  车轮 ${a.wheels}  转向 ${a.steerWheels} / 驱动 ${a.driveWheels}  连通 ${a.connected}`);
line(`  引擎 ${a.engines}  油箱 ${a.tanks}  火炮 ${a.guns}  离地 ${(-a.ground).toFixed(2)} m`);
line(
  `  尺寸 ${((a.max.x - a.min.x) / CELL + 1).toFixed(0)} x ${((a.max.y - a.min.y) / CELL + 1).toFixed(0)} x ${((a.max.z - a.min.z) / CELL + 1).toFixed(0)} 格`
);

const v = validate(bp);
line(`  校验 ${v.ok ? '通过' : v.issues.join(' / ')}`);

if (!v.ok) problems.push('起始蓝图本身不合法');
if (a.wheels !== 4) problems.push('起始蓝图应有四个车轮');
if (a.steerWheels !== 2) problems.push('起始蓝图应有两个转向轮');
if (a.driveWheels !== 2) problems.push('起始蓝图应有两个动力轮');
if (a.engines < 1 || a.tanks < 1 || a.guns < 1) {
  problems.push('起始蓝图缺少引擎/油箱/火炮');
}

/* ---------- B. 质量与预设车同量级 ---------- */
const ps = makeSpec(PRESETS.player);
const vol = (b) => b.w * b.h * b.d;
const presetMass = ps.blocks.reduce((s, b) => s + vol(b) * ps.bodyDensity, 0);

line('\n=== B. 质量量级 ===');
line(`  预设车 ${presetMass.toFixed(0)} kg  自造车 ${a.mass.toFixed(0)} kg  比值 ${(a.mass / presetMass).toFixed(2)}`);

/*
 * 两者必须落在同一量级, 否则拼装车要么轻得离谱要么重得开不动,
 * 玩家会以为是自己拼错了.
 */
if (a.mass < presetMass * 0.6 || a.mass > presetMass * 1.6) {
  problems.push(`自造车质量与预设车差距过大 比值 ${(a.mass / presetMass).toFixed(2)}`);
}

/* ---------- C. 编译结果 ---------- */
const spec = compile(bp, { id: 'player', name: '自造车', wheel: WHEEL });
const driveCount = spec.wheels.filter((w) => w.drive).length;
const totalForce = spec.drive.forcePerWheel * driveCount;

line('\n=== C. 编译结果 ===');
line(`  碰撞块 ${spec.blocks.length}  车轮 ${spec.wheels.length}  每轮力 ${spec.drive.forcePerWheel.toFixed(0)}  总力 ${totalForce.toFixed(0)}`);
line(`  推力质量比 ${(totalForce / a.mass).toFixed(1)} N/kg  预设车 ${((ps.drive.forcePerWheel * ps.wheels.length) / presetMass).toFixed(1)} N/kg`);
line(`  轮子样例 ${JSON.stringify(spec.wheels[0])}`);

if (spec.blocks.length !== a.count) problems.push('编译出的碰撞块数与格数不一致');
if (spec.wheels.length !== a.wheels) problems.push('编译出的车轮数与格数不一致');

/*
 * 总驱动力 = 各动力轮之和, 与引擎数量无关.
 *
 * 这是 曲率引擎重构 的核心决定: 堆引擎不再变快, 引擎只买 按键分组 与 冗余.
 * 所以这里加两台引擎, 总力必须一动不动 —— 这条断言就是那个决定的防线.
 */
const bpEngine = starterBlueprint();
placeCell(bpEngine, 1, 1, -2, 'engine');
placeCell(bpEngine, -1, 1, -2, 'engine');
const specEngine = compile(bpEngine, { id: 'player' });
const engineForceTotal =
  specEngine.drive.forcePerWheel * specEngine.wheels.filter((w) => w.drive).length;
line(`  三台引擎的总力 ${engineForceTotal.toFixed(0)} (应当等于单车架的 ${totalForce.toFixed(0)})`);
if (Math.abs(engineForceTotal - totalForce) > 1) {
  problems.push(`引擎数量仍然在改变总驱动力 ${engineForceTotal.toFixed(0)} 对 ${totalForce.toFixed(0)}`);
}
if (specEngine.engines.length !== a.engines + 2) problems.push('引擎表里没有把新加的引擎算进去');

const ratio = totalForce / a.mass;
const presetRatio = (ps.drive.forcePerWheel * ps.wheels.length) / presetMass;
/* 新模型的推力本来就比手写预设车大一圈 (堆轮子有回报), 判据放宽到两倍 */
if (ratio < presetRatio * 0.7 || ratio > presetRatio * 2.2) {
  problems.push(`推力质量比与预设车差距过大 ${ratio.toFixed(1)} 对 ${presetRatio.toFixed(1)}`);
}

/* ---------- D. 断开的车身必须被拦下 ---------- */
const bp2 = starterBlueprint();
placeCell(bp2, 6, 3, 0, 'hull');
const v2 = validate(bp2);

line('\n=== D. 孤立零件 ===');
line(`  连通 ${v2.connected}  孤岛 ${v2.isolated.length}  校验 ${v2.ok ? '通过' : v2.issues.join(' / ')}`);

if (v2.connected) problems.push('孤立零件没有被识别为断开');
if (v2.ok) problems.push('断开的车身被判定为合法');

/* ---------- E. 没有车轮必须被拦下 ---------- */
const bp3 = starterBlueprint();
for (const c of [...bp3.values()]) {
  if (PARTS[c.kind].wheel) removeCell(bp3, c.x, c.y, c.z);
}
const v3 = validate(bp3);

line('\n=== E. 没有车轮 ===');
line(`  校验 ${v3.ok ? '通过' : v3.issues.join(' / ')}`);

if (v3.ok) problems.push('没有车轮的车被判定为合法');

/* ---------- F. 重心随配重移动 ---------- */
const bp4 = starterBlueprint();
const comBefore = analyze(bp4).com.y;
placeCell(bp4, 0, 3, 0, 'weight');
const comAfter = analyze(bp4).com.y;

line('\n=== F. 配重抬升重心 ===');
line(`  配重前 ${comBefore.toFixed(3)}m  配重后 ${comAfter.toFixed(3)}m  变化 ${(comAfter - comBefore).toFixed(3)}m`);

if (comAfter <= comBefore) problems.push('放配重后重心没有上移, 重心计算错误');

/* ---------- G. 轮径改变离地高度 ---------- */
{
  const small = starterBlueprint();
  const big = starterBlueprint();
  for (const c of [...big.values()]) {
    /* 合并轮子之后 大号 是尺寸而不是零件, 这里直接把尺寸改成 l */
    if (PARTS[c.kind].wheel) placeCell(big, c.x, c.y, c.z, c.kind, c.rot || 0, 'l');
  }

  const aS = analyze(small);
  const aL = analyze(big);
  line('\n=== G. 轮径与离地 ===');
  line(`  小轮离地 ${(-aS.ground).toFixed(2)} m  大轮离地 ${(-aL.ground).toFixed(2)} m`);

  if (-aL.ground <= -aS.ground + 0.2) problems.push('大轮没有抬高车身');
}

/* ---------- H. 三种武器与弹药 ---------- */
{
  const s1 = compile(starterBlueprint(), {});

  /* 再装一门同样的炮: 火力通道从一条变两条, 弹药也是两份 */
  const two = starterBlueprint();
  placeCell(two, 0, 1, -1, 'gun');
  const s2 = compile(two, {});

  /* 三种炮各装一门: 弹种由零件决定, 不需要任何切换 */
  const mixed = starterBlueprint();
  placeCell(mixed, 1, 0, 3, 'mortar');
  placeCell(mixed, -1, 0, 3, 'mg');
  const s3 = compile(mixed, {});
  const kinds3 = s3.weapon.slots.map((s) => s.weapon);

  line('\n=== H. 三种武器与弹药 ===');
  line(`  单炮 ${s1.weapon.slots.map((s) => `${s.weapon}:${s.ammo}`).join(' ')}`);
  line(`  双炮 ${s2.weapon.slots.map((s) => `${s.weapon}:${s.ammo}`).join(' ')}`);
  line(`  混装 ${kinds3.join(' / ')}  合计 ${totalAmmo({ weapon: s3.weapon })} 发`);

  if (s1.weapon.slots[0].ammo !== WEAPONS.ap.ammoPer) problems.push('单炮弹药不等于武器数据里的配弹量');
  if (s2.weapon.slots.length !== 2) problems.push('装两门炮没有生成两条炮位');
  if (totalAmmo({ weapon: s2.weapon }) !== WEAPONS.ap.ammoPer * 2) problems.push('两门炮没有双份弹药');
  if (s3.weapon.slots.length !== 3) problems.push('混装三种炮没有生成三条炮位');
  if (new Set(kinds3).size !== 3) problems.push('三种炮被编译成了同一种弹');
  if (WEAPONS.mg.ammoPer <= WEAPONS.bomb.ammoPer * 10) problems.push('机枪备弹量没有与炮拉开数量级');
  if (WEAPONS.bomb.cooldown <= WEAPONS.ap.cooldown * 2) problems.push('炸弹炮的上膛时间没有明显更长');
}

/* ---------- I. 新结构件的质量与职能 ---------- */
{
  const oneCell = (kind) => {
    const b = createBlueprint();
    placeCell(b, 0, 0, 0, kind);
    return analyze(b).mass;
  };
  const light = oneCell('woodFrame');
  const iron = oneCell('frame');
  const spike = oneCell('spike');

  line('\n=== I. 结构件 ===');
  line(`  木支架 ${light.toFixed(1)} kg  铁支架 ${iron.toFixed(1)} kg  铁刺 ${spike.toFixed(1)} kg`);

  if (light * 2 > iron) problems.push('木支架不够轻, 换轻量化没有意义');
  if (light <= 0 || spike <= 0) problems.push('新零件没有质量');
}

/* ---------- J. 蓝图里的朝向 ---------- */
{
  /*
   * 朝向存在蓝图里, 编译之后落到方块上.
   * 这一段的重点是 蓝图 -> 编译 这条链, 交互(点选/放置态)由浏览器侧验收.
   */
  const bp = createBlueprint();
  placeCell(bp, 0, 0, 0, 'gun', 0);
  placeCell(bp, 2, 0, 0, 'gun', 1);
  placeCell(bp, 4, 0, 0, 'gun', 3);
  /* 不在 ROTATABLE 里的零件即使传了朝向也会被归零 */
  placeCell(bp, 6, 0, 0, 'frame', 2);

  const spec = compile(bp, { id: 'player' });
  const rots = spec.blocks.map((b) => `${b.slot}:${b.rot}`);

  line('\n=== J. 蓝图朝向 ===');
  line(`  ${rots.join('  ')}`);

  const guns = spec.blocks.filter((b) => b.slot === 'gun');
  if (guns.length !== 3) problems.push('三处炮位没有全部编译出来');
  if (!guns.every((b, i) => b.rot === [0, 1, 3][i])) problems.push('炮的朝向在编译时丢了');
  const plain = spec.blocks.find((b) => b.slot === 'frame');
  if (plain && plain.rot !== 0) problems.push('不可转向的零件被写入了朝向');
  /* 炮位也要带上自己的朝向, 开火时才不至于全朝车头 */
  if (!spec.weapon.slots.every((s, i) => s.rot === [0, 1, 3][i])) {
    problems.push('炮位没有继承方块的朝向');
  }
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');

process.exitCode = problems.length ? 1 : 0;
