/* @file src/enemy-cars.js | 参考车蓝图与难度叠加 | 见 .agents/MAP.md */
/*
 * 人机车辆.
 *
 * 最初敌方用的是一张写死的预设（PRESETS.enemy）: 车身是 makeSpec 展开的固定方块表,
 * 没有座椅, 于是 physics 里的 createRider 拿到一个兜底座位 —— 人站在车顶上,
 * 既看不见也被车架挡着, 而胜负判定偏偏是 人没血了才算输.
 * 玩家看着敌车没有驾驶位却怎么也打不死, 这是设计层面的漏洞, 不是数值问题.
 *
 * 现在人机与玩家走同一条路: 蓝图 → compile → 同一套方块 / 车轮 / 座椅 / 炮位账本.
 * 好处有三个, 都是这次要的:
 * - 有真座椅, 人能坐在上面, 能被瞄准, 打中他就赢;
 * - 车能被逐块打烂, 掉轮子会真的趴窝 (与玩家同一套断结构规则);
 * - 加一台参考车是十几行坐标的事, 而每台车的侧重由蓝图本身决定.
 *
 * 十二台参考车对着三个经济档次:
 * - 突击者 (轻量): 快, 双枪, 车头撞角. 靠贴身与火力密度压人.
 * - 均衡者 / 九台标准车: 中甲, 双武器加补给. 每台一个主题, 把十种武器全部用遍.
 * - 堡垒 (重装): 重甲, 长轴距, 带铲. 站得住, 靠一门炮慢慢磨.
 *
 * 车头约定与玩家一致: 蓝图 +Z 是车头. 出生点里敌方 yaw=0, 于是它正面朝向玩家.
 */
import { createBlueprint, placeCell, compile, validate } from './parts.js';
import { normalizeBindings, bindGun, bindPower, engineCells } from './power.js';

/*
 * 十二台车的形状各不相同, 但都遵守同一套约束:
 * 恰好一个座椅且连在车身上, 至少一个引擎, 至少一个动力轮与一个转向轮,
 * 前轴两侧都转向, 后轴两侧都驱动 —— 同一侧前后轮职能不同会让车一转弯就偏.
 */
/*
 * 标准车的公共底盘.
 *
 * 三宽五长, 车顶两排中甲, 前轴两转后轴两驱 ——
 * 与 突击框架 同一副骨架, 于是 图鉴里的标准车 与玩家
 * 自己拼的标准车 在尺寸与手感上是一路的.
 *
 * 车头留出 x -1..1 的整排空位给武器; 引擎两侧的车顶格留给补给件.
 * 每台参考车只写 它多出来的那几件, 底盘不重复抄.
 */
function standardBase(bp, hull = 'hull') {
  for (let x = -1; x <= 1; x++) for (let z = -2; z <= 2; z++) placeCell(bp, x, 0, z, 'frame');
  /*
   * 车顶甲只铺座椅后方与引擎正上方.
   *
   * 原来是一整块 3x2 的甲, 但驾驶座两侧与车头这三格要留给防弹窗:
   * 玻璃与甲同属装甲池, 甲不减两格, 一辆标准车会被这三块窗直接顶进重装档.
   * 减掉的是车尾两侧的角甲, 引擎正上方那块留着 —— 玻璃挡人, 甲挡机器.
   */
  if (hull) {
    for (let x = -1; x <= 1; x++) {
      for (let z = -1; z <= 0; z++) {
        if (z === -1 && x !== 0) continue;
        placeCell(bp, x, 1, z, hull);
      }
    }
  }
  placeCell(bp, 0, 1, -2, 'engine');
  placeCell(bp, 0, 0, -3, 'tank');
  placeCell(bp, 0, 1, 1, 'seat', 0);
  placeCell(bp, 2, 0, 2, 'steer', 0, 'm');
  placeCell(bp, -2, 0, 2, 'steer', 0, 'm');
  placeCell(bp, 2, 0, -2, 'drive', 0, 'm');
  placeCell(bp, -2, 0, -2, 'drive', 0, 'm');
}

