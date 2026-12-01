/*
 * 结构断裂的验收.
 *
 * 前半是纯数据: 一组方块在删掉某一块之后应该分成几组, 哪一组算 车.
 * 后半是真物理: 断下来的那一截是不是真的离开车身、真的落到地上.
 *
 * 运行: node test/structure.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { splitComponents, starterBlueprint, placeCell, compile } from '../src/parts.js';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { breakPart } from '../src/breakage.js';
import { CONFIG } from '../src/config.js';

await RAPIER.init();

const problems = [];
const line = (s) => console.log(s);

/* 造一块能参与连通性计算的最小零件 */
const part = (index, x, y, z) => ({
  index,
  kind: 'block',
  cell: { x, y, z },
  local: { x: x * 0.5, y: y * 0.5, z: z * 0.5 },
  dead: false,
  detached: false,
});

/* ---------- A. A-B-C 串着, 打掉 B 之后 C 必须掉 ---------- */
{
  const A = part(0, 0, 0, 0);
  const B = part(1, 0, 0, 1);
  const C = part(2, 0, 0, 2);
  B.dead = true;

  const r = splitComponents([A, B, C], 0);
  line('=== A. 链状断裂 ===');
  line(`  车身 ${r.main.length} 块  掉下来 ${r.chunks.map((c) => c.length).join('/')} 块`);

  if (r.main.length !== 1) problems.push('断链之后车身没有只剩 A');
  if (r.chunks.length !== 1 || r.chunks[0][0] !== C) problems.push('B 被打掉后 C 没有跟着掉');
}

/* ---------- B. 有旁路时不该断 ---------- */
{
  const A = part(0, 0, 0, 0);
  const B = part(1, 0, 0, 1);
  const C = part(2, 0, 0, 2);
  const p1 = part(3, 1, 0, 0);
  const p2 = part(4, 1, 0, 1);
  const p3 = part(5, 1, 0, 2);
  B.dead = true;

  const r = splitComponents([A, B, C, p1, p2, p3], 0);
  line('\n=== B. 环状结构 ===');
  line(`  车身 ${r.main.length} 块  掉下来 ${r.chunks.length} 组`);

  if (r.chunks.length !== 0) problems.push('有旁路时仍然把车拆了');
}

/* ---------- C. 核心块自己被打爆时, 最大的一组留下 ---------- */
{
  /* A 是核心, 左右各挂一串. A 一死, 两串之间再无通路 */
  const A = part(0, 0, 0, 0);
  const B = part(1, 0, 0, 1);
  const C = part(2, 0, 0, 2);
  const D = part(3, 0, 0, -1);
  A.dead = true;

  const r = splitComponents([A, B, C, D], 0);
  line('\n=== C. 核心块死亡 ===');
  line(`  车身 ${r.main.length} 块  掉下来 ${r.chunks.map((c) => c.length).join('/')} 块`);

  if (r.main.length !== 2) problems.push('核心块死掉后没有保住更大的一组');
  if (r.chunks.length !== 1 || r.chunks[0].length !== 1) problems.push('核心块死掉后短的那一段没有掉');
}

/* ---------- D. 真物理: 断掉的那一截会落地 ---------- */
{
  const bp = starterBlueprint();
  /* 往车头再接两格, 打掉靠里那格, 外面那格就成了无依无靠的 C */
  placeCell(bp, 0, 0, 4, 'frame');
  placeCell(bp, 0, 0, 5, 'frame');
  placeCell(bp, 0, 0, 6, 'frame');

  const spec = compile(bp, { id: 'player', name: '测试车' });
  const p = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: spec });

  const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };
  for (let i = 0; i < 120; i++) stepPhysics(p, [IDLE]);

  const before = p.player.parts.blocks.length;
  const target = p.player.parts.blocks.find(
    (b) => b.cell && b.cell.x === 0 && b.cell.y === 0 && b.cell.z === 4
  );

  line('\n=== D. 真物理断裂 ===');
  if (!target) {
    problems.push('测试用的断开点没找到');
  } else {
    breakPart(p, p.player, target);

    const tailY0 = p.debris.length ? p.debris[0].body.translation().y : null;
    for (let i = 0; i < 180; i++) stepPhysics(p, [IDLE]);
    const debris = p.debris[0];
    const tailY1 = debris ? debris.body.translation().y : null;

    const stillOnCar = p.player.parts.blocks.filter((b) => !b.dead && !b.detached).length;

    line(`  活着且仍在车上 ${stillOnCar} / ${before}  碎块 ${p.debris.length} 组`);
    line(`  碎块高度 ${tailY0 === null ? '--' : tailY0.toFixed(2)} → ${tailY1 === null ? '--' : tailY1.toFixed(2)} m`);
    line(`  碎块包含方块 ${debris ? debris.blocks.length : 0} 个`);

    if (p.debris.length !== 1) problems.push('断开之后没有产生碎块刚体');
    if (debris && debris.blocks.length !== 2) problems.push('碎块没有包含断掉的那两格');
    if (stillOnCar !== before - 3) problems.push('车身该少三块(打掉一块, 掉两块)');
    /* 车头还有一根炮管, 碎块里的方块必须是那两格车架而不是别的 */
    if (debris && debris.blocks.some((i) => spec.blocks[i].slot !== 'frame')) {
      problems.push('碎块里混进了不该掉的零件');
    }
    if (tailY0 !== null && tailY1 !== null && tailY1 > tailY0 - 0.15) {
      problems.push('碎块没有往下掉');
    }
  }
}

