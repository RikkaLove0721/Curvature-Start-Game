/*
 * 造价系统的数值验收.
 * 不依赖 DOM 与物理: 只验 定价 / 递增 / 三档定位 / 门槛判定.
 *
 * 这一版的核心口径: 除基础结构件 (铁支架 / 木支架) 以外, 每一类都越建越贵.
 * 于是这里不再写死某个零件的单价, 而是从 BASE_PRICE 与 PRICE_GROWTH 推出来 ——
 * 调价时只需要改一处, 验收跟着走.
 */
import { starterBlueprint, createBlueprint, placeCell } from '../src/parts.js';
import { BASIC_FRAMES, frameBlueprint } from '../src/frames.js';
import { isGunKind, ammoMakerCells, gunOf } from '../src/power.js';
import {
  BASE_PRICE,
  BASIC_PARTS,
  COST_TIERS,
  PRICE_CAP,
  PRICE_GROWTH,
  costLimitOf,
  costOf,
  groupCounts,
  groupMult,
  nextPriceWithCounts,
  nextUnitPrice,
  overCostSeats,
  priceGroup,
  tierOf,
} from '../src/cost.js';

const problems = [];
const line = (s) => console.log(s);
const eq = (a, b, why) => {
  if (a !== b) problems.push(`${why}: 期望 ${b}, 实际 ${a}`);
};
const ok = (cond, why) => {
  if (!cond) problems.push(why);
};

/* ---------- A. 起始车 ---------- */
const starter = starterBlueprint();
const sc = costOf(starter);

line('=== A. 起始车 ===');
line(`  造价 ${sc.total} 元 · ${sc.tierName}车 · ${sc.items.length} 种零件`);
line(`  ${sc.items.map((i) => `${i.kind}×${i.count}=${i.subtotal}`).join('  ')}`);

eq(sc.tier, 'light', '起始车应落在轻量档');
/* 起始车必须进得了最小的一场, 否则新玩家第一局就被自己的车挡住 */
ok(sc.total <= COST_TIERS[0].max, '起始车进不了轻量场');
line(`  起始车离轻量上限还有 ${COST_TIERS[0].max - sc.total} 元`);

/* ---------- B. 单价递增 ---------- */
line('\n=== B. 单价递增 ===');
const g1 = createBlueprint();
placeCell(g1, 0, 0, 0, 'gun');
const g2 = createBlueprint();
placeCell(g2, 0, 0, 0, 'gun');
placeCell(g2, 1, 0, 0, 'gun');
const g3 = createBlueprint();
placeCell(g3, 0, 0, 0, 'gun');
placeCell(g3, 1, 0, 0, 'gun');
placeCell(g3, 2, 0, 0, 'gun');

const one = costOf(g1);
const two = costOf(g2);
const three = costOf(g3);
line(`  1 门 ${one.total} · 2 门 ${two.total} (每门 ${two.items[0].unit}) · 3 门 ${three.total} (每门 ${three.items[0].unit})`);

eq(one.total, BASE_PRICE.gun, '一门炮应为基础价');
eq(two.items[0].unit, Math.round(BASE_PRICE.gun * PRICE_GROWTH), '第二门起单价应乘 1.2');
eq(two.total, two.items[0].unit * 2, '两门炮总价应为 单价 × 2');
eq(three.items[0].unit, Math.round(BASE_PRICE.gun * PRICE_GROWTH ** 2), '第三门单价应乘 1.44');
ok(three.items[0].scaled && two.items[0].scaled, '涨价的行没有标 scaled');

/* ---------- C. 跨种类同组 ---------- */
line('\n=== C. 跨种类同组 ===');
const mix = createBlueprint();
placeCell(mix, 0, 0, 0, 'gun');
placeCell(mix, 1, 0, 0, 'mg');
const mc = costOf(mix);
const gunRow = mc.items.find((i) => i.kind === 'gun');
const mgRow = mc.items.find((i) => i.kind === 'mg');
line(`  火炮 ${gunRow.unit} + 机枪 ${mgRow.unit} = ${mc.total}`);
/* 换口径绕不开递增: 四门不同炮在场上就是四条火力通道 */
ok(gunRow.mult > 1 && mgRow.mult > 1, '不同口径的炮没有共用同一个递增池');
eq(mc.counts.weapon, 2, '枪械件数');

/* ---------- D. 封顶 ---------- */
line('\n=== D. 封顶 ===');
const many = createBlueprint();
for (let i = 0; i < 10; i++) placeCell(many, i, 0, 0, 'gun');
const mc10 = costOf(many);
const unit10 = mc10.items[0].unit;
line(`  10 门炮 每门 ${unit10} 元 (基础 ${BASE_PRICE.gun})`);
eq(unit10, Math.round(BASE_PRICE.gun * PRICE_CAP), '单价应封顶在 3 倍');
ok(groupMult(10) <= PRICE_CAP, 'groupMult 超过封顶');