/* 一套配色: 车架 / 甲 / 座椅 / 引擎 / 油箱 / 点缀 */
function colorsOfTone(frame, hull, seat, engine, tank, trim) {
  return { frame, hull, seat, engine, tank, trim };
}

const BUILDS = {
  raider: {
    name: '突击者',
    focus: 'attack',
    tier: 'light',
    tagline: '轻量 · 快 · 双枪 · 撞角',
    colors: {
      frame: 0xb4563c,
      hull: 0xc9a08a,
      seat: 0x5f3730,
      engine: 0xd07a2c,
      tank: 0x8a7a4a,
      gun: 0x5d5962,
      trim: 0x9c5a48,
    },
    /*
     * 3 宽 4 长. 第一版做成 2 宽, 结果转弯时侧翻 (up 掉到 0.41) ——
     * 轮距只有 1.5 米、重心又高, 一个急弯就翻. 轻快不等于窄,
     * 要轻就把车身做短, 而不是把轮距压窄.
     *
     * 攻击侧重的做法是 两条火力通道 + 车头撞角: 机枪压走位, 火炮补伤害,
     * 撞角把 贴上去 这件事变成一次攻击, 而不是一次单纯的碰撞.
     */
    paint(bp) {
      for (let x = -1; x <= 1; x++) for (let z = -2; z <= 1; z++) placeCell(bp, x, 0, z, 'frame');
      placeCell(bp, 0, 1, -1, 'engine');
      placeCell(bp, 0, 1, -2, 'tank');
      placeCell(bp, 0, 1, 0, 'seat', 0);
      placeCell(bp, 0, 0, 2, 'gun', 0);
      placeCell(bp, 1, 0, 2, 'mg', 0);
      placeCell(bp, 0, 0, 3, 'spike', 0);
      placeCell(bp, 2, 0, 1, 'steer', 0, 's');
      placeCell(bp, -2, 0, 1, 'steer', 0, 's');
      placeCell(bp, 2, 0, -2, 'drive', 0, 's');
      placeCell(bp, -2, 0, -2, 'drive', 0, 's');
    },
  },

  hunter: {
    name: '均衡者',
    focus: 'balance',
    tier: 'standard',
    tagline: '标准 · 中甲 · 直射 + 爆破',
    colors: {
      frame: 0x4f6d8c,
      hull: 0xa9bcc9,
      seat: 0x3d4652,
      engine: 0xc07a33,
      tank: 0x7f8a56,
      gun: 0x596069,
      trim: 0x46586b,
    },
    /*
     * 三宽六长, 车顶一层中甲.
     * 两门炮一近一远: 直射炮负责中距离, 爆破炮负责把掩体后的人逼出来.
     * 均衡不是 什么都弱, 而是 没有任何一个维度能被对手白拿.
     */
    paint(bp) {
      for (let x = -1; x <= 1; x++) for (let z = -3; z <= 2; z++) placeCell(bp, x, 0, z, 'frame');
      /* 车顶中甲盖住引擎与油箱那一带; 座椅上方敞口 */
      for (let x = -1; x <= 1; x++) for (let z = -1; z <= 0; z++) placeCell(bp, x, 1, z, 'hull');
      placeCell(bp, 0, 1, -2, 'engine');
      placeCell(bp, 0, 1, 1, 'seat', 0);
      placeCell(bp, 0, 0, 3, 'gun', 0);
      placeCell(bp, 1, 0, 3, 'mortar', 0);
      placeCell(bp, 0, 0, -4, 'tank');
      placeCell(bp, 2, 0, 2, 'steer', 0, 'm');
      placeCell(bp, -2, 0, 2, 'steer', 0, 'm');
      placeCell(bp, 2, 0, -3, 'drive', 0, 'm');
      placeCell(bp, -2, 0, -3, 'drive', 0, 'm');
    },
  },

  ironclad: {
    name: '堡垒',
    focus: 'defense',
    tier: 'heavy',
    tagline: '重装 · 重甲 · 三轴 · 铲',
    colors: {
      frame: 0x4a4f56,
      hull: 0x8f9498,
      seat: 0x33383e,
      engine: 0xb87a3a,
      tank: 0x6b7450,
      gun: 0x4d545b,
      trim: 0x3f454c,
    },
    /*
     * 三宽七长, 车顶一整片重甲, 六只中轮, 车头铲.
     *
     * 第一版做到八格长, 双炮 + 双引擎, 结果 AI 一局只开了一炮:
     * 长轴距转向迟钝, 车身偏航一直在追目标, 而 AI 的开火条件是
     * 车身朝向与目标的夹角落在容差内 —— 它永远在修正, 于是永远不开火.
     * 重装感交给 重甲 + 三轴 + 铲, 不是交给轴距.
     *
     * 防御侧重: 一台炮, 一身厚甲, 一把铲. 它不追人, 它等你撞上来.
     */
    paint(bp) {
      for (let x = -1; x <= 1; x++) for (let z = -4; z <= 2; z++) placeCell(bp, x, 0, z, 'frame');
      for (let x = -1; x <= 1; x++) for (let z = -2; z <= 0; z++) placeCell(bp, x, 1, z, 'hullHeavy');
      placeCell(bp, 0, 1, -3, 'engine');
      placeCell(bp, 0, 1, -4, 'tank');
      placeCell(bp, 0, 1, 1, 'seat', 0);
      placeCell(bp, 0, 0, 3, 'gun', 0);
      placeCell(bp, 0, 0, 4, 'plow', 0);
      placeCell(bp, 2, 0, 2, 'steer', 0, 'm');
      placeCell(bp, -2, 0, 2, 'steer', 0, 'm');
      placeCell(bp, 2, 0, -2, 'drive', 0, 'm');
      placeCell(bp, -2, 0, -2, 'drive', 0, 'm');
      placeCell(bp, 2, 0, -4, 'drive', 0, 'm');
      placeCell(bp, -2, 0, -4, 'drive', 0, 'm');
    },
  },

  /*
   * 标准档参考车.
   *
   * 这一批车的目的不是 每台都强, 而是 把十种武器铺开:
   * 图鉴里一眼能看全 各种炮装在车上的样子, 人机随机抽车时也不会
   * 永远只碰到 直射炮 与 炸弹炮. 全部控制在一档 350 以内.
   */
  flamer: {
    name: '火舌标准型',
    focus: 'attack',
    tier: 'standard',
    tagline: '标准 · 双火枪 · 贴脸压制',
    colors: colorsOfTone(0x9c3a2a, 0xc08a72, 0x4a211c, 0xd07a2c, 0x8a7a4a, 0x7d3324),
    paint(bp) {
      standardBase(bp, 'hull');
      placeCell(bp, -1, 0, 3, 'flamer', 0);
      placeCell(bp, 1, 0, 3, 'flamer', 0);
      /* 双火枪的弹药量本来就大, 两个弹药箱是为了 打满一整局 而不是打一波 */
      placeCell(bp, 1, 1, -2, 'ammoBox');
      placeCell(bp, -1, 1, -2, 'ammoBox');
    },
  },

  air: {
    name: '气旋标准型',
    focus: 'attack',
    tier: 'standard',
    tagline: '标准 · 双气炮 · 把人吹下车',
    colors: colorsOfTone(0x3f6f8f, 0xbcd3de, 0x2b3d49, 0xc07a33, 0x6c7a86, 0x35596f),
    paint(bp) {
      standardBase(bp, 'hull');
      placeCell(bp, -1, 0, 3, 'air', 0);
      placeCell(bp, 1, 0, 3, 'air', 0);
      placeCell(bp, 1, 1, -2, 'ammoBox');
    },
  },

  emp: {
    name: '磁暴标准型',
    focus: 'attack',
    tier: 'standard',
    tagline: '标准 · 双电磁炮 · 两秒熄火',
    colors: colorsOfTone(0x5a4a8a, 0xb2a8cf, 0x342a4f, 0xb87a3a, 0x6b7450, 0x493a70),
    paint(bp) {
      standardBase(bp, 'hull');
      placeCell(bp, -1, 0, 3, 'emp', 0);
      placeCell(bp, 1, 0, 3, 'emp', 0);
      placeCell(bp, 1, 1, -2, 'ammoBox');
      placeCell(bp, -1, 1, -2, 'ammoBox');
    },
  },

  aa: {
    name: '高射标准型',
    focus: 'attack',
    tier: 'standard',
    tagline: '标准 · 双高射炮 + 火炮 · 隔掩体砸车顶',
    colors: colorsOfTone(0x5c6b45, 0xb9c39a, 0x33402a, 0xc07a33, 0x7f8a56, 0x4a5638),
    paint(bp) {
      standardBase(bp, 'hullLight');
      placeCell(bp, -1, 0, 3, 'aa', 0);
      placeCell(bp, 1, 0, 3, 'aa', 0);
      /*
       * 高射炮出厂仰角 45 度, 打 20 米内的平目标基本都从头顶飞过去.
       * 中间补一门平射火炮, 这台车才不是只会朝天放礼花.
       */
      placeCell(bp, 0, 0, 3, 'gun', 0);
      placeCell(bp, 1, 1, -2, 'ammoBox');
      placeCell(bp, -1, 1, -2, 'ammoBox');
    },
  },

  laser: {
    name: '光矛标准型',
    focus: 'attack',
    tier: 'standard',
    tagline: '标准 · 三激光 · 持续切割',
    colors: colorsOfTone(0x3a5a66, 0x9fc6cf, 0x22343a, 0xb87a3a, 0x6b7450, 0x2f4a53),
    paint(bp) {
      standardBase(bp, 'hullLight');
      placeCell(bp, -1, 0, 3, 'laser', 0);
      placeCell(bp, 1, 0, 3, 'laser', 0);
      /*
       * 光柱只有 0.26 米粗, 两侧炮位各偏 1 米 —— 车头只歪 3 度,
       * 19 米外的两条光柱就都从车身边擦过去了. 正中补一门, 保证至少有一条能落在目标上.
       */
      placeCell(bp, 0, 0, 3, 'laser', 0);
      /* 激光是持续输出, 热量比弹药更早见底, 于是箱子只带一个 */
      placeCell(bp, 1, 1, -2, 'ammoBox');
    },
  },

  smoke: {
    name: '烟幕标准型',
    focus: 'balance',
    tier: 'standard',
    tagline: '标准 · 双烟幕 + 护盾 + 火炮 · 拆视野',
    colors: colorsOfTone(0x5b6066, 0xb8bcc0, 0x33373b, 0xb87a3a, 0x6b7450, 0x484c50),
    paint(bp) {
      standardBase(bp, 'hullLight');
      placeCell(bp, -1, 0, 3, 'smoke', 0);
      placeCell(bp, 1, 0, 3, 'smoke', 0);
      /*
       * 烟幕与护盾本身不带伤害. 全车只有这两样的话 AI 就是一个会走的烟罐,
       * 玩家既打不着它也不怕它. 车头正中补一门火炮, 掩体后面也有还手能力.
       */
      placeCell(bp, 0, 0, 3, 'gun', 0);
      /* 护盾挪到车顶: 前脸三个格子已经排满 */
      placeCell(bp, 0, 1, 2, 'shield', 0);
      /*
       * 护盾单独一台引擎.
       *
       * 烟幕与护盾都会占住炮闩, 挂在同一台引擎上时 AI 一开火就会先撑盾,
       * 结果是一门炮都打不出去. 车顶再补一台小引擎之后, 护盾与烟幕 / 火炮
       * 才能各按各的窗口工作. 代价是少一只弹药箱, 总价仍压在标准档内.
       */
      placeCell(bp, -1, 1, -2, 'engine');
      placeCell(bp, 1, 1, -2, 'ammoBox');
    },
  },

  shield: {
    name: '盾卫标准型',
    focus: 'defense',
    tier: 'standard',
    tagline: '标准 · 护盾 + 火炮 + 机枪 · 顶盾冲撞',
    colors: colorsOfTone(0x6a6250, 0xc9c0a8, 0x3b372c, 0xc07a33, 0x8a7a4a, 0x524c3e),
    paint(bp) {
      standardBase(bp, 'hullLight');
      /*
       * 一面盾居中, 火炮与机枪分列两侧.
       *
       * 原来正面挂两面盾, 只留一门炮. 护盾半径本来就罩住整车,
       * 第二面盾买不到额外的覆盖, 却把预算全压在防御上;
       * 改成一面盾之后, 省下的钱正好加一门机枪, 车才有持续输出.
       */
      placeCell(bp, 0, 0, 3, 'shield', 0);
      placeCell(bp, -1, 0, 3, 'gun', 0);
      placeCell(bp, 1, 0, 3, 'mg', 0);
      /*
       * 护盾撑起来时炮闩锁死. 全车共用一台引擎时, 点一次开火就等于先开盾,
       * 于是这台车在场上永远打不出第一炮. 盾单独接到引擎2,
       * 炮与机枪留在引擎1, AI 才能 顶盾压上 / 收盾开火 地打节奏.
       */
      placeCell(bp, 1, 1, -2, 'ammoBox');
      placeCell(bp, -1, 1, -2, 'engine');
    },
  },

  arsenal: {
    name: '武库标准型',
    focus: 'attack',
    tier: 'standard',
    tagline: '标准 · 火炮 + 机枪 · 双制弹机 + 双弹药箱',
    colors: colorsOfTone(0x7a5a3a, 0xc7b49a, 0x3f3125, 0xd07a2c, 0x8a7a4a, 0x5c452e),
    paint(bp) {
      standardBase(bp, 'hullLight');
      placeCell(bp, 0, 0, 3, 'gun', 0);
      placeCell(bp, 1, 0, 3, 'mg', 0);
      /*
       * 制弹机一左一右各喂一门炮, 弹药箱补整车池.
       * 这台车展示的是 补给体系 本身: 只要机器活着, 炮弹会自己长回来.
       */
      placeCell(bp, -1, 1, -2, 'ammoMaker');
      placeCell(bp, 1, 1, -2, 'ammoMaker');
      placeCell(bp, 0, 1, 2, 'ammoBox');
      placeCell(bp, -1, 0, -3, 'ammoBox');
      /*
       * 制弹机不自动配对, 这里显式接: 左边那台喂火炮, 右边那台喂机枪.
       * 不接的话 compile 出来的 maker.pair 是 -1, 图鉴上写着两台制弹机,
       * 战场上却一颗弹都不长.
       */
      bindGun(bp.get('-1,1,-2'), bp.get('0,0,3'));
      bindGun(bp.get('1,1,-2'), bp.get('1,0,3'));
    },
  },

  trident: {
    name: '三叉戟标准型',
    focus: 'balance',
    tier: 'standard',
    tagline: '标准 · 火炮 + 炸弹炮 + 机枪',
    colors: colorsOfTone(0x4f6d8c, 0xa9bcc9, 0x3d4652, 0xc07a33, 0x7f8a56, 0x3f5468),
    paint(bp) {
      standardBase(bp, 'hull');
      placeCell(bp, -1, 0, 3, 'gun', 0);
      placeCell(bp, 1, 0, 3, 'mortar', 0);
      placeCell(bp, 0, 0, 3, 'mg', 0);
      placeCell(bp, 1, 1, -2, 'ammoBox');
      placeCell(bp, -1, 1, -2, 'ammoBox');
    },
  },
};

