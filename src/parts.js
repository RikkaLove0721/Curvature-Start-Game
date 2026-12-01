/* @file src/parts.js | 零件表, 蓝图, 连通性, 编译 | 见 .agents/MAP.md */
/*
 * 拼装数据模型.
 *
 * 一切以 格 为单位, 一格 0.5 米. 蓝图只存 格坐标 与 零件种类,
 * 尺寸, 质量, 颜色全部由零件表推导, 蓝图里不存冗余数据.
 *
 * 蓝图是纯数据, 不引用 three 也不引用物理引擎, 因此可以在 node 里直接测.
 */

/* 炮的种类与弹药由武器数据层决定, 蓝图只记 这一格是哪种炮 */
import { WEAPON_FOR_SLOT, createWeaponState, gunsFromBlocks, emptyWeaponCount } from './guns.js';
/* 补给件的收益数值 (每箱多少发, 制弹机多快) 集中在 config, 编译时只读一次 */
import { CONFIG } from './config.js';
/*
 * 动力组规则: 编号, 配对, 轮子出力.
 * 零件层只做 落地 —— 谁能当引擎, 谁能挂引擎, 一个键管几件东西 ——
 * 真正的规则都在 power.js 里, 于是那部分可以在 node 里单独验.
 */
import {
  ENGINE_KIND,
  MAX_ENGINES,
  cellKeyOf,
  driveFromWheels,
  engineCells,
  engineName,
  isAmmoMaker,
  isGunKind,
  isPowerKind,
  TRACK_UNIT_FORCE,
  nextEngineId,
  normalizeBindings,
  trackBelts,
  unboundBelts,
  unbindGunTarget,
  unpairedMakers,
  wheelPower,
  powerCells,
  unboundPower,
} from './power.js';
/* 炮口位置, 轮径与离地高度都与车辆数据有关, 统一由车辆数据模块推导 */
import {
  WHEEL,
  WHEEL_SIZES,
  muzzleFromBlocks,
  rideHeightFromWheels,
} from './vehicle-spec.js';

export const CELL = 0.5;

/*
 * 轮毂配色. 这是一套只靠颜色就能认出功能的约定:
 * 冷色是转向轮, 暖色是动力轮. 玩家看一眼就知道哪个轮子听 A/D, 哪个听 W/S.
 */
export const RIM_COLORS = {
  steer: 0x4fa3e0,
  drive: 0xd08a3c,
};

/*
 * 车轮零件.
 *
 * 只有两种: 动力轮 与 转向轮. 尺寸不再是独立的零件, 而是这一格的属性.
 *
 * 为什么合并: 三档尺寸 × 两种职能 = 六个零件, 面板里排成两行,
 * 玩家要在六个几乎一样的图标里找 大号动力轮, 而 轮子大小 与 轮子职能
 * 本来就是两个正交的选择. 合并之后 选职能 与 拉尺寸 各做一次,
 * 蓝图里多存一个 size 字段, 零件表少四行.
 *
 * 默认给中号: 小轮灵活但太脆, 大轮耐打但起步肉, 中号是最不容易选错的起点.
 */
function wheelPart(name, role) {
  const steer = role === 'steer';
  return {
    name,
    color: steer ? 0x33414e : 0x24282e,
    density: WHEEL_SIZES.m.density,
    hint: `${steer ? '打方向, 不输出动力' : '输出动力, 不参与转向'} · 选中后可调大中小`,
    wheel: true,
    role,
    defaultSize: 'm',
    steer,
    drive: !steer,
  };
}

/* 旧的六种轮子键 -> { kind, size }. 读旧存档与旧测试夹具时用 */
export const LEGACY_WHEELS = {
  driveS: { kind: 'drive', size: 's' },
  driveM: { kind: 'drive', size: 'm' },
  driveL: { kind: 'drive', size: 'l' },
  steerS: { kind: 'steer', size: 's' },
  steerM: { kind: 'steer', size: 'm' },
  steerL: { kind: 'steer', size: 'l' },
};

/* 把任意 kind 归一成 当前零件键 + 尺寸. 非车轮返回 null 尺寸 */
export function normalizeKind(kind) {
  const legacy = LEGACY_WHEELS[kind];
  if (legacy) return { kind: legacy.kind, size: legacy.size };
  const part = PARTS[kind];
  return { kind, size: part && part.wheel ? part.defaultSize : null };
}

/*
 * 零件表.
 * density 是 千克每立方米, 质量等于 density 乘 格体积.
 * 一格体积为 0.125 立方米, 所以 frame 的 320 约等于每格 40 千克.
 *
 * 这些数值不是随便定的: 一台 18 格车架的车总质量约一吨,
 * 与原先手写预设车相当, 这样拼装车与预设车手感才在同一量级.
 */
