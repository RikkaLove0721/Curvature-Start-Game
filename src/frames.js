/* @file src/frames.js | 三台基础车辆框架 | 见 .agents/MAP.md */
/*
 * 基础框架.
 *
 * 玩家进车库时看到的不是一张空蓝图, 而是三台能直接开出去的车骨架:
 * 轻骑 / 突击 / 重装. 它们与 造价三档 (轻量 / 标准 / 重装) 一一对应,
 * 于是 玩家想开哪一档的车, 就有一台现成的起点可以改, 而不是从零摆格子.
 *
 * 三条设计约束, 与预设车完全一样:
 * - 恰好一把座椅, 且连在车身上;
 * - 至少一台引擎, 至少一只动力轮与一只转向轮;
 * - 车头朝 +Z, 轮子左右成对 —— 单侧前后轮职能不同会让车一转弯就偏.
 *
 * 框架只给骨架与对应的起步武装: 轻骑一门炮, 突击三门武器加补给, 重装双炮加厚甲.
 * 它们的价值是 合法, 能开, 每一档都留得下改装余量 —— 尤其突击框架,
 * 弹药与制弹机已经配好, 玩家想打持续输出不用先自己研究供弹接线.
 * 玩家 载入 之后随便加炮换甲, 造价会自己算在面板上.
 */
import { createBlueprint, placeCell } from './parts.js';
import { normalizeBindings, bindGun } from './power.js';

function bpOf(paint) {
  const bp = createBlueprint();
  paint(bp);
  normalizeBindings(bp);
  return bp;
}

/* 把一格的制弹机显式接到一格的炮上; 两格不存在时什么都不做 */
function bindMakerToGun(bp, makerCell, gunCell) {
  const maker = bp.get(makerCell);
  const gun = bp.get(gunCell);
  if (maker && gun) bindGun(maker, gun);
}