export const ENEMY_KEYS = Object.keys(BUILDS);

/* 参考车清单: 界面卡与 随机选车 都读这一份 */
export const REFERENCE_CARS = ENEMY_KEYS.map((key) => ({
  key,
  name: BUILDS[key].name,
  focus: BUILDS[key].focus,
  tier: BUILDS[key].tier,
  tagline: BUILDS[key].tagline,
}));

/* 名字给界面与开局提示用 */
export function enemyName(key) {
  return (BUILDS[key] || BUILDS.hunter).name;
}

export function referenceOf(key) {
  return REFERENCE_CARS.find((r) => r.key === key) || REFERENCE_CARS[1];
}

/*
 * 随机挑一台参考车.
 *
 * 人机每局换车是这台游戏的一次对局变化: 同一档难度下遇到的是突击者还是堡垒,
 * 玩家该用的打法完全不同. rand 可注入, 单测里就能固定结果.
 *
 * 给了 tier 就只在该档位的车里挑 (轻量场不该开出一台重装车);
 * 该档位没有对应车型时退回全表, 而不是报错 —— 宁可遇到一台同级车.
 */
export function randomReferenceKey(rand = Math.random, tier = null) {
  const pool = tier ? REFERENCE_CARS.filter((r) => r.tier === tier) : REFERENCE_CARS;
  const list = pool.length ? pool : REFERENCE_CARS;
  return list[Math.floor(rand() * list.length) % list.length].key;
}

