/* @file src/vehicle-spec.js | 轮径表与预设车展开 | 见 .agents/MAP.md */
/*
 * 车辆数据. 整辆车是 一个刚体 加 多个碰撞块, 而不是多个刚体焊在一起.
 * 这是避免 3D 关节抖动与车架变形最关键的一条约定, 后续拼装系统也必须遵守.
 * 坐标系: 正 Z 为车头方向, 正 Y 向上.
 */
import { WEAPON_FOR_SLOT, createWeaponState, gunsFromBlocks } from './guns.js';

/* 方块几何, x/y/z 为块中心, w/h/d 为尺寸. 重心刻意压低. */
const BLOCKS = [
  { x: 0, y: -0.12, z: 0.0, w: 1.8, h: 0.5, d: 3.2, slot: 'body' },
  { x: 0, y: 0.35, z: -0.35, w: 1.5, h: 0.44, d: 1.3, slot: 'cabin' },
  { x: 0, y: -0.14, z: 1.72, w: 1.9, h: 0.3, d: 0.4, slot: 'trim' },
  { x: 0, y: -0.12, z: -1.66, w: 1.9, h: 0.3, d: 0.36, slot: 'trim' },
  { x: 0.66, y: 0.22, z: 0.35, w: 0.32, h: 0.3, d: 0.6, slot: 'box' },
  { x: -0.66, y: 0.22, z: 0.35, w: 0.32, h: 0.3, d: 0.6, slot: 'box' },
  /*
   * 火炮放在车头甲板上, 而不是做成 预设车天生自带一根看不见的炮管.
   * 它是一块真方块: 有血量, 打得烂, 烂了就打不出炮弹,
   * 于是 炮是组件 这条约定对 AI 与对玩家是同一条.
   */
  { x: 0, y: 0.38, z: 0.7, w: 0.5, h: 0.5, d: 0.5, slot: 'gun' },
];

/*
 * 三档轮径.
 *
 * 一组参数喂给车辆控制器, 另一组决定车辆原点离地多高:
 * 原点到轮底 = |hardPointY| + 悬挂静止长度 + 轮半径.
 * 小轮 0.86 米, 中轮 1.04 米, 大轮 1.24 米, 大轮车天然是个高脚怪, 这是刻意的,
 * 因为大轮换来的通过性与抓地力必须付出重心变高的代价.
 *
 * hardPointY 随轮径一起加深: 车轮格本身是 0.5 米的方块, 硬点落在格底之外,
 * 悬挂才不会把轮胎挤进车身里.
 */
export const WHEEL_SIZES = {
  s: {
    key: 's',
    label: '小',
    radius: 0.34,
    width: 0.32,
    hardPointY: -0.26,
    suspensionRestLength: 0.26,
    suspensionStiffness: 46,
    suspensionCompression: 0.85,
    suspensionRelaxation: 0.9,
    maxSuspensionTravel: 0.2,
    maxSuspensionForce: 1_000_000,
    frictionSlip: 2.4,
    /* 偏低, 让车侧滑而不是掀翻 */
    sideFrictionStiffness: 0.78,
    density: 240,
  },
  m: {
    key: 'm',
    label: '中',
    radius: 0.44,
    width: 0.38,
    hardPointY: -0.30,
    suspensionRestLength: 0.30,
    suspensionStiffness: 54,
    suspensionCompression: 0.85,
    suspensionRelaxation: 0.9,
    maxSuspensionTravel: 0.24,
    maxSuspensionForce: 1_400_000,
    frictionSlip: 2.6,
    sideFrictionStiffness: 0.8,
    density: 300,
  },
  l: {
    key: 'l',
    label: '大',
    radius: 0.56,
    width: 0.44,
    hardPointY: -0.34,
    suspensionRestLength: 0.34,
    suspensionStiffness: 62,
    suspensionCompression: 0.85,
    suspensionRelaxation: 0.92,
    maxSuspensionTravel: 0.28,
    maxSuspensionForce: 1_900_000,
    frictionSlip: 2.8,
    sideFrictionStiffness: 0.82,
    density: 380,
  },
};

/* 预设车一律用小轮, 与拼装车的 起始蓝图 保持同一套手感 */
export const WHEEL = WHEEL_SIZES.s;

/* 轮径对血量的影响: 大轮更耐打, 但也更容易被命中 */
export const WHEEL_HP_SCALE = { s: 0.9, m: 1.1, l: 1.35 };

const WHEELS = [
  { x: 1.02, z: 1.12, steer: true, drive: true },
  { x: -1.02, z: 1.12, steer: true, drive: true },
  { x: 1.02, z: -1.12, steer: false, drive: true },
  { x: -1.02, z: -1.12, steer: false, drive: true },
];

/*
 * 预设车. 敌方与玩家结构完全相同, 仅配色与动力不同.
 * 敌方极速刻意低于玩家, 给玩家留出拉开距离的余地.
 */