export const PARTS = {
  /*
   * 颜色是给贴图做乘算的底子, 所以都取偏中性的金属色:
   * 贴图本身是浅灰细节层, 乘上去之后才既看得出材质又认得出零件.
   */
  frame: { name: '铁支架', color: 0x8d959d, density: 320, hint: '锻铁支架, 轻, 被打穿就断' },
  /*
   * 木支架: 每格只有 14 千克, 是铁支架的三分之一.
   * 它换来的是 同样的引擎力可以推更轻的车, 代价是一发穿甲弹就能整块打掉.
   */
  woodFrame: { name: '木支架', color: 0x9c7a4c, density: 110, hint: '硬木支架, 极轻, 一枪就穿' },
  /*
   * 三档装甲.
   *
   * 原来只有一档 装甲, 于是 想加防护 只有一个选择, 而它又把车压得很重.
   * 拆成三档之后, 它们在同一条曲线上: 轻甲薄而快, 中甲是基准, 重甲最耐打也最拖累.
   *
   * 密度差是 三倍, 血量差也是三倍多 —— 于是 同样面积的装甲, 换成重甲
   * 等于 把车重翻一倍多, 换来 挨两倍多的打. 这不是升级, 是另一种取舍.
   */
  hullLight: {
    name: '轻装甲',
    color: 0xc6cdd4,
    density: 360,
    hint: '薄钢板 · 轻, 防护一般 · 用速度换生存',
    armor: true,
  },
  hull: { name: '中装甲', color: 0xb3bac1, density: 760, hint: '钢装甲, 重, 压低重心 · 防护基准', armor: true },
  hullHeavy: {
    name: '重装甲',
    color: 0x9ba3ac,
    density: 1320,
    hint: '厚铸钢 · 最耐打, 也最拖慢车',
    armor: true,
  },

  weight: { name: '配重', color: 0x4c545e, density: 1600, hint: '很重, 用于配平' },
  /* 铁刺是撞击武器: 自己不掉血, 但撞上谁谁掉血 */
  spike: { name: '铁刺', color: 0x8b9199, density: 380, hint: '撞击时按车速扎伤对方, 高速撞才疼' },
  engine: { name: '引擎', color: 0xb8722f, density: 520, hint: '每个引擎 +7200N 驱动力' },
  tank: { name: '油箱', color: 0x7d9455, density: 300, hint: '每个油箱 +45 油量上限' },
  /*
   * 座椅.
   *
   * 座椅不是装饰, 它是整车唯一的方向源:
   * - 每台车有且只有一个座椅, 人坐在上面;
   * - 座椅的朝向决定 W 前进的方向, 于是一台车的操作坐标系由它定;
   * - 人被击倒即判负, 于是 打掉座椅旁边那块装甲 与 打掉人 是两件事.
   *
   * 从 0.26.0 起它不再是可选配件: 面板里没有它, 玩家也删不掉它.
   * 每台车由 ensureSeat 自动长出一把, 位置固定在 车体最高那一层上方,
   * 于是 车头朝哪边 这件事不再由玩家摆弄, 而是由车体自己决定.
   *
   * 座椅本身很脆: 它是一把焊在车架上的椅子, 不是装甲.
   */
  seat: { name: '座椅', color: 0x5b6b7d, density: 340, hint: '整车方向源 · 自动生成 · 有且只有一个 · 人坐在上面' },

  /*
   * 三种炮. 装什么炮就打什么弹, 弹种在车库就定死了, 驾驶时没有切换键.
   * 每门炮各自有弹药与上膛时间, 多装一门就是多一条火力通道.
   */
  gun: { name: '火炮', color: 0x6a747e, density: 420, hint: '穿甲弹 · 18 发 · 射程 110m · 单发最疼' },
  mortar: { name: '炸弹炮', color: 0x8a6a48, density: 560, hint: '爆破弹 · 4 发 · 射程 52m · 冲击力最大' },
  mg: { name: '机枪', color: 0x5f6a72, density: 300, hint: '机枪弹 · 160 发 · 射程 60m · 按住连发' },
  /*
   * 火枪.
   *
   * 射程只有九米, 单发伤害低到几乎无感, 但每 0.07 秒就喷一发.
   * 于是它的用法是 贴上去按住, 用每秒十几发的量把人烧化.
   * 颜色是红的: 它喷的是火, 而车库里那一眼就要认出来.
   */
  flamer: {
    name: '火枪',
    color: 0xc0392b,
    density: 360,
    hint: '火焰 · 射程 9m · 按住持续喷射 · 近距离压制',
  },
  /*
   * 气炮.
   *
   * 打的是 位置, 不是血条: 十四米内一发把轻车吹翻, 把重车顶退好几步.
   * 它是一门口径很大但没有弹头的炮, 于是 伤害个位数, 击退全场第一.
   */
  air: {
    name: '气炮',
    color: 0x5d7f8c,
    density: 330,
    hint: '高压气 · 射程 14m · 大量击退 · 轻车会被吹翻',
  },
  /*
   * 电磁炮.
   *
   * 一发一颗蓝紫球, 命中之后对方的引擎熄火两秒 —— 它不拆车, 它拆节奏.
   */
  emp: {
    name: '电磁炮',
    color: 0x6d5aa8,
    density: 470,
    hint: '电磁脉冲 · 8 发 · 命中后对方全部引擎失灵 2 秒',
  },
  /*
   * 高射炮.
   *
   * 出厂 45 度朝上, 自己能再上下调 15 度. 弹道是一条明显的抛物线,
   * 于是 隔着掩体砸车顶 是它的用法, 贴脸对射不是.
   * 射程压到 58 米, 落地爆炸半径放大到 4.6 米: 它靠落点而不是靠精度.
   * 驾驶时调仰角 这条只留给它一门炮, 见 guns 的 elevAdjust.
   */
  aa: {
    name: '高射炮',
    color: 0x6b6f56,
    density: 520,
    hint: '榴弹 · 6 发 · 射程 58m · 落地炸开 4.6m · 唯一可调仰角',
  },
  /*
   * 激光炮.
   *
   * 按住就是一根白柱, 光柱穿过的零件一起掉血. 扣能量, 也扣热量 ——
   * 热量满了要等它凉, 而它凉得比别的武器慢.
   */
  laser: {
    name: '激光炮',
    color: 0xd9dee3,
    density: 460,
    hint: '穿透光柱 · 26m · 按住持续灼烧 · 会过热',
  },
  /*
   * 烟雾器.
   *
   * 归在武器类, 因为它的接线, 弹药与过热与炮是同一套.
   * 按住就在原地铺白雾, 一片雾挡三十秒视野 —— 它不伤人, 但它决定谁看得见谁.
   */
  smoke: {
    name: '烟雾器',
    color: 0xb7bdc2,
    density: 300,
    hint: '白雾 · 每片 30 秒 · 遮挡视野 · 会过热',
  },
  /*
   * 电子护盾.
   *
   * 按住撑起一个按车身大小生成的蓝罩, 罩子吸收所有飞进来的弹 ——
   * 包括自己刚打出去的. 能量就是它的弹药, 制弹机可以补.
   */
  shield: {
    name: '电子护盾',
    color: 0x3f7fd0,
    density: 600,
    hint: '蓝色护罩 · 吸收双方弹药 · 能量由制弹机补 · 过热恢复慢',
  },


  /*
   * 旗帜.
   *
   * 纯装饰, 但它是唯一一件 不花装甲就能让一台车有辨识度 的零件.
   * 密度给 20: 一面旗几乎不压重心, 挂在车尾也不会让车头翘起来.
   * 颜色不是固定的 —— 蓝图里这一格自带 color, 玩家在编辑态选七色之一.
   */
  flag: {
    name: '旗帜',
    color: 0xc4443a,
    density: 20,
    hint: '纯装饰 · 很轻 · 选中后可换七种颜色 · 会迎风飘',
    flag: true,
    flagColors: [0xc4443a, 0xe0b53a, 0x3f7ac4, 0x4a8a5c, 0x8a5aa8, 0xe8e8e4, 0x2c333b],
  },

  /*
   * 防弹窗.
   *
   * 轻, 且对穿甲与爆破都有高减伤. 它不是装甲的替代品:
   * 装甲靠 血量 × 低倍率 硬吃, 玻璃靠 极低倍率 但血量很薄 ——
   * 一发炸弹炮能震碎一大片, 而穿甲弹打上去几乎只是留个白点.
   * 用它换的是 视野 与 重量, 不是 耐久.
   */
  glass: {
    name: '防弹窗',
    color: 0x9ec6da,
    density: 90,
    hint: '很轻 · 抗穿甲与爆破 · 血量薄, 怕连续命中',
    armor: true,
  },

  /*
   * 推土铲.
   *
   * 与铁刺是两条路. 铁刺让撞击出血, 铲子让撞击把对方抬起来:
   * 铲面是一块向前倾的板, 撞上去的力被斜面向上一分, 前轴就离地了.
   *
   * 它必须是有朝向的零件: 铲口朝哪, 就只能往那个方向撬.
   * 装反了不是 效果差一点, 而是完全不起作用 —— 这一点在建造器里
   * 用 R 转朝向就能改, 与炮口同一套操作.
   *
   * 密度给得比装甲还高: 一块厚铸件压在车头, 这是 掀翻别人 的代价.
   */
  plow: {
    name: '推土铲',
    color: 0x99a2aa,
    density: 820,
    hint: '撞击时把对方挑起来 · 铲口要朝前 · 自身很重',
    plow: true,
  },

  /*
   * 火箭推进器.
   *
   * 按住就持续喷: 每秒烧一份油, 热量一直涨, 涨满就锁死等凉.
   * 方向由它的朝向决定 (默认朝后喷, 车向前冲).
   *
   * 它曾经是 一次性冲刺, 现在改成 连续的机枪式点火:
   * 一样是 车被贴住、轮子掉了 还能不能动一下 的答案, 但代价从 用掉一块
   * 变成 一直烧油 与 一直积热 —— 于是 堆四块推进器 也不再是免费的加速.
   */
  booster: {
    name: '火箭推进器',
    color: 0xc4572c,
    density: 240,
    hint: '按住持续喷射 · 烧油 + 过热 · 用完可再点火',
    booster: true,
  },
  /*
   * 火箭喷射器.
   *
   * 只能向下喷, 于是它给的是升力. 装两台就能把一台轻车抬离地面,
   * 装四台的重车能飞起来但飞不高 —— 推力是死的, 重量是活的.
   */
  thruster: {
    name: '火箭喷射器',
    color: 0xd0632f,
    density: 280,
    hint: '只能向下喷 · 按住升空 · 烧油快 + 过热',
    booster: true,
    lift: true,
  },


  /*
   * 补给组件.
   *
   * 三件东西共用一套定价: 很重, 血量只到装甲的一半, 收益全是 慢的.
   * 它们把 续航 变成一件要花重量与体积去买的事 —— 挂满补给的车又慢又笨,
   * 但在长局里别的车早已没油没弹.
   */
  ammoBox: {
    name: '弹药箱',
    color: 0xa8813c,
    density: 900,
    hint: '整车弹药 +22, 按炮数平分 · 箱子越多总量越多, 炮越多每门越少',
    support: 'ammo',
  },
  /*
   * 制油机: 车上唯一会自己产油的东西.
   * 满油门 4.4/秒 对 0.62/秒, 它顶不住 —— 想靠它回油就得慢下来或者停下.
   */
  oilMaker: {
    name: '制油机',
    color: 0x4c7a58,
    density: 1050,
    hint: '缓慢回油 · 很重 · 一边猛踩油门一边回油是不可能的',
    support: 'oil',
  },
  /*
   * 制弹机: 只能喂一门炮, 那一门由玩家点出来 (放下时默认接最近的一门).
   * 同一门炮上挂多台, 平均到每台的速度会下降.
   */
  ammoMaker: {
    name: '制弹机',
    color: 0x7d5c93,
    density: 980,
    hint: '只喂一门炮 · 选中后点 配对武器 指定 · 同炮多台会摊薄',
    support: 'ammoMaker',
  },
  /*
   * 维修器.
   *
   * 不接引擎, 但车上没有一台活引擎时它不转 —— 它靠引擎带动的液压泵.
   * 它修的是 受损但没碎 的方块: 一次一块, 修完找下一块最近的.
   * 打爆的方块修不回来, 那需要重新造一块, 而不是焊一下.
   */
  repair: {
    name: '维修器',
    color: 0x4f8a6a,
    density: 520,
    hint: '耗油修最近的一块受损方块 · 需要车上有活引擎 · 打爆的修不回',
    support: 'repair',
  },

  drive: wheelPart('动力轮', 'drive'),
  steer: wheelPart('转向轮', 'steer'),
  /*
   * 履带轮.
   *
   * 并排 (六向相邻) 且同尺寸的履带轮在编译时会被并成 一条 履带,
   * 就像坦克的链节: 整条共用一份血量池, 被打掉任何一节就整条一起停;
   * 整条也只占 一个 引擎配对名额, 不必一节挂一台引擎.
   * 代价写在 physics 里: 出力打折, 在起伏地形上再打折.
   */
  track: {
    name: '履带轮',
    color: 0x2a2f35,
    density: 300,
    hint: '并排放自动连成一条履带 · 整条共用血量 · 只需挂一台引擎 · 慢, 怕起伏',
    wheel: true,
    role: 'drive',
    track: true,
    defaultSize: 'm',
    /*
     * 履带也能转向.
     *
     * 真坦克靠两侧差速, 而 Rapier 的车辆控制器只有 前轮转角 这一个转向入口.
     * 于是这里退一步: 履带轮全部接受转向角, 车会像四轮转向车那样转弯 ——
     * 转得不如轮子利落 (见 physics 的转向折扣), 但至少能拐.
     * 完全不给转向的话, 一台纯履带车 连 validate 都过不了.
     */
    steer: true,
    drive: true,
  },
};

