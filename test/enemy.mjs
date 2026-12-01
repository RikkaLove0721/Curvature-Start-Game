/*
 * 敌方车辆的验收.
 *
 * 这一套的来历: 敌方原来是一张写死的预设车, 没有座椅 —— 也就是说
 * 胜负判据（人被打倒）在敌方身上根本没有对应实体, 玩家打不到 那个该被打倒的人.
 * 现在敌方和玩家走同一条蓝图 → compile 路径, 于是必须验证三件事:
 *
 * - 蓝图合法: 恰好一个座椅、至少一个引擎、有动力轮与转向轮;
 * - 编译出来的车真的能开能打, 不是一堆坐标;
 * - 驾驶员死了就是输了, 这是整局游戏的胜负定义.
 *
 * 运行: node test/enemy.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { validate, analyze } from '../src/parts.js';
import { compileEnemy, enemyBlueprint, ENEMY_KEYS, enemyName, enemyCarKey, ENEMY_FOR_DIFFICULTY, REFERENCE_CARS } from '../src/enemy-cars.js';
import { costOf } from '../src/cost.js';
import { isGunKind, ammoMakerCells, gunOf } from '../src/power.js';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { damageRider } from '../src/rider.js';
import { CONFIG, DIFFICULTY } from '../src/config.js';

await RAPIER.init();

const DT = CONFIG.fixedDt;
const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };
const problems = [];
const line = (s) => console.log(s);

/* ---------- A. 图鉴里每台蓝图都合法 ---------- */
{
  line('\n=== A. 敌方蓝图 ===');
  const tiers = { light: 0, standard: 0, heavy: 0 };
  const kinds = new Set();

  for (const key of ENEMY_KEYS) {
    const bp = enemyBlueprint(key);
    const v = validate(bp);
    const a = analyze(bp);
    const cost = costOf(bp);
    tiers[cost.tier] = (tiers[cost.tier] || 0) + 1;
    for (const c of bp.values()) if (isGunKind(c.kind)) kinds.add(c.kind);

    if (!v.ok) problems.push(`${key} 蓝图不合法: ${v.issues.join(' / ')}`);
    if (a.seats !== 1) problems.push(`${key} 的座椅数不是 1`);
    if (a.driveWheels < 2) problems.push(`${key} 的驱动轮少于 2`);
    if (a.steerWheels < 2) problems.push(`${key} 的转向轮少于 2`);
    if (a.engines < 1) problems.push(`${key} 没有引擎`);

    /*
     * 驾驶舱三面必须有防弹窗: 左右与车头各一块, 后面靠甲或引擎堵住.
     * 没有这一圈, 一发穿甲弹从侧面就能直接打到人, AI 的输赢全看谁先侧身.
     */
    const seat = [...bp.values()].find((c) => c.kind === 'seat');
    const guards = seat ? [...bp.values()].filter((c) =>
      c.kind === 'glass' && Math.abs(c.x - seat.x) + Math.abs(c.y - seat.y) + Math.abs(c.z - seat.z) === 1
    ).length : 0;
    if (guards < 3) problems.push(`${key} 的驾驶舱只有 ${guards} 块贴身防弹窗`);

    line(`  ${key.padEnd(9)} ${enemyName(key).padEnd(8)} 格 ${String(a.count).padStart(2)}  轮 ${a.wheels}  座椅 ${a.seats}  引擎 ${a.engines}  窗 ${guards}  ${Math.round(cost.total)} 元 ${cost.tierName}  合法 ${v.ok}`);

    /* 图鉴要靠制弹机补弹, 没接线的话这台车在场上打着打着就哑了 */
    for (const cell of ammoMakerCells(bp)) {
      if (!gunOf(bp, cell)) problems.push(`${key} 的制弹机 ${cell.x},${cell.y},${cell.z} 没有接炮`);
    }
  }

  line(`  共 ${ENEMY_KEYS.length} 台, 档位 轻量 ${tiers.light} / 标准 ${tiers.standard} / 重装 ${tiers.heavy}`);
  line(`  武器覆盖 ${kinds.size} 种: ${[...kinds].join(' ')}`);

  if (REFERENCE_CARS.length !== ENEMY_KEYS.length) problems.push('图鉴表与 ENEMY_KEYS 数量不一致');
  if (ENEMY_KEYS.length < 10) problems.push(`图鉴只有 ${ENEMY_KEYS.length} 台, 少于 10 台`);
  /* 主要落在标准档: 轻量与重装各留一两台做对照就够了 */
  if (tiers.standard < 8) problems.push(`标准档只有 ${tiers.standard} 台, 图鉴没有集中在第二档`);
  if (tiers.light > 2) problems.push(`轻量档 ${tiers.light} 台偏多`);
  if (tiers.heavy > 2) problems.push(`重装档 ${tiers.heavy} 台偏多`);
  if (kinds.size < 10) problems.push(`武器只覆盖 ${kinds.size} 种, 没把全部武器用遍`);
}