/*
 * 造蓝图.
 *
 * 每次返回一份新的: 蓝图是可变对象, 编译过程会读它, 但玩家与 AI 各自的车
 * 绝不能共用同一份, 否则一局里打断的结构会影响下一局.
 */
/*
 * 给驾驶座围一圈防弹窗.
 *
 * 座椅是敞口的: 左右和车头方向都是空的, 一发穿甲弹从侧面就能直接打到人.
 * 这里在 左 / 右 / 前 / 后 四个方向能放的位置补防弹窗, 后面通常已经有甲或引擎,
 * 于是实际形成的是 三面挡板加一个实心后墙 的驾驶舱, 顶部仍然敞开.
 *
 * 顶部不能再盖一块: 人的头正好在座椅上一格的高度, 盖上去会穿模,
 * 而车顶盖板又没有碰撞体, 看起来像人被玻璃切成两半.
 *
 * 车头那格如果摆的是补给件 (弹药箱 / 护盾 / 维修器), 先把它挪到侧前方,
 * 再补窗: 补给不能因为加装甲就凭空消失, 而驾驶舱正前方必须有一块玻璃.
 */
const SOFT_FRONT = new Set(['ammoBox', 'shield', 'repair', 'ammoMaker']);

function cockpitArmor(bp) {
  let seat = null;
  for (const cell of bp.values()) if (cell.kind === 'seat') seat = cell;
  if (!seat) return;

  const addGlass = (x, y, z) => {
    if (bp.has(`${x},${y},${z}`)) return;
    placeCell(bp, x, y, z, 'glass');
  };

  addGlass(seat.x - 1, seat.y, seat.z);
  addGlass(seat.x + 1, seat.y, seat.z);

  const front = bp.get(`${seat.x},${seat.y},${seat.z + 1}`);
  if (!front) {
    addGlass(seat.x, seat.y, seat.z + 1);
  } else if (SOFT_FRONT.has(front.kind)) {
    const spots = [
      [seat.x - 1, seat.y, seat.z + 1],
      [seat.x + 1, seat.y, seat.z + 1],
      [seat.x, seat.y, seat.z + 2],
    ];
    const free = spots.find(([x, y, z]) => !bp.has(`${x},${y},${z}`));
    if (free) {
      bp.delete(`${seat.x},${seat.y},${seat.z + 1}`);
      placeCell(bp, free[0], free[1], free[2], front.kind, front.rot || 0);
      addGlass(seat.x, seat.y, seat.z + 1);
    }
  }

  addGlass(seat.x, seat.y, seat.z - 1);
}