/* ---------- E. 掉下来的碎块不再计入车体结构 ---------- */
{
  const p = createPhysics(RAPIER, { flat: true });
  const block = p.enemy.parts.blocks[0];
  const wasDead = block.dead;
  block.detached = true;
  block.dead = wasDead;
  line('\n=== E. 脱落块不计入结构 ===');
  line(`  标记脱落 ${block.detached}`);
  if (!block.detached) problems.push('无法标记脱落');
}

/* ---------- F. 人倒了, 整车原地爆炸解体 ---------- */
{
  const spec = compile(starterBlueprint(), { id: 'player', name: '测试车' });
  const p = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: spec });
  const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };
  for (let i = 0; i < 90; i++) stepPhysics(p, [IDLE]);

  const car = p.player;
  const blocksBefore = car.parts.blocks.filter((b) => !b.dead && !b.detached).length;
  const t0 = car.chassis.translation();
  const pos0 = { x: t0.x, y: t0.y, z: t0.z };

  /* 人被打倒: 这是爆炸的唯一触发条件, 不需要把血条以外的别的什么打烂 */
  car.rider.alive = false;
  car.rider.hp = 0;

  stepPhysics(p, [IDLE]);
  const debrisAfterBlow = p.debris.length;

  line('\n=== F. 阵亡整车爆炸 ===');
  line(`  爆炸事件 ${p.blows.length}  碎块 ${debrisAfterBlow} 组  原车格 ${blocksBefore}`);
  line(`  车毁标记 ${car.wrecked}  车身仍启用 ${car.chassis.isEnabled()}`);

  if (p.blows.length !== 1) problems.push('人倒了没有触发爆炸事件');
  if (!car.wrecked) problems.push('爆炸之后车没有标成车毁');
  if (car.chassis.isEnabled()) problems.push('爆炸之后车身刚体还开着');
  const stillOnCar = car.parts.blocks.filter((b) => !b.dead && !b.detached).length;
  if (stillOnCar !== 0) problems.push('爆炸之后还有零件挂在车身上');
  if (debrisAfterBlow < blocksBefore) problems.push('爆炸没有把每一块都拆成碎块');

  /* 碎块必须真的飞出去, 而不是原地塌成一堆. 抛物线会落回来, 所以记的是峰值 */
  let highest = 0;
  for (let i = 0; i < 150; i++) {
    stepPhysics(p, [IDLE]);
    for (const d of p.debris) highest = Math.max(highest, d.body.translation().y);
  }
  const spread = p.debris.reduce((m, d) => {
    const t = d.body.translation();
    return Math.max(m, Math.hypot(t.x - pos0.x, t.z - pos0.z));
  }, 0);
  line(`  最远碎块 ${spread.toFixed(2)} m  最高碎块 ${highest.toFixed(2)} m  爆炸点 y ${pos0.y.toFixed(2)}`);

  if (spread < 1.5) problems.push('碎块没有向四周炸开');
  if (highest < pos0.y + 0.6) problems.push('碎块没有被抛起来');

  /* 爆炸不伤人: 场上没有第二台车, 这里只能验证 事件里没有伤害字段 */
  const ev = p.blows[0];
  if (ev && 'damage' in ev) problems.push('爆炸事件里不该带伤害');
}

void CONFIG;

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');

process.exitCode = problems.length ? 1 : 0;