export const BASIC_FRAMES = [
  {
    id: 'light',
    name: '轻骑框架',
    tier: 'light',
    tagline: '小轮 · 轻身 · 一门炮',
    hint: '最便宜的起点. 车身轻, 转弯快, 适合先学会走位再加装备.',
    paint(bp) {
      /*
       * 3 宽 6 长, 与起始车同一条站姿.
       *
       * 这六格不是为了把车做长, 而是为了 让轮子有东西可挂:
       * 轮子摆在 z=2 与 z=-3 (轴距 2.5 米, 静态翻覆角 51 度),
       * 车身却只铺到 z=-2..1 时, 四只轮子的邻格全是空的 ——
       * 校验会判 4 个零件没连在车身上, 载入之后直接 不可用.
       */
      for (let x = -1; x <= 1; x++) for (let z = -3; z <= 2; z++) placeCell(bp, x, 0, z, 'frame');
      /* 车顶两侧各一块, 中间那格留给座椅 */
      placeCell(bp, -1, 1, 0, 'frame');
      placeCell(bp, 1, 1, 0, 'frame');
      placeCell(bp, 0, 1, -1, 'engine');
      placeCell(bp, 0, 1, -2, 'tank');
      placeCell(bp, 0, 1, 0, 'seat', 0);
      placeCell(bp, 0, 0, 2, 'gun', 0);
      /*
       * 轮子往车身外各挪一格.
       *
       * 旧版轴距只有 1.5 米, 比 2 米的轮距还窄: 爬二十度的坡时,
       * 整车重力线很容易落到后轮之后, 车头一抬就折过去.
       * 挪到 2.5 米轴距 (与起始车同一条站姿) 之后, 同样的推力下
       * 静态翻覆角从三十七度提到五十一度.
       */
      placeCell(bp, 2, 0, 2, 'steer', 0, 's');
      placeCell(bp, -2, 0, 2, 'steer', 0, 's');
      placeCell(bp, 2, 0, -3, 'drive', 0, 's');
      placeCell(bp, -2, 0, -3, 'drive', 0, 's');
    },
  },

  {
    id: 'standard',
    name: '突击框架',
    tier: 'standard',
    tagline: '中等轴距 · 中轮 · 三门武器 + 制弹机',
    hint: '进攻向的起点. 火炮直射, 炸弹炮攻坚, 机枪压走位; 一台制弹机与一个弹药箱负责续航, 打的是持续输出的仗.',
    paint(bp) {
      /* 3 宽 5 长, 比轻骑长一格: 多出来的那一格就是给第二门炮的位置 */
      for (let x = -1; x <= 1; x++) for (let z = -2; z <= 2; z++) placeCell(bp, x, 0, z, 'frame');
      /* 车顶两排中甲盖住引擎与油箱那一带, 座椅摆在甲前敞口处 */
      for (let x = -1; x <= 1; x++) for (let z = -1; z <= 0; z++) placeCell(bp, x, 1, z, 'hull');
      placeCell(bp, 0, 1, -2, 'engine');
      placeCell(bp, 0, 1, 1, 'seat', 0);
      placeCell(bp, 0, 0, 3, 'gun', 0);
      placeCell(bp, 1, 0, 3, 'mortar', 0);
      /*
       * 第三门是机枪, 摆在车头左侧.
       * 三门武器各管一段距离, 于是这台车不需要玩家先学会 换弹种 才会打.
       */
      placeCell(bp, -1, 0, 3, 'mg', 0);
      /*
       * 补给放在引擎两侧: 制弹机喂火炮, 弹药箱补的是整车弹药池.
       * 两者都在车顶, 被打掉时会先掉装甲再掉机器, 不是白送的无限弹药.
       */
      placeCell(bp, 1, 1, -2, 'ammoMaker');
      placeCell(bp, -1, 1, -2, 'ammoBox');
      placeCell(bp, 2, 0, 2, 'steer', 0, 'm');
      placeCell(bp, -2, 0, 2, 'steer', 0, 'm');
      placeCell(bp, 2, 0, -2, 'drive', 0, 'm');
      placeCell(bp, -2, 0, -2, 'drive', 0, 'm');
      /*
       * 油箱挂在车尾正后方, 与车架同层.
       * 放在第二层会把重心推到车尾, 一台中等车不需要这份后偏.
       */
      placeCell(bp, 0, 0, -3, 'tank');
      /*
       * 制弹机默认不猜配对, 这里显式接给火炮 ——
       * 否则它可能按距离接到机枪上, 玩家看到的是 火炮越打越少, 机枪弹药却在涨.
       */
      bindMakerToGun(bp, '1,1,-2', '0,0,3');
    },
  },

  {
    id: 'heavy',
    name: '重装框架',
    tier: 'heavy',
    tagline: '长轴距 · 三轴 · 重甲 + 铲',
    hint: '重装场的起点. 六只中轮压住车重, 车头带铲, 双炮一近一远.',
    paint(bp) {
      /* 3 宽 7 长. 轴距拉长是为了三根轴, 不是为了把车做成一条船 */
      for (let x = -1; x <= 1; x++) for (let z = -4; z <= 2; z++) placeCell(bp, x, 0, z, 'frame');
      /* 车顶一整片重甲: 引擎与油箱都在甲下, 只有座椅上方开着 */
      for (let x = -1; x <= 1; x++) for (let z = -2; z <= 0; z++) placeCell(bp, x, 1, z, 'hullHeavy');
      placeCell(bp, 0, 1, -3, 'engine');
      placeCell(bp, 0, 1, -4, 'tank');
      placeCell(bp, 0, 1, 1, 'seat', 0);
      placeCell(bp, 0, 0, 3, 'gun', 0);
      placeCell(bp, -1, 0, 3, 'mortar', 0);
      /* 铲口朝前, 与铁刺是两条路: 铲子靠低速撬, 不靠速度扎穿 */
      placeCell(bp, 0, 0, 4, 'plow', 0);
      /*
       * 三根轴: 前轴两只转向, 中后两轴四只驱动.
       * 六只中轮是这台车能压住重甲而不至于在弯里侧翻的原因.
       */
      placeCell(bp, 2, 0, 2, 'steer', 0, 'm');
      placeCell(bp, -2, 0, 2, 'steer', 0, 'm');
      placeCell(bp, 2, 0, -2, 'drive', 0, 'm');
      placeCell(bp, -2, 0, -2, 'drive', 0, 'm');
      placeCell(bp, 2, 0, -4, 'drive', 0, 'm');
      placeCell(bp, -2, 0, -4, 'drive', 0, 'm');
    },
  },
];

export function getFrame(id) {
  return BASIC_FRAMES.find((f) => f.id === id) || BASIC_FRAMES[1];
}

/* 每次返回一份新的: 蓝图是可变对象, 载入之后玩家会继续改它 */
export function frameBlueprint(id) {
  const f = getFrame(id);
  return bpOf(f.paint);
}