export function enemyBlueprint(key) {
  const b = BUILDS[key] || BUILDS.hunter;
  const bp = createBlueprint();
  b.paint(bp);
  cockpitArmor(bp);
  /*
   * 护盾单独挂到最后一台引擎.
   *
   * 放在 paint 之后, 因为 cockpitArmor 会把挡在驾驶舱正前方的补给件
   * 挪到侧前方 —— 烟幕车的盾就是这样从 0,1,2 挪到 -1,1,2 的.
   * 在 paint 里按坐标接线会接空, 编译出来的护盾仍然挂在炮那台引擎上,
   * AI 一开火就同时撑盾, 一门炮都打不出去.
   */
  const engines = engineCells(bp);
  if (engines.length > 1) {
    const shieldEngine = engines[engines.length - 1];
    for (const c of bp.values()) {
      if (c.kind === 'shield') bindPower(c, shieldEngine);
    }
  }
  return bp;
}

/*
 * 编译成物理层的 spec, 并把难度参数叠上去.
 *
 * forcePerWheel 是 总驱动力 / 驱动轮数 得来的, 直接覆盖成难度值会破坏
 * 多引擎车的比例, 所以按 难度基准 / normal 基准 的比值缩放:
 * 这样 堡垒 (三轴) 在 大师 档仍然比 突击者 (单轴) 更稳,
 * 而同一台车在三档之间的差别仍然是 快 / 中 / 慢.
 */