/* 面板分组. 顺序即面板顺序, 玩家先看到结构, 再看到动力与轮子, 最后才是炮 */
export const PART_GROUPS = [
  {
    /*
     * 座椅不在面板里: 它由 ensureSeat 自动生成为整车唯一的一把,
     * 玩家既放不下第二个也删不掉它 (见 builder.removeAt).
     */
    name: '结构',
    items: ['frame', 'woodFrame', 'hullLight', 'hull', 'hullHeavy', 'weight', 'spike', 'plow', 'glass', 'flag'],
  },
  { name: '动力', items: ['engine', 'tank', 'booster', 'thruster'] },
  /* 补给单独一组: 它们是 用重量换续航 的一条独立取舍线, 不混在动力里 */
  { name: '补给', items: ['oilMaker', 'ammoBox', 'ammoMaker', 'repair'] },
  { name: '行动', items: ['drive', 'steer', 'track'] },
  {
    name: '武器',
    items: ['gun', 'mortar', 'mg', 'flamer', 'air', 'emp', 'aa', 'laser', 'smoke', 'shield'],
  },
];

export const PART_ORDER = PART_GROUPS.reduce((acc, g) => acc.concat(g.items), []);

/* 车轮悬挂硬点相对所在格中心的垂直偏移, 与车辆预设保持同一套参数 */
export const WHEEL_HARD_OFFSET = WHEEL.hardPointY;

export function keyOf(x, y, z) {
  return `${x},${y},${z}`;
}

export function parseKey(k) {
  const [x, y, z] = k.split(',').map(Number);
  return { x, y, z };
}

export function createBlueprint() {
  return new Map();
}

/*
 * 放一格.
 *
 * size 只对车轮有意义: 同一格放 动力轮 之后还能把它调成大中小,
 * 而 调尺寸 不该变成 换一种零件 —— 那样蓝图里会出现三份几乎一样的键.
 * 非车轮的 size 一律丢弃, 于是 蓝图每格最多五个字段.
 *
 * 动力组的两条附加规则在这里落地:
 * - 引擎落下去就领一个 最小可用编号 (引擎1 / 引擎2 …), 编号就是它的按键;
 * - 动力组物品落下去时 bind = null, 也就是 未配对. 它必须由玩家挂到某台引擎上
 *   才会工作, 见 power.js.
 */
export function placeCell(bp, x, y, z, kind, rot = 0, size) {
  const part = PARTS[kind];
  if (!part) return false;
  const cell = { x, y, z, kind, rot: ((rot % 4) + 4) % 4 };
  if (part.wheel) cell.size = WHEEL_SIZES[size] ? size : part.defaultSize;
  /* 旗帜自带颜色, 于是放下第一面时它就已经是 这面旗 而不是 默认红旗 */
  if (part.flag) cell.color = part.flagColors[0];
  if (kind === ENGINE_KIND) {
    const eid = nextEngineId(bp);
    /* 十台封顶: 按键只有 Shift + 1..9 */
    if (eid === 0) return false;
    cell.eid = eid;
  } else if (isPowerKind(kind)) {
    cell.bind = null;
  } else if (part.track) {
    /*
     * 履带格也要挂引擎, 但名额是按 整条履带 给的 —— 一格一个 bind 只是
     * 存储方式: 配对 / 解绑时同一条上的每一格一起写, 见 power.bindBelt.
     */
    cell.bind = null;
  } else if (isAmmoMaker(kind)) {
    /*
     * 制弹机放下时 不接线.
     *
     * 旧版在这里自动接上 最近的一门炮, 理由是 不接的话玩家会以为机器坏了.
     * 可它带来的问题更糟: 玩家给 A 炮配了一台机器, 结果最近的却是 B 炮,
     * 于是 B 炮的面板上凭空出现 由 1 台制弹机供弹, 而玩家从没连过它.
     * 现在改成 未配对 + 面板橙色提示, 接线这件事只由玩家点出来.
     */
    cell.gunPair = null;
  }
  bp.set(keyOf(x, y, z), cell);
  return true;
}

