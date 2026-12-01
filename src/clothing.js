/* @file src/clothing.js | 服装与装饰单品表 | 见 .agents/MAP.md */
/*
 * 服装与装饰单品表.
 *
 * 纯数据, 不引 three —— 于是换装界面可以只读它, 不必把整个渲染层拖进来.
 *
 * 为什么是 单品 而不是 颜色 × 款式:
 * 西装不是一种颜色, 它是一件裁好的衣服. 每一件衣服有自己的 id、名字与版型,
 * 玩家选的是 那一件, 而不是把工装染个色.
 *
 * 四个栏位: 头部 / 上装 / 下装 / 装饰, 各自独立, 可混搭.
 *
 * 分类口径 (这一条是长期约定, 见 .agents/DEVLOG.md 的 头部与装饰划分声明):
 * - 头部 只放 肤色 / 发色发型 / 表情 —— 也就是 长在人身上 的东西;
 * - 装饰 放一切 戴上去 的东西: 帽子, 头盔, 面具, 口罩, 护目镜, 眼镜, 雪茄.
 * 于是 装饰 永远不会改头的颜色, 换面具不会把玩家的肤色冲掉.
 *
 * 加载不到 id 时 resolveLook 会回退到第一件 / 无, 老存档不会把人物变空.
 */

const WORK_UPPER = [
  { color: 0x5a7f9c, name: '工装·蓝' },
  { color: 0x3f6b8a, name: '工装·深蓝' },
  { color: 0x7fa8c4, name: '工装·浅蓝' },
  { color: 0x4a5f52, name: '工装·墨绿' },
  { color: 0x8a5a52, name: '工装·砖红' },
  { color: 0x2c3a46, name: '工装·深灰' },
];

const WORK_LOWER = [
  { color: 0x3f4d5c, name: '工装裤·蓝灰' },
  { color: 0x2c3844, name: '工装裤·深蓝' },
  { color: 0x5d6b78, name: '工装裤·浅灰' },
  { color: 0x4a4a42, name: '工装裤·卡其' },
  { color: 0x6b5a4a, name: '工装裤·棕' },
  { color: 0x1f262e, name: '工装裤·黑' },
];

/* 西装只有黑白两件 —— 这是明确的设计: 不是每种颜色都能做西装 */
const SUITS = [
  { color: 0x2b2f36, name: '西装·黑' },
  { color: 0xe4e5e6, name: '西装·白' },
];

/*
 * 成套的五套衣服.
 *
 * 上装与下装分开成单品, 于是玩家可以 校服上衣配西装裤 —— 混搭本来就是
 * 这套换装系统的目的. 但每一套的两件用同一个色系命名, 方便一眼配上.
 *
 * 颜色含义:
 * - 校服: 上衣白 (蓝领口与袖口由几何做), 长裤蓝 (白侧条由几何做);
 * - 圣诞老人: 上下同一支正红, 白毛边与黑腰带由几何做;
 * - 赛车服: 藏青底, 白侧条与拉链由几何做;
 * - 军装: 橄榄绿底, 胸袋与肩章由几何做;
 * - 宇航服: 本白底, 灰加强块与领环由几何做.
 */
const UNIFORM_U = { color: 0xf1f4f7, name: '校服·上衣' };
const UNIFORM_L = { color: 0x275d99, name: '校服·长裤' };
const SANTA_U = { color: 0x9a1a20, name: '圣诞老人·上衣' };
const SANTA_L = { color: 0x8f171c, name: '圣诞老人·长裤' };
const RACER_U = { color: 0x1b2638, name: '赛车服·上衣' };
const RACER_L = { color: 0x161f30, name: '赛车服·长裤' };
const FATIGUE_U = { color: 0x3f4b2f, name: '军装·上衣' };
const FATIGUE_L = { color: 0x38422c, name: '军装·长裤' };
const SPACE_U = { color: 0xdfe5ea, name: '宇航服·上衣' };
const SPACE_L = { color: 0xd3dae1, name: '宇航服·长裤' };

/*
 * 装饰表.
 *
 * id 是存进存档的那个键, 名字是卡片上的字, color 只用于卡片小图与
 * 那一件的主色 (几何里的辅助色在 character.js 的 buildDeco 里算).
 *
 * 这里刻意把 帽子 / 头盔 / 面具 / 眼镜 放在同一张表: 它们都是 往头上挂一件,
 * 一个槽位只能戴一件, 于是戴着滑雪护目镜再点皇家眼镜就是换掉而不是叠上.
 */
export const DECO = {
  none: { id: 'none', name: '无' },
  cap: { id: 'cap', name: '鸭舌帽', color: 0xe0b53a },
  santaHat: { id: 'santaHat', name: '圣诞帽', color: 0x9a1a20 },
  raceHelmet: { id: 'raceHelmet', name: '赛车头盔', color: 0xa8262b },
  spaceHelmet: { id: 'spaceHelmet', name: '宇航头盔', color: 0xe6ebf0 },
  clownMask: { id: 'clownMask', name: '小丑面具', color: 0xf0ebdf },
  blackMask: { id: 'blackMask', name: '黑色口罩', color: 0x161a1f },
  glassGoggles: { id: 'glassGoggles', name: '蓝色玻璃护目镜', color: 0x1a6fa0 },
  royalGlasses: { id: 'royalGlasses', name: '皇家眼镜', color: 0xc59427 },
  cigar: { id: 'cigar', name: '雪茄', color: 0x4a301c },
};