export const PRESETS = {
  player: {
    id: 'player',
    name: '玩家',
    bodyDensity: 240,
    colors: {
      body: 0x5c93d6,
      cabin: 0x2f4f80,
      trim: 0x46525e,
      box: 0x8c93a0,
      rim: 0xb9c0c8,
      mark: 0xe8613c,
      gun: 0x6a747e,
      mortar: 0x8a6a48,
      mg: 0x5f6a72,
    },
    drive: { forcePerWheel: 1750, maxSpeed: 24, reverseForce: 950, brakeForce: 42 },
    /* 玩家车永远带炮: 拼装车与预设车走同一条武器初始化路径 */
    ammoScale: 1,
  },

  enemy: {
    id: 'enemy',
    name: '追猎者',
    bodyDensity: 250,
    colors: {
      body: 0xc2544a,
      cabin: 0x7d2f2a,
      trim: 0x3c3336,
      box: 0x9a8f8c,
      rim: 0x8e8478,
      mark: 0xffd166,
      gun: 0x596069,
      mortar: 0x6b5340,
      mg: 0x4a545c,
    },
    drive: { forcePerWheel: 1680, maxSpeed: 23, reverseForce: 880, brakeForce: 40 },
    /*
     * 敌车也带炮, 但弹药只有玩家的四分之三: 它的优势是 会一直咬着你,
     * 而不是 火力更猛. 给到与玩家同等弹药会让对射变成单方面挨打.
     */
    ammoScale: 0.75,
  },
};

/*
 * 按难度档位生成敌方预设车.
 *
 * 难度只允许动 预设车 / 准头 / 反应延迟 三个旋钮, 车的部分就从这里进来.
 * 档位里同时混着 drive 的字段与整车的 bodyDensity, 拆开分别落位,
 * 免得 bodyDensity 被当成悬挂参数塞进 drive.
 */
export function enemyPreset(car) {
  const base = PRESETS.enemy;
  if (!car) return base;
  const { bodyDensity, ...drive } = car;
  return {
    ...base,
    drive: { ...base.drive, ...drive },
    bodyDensity: bodyDensity ?? base.bodyDensity,
  };
}

/*
 * 炮口位置.
 *
 * 火炮是组件之后, 炮口改为由 最靠前的那门炮 决定, 而不是整车的包围盒.
 * 这样把炮装在车尾, 弹就从车尾出去, 玩家摆在哪就打到哪, 不会凭空从车头长出一根炮管.
 * 没有炮的车退回包围盒推导, 保证旧数据与预设车仍有一条合法路径.
 */
/*
 * 炮口位置.
 *
 * 火炮是组件之后, 炮口改为由 最靠前的那门炮 决定, 而不是整车的包围盒.
 * 炮带朝向之后, 炮口从 炮位中心 沿该炮的朝向伸出去, 不再默认车头方向.
 * 转过 90 度的炮, 弹就从车侧面出去 —— 这正是玩家转动炮的理由.
 * 朝向是车身本地的, 开火时随整车旋转, 于是 车头指哪 打哪 的规则不变.
 * 没有炮的车退回包围盒推导, 保证旧数据与预设车仍有一条合法路径.
 */
export function muzzleFromBlocks(blocks) {
  let fallbackZ = -Infinity;
  for (const b of blocks) fallbackZ = Math.max(fallbackZ, b.z + b.d / 2);

  const out = { x: 0, y: 0.2, z: fallbackZ + 0.42 };
  let best = -Infinity;
  for (const b of blocks) {
    if (!WEAPON_FOR_SLOT[b.slot]) continue;
    const rot = b.rot || 0;
    /* 沿朝向伸出去多远, 与武器层炮管末端的位置一致 */
    const reach = b.d / 2 + 0.32;
    let dx = 0;
    let dz = reach;
    if (rot === 1) { dx = -reach; dz = 0; }
    else if (rot === 2) { dx = 0; dz = -reach; }
    else if (rot === 3) { dx = reach; dz = 0; }
    /* 前伸的炮口最靠前, 优先级与原先一致: 取最靠前的那门 */
    const front = b.z + dz;
    if (front > best) {
      best = front;
      out.x = b.x + dx;
      out.y = b.y + 0.06;
      out.z = front;
    }
  }
  return out;
}

/*
 * 原点到轮底的距离, 三轮径不同时取最高的那一档.
 * 混装轮径时必须以最高的那只为准, 否则矮轮先着地, 高轮悬空, 车会一直歪着.
 */
export function rideHeightFromWheels(wheels) {
  let h = 0;
  for (const w of wheels) {
    const r = w.radius ?? WHEEL.radius;
    const rest = w.suspensionRestLength ?? WHEEL.suspensionRestLength;
    const hard = Math.abs(w.hardOffset ?? WHEEL.hardPointY);
    h = Math.max(h, r + rest + hard);
  }
  return h || spawnHeight();
}

/*
 * 把预设展开成运行时车辆配置. 方块带上颜色, 车轮与几何共用.
 */
export function makeSpec(preset) {
  const c = preset.colors;
  const blocks = BLOCKS.map((b) => ({ ...b, color: c[b.slot] }));
  const wheels = WHEELS.map((w) => ({ ...w }));
  let ride = 0;
  for (const w of wheels) ride = Math.max(ride, WHEEL.radius + WHEEL.suspensionRestLength + Math.abs(WHEEL.hardPointY));
  return {
    id: preset.id,
    name: preset.name,
    bodyDensity: preset.bodyDensity,
    drive: preset.drive,
    wheel: WHEEL,
    wheels,
    blocks,
    muzzle: muzzleFromBlocks(blocks),
    weapon: createWeaponState(gunsFromBlocks(blocks), { ammoScale: preset.ammoScale }),
    colors: c,
    /* 预设车没有零件元数据, 轮毂用统一配色而不是按功能区分 */
    preset: true,
    rideHeight: ride,
  };
}

/* 静止时车体原点离地高度 */
export function spawnHeight() {
  return WHEEL.radius + WHEEL.suspensionRestLength + Math.abs(WHEEL.hardPointY);
}