/* 改某一格的颜色. 只有带 flagColors 的零件接受这个操作 */
export function setCellColor(bp, x, y, z, color) {
  const cell = bp.get(keyOf(x, y, z));
  if (!cell) return false;
  const part = PARTS[cell.kind];
  if (!part || !part.flagColors) return false;
  if (!part.flagColors.includes(color)) return false;
  cell.color = color;
  return true;
}

/* 改某一格车轮的尺寸. 返回 false 表示不是车轮或没有这一格 */
export function setWheelSize(bp, x, y, z, size) {
  const cell = bp.get(keyOf(x, y, z));
  if (!cell) return false;
  const part = PARTS[cell.kind];
  if (!part || !part.wheel || !WHEEL_SIZES[size]) return false;
  cell.size = size;
  return true;
}

export function removeCell(bp, x, y, z) {
  const key = keyOf(x, y, z);
  const cell = bp.get(key);
  if (!cell) return false;
  /*
   * 删掉一门炮, 指向它的制弹机必须一起解开.
   * 不清的话那些机器会留着一条指向空格子的配对: 面板上还写着 已配对,
   * 产量却是零 —— 这是最难自查的一类状态 (看哪儿都对, 就是不出弹).
   */
  if (isGunKind(cell.kind)) unbindGunTarget(bp, cell);
  return bp.delete(key);
}

export function cloneBlueprint(bp) {
  const out = new Map();
  for (const [k, v] of bp) out.set(k, { ...v });
  return out;
}

/*
 * 有朝向的零件: 炮口, 刺尖, 铲口, 喷口, 以及决定整车方向的座椅.
 * rot 取 0 到 3, 每档转 90 度.
 *
 * 所有 会往某个方向打 的零件都在这里 —— 漏掉一个, 玩家把它转过去之后
 * 模型不转、弹道却按 rot 算, 这是最难自查的一类不一致.
 * 座椅也是其中之一 (它的 rot 决定 WASD 的坐标系), 从 0.26.0 起它的朝向
 * 由 ensureSeat 固定写成 0, 玩家拧不到它 —— 见 PLAYER_ROTATABLE.
 */
export const ROTATABLE = new Set([
  'gun',
  'mortar',
  'mg',
  'flamer',
  'air',
  'emp',
  'aa',
  'laser',
  'smoke',
  'spike',
  'seat',
  'plow',
  'booster',
  'thruster',
]);

/*
 * 玩家在车库里能拧的朝向.
 *
 * 与 ROTATABLE 的差别只有 座椅 一个: 它仍然是一个 有朝向 的零件 (编译期要读
 * 它的 rot 去算 seatYaw), 但它的朝向是自动生成时写定的, 于是界面上不给 转动
 * 按钮, R 键也不会转它. 把它从 ROTATABLE 里删掉会连编译一起坏掉 ——
 * compile 按 ROTATABLE 决定要不要保留 rot, 这里必须分开两份.
 */
export const PLAYER_ROTATABLE = new Set([...ROTATABLE].filter((k) => k !== 'seat'));

/* rot 档位到 水平偏航角(弧度) 的换算. rot 0 是车头朝前 */
export function rotYaw(rot) {
  return ((rot % 4) + 4) % 4 * -Math.PI / 2;
}

export function cellAt(bp, x, y, z) {
  return bp.get(keyOf(x, y, z)) || null;
}

/* 六个面相邻的格偏移 */
export const NEIGHBORS = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/*
 * 结构分析. 一次遍历同时算出质量, 重心, 尺寸边界与连通性.
 *
 * 连通性用六邻接广度优先, 从格数最多的连通块开始标记.
 * 拼装车一旦断开成两截, 物理上仍然是一个刚体, 但视觉上会像悬空的零件,
 * 所以要在这里拦下来.
 *
 * ground 是 车轮最低点相对车身原点的高度, 负数. 建造界面用它算重心离地高度,
 * 混装三种轮径时以最先触地的那只为准.
 */
