/* @file src/cost.js | 造价系统: 单价 / 递增 / 三档定位 | 见 .agents/MAP.md */
/*
 * 造价.
 *
 * 自由拼装最怕的不是 有人造得强, 而是 有人造得更多 ——
 * 一台车能无限堆炮堆甲的时候, 决定胜负的就不是怎么打, 而是谁肯花时间堆.
 * 这一层给整台车算一个数, 房间规则用这个数当门槛: 高过本场上限的车进不来.
 *
 * 定价只做一件事: 让 火力 / 生存 / 机动 三条线在同一个价位上竞争.
 * 数字本身不追求 精确等于战力, 只追求 三种极端车都贵得难受, 均衡车最便宜.
 *
 * 两条规则, 玩家记不住也没关系 —— 界面上全都算好了:
 * 1. 每件东西有个基础价 (BASE_PRICE);
 * 2. 同一大类里放得越多, 每件单价越贵 (1.2 倍递增, 封顶 3 倍).
 *
 * 第 2 条现在挂在 除基础结构件以外 的所有类别上.
 *
 * 为什么把装甲与轮子也拉进来: 只卡枪械的话, 堆甲就变成唯一的最优解 ——
 * 一台糊满重甲的车不需要开火也能赢, 而它的代价只有重量.
 * 价格递增让 第三条装甲 比第二条贵, 于是 越堆越不划算 落在每一类身上,
 * 而不是只落在会开火的东西上.
 *
 * 只有 基础结构件 不涨价: 铁支架 / 木支架 / 座椅. 一台车必须铺几十格
 * 车架才能成形, 这部分是底盘税, 不该随格数指数上涨.
 */

/* 递增倍率与封顶. 想要更严的场子调这里, 别在定价表里做手脚 */
export const PRICE_GROWTH = 1.2;
export const PRICE_CAP = 3;

/*
 * 递增分组.
 *
 * 分组而不是 按零件种类: 只限制 同一种炮 的话, 玩家换四种炮各放一门
 * 就绕开了, 而四门不同口径的炮在场上就是四条火力通道, 强度一样.
 * 凡是 多一件就多一条输出/动力 的东西, 都该算在同一个池子里.
 */
export const PRICE_GROUPS = {
  weapon: { name: '枪械', hint: '会开火的东西' },
  engine: { name: '引擎', hint: '按键分组' },
  tank: { name: '油箱', hint: '续航, 每只 +45 升' },
  armor: { name: '装甲', hint: '越堆越贵' },
  wheel: { name: '车轮', hint: '四只以上开始涨价' },
  booster: { name: '推进', hint: '推进器 / 喷射器' },
  maker: { name: '生产机器', hint: '制弹 / 制油 / 维修' },
  gear: { name: '结构件', hint: '刺 / 铲 / 配重 / 旗' },
};

const GROUP_OF = {
  gun: 'weapon',
  mortar: 'weapon',
  mg: 'weapon',
  flamer: 'weapon',
  air: 'weapon',
  emp: 'weapon',
  aa: 'weapon',
  laser: 'weapon',
  smoke: 'weapon',
  shield: 'weapon',

  engine: 'engine',
  tank: 'tank',

  hullLight: 'armor',
  hull: 'armor',
  hullHeavy: 'armor',
  glass: 'armor',

  drive: 'wheel',
  steer: 'wheel',
  track: 'wheel',

  booster: 'booster',
  thruster: 'booster',

  ammoBox: 'maker',
  oilMaker: 'maker',
  ammoMaker: 'maker',
  repair: 'maker',

  spike: 'gear',
  plow: 'gear',
  weight: 'gear',
  flag: 'gear',
};

export const BASIC_PARTS = ['frame', 'woodFrame'];

/*
 * 基础价.
 *
 * 定这套数的顺序是 先定 一台能打的车 的总价, 再往回拆:
 * 起始车 (23 格车架 + 1 引擎 + 1 油箱 + 1 炮 + 4 轮) 现在约 145 元,
 * 落在 轻量场 (220) 里, 于是新玩家第一局开的就是场上最便宜的车,
 * 还留得下几块甲的空间.
 *
 * 三条线的锚:
 * - 一格车架 2 元, 一格重甲 8 元: 想靠装甲变硬, 钱要花在 8 元那一档;
 *   但第二块重甲起就要涨价, 所以 糊满全身 是一条越来越贵的路;
 * - 一门炮 14~34 元: 一门炮约等于 4~17 格车架, 火力是要掏钱的;
 * - 引擎 7 元, 油箱 34 元: 引擎买到的是 按键分组 与 一条动力线,
 *   它不加速度也不加力, 于是它按 小配件 定价; 油箱是真的加续航,
 *   一台车挂两桶油就是实打实多了九十升, 于是它按 大件 定价.
 *   两者在旧版上正好相反 (引擎 34 / 油箱 7), 这次整份对调.
 */