/* ---------- B. 左右轮必须成对 ---------- */
{
  line('\n=== B. 轮轴左右成对 ===');
  /*
   * 铁猎手第一版把同一侧的前后轮都写成转向轮, 另一侧都写成驱动轮.
   * 车能走, 但转弯时两侧受力完全不对称 —— 实测 3 秒只转 53 度,
   * AI 于是永远压不住距离. 这一条专抓 左右不对称 的底盘.
   */
  for (const key of ENEMY_KEYS) {
    const spec = compileEnemy(key, null);
    const front = spec.wheels.filter((w) => w.z > 0);
    const back = spec.wheels.filter((w) => w.z < 0);
    const fs = front.filter((w) => w.steer).length;
    const bd = back.filter((w) => w.drive).length;
    line(`  ${key.padEnd(9)} 前轴 ${front.length} 轮 / ${fs} 转向   后轴 ${back.length} 轮 / ${bd} 驱动`);

    if (fs !== front.length) problems.push(`${key} 的前轮不是全部转向, 左右会不对称`);
    if (bd !== back.length) problems.push(`${key} 的后轮不是全部驱动`);
  }
}

/* ---------- C. 编译结果带座椅与阵营 ---------- */
{
  line('\n=== C. 编译产物 ===');
  for (const key of ENEMY_KEYS) {
    const spec = compileEnemy(key, DIFFICULTY.normal.car);
    line(`  ${key.padEnd(9)} 座椅 ${spec.seat ? `${spec.seat.x},${spec.seat.y},${spec.seat.z}` : '无'}  阵营 ${spec.faction}  炮 ${spec.weapon ? spec.weapon.slots.length : 0} 门`);

    if (!spec.seat) problems.push(`${key} 编译后没有座椅`);
    if (spec.faction !== 'enemy') problems.push(`${key} 没有阵营标记, 驾驶员会跟玩家同色`);
    if (!spec.weapon || spec.weapon.slots.length === 0) problems.push(`${key} 没有炮`);
  }
}

/* ---------- D. 难度只动驾驶参数 ---------- */
{
  line('\n=== D. 难度缩放 ===');
  const base = compileEnemy('hunter', null);
  const easy = compileEnemy('hunter', DIFFICULTY.dummy.car);
  const hard = compileEnemy('hunter', DIFFICULTY.master.car);
  line(`  force ${base.drive.forcePerWheel.toFixed(0)} → 木桩 ${easy.drive.forcePerWheel.toFixed(0)} / 大师 ${hard.drive.forcePerWheel.toFixed(0)}`);
  line(`  极速 ${base.drive.maxSpeed} → 木桩 ${easy.drive.maxSpeed} / 大师 ${hard.drive.maxSpeed}`);

  if (!(easy.drive.forcePerWheel < base.drive.forcePerWheel)) problems.push('木桩档的推力没有低于基准');
  if (!(hard.drive.forcePerWheel > base.drive.forcePerWheel)) problems.push('大师档的推力没有高于基准');
  /* 车型本身不能因为难度而换掉 */
  if (easy.blocks.length !== base.blocks.length) problems.push('难度把车本身也换了');
  if (enemyCarKey('dummy') === enemyCarKey('master')) problems.push('兜底车型在两端指向同一台车');
  if (Object.keys(ENEMY_FOR_DIFFICULTY).length !== 3) problems.push('难度到车型的映射不完整');
}

/* ---------- E. 敌方驾驶员被打倒就是输了 ---------- */
{
  line('\n=== E. 打倒敌方驾驶员 ===');
  const p = createPhysics(RAPIER, {
    flat: true,
    enemySpec: compileEnemy('hunter', DIFFICULTY.normal.car),
  });
  /* 先让车落稳, 免得判定撞上落地那一帧 */
  for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE, IDLE]);

  const before = p.enemy.rider.hp;
  damageRider(p.enemy.rider, 'ap', 999, p.clock);
  stepPhysics(p, [IDLE, IDLE]);

  line(`  敌驾驶员 ${before} → ${p.enemy.rider.hp.toFixed(0)}  alive=${p.enemy.rider.alive}`);
  line(`  胜负 ${p.outcome ? (p.outcome.draw ? '平局' : `胜者 ${p.outcome.winner ? p.outcome.winner.id : '无'}`) : '未判'}`);

  if (!p.outcome) problems.push('敌驾驶员倒下之后没有判胜负');
  else {
    if (p.outcome.winner !== p.player) problems.push('敌驾驶员倒下却不是我赢');
    if (p.outcome.playerLost) problems.push('敌驾驶员倒下却被判成我输');
  }
}

/* ---------- F. 反过来: 我的人倒下就是我输 ---------- */
{
  line('\n=== F. 打倒我方驾驶员 ===');
  const p = createPhysics(RAPIER, {
    flat: true,
    enemySpec: compileEnemy('raider', DIFFICULTY.dummy.car),
  });
  for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE, IDLE]);
  damageRider(p.player.rider, 'ap', 999, p.clock);
  stepPhysics(p, [IDLE, IDLE]);

  line(`  胜负 ${p.outcome ? (p.outcome.draw ? '平局' : '已分' ) : '未判'}  playerLost=${p.outcome ? p.outcome.playerLost : '-'}`);
  if (!p.outcome) problems.push('我方驾驶员倒下之后没有判胜负');
  else if (!p.outcome.playerLost) problems.push('我方驾驶员倒下却没有判我输');
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');
process.exitCode = problems.length ? 1 : 0;