export function analyze(bp) {
  const result = {
    count: bp.size,
    mass: 0,
    com: { x: 0, y: 0, z: 0 },
    wheels: 0,
    steerWheels: 0,
    driveWheels: 0,
    engines: 0,
    tanks: 0,
    guns: 0,
    /* 按炮的种类分开记, 面板与验收都要 每一门分别是哪一门 */
    weapons: emptyWeaponCount(),
    spikes: 0,
    /* 动力组: 动力组物品数, 以及 没挂引擎 的那几件 (引擎数记在上面) */
    powerItems: 0,
    unbound: 0,
    unboundCells: [],
    /* 超编的引擎 (超过十个) 会被 validate 拦下 */
    engineOverflow: 0,
    /* 履带条: 条数与 没挂引擎 的条数. 一条履带只占一个配对名额 */
    belts: [],
    beltCount: 0,
    beltUnbound: 0,
    /* 座椅: 整车方向源, 必须恰好一个 */
    seats: 0,
    seat: null,
    /* 补给件: 车库面板报数量, 验收报 挂了几件 */
    ammoBoxes: 0,
    oilMakers: 0,
    ammoMakers: 0,
    /* 座椅被判定为孤岛: 与 整车断开 不是一回事, 单独给一个标志 */
    seatLoose: false,
    connected: true,
    isolated: [],
    min: { x: 0, y: 0, z: 0 },
    max: { x: 0, y: 0, z: 0 },
    ground: 0,
    hasEngine: false,
  };

  if (bp.size === 0) {
    return result;
  }

  let first = true;
  let mx = 0;
  let my = 0;
  let mz = 0;
  let ground = 0;

  for (const c of bp.values()) {
    const part = PARTS[c.kind];
    if (!part) continue;

    const vol = CELL * CELL * CELL;
    const m = part.density * vol;
    const px = c.x * CELL;
    const py = c.y * CELL;
    const pz = c.z * CELL;

    result.mass += m;
    mx += m * px;
    my += m * py;
    mz += m * pz;

    if (part.wheel) {
      result.wheels++;
      if (part.steer) result.steerWheels++;
      if (part.drive) result.driveWheels++;

      const size = WHEEL_SIZES[c.size || part.defaultSize] || WHEEL;
      const bottom = py + size.hardPointY - size.suspensionRestLength - size.radius;
      ground = Math.min(ground, bottom);
    }

    if (c.kind === 'engine') result.engines++;
    if (c.kind === 'tank') result.tanks++;
    if (c.kind === 'ammoBox') result.ammoBoxes++;
    if (c.kind === 'oilMaker') result.oilMakers++;
    if (c.kind === 'ammoMaker') result.ammoMakers++;
    if (c.kind === 'spike') result.spikes++;
    if (c.kind === 'seat') {
      result.seats++;
      /* 只记第一个: 多座椅会被 validate 拦下, 这里不做过早裁决 */
      if (!result.seat) result.seat = { x: c.x, y: c.y, z: c.z, rot: ((c.rot || 0) % 4 + 4) % 4 };
    }
    const wk = WEAPON_FOR_SLOT[c.kind];
    if (wk) {
      result.guns++;
      result.weapons[wk]++;
    }
    if (c.kind === 'engine') result.hasEngine = true;

    if (first) {
      result.min = { x: px, y: py, z: pz };
      result.max = { x: px, y: py, z: pz };
      first = false;
    } else {
      result.min.x = Math.min(result.min.x, px);
      result.min.y = Math.min(result.min.y, py);
      result.min.z = Math.min(result.min.z, pz);
      result.max.x = Math.max(result.max.x, px);
      result.max.y = Math.max(result.max.y, py);
      result.max.z = Math.max(result.max.z, pz);
    }
  }

  if (result.mass > 0) {
    result.com = { x: mx / result.mass, y: my / result.mass, z: mz / result.mass };
  }
  result.ground = ground;

  /*
   * 动力组的账.
   *
   * 引擎编号与配对都放在 power.js 里判, 这里只把结论摘出来给界面用:
   * 建造面板要报 几台引擎, HUD 要报 几件还没挂上.
   */
  const engines = engineCells(bp);
  result.engines = engines.length;
  result.powerItems = powerCells(bp).length;
  const loose = unboundPower(bp);
  result.unbound = loose.length;
  result.unboundCells = loose;
  result.engineOverflow = Math.max(0, engines.length - MAX_ENGINES);

  /*
   * 履带条的账.
   *
   * 一条履带在 配对 与 血量 上都算一件, 于是界面要按 条 报, 不能按 格 报 ——
   * 一条八节的履带写着 8 件未配对, 玩家会以为要挂八台引擎.
   */
  const belts = trackBelts(bp);
  const looseBelts = unboundBelts(bp);
  result.belts = belts.map((b) => ({
    size: b.size || 'm',
    count: b.cells.length,
    bind: b.bind,
    cells: b.cells.map((c) => ({ x: c.x, y: c.y, z: c.z })),
  }));
  result.beltCount = belts.length;
  result.beltUnbound = looseBelts.length;

  /* BFS 标记最大连通块, 剩下的都是孤岛 */
  const seen = new Set();
  let best = [];

  for (const key of bp.keys()) {
    if (seen.has(key)) continue;
    const queue = [key];
    seen.add(key);
    const group = [];

    while (queue.length) {
      const cur = queue.pop();
      group.push(cur);
      const c = bp.get(cur);
      for (const [dx, dy, dz] of NEIGHBORS) {
        const nk = keyOf(c.x + dx, c.y + dy, c.z + dz);
        if (bp.has(nk) && !seen.has(nk)) {
          seen.add(nk);
          queue.push(nk);
        }
      }
    }

    if (group.length > best.length) best = group;
  }

  result.connected = best.length === bp.size;
  if (!result.connected) {
    const inBest = new Set(best);
    for (const key of bp.keys()) {
      if (!inBest.has(key)) result.isolated.push(parseKey(key));
    }
    /*
     * 座椅单独判一次: 它在孤岛上才是真问题 (人坐上去整台车的方向源脱离了车).
     * 别的零件当孤岛只是 掉了一块, 座椅当孤岛等于整车没有方向.
     */
    if (result.seat) {
      result.seatLoose = !inBest.has(keyOf(result.seat.x, result.seat.y, result.seat.z));
    }
  }

  return result;
}

/* ---------- 自动座椅 ---------- */

/* 六邻接最大连通块: 座椅要判断自己还在不在车上, 也要挑一个落脚点 */
function biggestGroup(bp) {
  const seen = new Set();
  let best = null;

  for (const key of bp.keys()) {
    if (seen.has(key)) continue;
    const queue = [key];
    seen.add(key);
    const group = [];

    while (queue.length) {
      const cur = queue.pop();
      group.push(cur);
      const c = bp.get(cur);
      for (const [dx, dy, dz] of NEIGHBORS) {
        const nk = keyOf(c.x + dx, c.y + dy, c.z + dz);
        if (bp.has(nk) && !seen.has(nk)) {
          seen.add(nk);
          queue.push(nk);
        }
      }
    }

    if (!best || group.length > best.length) best = group;
  }

  return best || [];
}

/* 蓝图里那把座椅. 有且只有一把, 找不到返回 null */
export function seatCellOf(bp) {
  if (!bp) return null;
  for (const [key, c] of bp) {
    if (c.kind !== 'seat') continue;
    return { key, x: c.x, y: c.y, z: c.z, rot: ((c.rot || 0) % 4 + 4) % 4 };
  }
  return null;
}

/*
 * 自动座椅.
 *
 * 座椅是整车的方向源, 于是它不该是一个 玩家可能忘记放 的零件:
 * 车上有零件之后, 这里替它长出一把, 之后就一直跟着车体走.
 *
 * 三条规则:
 * - 已经有座椅, 且它还连着车体: 不动它 (预设车里手摆的位置要留着);
 * - 座椅脱离了车身 (它脚下的方块被拆了): 收回来, 重新长一把;
 * - 落脚点: 最大连通块里 最高、非轮子、最靠中心 的那一格的正上方.
 *   于是 从地面往上堆 的第一块零件顶上就正好是 (0,1,0) 那把椅子 ——
 *   与起始车的驾驶舱同一个位置.
 *
 * 返回 true 表示蓝图被改过.
 */
export function ensureSeat(bp) {
  if (!bp || bp.size === 0) return false;

  const cur = seatCellOf(bp);
  if (cur) {
    /* 车上只剩这一把椅子时没有 车体 可连, 让它待着 */
    if (bp.size <= 1) return false;
    const body = biggestGroup(bp);
    /*
     * 椅子自己成岛 也是 脱离车体: 拆掉它脚下那块之后, 车与椅子各是一块,
     * 两块一样大时 biggestGroup 可能正好挑中椅子自己 —— 于是这里要多问一句
     * 这块 车体 是不是只有椅子一个格子.
     */
    const alone = body.length === 1 && body[0] === cur.key;
    if (!alone && body.includes(cur.key)) return false;
    bp.delete(cur.key);
  }

  const body = biggestGroup(bp);
  let target = null;
  let bestScore = -Infinity;

  for (const key of body) {
    const c = bp.get(key);
    /* 网格最高到 8, 顶上放不下就换一格 */
    if (c.y + 1 > 8) continue;
    if (bp.has(keyOf(c.x, c.y + 1, c.z))) continue;
    const part = PARTS[c.kind] || {};
    /* 高 > 非轮子 > 靠中心: 座椅应当落在车顶中间, 而不是压在轮子上方 */
    const score = c.y * 100 + (part.wheel ? 0 : 40) - (Math.abs(c.x) + Math.abs(c.z));
    if (score > bestScore) {
      bestScore = score;
      target = c;
    }
  }

  if (!target) return false;
  placeCell(bp, target.x, target.y + 1, target.z, 'seat', 0);
  return true;
}