export const BASE_PRICE = {
  /* 结构: 便宜, 因为一台车要用几十格, 单价一高总价就失控 */
  frame: 2,
  woodFrame: 1,
  hullLight: 3,
  hull: 5,
  hullHeavy: 8,
  weight: 3,
  spike: 3,
  plow: 8,
  glass: 4,
  flag: 1,

  /*
   * 动力.
   *
   * 引擎与油箱的价位是对调的: 引擎只给 按键分组 与 一条挂载线, 数值上是零;
   * 油箱每只 +45 升, 是整台车里少见的 直接加数值 的零件.
   * 于是 便宜的引擎 让 多一条火力通道 变成随手能做的事,
   * 而贵的油箱 让 多跑一倍路 变成要掏钱的决定.
   * 复购加价跟着基础价走 (同一套 1.2 倍递增), 于是这一对调也把
   * 第二台的加价对调了: 引擎 7→8, 油箱 34→41.
   */
  engine: 7,
  tank: 34,
  booster: 12,
  thruster: 12,

  /* 补给: 机器贵在 它替你省掉一趟回程 */
  ammoBox: 12,
  oilMaker: 18,
  ammoMaker: 20,
  repair: 22,

  /* 行动 */
  drive: 4,
  steer: 4,
  track: 7,

  /* 武器: 按 单发最疼 / 持续压制 / 特殊效果 分价位, 不按口径 */
  gun: 30,
  mortar: 34,
  mg: 22,
  flamer: 20,
  air: 18,
  emp: 30,
  aa: 30,
  laser: 34,
  smoke: 14,
  shield: 26,
};

/*
 * 三档定位.
 *
 * 这不是 难度, 是 车重. 上限写在这里, 房间规则用的也是同一张表 ——
 * 于是 车库里看到的 标准车 与 房间里能选的 标准场 永远是同一个数,
 * 玩家不会遇到 车库说我是标准车, 房间里却说我超标 这种事.
 *
 * 轻量 220: 起始车 145 加几块甲, 留一点改装余量, 是 原厂车 的场子;
 * 标准 350: 加一门炮、换重甲、挂一台制弹机, 还能留点余量;
 * 重装 570: 四门炮或一身重甲, 都给得下, 但也就到这儿了.
 *
 * 三档一起上调过一轮: 递增规则铺到装甲与轮子之后, 同样的配置比原来贵了一截,
 * 门槛如果还停在 160 / 260 / 420, 原本能进场的车会被自己的装甲挤出去.
 */
export const COST_TIERS = [
  { id: 'light', name: '轻量', max: 220, hint: '原厂车与小改, 一炮一甲都算数' },
  { id: 'standard', name: '标准', max: 350, hint: '默认场, 加炮换甲挂补给都放得下' },
  { id: 'heavy', name: '重装', max: 570, hint: '四门炮或一身重甲, 大车场' },
];

export const OVER_TIER = { id: 'over', name: '超重', max: Infinity, hint: '超过所有场次上限, 得减重才能出战' };

export function getCostTier(id) {
  return COST_TIERS.find((t) => t.id === id) || COST_TIERS[1];
}

/* 某一档的上限. 传 over 给 Infinity, 就是 不限 */
export function costLimitOf(tierId) {
  if (tierId === 'over') return Infinity;
  return getCostTier(tierId).max;
}

/* 一个总价落在哪一档 */
export function tierOf(total) {
  for (const t of COST_TIERS) if (total <= t.max) return t;
  return OVER_TIER;
}

export function priceGroup(kind) {
  return GROUP_OF[kind] || null;
}

export function basePrice(kind) {
  return BASE_PRICE[kind] || 0;
}