const BASE_FORCE = 1680;

export function compileEnemy(key, difficultyCar) {
  const bp = enemyBlueprint(key);
  /*
   * 出厂接线: 敌方蓝图里的炮与助推要挂在引擎上才会响.
   * 不补这一步, AI 会开着一台 炮全是哑的 车出来 —— 单测里表现为 一炮都没开.
   */
  normalizeBindings(bp);
  const check = validate(bp);
  /* 蓝图写错时不该静默生成一台开不动的车, 直接在控制台点出来 */
  if (!check.ok) console.warn('[enemy-cars] 蓝图不合法:', key, check.issues);

  const spec = compile(bp, { id: 'enemy', name: enemyName(key), colors: colorsOf(key) });
  /*
   * 阵营标记. 表现层靠它选驾驶员的涂装 —— 敌我两台车如果都用人默认那套
   * 蓝灰工装, 开局第一眼分不清谁是谁, 尤其在 两人都坐在敞篷车里 的机位上.
   */
  spec.faction = 'enemy';
  if (!difficultyCar) return spec;

  /*
   * 0 是合法值 (木桩不出力), 于是这里必须用 ?? 而不是 ||:
   * 用 || 会把木桩的 0 当成 没配, 换成基准推力, 木桩就会自己开走.
   */
  const ratio = (difficultyCar.forcePerWheel ?? BASE_FORCE) / BASE_FORCE;
  return {
    ...spec,
    bodyDensity: difficultyCar.bodyDensity ?? spec.bodyDensity,
    /* 大师档的三条硬提升: 车更结实, 人更耐打, 炮更疼 */
    hpScale: (spec.hpScale || 1) * (difficultyCar.partHpScale ?? 1),
    riderHpScale: (spec.riderHpScale || 1) * (difficultyCar.riderHpScale ?? 1),
    damageScale: (spec.damageScale || 1) * (difficultyCar.damageScale ?? 1),
    drive: {
      ...spec.drive,
      forcePerWheel: spec.drive.forcePerWheel * ratio,
      maxSpeed: difficultyCar.maxSpeed ?? spec.drive.maxSpeed,
      reverseForce: spec.drive.reverseForce * ratio,
      brakeForce: difficultyCar.brakeForce ?? spec.drive.brakeForce,
    },
    /*
     * 逐轮的力也要一起缩放.
     * 动力改为 逐轮相加 之后, physics 优先读 wheels[i].force ——
     * 只改 drive.forcePerWheel 的话, 难度这个旋钮会彻底失效,
     * 三档敌车开起来一模一样.
     */
    wheels: spec.wheels.map((w) => (w.force ? { ...w, force: w.force * ratio } : w)),
  };
}

function colorsOf(key) {
  const b = BUILDS[key] || BUILDS.hunter;
  return b.colors;
}

/* 敌方驾驶员的涂装由 character.js 的 SKINS.enemy 定义, 这里只留一个说明:
 * 阵营事实来自 spec.faction, 配色不在这个模块里重复一份. */

/*
 * 难度 → 兜底车型.
 *
 * 房间里的每一台人机都有自己的车型 (随机抽取, 可手动换), 这张表只作为
 * 没给车型 时的兜底 —— 例如旧存档、调试直达战场、联机快照.
 * 两端仍然给不同的车: 木桩用轻车, 大师用重车, 光看车型就知道这局有多硬.
 */
export const ENEMY_FOR_DIFFICULTY = {
  dummy: 'raider',
  normal: 'hunter',
  master: 'ironclad',
};

export function enemyCarKey(difficultyKey) {
  return ENEMY_FOR_DIFFICULTY[difficultyKey] || 'hunter';
}