/* 把分析结果翻成人话, 建造界面直接显示 */
export function validate(bp) {
  const a = analyze(bp);
  const issues = [];

  if (a.count === 0) {
    issues.push('还没有放任何零件');
  } else {
    /*
     * 座椅是整车方向源, 所以它必须是硬性约束而不是可选件.
     * 三种错法各自给一句人话: 没有座椅 车不知道该往哪开;
     * 座椅超过一个 不知道该听谁的; 座椅不在车上 人坐上去就飞了.
     */
    if (a.seats === 0) issues.push('没有座椅, 不知道车朝哪边开');
    else if (a.seats > 1) issues.push(`有 ${a.seats} 个座椅, 只能有一个`);
    else if (a.seatLoose) issues.push('座椅没连在车身上, 人没地方坐');

    if (a.wheels === 0) {
      issues.push('没有车轮, 车跑不起来');
    } else {
      if (a.driveWheels === 0) issues.push('没有动力轮, 踩油门不会走');
      if (a.steerWheels === 0) issues.push('没有转向轮, 打方向不会拐');
    }
    if (a.engines === 0) issues.push('没有引擎, 车没有动力');
    if (a.engineOverflow > 0) issues.push(`最多 ${MAX_ENGINES} 台引擎, 多了按不到键`);
  }
  if (!a.connected) issues.push(`有 ${a.isolated.length} 个零件没连在车身上`);
  if (a.count > 0 && a.count < 4) issues.push('车身太小');

  /*
   * 未配对不是硬约束.
   *
   * 一辆只有车架与轮子的车当然能开; 炮挂着没接线, 只是打不响而已.
   * 把它写成 issues 会让 试驾 按钮变灰 —— 玩家想先把车开起来再接线,
   * 这个顺序是合理的, 不该被拦. 于是走 warnings, 在面板上橙色提示.
   */
  const warnings = [];
  if (a.unbound > 0) warnings.push(`${a.unbound} 个动力组物品未配对, 装上也不会响`);
  /*
   * 履带没挂引擎: 整条一起不动, 不只是一节.
   * 与 动力组物品 一样不硬拦 (玩家可能正打算接), 但必须说出来 ——
   * 否则他会在场上发现 油门踩到底车就是不挪窝.
   */
  if (a.beltUnbound > 0) warnings.push(`${a.beltUnbound} 条履带没挂引擎, 不会出力`);
  /*
   * 制弹机是 给某一门炮供弹 的机器, 没有接上炮它就是一块纯配重.
   * 这不该拦下试驾 (玩家可能正打算加炮), 但必须说出来, 否则
   * 他会以为 装了制弹机就有无限弹药.
   */
  if (a.ammoMakers > 0) {
    const loose = unpairedMakers(bp).length;
    if (a.guns === 0) warnings.push('制弹机没有可配对的武器, 不会产出弹药');
    else if (loose > 0) warnings.push(`${loose} 台制弹机没配对武器, 不会补弹`);
  }

  return { ...a, issues, warnings, ok: issues.length === 0 };
}

/*
 * 编译成物理层能直接用的车辆配置.
 *
 * 驱动力来自 动力轮的数量与尺寸, 不再来自引擎数量 (见 power.WHEEL_POWER):
 * 多装动力轮 真的更有劲, 大轮 真的更快, 而堆引擎只换来 更多的按键分组 与 更多重量.
 *
 * 引擎在这份配置里以 数组 出现, 顺序就是按键顺序 (Shift, 1, 2 …):
 * 每台引擎带着自己的方块下标, 于是 打掉那一块 就等于打掉这台引擎,
 * 挂在它身上的炮与助推一起哑火.
 */