/* ---------- E. 基础件不涨价, 其余全部涨价 ---------- */
line('\n=== E. 哪些零件涨价 ===');
const armor = createBlueprint();
for (let i = 0; i < 20; i++) placeCell(armor, i, 0, 0, 'hullHeavy');
const ac = costOf(armor);
line(`  20 块重甲 ${ac.total} 元 (每块 ${ac.items[0].unit})`);
ok(ac.items[0].mult > 1, '装甲没有参与递增');
ok(ac.items[0].scaled, '装甲被标成了没涨价');

const basic = createBlueprint();
for (let i = 0; i < 20; i++) placeCell(basic, i, 0, 0, 'frame');
const bc = costOf(basic);
line(`  20 格铁支架 ${bc.total} 元 (每格 ${bc.items[0].unit})`);
eq(bc.items[0].unit, BASE_PRICE.frame, '基础车架不该涨价');
ok(!bc.items[0].scaled, '基础车架被标成了涨价');

const wood = createBlueprint();
for (let i = 0; i < 20; i++) placeCell(wood, i, 0, 0, 'woodFrame');
const wc = costOf(wood);
eq(wc.items[0].unit, BASE_PRICE.woodFrame, '木支架不该涨价');

/* 定价表里除基础件以外, 每一种都必须落在某个递增组里 */
for (const kind of Object.keys(BASE_PRICE)) {
  if (BASIC_PARTS.includes(kind)) continue;
  if (!priceGroup(kind)) problems.push(`${kind} 没有递增组, 可以无限堆`);
}

/* ---------- F. 三档边界 ---------- */
line('\n=== F. 三档边界 ===');
const limits = COST_TIERS.map((t) => t.max);
line(`  三档上限 ${limits.join(' / ')}`);
ok(limits[0] < limits[1] && limits[1] < limits[2], '三档上限没有递增');
ok(limits[0] > 145, '轻量上限低于起始车量级, 新手一开局就被门槛挡住');

for (const t of COST_TIERS) {
  eq(tierOf(t.max).id, t.id, `${t.max} 元应正好落在${t.name}`);
  if (t === COST_TIERS[0]) continue;
  eq(tierOf(t.max + 1).id, t.id === 'standard' ? 'heavy' : 'over', `${t.max + 1} 元的定位`);
  eq(costLimitOf(t.id), t.max, `${t.name}上限`);
}
eq(costLimitOf('over'), Infinity, '超重不限');

/* ---------- G. 组件栏问价 ---------- */
line('\n=== G. 组件栏问价 ===');
const counts = groupCounts(g2);
const nextGun = nextPriceWithCounts(counts, 'gun');
const nextMine = nextUnitPrice(g2, 'gun');
line(`  已放两门炮, 再放一门 ${nextGun} 元`);
eq(nextGun, nextMine, '两个问价入口必须同价');
eq(nextGun, Math.round(BASE_PRICE.gun * PRICE_GROWTH ** 2), '第三门的预告价');

/* ---------- H. 开局门槛 ---------- */
line('\n=== H. 开局门槛 ===');
const seats = [
  { seat: 0, name: '我', bot: false, total: COST_TIERS[1].max + 40 },
  { seat: 1, name: '人机 1', bot: true, total: COST_TIERS[2].max + 60 },
  { seat: 2, name: '朋友', bot: false, total: COST_TIERS[0].max - 20 },
];
const over = overCostSeats(seats, 'light');
line(`  轻量场超限 ${over.length} 人: ${over.map((o) => `${o.name} 超 ${o.over}`).join(', ') || '无'}`);
eq(over.length, 1, '只该拦下超限的真人');
eq(over[0].over, COST_TIERS[1].max + 40 - COST_TIERS[0].max, '超限差额');
ok(overCostSeats(seats, 'heavy').length === 0, '重装场不该拦下这台车');

/* ---------- I. 三台基础框架落在各自档位 ---------- */
line('\n=== I. 基础框架 ===');
for (const f of BASIC_FRAMES) {
  const bp = frameBlueprint(f.id);
  const c = costOf(bp);
  const guns = [...bp.values()].filter((x) => isGunKind(x.kind)).length;
  const makers = ammoMakerCells(bp);
  const paired = makers.filter((m) => gunOf(bp, m)).length;
  line(`  ${f.name} ${Math.round(c.total)} 元 ${c.tierName}  武器 ${guns} 门  制弹机 ${paired}/${makers.length} 已接炮`);
  eq(c.tier, f.tier, `${f.name} 应落在${f.tier}档`);
  ok(guns >= 1, `${f.name} 至少一门武器`);

  /* 进攻向框架: 三门武器, 且有制弹机与弹药箱负责续航 */
  if (f.id === 'standard') {
    ok(guns >= 3, '突击框架应至少三门武器');
    ok(makers.length >= 1, '突击框架应带制弹机');
    eq(paired, makers.length, '突击框架的制弹机必须接炮');
    const kinds = [...bp.values()].map((x) => x.kind);
    ok(kinds.includes('ammoBox'), '突击框架应带弹药箱');
  }
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');

process.exitCode = problems.length ? 1 : 0;