/* 装饰的排列: 先 无, 再按 从轻到重 的顺序. 卡片就是照这个顺序铺的 */
const DECO_ORDER = [
  'none', 'cap', 'santaHat', 'raceHelmet', 'spaceHelmet',
  'clownMask', 'blackMask', 'glassGoggles', 'royalGlasses', 'cigar',
];

export const CLOTHING = {
  upper: [
    ...WORK_UPPER.map((c, i) => ({ id: `u_work_${i}`, part: 'upper', style: 'work', ...c })),
    ...SUITS.map((c, i) => ({ id: `u_suit_${i}`, part: 'upper', style: 'suit', ...c })),
    { id: 'u_uniform', part: 'upper', style: 'uniform', ...UNIFORM_U },
    { id: 'u_santa', part: 'upper', style: 'santa', ...SANTA_U },
    { id: 'u_racer', part: 'upper', style: 'racer', ...RACER_U },
    { id: 'u_fatigue', part: 'upper', style: 'fatigue', ...FATIGUE_U },
    { id: 'u_space', part: 'upper', style: 'spacesuit', ...SPACE_U },
  ],
  lower: [
    ...WORK_LOWER.map((c, i) => ({ id: `l_work_${i}`, part: 'lower', style: 'work', ...c })),
    ...SUITS.map((c, i) => ({ id: `l_suit_${i}`, part: 'lower', style: 'suit', ...c })),
    { id: 'l_uniform', part: 'lower', style: 'uniform', ...UNIFORM_L },
    { id: 'l_santa', part: 'lower', style: 'santa', ...SANTA_L },
    { id: 'l_racer', part: 'lower', style: 'racer', ...RACER_L },
    { id: 'l_fatigue', part: 'lower', style: 'fatigue', ...FATIGUE_L },
    { id: 'l_space', part: 'lower', style: 'spacesuit', ...SPACE_L },
  ],
  head: [
    { id: 'h_skin_0', part: 'head', style: 'work', color: 0xd9c3a5, name: '肤色·浅' },
    { id: 'h_skin_1', part: 'head', style: 'work', color: 0xf0d9bc, name: '肤色·白' },
    { id: 'h_skin_2', part: 'head', style: 'work', color: 0xb98f6b, name: '肤色·小麦' },
    { id: 'h_skin_3', part: 'head', style: 'work', color: 0x8a6a4f, name: '肤色·深' },
  ],
  deco: DECO_ORDER.map((id) => ({ part: 'deco', ...DECO[id] })),
};

/*
 * 贴图随版型走.
 * 工装是平纹帆布, 西装是斜纹呢, 校服是细针织, 圣诞装是绒面,
 * 赛车服是涤纶光面, 军装是粗帆布, 宇航服是绗缝箔膜.
 */
export const UPPER_MAP = {
  work: 'fabric',
  suit: 'twill',
  uniform: 'knit',
  santa: 'wool',
  racer: 'sheen',
  fatigue: 'canvas',
  spacesuit: 'foil',
};

export const LOWER_MAP = {
  work: 'fabric',
  suit: 'twill',
  uniform: 'knit',
  santa: 'wool',
  racer: 'sheen',
  fatigue: 'canvas',
  spacesuit: 'foil',
};

/*
 * 材质的表面参数.
 * 布是纯漫反射, 光面是低粗糙度加一点金属度 —— 同一个身体上,
 * 赛车服与军装必须是两种反光, 否则换装只剩一块色差.
 */
export const STYLE_LOOK = {
  work: { roughness: 0.86, metalness: 0.03 },
  suit: { roughness: 0.80, metalness: 0.03 },
  uniform: { roughness: 0.88, metalness: 0.02 },
  santa: { roughness: 0.93, metalness: 0.02 },
  racer: { roughness: 0.42, metalness: 0.18 },
  fatigue: { roughness: 0.92, metalness: 0.02 },
  spacesuit: { roughness: 0.52, metalness: 0.12 },
};

export function clothById(part, id) {
  const list = CLOTHING[part] || [];
  return list.find((c) => c.id === id) || null;
}

export function decoById(id) {
  return DECO[id] || DECO.none;
}

/* 默认: 第一件工装 + 蓝灰裤 + 第一肤色 + 不戴装饰 */
export const DEFAULT_LOOK = {
  upper: CLOTHING.upper[0].id,
  lower: CLOTHING.lower[0].id,
  head: CLOTHING.head[0].id,
  deco: 'none',
};

/*
 * 解析一份换装选择.
 *
 * deco 读 deco, 也认老存档里的 hat —— 0.36 之前第四个栏位叫 头饰,
 * 存档里存的是 { hat: 'cap' }. 两边都读, 老玩家升级之后帽子还在头上.
 */
export function resolveLook(look = {}) {
  const decoKey = look && (look.deco || look.hat);
  return {
    upper: clothById('upper', look && look.upper) || CLOTHING.upper[0],
    lower: clothById('lower', look && look.lower) || CLOTHING.lower[0],
    head: clothById('head', look && look.head) || CLOTHING.head[0],
    deco: decoById(decoKey),
  };
}