export function compile(bp, preset = {}) {
  const blocks = [];
  const wheels = [];
  let tanks = 0;
  const weaponCount = emptyWeaponCount();

  /*
   * 先算引擎表: 后面的每一块动力组物品都要知道 自己挂在 第几号键 上.
   * engineCells 已经按 eid 排好, 于是 下标 = 按键序号, 与 power.engineKeyLabel 一致.
   */
  const engineList = engineCells(bp);
  const keyOfEid = new Map();
  engineList.forEach((e, i) => keyOfEid.set(e.eid, i));
  const engineBlockOf = new Map();

  for (const c of bp.values()) {
    const part = PARTS[c.kind];
    if (!part) continue;

    const px = c.x * CELL;
    const py = c.y * CELL;
    const pz = c.z * CELL;

    if (part.wheel) {
      const size = WHEEL_SIZES[c.size || part.defaultSize] || WHEEL;
      wheels.push({
        x: px,
        y: py + size.hardPointY,
        z: pz,
        cell: { x: c.x, y: c.y, z: c.z },
        size: c.size || part.defaultSize,
        radius: size.radius,
        width: size.width,
        hardOffset: size.hardPointY,
        suspensionRestLength: size.suspensionRestLength,
        suspensionStiffness: size.suspensionStiffness,
        suspensionCompression: size.suspensionCompression,
        suspensionRelaxation: size.suspensionRelaxation,
        maxSuspensionTravel: size.maxSuspensionTravel,
        maxSuspensionForce: size.maxSuspensionForce,
        frictionSlip: size.frictionSlip,
        sideFrictionStiffness: size.sideFrictionStiffness,
        steer: !!part.steer,
        drive: !!part.drive,
        track: !!part.track,
        /* 逐轮出力: 数量与尺寸决定动力, 见 power.WHEEL_POWER */
        force: wheelPower(c.size || part.defaultSize).force,
      });
    } else if (c.kind === 'tank') tanks++;

    const wk = WEAPON_FOR_SLOT[c.kind];
    if (wk) weaponCount[wk]++;

    /*
     * 车轮格生成一块 悬挂臂 而不是一整块 0.5 米方块.
     *
     * 整块方块的代价是轮胎被包在一个黑盒子里, 从外面根本看不出那是轮子,
     * 更看不出前后轮的职能差别. 换成窄而高的竖臂之后, 轮胎两侧都露出来,
     * 轮毂色才真的能被看见. 竖臂下端正好压在悬挂硬点上, 于是 臂 与 轴 连成一体.
     */
    if (part.wheel) {
      const size = WHEEL_SIZES[c.size || part.defaultSize] || WHEEL;
      blocks.push({
        x: px,
        y: py + size.hardPointY * 0.55,
        z: pz,
        w: 0.26,
        h: 0.46,
        d: 0.26,
        density: size.density,
        /* 支臂跟轮毂同色: 蓝臂是转向轮, 暖臂是动力轮, 一眼就能对上 */
        color: part.steer ? RIM_COLORS.steer : RIM_COLORS.drive,
        slot: 'wheel',
        cell: { x: c.x, y: c.y, z: c.z },
      });
      continue;
    }

    /*
     * 有朝向的零件: 尺寸随朝向换轴, 朝向本身交给物理与渲染.
     * 零件仍占一格, 碰撞体尺寸不变 —— 转向改变的是 炮管与刺尖伸向哪一侧,
     * 而不是占几个格. 伸出格外的炮管是表现细节, 不参与碰撞.
     */
    const rot = ROTATABLE.has(c.kind) ? ((c.rot % 4) + 4) % 4 : 0;

    blocks.push({
      x: px,
      y: py,
      z: pz,
      w: CELL,
      h: CELL,
      d: CELL,
      density: part.density,
      /*
       * 颜色优先级: 这一格自带的 > 预设表 > 零件默认.
       * 旗帜是唯一 每格可以有不同颜色 的零件 —— 两面旗想挂不同色时,
       * 靠 preset 表是按 kind 分配的, 两面会变成同色.
       */
      color: c.color || (preset.colors ? preset.colors[c.kind] || part.color : part.color),
      slot: c.kind,
      rot,
      cell: { x: c.x, y: c.y, z: c.z },
      /*
       * 动力组接线: 这一块挂在哪台引擎上, 用 按键序号 表示.
       * -1 表示没接 (打不响). 枪与助推读它, 结构件忽略.
       */
      engine: isPowerKind(c.kind) ? (keyOfEid.has(c.bind) ? keyOfEid.get(c.bind) : -1) : -1,
      /* 引擎自己的编号, 供物理层按 打掉就哑 记账 */
      eid: c.kind === ENGINE_KIND ? c.eid : 0,
      /*
       * 制弹机要喂哪一门炮: 蓝图上的格键, 先原样带过来.
       * 下面再换算成 方块下标 —— 运行时按 blocks 的下标找炮, 不认格坐标.
       */
      pairKey: c.kind === 'ammoMaker' ? c.gunPair || null : null,
    });
  }

  /*
   * 座椅信息.
   *
   * 它是整车的方向源, 所以必须一路带到运行时:
   * - 座位的世界位置决定人坐在哪 (表现层把人挂上去);
   * - rot 决定 W 前进的方向 (物理层按它旋转输入);
   * - 座位格的方块下标决定 打掉座椅 能不能让车失去方向.
   *
   * 找不到座椅时给一个兜底 (原点, 朝前), 让旧数据与预设车仍能跑起来 ——
   * 但没有座椅的车会在 validate 里被拦下, 不会走到这一步.
   */
  const seats = [];
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].slot !== 'seat') continue;
    seats.push({ block: i, x: blocks[i].x, y: blocks[i].y, z: blocks[i].z, rot: blocks[i].rot || 0 });
  }
  const seat = seats[0] || { block: -1, x: 0, y: CELL, z: 0, rot: 0 };

  /*
   * 引擎表.
   *
   * 每一项带着 自己的方块下标: 打掉那块就是打掉这台引擎,
   * 挂在上面的炮与助推一起哑火 (物理层按 engineAlive 判).
   * 顺序就是按键顺序, 于是 key 字段与 power.engineKeyLabel 是同一套下标.
   */
  blocks.forEach((b, i) => {
    if (b.slot === ENGINE_KIND && b.eid) engineBlockOf.set(b.eid, i);
  });
  const engineSpecs = engineList.map((e, i) => ({
    eid: e.eid,
    name: engineName(e.eid),
    key: i,
    block: engineBlockOf.has(e.eid) ? engineBlockOf.get(e.eid) : -1,
  }));

  /* 出力只看动力轮: 数量决定总量, 尺寸决定单只的力与极速 */
  const power = driveFromWheels(wheels);

  /*
   * 履带轮分组.
   *
   * 规则是 相邻 且 同尺寸, 六邻接 —— 也就是 一条履带 必须是连着的,
   * 而且不能把 中号 与 大号 拼成一条 (那样两段的周长差会让履带看起来断开).
   * 分组结果写回每个轮子: 组号给表现层画链节, 组大小给血量.
   *
   * 并排一起放的履带因此就成了 一条: 左右 / 前后 / 上下 相邻且同尺寸都算,
   * 与建造器里看到的分组是同一条规则 (见 power.trackBelts).
   *
   * 一条履带 只挂一台引擎. bind 存在蓝图格上, 同一条的每一格都写同一个值,
   * 于是这里只要读到一格带着, 整条就带着 —— 组在增删之后会重新划分,
   * 配对照 格 存 比照 组 存 更不容易丢.
   */
  const trackGroups = groupTracks(wheels);
  for (const g of trackGroups) {
    for (const w of g.members) {
      w.trackGroup = g.id;
      w.trackCount = g.members.length;
    }

    let bind = null;
    for (const w of g.members) {
      const c = bp.get(keyOf(w.cell.x, w.cell.y, w.cell.z));
      if (c && c.bind) {
        bind = c.bind;
        break;
      }
    }
    for (const w of g.members) {
      w.beltBind = bind;
      /* -1 = 没挂 (或挂的那台引擎不在车上): 这条履带不出力 */
      w.beltEngine = bind && keyOfEid.has(bind) ? keyOfEid.get(bind) : -1;
    }

    /*
     * 一条履带 = 一个驱动单元, 不是 每节各算一只轮子.
     *
     * 逐节算力的话, 铺八节履带就等于八只轮的推力, 而履带本来该是 慢 的;
     * 换成 整条一个单元 之后, 加长履带 买到的是 耐久与接地面积, 不是推力.
     * 单节分到的力 = 单元总力 / 节数, 于是 总推力只与 几条履带 有关.
     */
    const unit = wheelPower(g.members[0].size).force * TRACK_UNIT_FORCE;
    for (const w of g.members) w.force = unit / g.members.length;
  }

  /*
   * 补给件的编译.
   *
   * 这里只做两件 纯几何 的事, 收益数值留给运行时:
   * 1. 弹药箱 折算成一份 整车弹药池, 按炮位数平分后加进每门炮的初始弹药与上限;
   * 2. 制弹机 按蓝图里的 供弹线 换算成它喂的那门炮的方块下标.
   *
   * 配对由玩家在车库里点 (见 power.bindGun), 编译期只读不猜.
   * 之前这里按 最近距离 自动配对, 于是玩家改过的配对会在下一次编译时被
   * 悄悄改回去 —— 界面上写着 A 炮, 实际喂的是 B 炮, 这种错没有报错也查不出来.
   */
  const blockIdxOfCell = new Map();
  blocks.forEach((b, i) => {
    if (b.cell) blockIdxOfCell.set(cellKeyOf(b.cell), i);
  });

  const makersPerGun = new Map();
  for (const b of blocks) {
    if (b.slot !== 'ammoMaker') continue;
    const idx = b.pairKey === null ? undefined : blockIdxOfCell.get(b.pairKey);
    b.pair = idx === undefined ? -1 : idx;
    b.pairKey = null;
    if (b.pair >= 0) makersPerGun.set(b.pair, (makersPerGun.get(b.pair) || 0) + 1);
  }

  const ammoBoxes = blocks.filter((b) => b.slot === 'ammoBox').length;
  const ammoPool = ammoBoxes * (CONFIG.support ? CONFIG.support.ammoPerBox : 0);

  /* 炮位由方块表推出: 每一门炮对应一块可被打掉的方块, 以及它挂的引擎键 */
  const guns = gunsFromBlocks(blocks);
  for (const g of guns) g.makers = makersPerGun.get(g.block) || 0;

  return {
    id: preset.id || 'player',
    name: preset.name || '自造车',
    bodyDensity: 380,
    drive: {
      /*
       * forcePerWheel 只作为 兜底: 拼装车逐轮读自己那份力 (w.force, 见 physics),
       * 这个字段留给 预设车 与 旧调用点. 极速取 加权平均, 见 power.driveFromWheels.
       */
      forcePerWheel: power.forcePerWheel,
      maxSpeed: power.maxSpeed || 24,
      reverseForce: power.forcePerWheel * 0.55,
      brakeForce: 42,
      engines: engineSpecs.length,
    },
    wheel: WHEEL,
    wheels,
    blocks,
    /* 引擎表与 未配对 清单: 物理层与 HUD 都读它 */
    engines: engineSpecs,
    rideHeight: rideHeightFromWheels(wheels),
    muzzle: muzzleFromBlocks(blocks),
    /*
     * 弹药按 炮位 配置, 且每一门炮自带自己的弹种与弹量.
     * 打掉一门炮只少一条火力通道, 不会让剩下的炮跟着一起哑.
     */
    weapon: guns.length ? createWeaponState(guns, { ammoScale: preset.ammoScale, ammoPool }) : null,
    /*
     * 座椅: 整车的方向源与人的落座点.
     * seatYaw 是座椅朝向对应的偏航角, 物理层按它把 WASD 换算成车体坐标.
     * 转 90 度座椅 = 整台车的操作转 90 度, 但车身本身不转 ——
     * 于是 倒着开的车 与 座椅转了向的车 是同一种物理, 只是输入坐标系不同.
     */
    seat,
    seatYaw: seat.rot * -Math.PI / 2,
    stats: {
      engines: engineSpecs.length,
      tanks,
      guns: guns.length,
      weapons: weaponCount,
      seats: seats.length,
      unbound: unboundPower(bp).length,
      /* 补给件的数量: 车库状态栏与 HUD 读它, 于是 挂了几件 是可查的 */
      ammoBoxes,
      oilMakers: blocks.filter((b) => b.slot === 'oilMaker').length,
      ammoMakers: blocks.filter((b) => b.slot === 'ammoMaker').length,
    },
    colors: preset.colors || {},
  };
}