/*
 * 组内第 n 件的单价系数.
 *
 * n=1 -> 1 倍, n=2 -> 1.2 倍, n=3 -> 1.44 倍 ... 封顶 3 倍.
 * 注意系数作用在 全组每一件 上, 而不是只对新增那一件加价:
 * 玩家看到的必须是 我现在这门炮就值 36, 而不是 第一门 30 第二门 36 ——
 * 后者要在心里记账, 前者只看一眼面板就懂.
 */
export function groupMult(count) {
  if (!count || count <= 1) return 1;
  return Math.min(Math.pow(PRICE_GROWTH, count - 1), PRICE_CAP);
}

/* 各类零件在整车里的件数. 只有进递增组的才统计 */
export function groupCounts(bp) {
  const n = {};
  if (!bp) return n;
  for (const cell of bp.values()) {
    const g = GROUP_OF[cell.kind];
    if (g) n[g] = (n[g] || 0) + 1;
  }
  return n;
}

/* 某个零件 在当前件数下 的单价 */
export function unitPrice(kind, count) {
  return Math.round(basePrice(kind) * (priceGroup(kind) ? groupMult(count) : 1));
}

/*
 * 再放一件这个零件 要多少钱.
 *
 * 组件栏显示的就是这个数: 玩家点下去之前就知道要花多少,
 * 而不是放完才发现总价跳了一截.
 */
export function nextUnitPrice(bp, kind) {
  return nextPriceWithCounts(groupCounts(bp), kind);
}

/*
 * 同一份件数表上批量问价.
 *
 * 组件栏一次要刷四十个按钮, 每次都从零数一遍整车等于四十次全表遍历;
 * 面板刷一次就够, 件数表算一遍传进来.
 */
export function nextPriceWithCounts(counts, kind) {
  const g = priceGroup(kind);
  if (!g) return basePrice(kind);
  return Math.round(basePrice(kind) * groupMult((counts[g] || 0) + 1));
}

/*
 * 整车造价.
 *
 * items 按小计降序: 造价面板第一眼要给的是 钱花在哪了,
 * 十几行按零件表顺序排的话, 玩家得自己找哪一项最贵.
 */
export function costOf(bp) {
  const counts = groupCounts(bp);
  const byKind = new Map();

  if (bp) {
    for (const cell of bp.values()) {
      const base = basePrice(cell.kind);
      if (!base) continue;
      const cur = byKind.get(cell.kind) || { kind: cell.kind, count: 0, base };
      cur.count += 1;
      byKind.set(cell.kind, cur);
    }
  }

  const items = [];
  let total = 0;

  for (const it of byKind.values()) {
    const g = GROUP_OF[it.kind];
    const mult = g ? groupMult(counts[g]) : 1;
    const unit = Math.round(it.base * mult);
    const subtotal = unit * it.count;
    total += subtotal;
    items.push({
      kind: it.kind,
      count: it.count,
      base: it.base,
      mult,
      unit,
      subtotal,
      /* 涨价过的行在面板上要标出来, 否则玩家以为总价算错了 */
      scaled: mult > 1.001,
    });
  }

  items.sort((a, b) => b.subtotal - a.subtotal || a.kind.localeCompare(b.kind));

  const tier = tierOf(total);
  return {
    total,
    tier: tier.id,
    tierName: tier.name,
    items,
    counts,
    groups: Object.keys(counts).map((g) => ({
      id: g,
      name: (PRICE_GROUPS[g] || {}).name || g,
      count: counts[g],
      mult: groupMult(counts[g]),
    })),
  };
}

/* 这台车进不进得了这一档 */
export function fitsTier(bp, tierId) {
  return costOf(bp).total <= costLimitOf(tierId);
}

/*
 * 一局里的造价检查: 谁超了, 超多少.
 *
 * 传进来的每一项只要带 total, 不需要蓝图 —— 蓝图有两种形态 (内存 Map / 紧凑存档),
 * 换算放在房间层做, 这一层只管比数.
 *
 * 人机不算: 它们的车是固定的, 拿造价把人机挡在门外只会让房间开不起来.
 */
export function overCostSeats(list, tierId) {
  const limit = costLimitOf(tierId);
  return (list || [])
    .filter((s) => !s.bot && s.total > limit)
    .map((s) => ({
      seat: s.seat,
      name: s.name || '玩家',
      total: s.total,
      over: s.total - limit,
    }));
}