/*
 * 运行时断结构.
 *
 * 一辆车是一个刚体, 所以打掉中间那块时, 后面那截在物理上仍然粘着,
 * 视觉上会变成一块悬空的铁. 这里把存活的方块按六邻接重新分组,
 * 取 keepIndex 所在的一组留在车上, 其余各组全部返回, 由物理层拆成独立刚体。
 */
export function splitComponents(parts, keepIndex) {
  const alive = [];
  for (const p of parts) {
    if (p.dead || p.detached || !p.cell) continue;
    alive.push(p);
  }
  if (alive.length === 0) return { main: [], chunks: [] };

  const byKey = new Map();
  for (const p of alive) byKey.set(keyOf(p.cell.x, p.cell.y, p.cell.z), p);

  const seen = new Set();
  const groups = [];

  for (const p of alive) {
    const k0 = keyOf(p.cell.x, p.cell.y, p.cell.z);
    if (seen.has(k0)) continue;
    seen.add(k0);
    const stack = [p];
    const group = [];
    while (stack.length) {
      const cur = stack.pop();
      group.push(cur);
      for (const [dx, dy, dz] of NEIGHBORS) {
        const nk = keyOf(cur.cell.x + dx, cur.cell.y + dy, cur.cell.z + dz);
        if (!byKey.has(nk) || seen.has(nk)) continue;
        seen.add(nk);
        stack.push(byKey.get(nk));
      }
    }
    groups.push(group);
  }

  let mainIdx = 0;
  const keep = alive.find((p) => p.index === keepIndex);
  if (keep) {
    mainIdx = groups.findIndex((g) => g.includes(keep));
    if (mainIdx < 0) mainIdx = 0;
  } else {
    /* 核心块本身被打爆了, 退化为 最大的一组 留在车上 */
    for (let i = 1; i < groups.length; i++) {
      if (groups[i].length > groups[mainIdx].length) mainIdx = i;
    }
  }

  const main = groups[mainIdx];
  const chunks = groups.filter((_, i) => i !== mainIdx);
  return { main, chunks };
}

/*
 * 起始蓝图: 3 格宽 6 格长 的车架, 四个轮子, 车头一层驾驶舱, 车尾引擎与油箱,
 * 车顶一门炮, 车头一把座椅.
 *
 * 前两根是转向轮, 后两根是动力轮. 这个默认布局本身就是这套系统的教学:
 * 玩家上手第一眼就能看出 前后轮不一样, 换轮子时才知道自己在换什么.
 *
 * 座椅必须落在车架第二层的前部: 人坐上去之后连座椅算两格高,
 * 座位格必须在敞口位置 (上方不能再有别的方块), 否则人会穿模.
 */
export function starterBlueprint() {
  const bp = createBlueprint();

  for (let x = -1; x <= 1; x++) {
    for (let z = -3; z <= 2; z++) {
      placeCell(bp, x, 0, z, 'frame');
    }
  }

  /* 驾驶舱: 车头两层, 留出座椅那一格 */
  for (let x = -1; x <= 1; x++) {
    for (let z = 0; z <= 1; z++) {
      if (x === 0 && z === 1) continue;
      placeCell(bp, x, 1, z, 'frame');
    }
  }

  placeCell(bp, 0, 1, -2, 'engine');
  placeCell(bp, 0, 1, -3, 'tank');
  /*
   * 炮架在车头最前, 与车架同层.
   * 高度很关键: 架在驾驶舱顶(第二层)会让炮口抬到一米四, 平射直接越过对方车顶,
   * 只有放在第一层, 炮线才正好穿过对方车身的中间.
   */
  placeCell(bp, 0, 0, 3, 'gun');

  /* 座椅: 第二层车头位置, 朝前. 人坐上去就成了这台车的驾驶者 */
  placeCell(bp, 0, 1, 1, 'seat', 0);

  placeCell(bp, 2, 0, 2, 'steer', 0, 's');
  placeCell(bp, -2, 0, 2, 'steer', 0, 's');
  placeCell(bp, 2, 0, -3, 'drive', 0, 's');
  placeCell(bp, -2, 0, -3, 'drive', 0, 's');

  /*
   * 起始车只有一台引擎, 于是车上的炮默认全挂在它身上 —— 按 Shift 一起响.
   * normalizeBindings 就是 出厂接线: 没有它, 新手第一局会发现炮打不响,
   * 而 配对 这个机制这时候还没被教过.
   */
  normalizeBindings(bp);

  return bp;
}

/*
 * 把履带轮按 相邻 + 同尺寸 并成组.
 *
 * 用广度优先而不是并查集: 一组履带最多十来块, BFS 少一层数组操作,
 * 而 同尺寸 这个条件在 BFS 里表达得更直接 —— 不满足就不入队.
 *
 * 返回 [{ id, members }]. 非履带的轮子不参与, 于是普通四轮车永远是空数组.
 */
export function groupTracks(wheels) {
  const tracks = (wheels || []).filter((w) => w.track);
  if (tracks.length === 0) return [];

  const key = (c) => `${c.x},${c.y},${c.z}`;
  const byKey = new Map();
  for (const w of tracks) if (w.cell) byKey.set(key(w.cell), w);

  const seen = new Set();
  const groups = [];

  for (const w of tracks) {
    if (!w.cell) continue;
    const k0 = key(w.cell);
    if (seen.has(k0)) continue;

    const queue = [w];
    seen.add(k0);
    const members = [];

    while (queue.length > 0) {
      const cur = queue.shift();
      members.push(cur);
      for (const d of NEIGHBORS) {
        const nk = `${cur.cell.x + d[0]},${cur.cell.y + d[1]},${cur.cell.z + d[2]}`;
        if (seen.has(nk)) continue;
        const nb = byKey.get(nk);
        if (!nb) continue;
        /* 只和同尺寸的连: 大轮与小轮的周长不同, 拼不成一条履带 */
        if (nb.size !== w.size) continue;
        seen.add(nk);
        queue.push(nb);
      }
    }

    groups.push({ id: groups.length, members });
  }

  return groups;
}
