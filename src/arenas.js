/* @file src/arenas.js | 场地数据 | 见 .agents/MAP.md */
/*
 * 场地表.
 *
 * 一张场地 = 一个地形剖面 + 出生点 + 木桶参数 + 掩体布局 + 场地装饰.
 * 全是纯数据与纯函数, 不引用 three 也不引用物理引擎, 于是可以在 node 里断言
 * "每张场地都有高低差或掩体" 这种规则.
 *
 * 三条设计约束:
 * 1. 每张场地都必须有掩体. 纯平地加木桶只能打对射, 谁的车重谁赢;
 *    水泥墩把 直线距离 变成 绕过去还是打穿它 的选择.
 * 2. 出生点附近必须能跑起来. 掩体离出生点至少 9 米, 否则一开局就顶在墙上.
 * 3. 水泥墩不能封死通路. 每张场地都要留两条以上的路线, 否则 AI 会挤在缺口里
 *    互相顶住, 而玩家只会觉得 这图没法打.
 *
 * 水泥墩是可以打穿的: 血量比木桶厚得多, 但挨够炮弹还是会塌.
 * 这一点很重要 —— 掩体如果绝对安全, 双方就会一直躲在后面, 节奏会拖死.
 *
 * 新加的三类场外物 (楼 / 工事 / 桥) 走的是同一条掩体通道:
 * 静刚体 + 一个零件 + 进反查表, 于是 炮弹能打上去, 打够会塌,
 * 表现层只需要按 kind 换一个模型. 模型本身放在 structures.js, 以后别的图可以直接复用.
 */

import {
  ISLANDS,
  ISLAND_DECK,
  COAST_TRENCHES,
  profileHeight,
  spawnHeightOf,
  islandEdgePoint,
  islandIndexAt,
} from './terrain.js';

/*
 * 出生点.
 *
 * 两台车必须对着站. 之前的写法是 玩家朝 +Z, 对手朝 -Z, 于是开局两个人都
 * 背对对方 —— 玩家看到的第一帧是空场地, 得先自己掉个头才知道对手在哪.
 * 现在玩家在原点朝 -Z (车头正对手), 对手在 33 米外朝 +Z, 开局就在视野里.
 */
const SPAWNS = {
  player: { x: 0, z: 0, yaw: Math.PI },
  enemy: { x: 7, z: -33, yaw: 0 },
  /*
   * 第三四个座位.
   *
   * 四人对局才用得到, 但出生点表一次写全: 地形压平 (spawnMask) 读的是同一份
   * 数组, 分两处维护就会出现 第三个出生点压在坡上 这种事.
   * 位置选在场地两侧, 离土脊的脊线 (z = -16) 都超过 8 米 ——
   * 土脊只有两个缺口, 压平一个出生点不该顺手在墙上再开一个洞.
   */
  third: { x: -28, z: -6, yaw: 1.91 },
  fourth: { x: 28, z: -26, yaw: -1.23 },
};

/*
 * 水泥墩的简写.
 *
 * y 不在这里写死: 它由 所在位置的地面高度 + 自身半高 算出来,
 * 于是同一份布局放到起伏地形上也不会半截埋进土里.
 * kind 决定表现层用哪个模型; 不写就是最朴素的水泥墩.
 */
function wall(x, z, w, h, d, yaw = 0, kind = 'barrier') {
  return { x, z, w, h, d, yaw, kind };
}

/* ---------- 城市装饰 ---------- */

/*
 * 一条车道标线.
 *
 * 虚线而不是实线: 实线在远处会糊成一条连续的白边, 看起来像人行道.
 * 每一节都写成一块独立的薄片, 表现层只负责把薄片摆到 y = 0.04 上.
 */
function dashLine(x0, z0, x1, z1, step = 6, len = 2.4, width = 0.4) {
  const out = [];
  const dx = x1 - x0;
  const dz = z1 - z0;
  const total = Math.hypot(dx, dz);
  const ux = dx / (total || 1);
  const uz = dz / (total || 1);
  for (let s = step * 0.5; s < total; s += step) {
    out.push({
      x: x0 + ux * s,
      z: z0 + uz * s,
      w: Math.abs(ux) > Math.abs(uz) ? len : width,
      d: Math.abs(uz) >= Math.abs(ux) ? len : width,
    });
  }
  return out;
}

function crosswalk(x, z, w, d, along = 'x') {
  const out = [];
  const count = 6;
  for (let i = 0; i < count; i++) {
    const k = (i - (count - 1) / 2) * 1.1;
    if (along === 'x') out.push({ x: x + k, z, w: 0.55, d: d * 0.9 });
    else out.push({ x, z: z + k, w: w * 0.9, d: 0.55 });
  }
  return out;
}

/*
 * 城门外的两条路.
 *
 * 主干道 24 米宽, 两条横街 20 米宽 —— 比真实城市的路夸张得多,
 * 因为这局里最宽的载具接近四米, 路一窄就变成单车道对射.
 */
const CITY_ROADS = [
  { x: 0, z: 0, w: 24, d: 200 },
  { x: 0, z: -24, w: 200, d: 20 },
  { x: 0, z: 26, w: 200, d: 20 },
];

const CITY_DECOR = {
  roads: CITY_ROADS,
  sidewalks: [
    { x: -15, z: 0, w: 4, d: 200 },
    { x: 15, z: 0, w: 4, d: 200 },
    { x: 0, z: -12.5, w: 200, d: 4 },
    { x: 0, z: -35.5, w: 200, d: 4 },
    { x: 0, z: 14.5, w: 200, d: 4 },
    { x: 0, z: 37.5, w: 200, d: 4 },
  ],
  plazas: [{ x: 40, z: 0, w: 34, d: 34 }],
  marks: [
    ...dashLine(0, -100, 0, -36, 7, 3.2, 0.5),
    ...dashLine(0, -12, 0, 14, 7, 3.2, 0.5),
    ...dashLine(0, 38, 0, 100, 7, 3.2, 0.5),
    ...dashLine(-100, -24, -26, -24, 7, 3.2, 0.5),
    ...dashLine(26, -24, 100, -24, 7, 3.2, 0.5),
    ...dashLine(-100, 26, -26, 26, 7, 3.2, 0.5),
    ...dashLine(26, 26, 100, 26, 7, 3.2, 0.5),
    ...crosswalk(0, -24, 24, 20, 'z'),
    ...crosswalk(0, 26, 24, 20, 'z'),
    ...crosswalk(-46, -24, 24, 20, 'x'),
    ...crosswalk(46, 26, 24, 20, 'x'),
  ],
};

/* ---------- 诺曼底 ---------- */

/*
 * 登陆场.
 *
 * 沙袋与铁刺 (捷克刺猬) 摆在滩上, 碉堡蹲在崖上 ——— 两条防线各管一件事:
 * 滩上的工事让登陆方必须绕着走, 崖上的碉堡让崖顶的视野真的值钱.
 * 这些坐标同时是掩体数据, 于是 打上去能掉血, 打够了会塌.
 */
const NORMANDY_BARRIERS = [
  /* 滩上的沙袋墙与刺猬 */
  wall(-18, -44, 7, 1.3, 1.6, 0.25, 'sandbag'),
  wall(-6, -33, 6, 1.3, 1.6, -0.15, 'sandbag'),
  wall(12, -46, 7, 1.3, 1.6, 0.1, 'sandbag'),
  wall(26, -35, 5, 1.2, 1.6, -0.3, 'sandbag'),
  wall(-28, -52, 1.8, 1.5, 1.8, 0.6, 'hedgehog'),
  wall(-14, -57, 1.8, 1.5, 1.8, 0.2, 'hedgehog'),
  wall(0, -49, 1.8, 1.5, 1.8, 1.0, 'hedgehog'),
  wall(16, -55, 1.8, 1.5, 1.8, 0.4, 'hedgehog'),
  wall(34, -50, 1.8, 1.5, 1.8, 0.9, 'hedgehog'),
  wall(-44, -40, 1.8, 1.5, 1.8, 1.2, 'hedgehog'),
  /* 崖上的碉堡 */
  wall(-44, -10, 7, 4.2, 6, 0.1, 'bunker'),
  wall(-2, -6, 8, 4.6, 6, -0.12, 'bunker'),
  wall(42, -12, 7, 4.0, 6, 0.2, 'bunker'),
  /* 两座小碉堡: 卡住两条上崖沟的出口, 于是 爬上来 之后还有第二道关 */
  wall(-24, -9, 5.4, 3.4, 5, -0.05, 'bunker'),
  wall(24, -8, 5.4, 3.4, 5, 0.08, 'bunker'),
  /* 战壕北沿的沙袋胸墙: 站在壕里只露出炮口, 从滩上打不到人 */
  wall(-52, 1.5, 6, 1.1, 1.4, 0.05, 'sandbag'),
  wall(-30, 0.5, 6, 1.1, 1.4, 0.05, 'sandbag'),
  wall(24, 0, 6, 1.1, 1.4, -0.05, 'sandbag'),
  wall(46, 2, 6, 1.1, 1.4, -0.05, 'sandbag'),
  /* 崖下的两段石墙, 把两条沟卡成 绕得过去但不好走 */
  wall(-38, -26, 5, 2.2, 4, 0.15, 'barrier'),
  wall(32, -27, 5, 2.2, 4, -0.1, 'barrier'),
];

const NORMANDY_DECOR = {
  /*
   * 铁丝网: 只做视觉. 车压过去应当是 划过去 而不是 撞住 ——
   * 一张铁丝网能把两吨车挡住, 玩家只会觉得物理坏了.
   */
  wires: [
    { x: -25, z: -46, w: 12, d: 1.1, yaw: 0.1 },
    { x: 6, z: -41, w: 14, d: 1.1, yaw: -0.12 },
    { x: 24, z: -56, w: 10, d: 1.1, yaw: 0.2 },
    { x: -38, z: 8, w: 20, d: 1.1, yaw: -0.08 },
    { x: 38, z: 8, w: 20, d: 1.1, yaw: 0.08 },
  ],
  /* 木桩: 视觉. 一排歪歪扭扭的桩子, 是滩头最便宜也最有效的尺度参照.
   * 战壕两沿再各钉一排短桩, 于是 壕沟 在低机位下也有两条看得见的边. */
  posts: [
    { x: -30, z: -34 }, { x: -24, z: -38 }, { x: -19, z: -35 },
    { x: 3, z: -38 }, { x: 8, z: -35 }, { x: 14, z: -39 },
    { x: 29, z: -42 }, { x: 35, z: -46 },
    ...trenchPosts(),
  ],
};

/* 沿两道战壕的两侧各摆一排短桩, 间距八米 */
function trenchPosts() {
  const out = [];
  for (const t of COAST_TRENCHES) {
    const dx = t.x1 - t.x0;
    const dz = t.z1 - t.z0;
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len;
    const nz = dx / len;
    for (let s = 6; s < len - 4; s += 8) {
      const u = s / len;
      const px = t.x0 + dx * u;
      const pz = t.z0 + dz * u;
      for (const side of [-1, 1]) {
        out.push({ x: px + nx * (t.w * 0.5 + 0.5) * side, z: pz + nz * (t.w * 0.5 + 0.5) * side });
      }
    }
  }
  return out;
}

/* ---------- 海岛的出生点 ---------- */

/*
 * 岛上的出生垫.
 *
 * 每座岛三块: 岛心一块, 沿 x 与 z 各偏十一米一块.
 * 车从这里出生时, 压平的目标就是 这一块的地面高度 (而不是海平面) ——
 * 这是 海岛图不会把车生成在水坑里 的全部原因.
 *
 * 垫子是固定的, 随机的是 这一局选哪几块. 于是地形压平可以在建图时一次算完,
 * 而玩家每次进图看到的出生位置都不同.
 */
function islandPads() {
  const pads = [];
  for (let i = 0; i < ISLANDS.length; i++) {
    const I = ISLANDS[i];
    pads.push({ x: I.x, z: I.z });
    pads.push({ x: I.x + 11, z: I.z });
    pads.push({ x: I.x, z: I.z + 11 });
  }
  return pads;
}

const ISLAND_PADS = islandPads();

/* ---------- 场地表 ---------- */

export const ARENAS = [
  {
    id: 'yard',
    name: '沙土操场',
    tag: '平地正面交锋 · 木桶与水泥墩挡一发',
    hint: '平地上没什么可藏的，绕着水泥墩走位',
    terrain: 'flat',
    /* 出生垫: 每局随机挑, 两人局也不会永远从同一个角开局 */
    spawnPads: [
      { x: 0, z: 52 }, { x: 0, z: -60 },
      { x: 58, z: 0 }, { x: -58, z: 0 },
      { x: 48, z: 48 }, { x: -48, z: 48 },
      { x: 48, z: -48 }, { x: -48, z: -48 },
    ],
    randomSpawns: true,
    barrels: { count: 16, seed: 20261122 },
    barriers: [
      wall(-9, -12, 6.4, 1.6, 1.0, 0.18),
      wall(10.5, -20, 6.4, 1.6, 1.0, -0.24),
      wall(-1.5, -16.5, 3.6, 1.15, 3.6, 0),
      wall(-15, -24, 4.5, 1.4, 1.0, 0.5),
      wall(15, -10, 4.5, 1.4, 1.0, -0.5),
    ],
  },
  {
    id: 'dunes',
    name: '起伏丘陵',
    tag: '坡顶看得见 · 坡下打不着',
    hint: '抢坡顶，车头压低才打得中',
    terrain: 'dunes',
    spawnPads: [
      { x: 0, z: 58 }, { x: 0, z: -62 },
      { x: 58, z: 8 }, { x: -58, z: 8 },
      { x: 46, z: 48 }, { x: -46, z: 48 },
      { x: 46, z: -48 }, { x: -46, z: -48 },
    ],
    randomSpawns: true,
    barrels: { count: 12, seed: 7717 },
    barriers: [
      wall(-12, -14, 5.0, 1.5, 1.0, 0.3),
      wall(12, -22, 5.0, 1.5, 1.0, -0.3),
      wall(0, -27, 3.4, 1.2, 3.4, 0),
    ],
  },
  {
    id: 'ridge',
    name: '断墙阵地',
    tag: '一道土脊横在中间 · 只有两个缺口',
    hint: '土脊挡炮线，缺口是唯一能直穿的路',
    terrain: 'ridge',
    /* 垫子全部避开土脊 (z = -16 ± 12), 压平不能在墙上开洞 */
    spawnPads: [
      { x: 0, z: 34 }, { x: 0, z: 62 }, { x: 0, z: -58 },
      { x: -58, z: 10 }, { x: 58, z: 10 },
      { x: -58, z: -48 }, { x: 58, z: -48 }, { x: 26, z: 74 },
    ],
    randomSpawns: true,
    barrels: { count: 10, seed: 4242 },
    barriers: [
      /* 两个缺口的边上各摆一垛: 缺口不能是免费的通道 */
      wall(-17.5, -16, 3.2, 1.5, 3.2, 0),
      wall(15.5, -16, 3.2, 1.5, 3.2, 0),
      wall(-4, -16, 5.0, 1.7, 1.0, 0),
    ],
  },
  {
    id: 'island',
    name: '海岛奇兵',
    tag: '四座岛 · 随机木桥 · 掉进海里会沉底',
    hint: '水里开不动也打不出炮，掉进海里只能等沉底',
    terrain: 'islands',
    water: true,
    /*
     * 每局随机从 12 块出生垫里挑. 前两台落在不同的岛上,
     * 于是 1v1 也是 从一座岛打到另一座岛, 木桥成了唯一的通路.
     */
    spawnPads: ISLAND_PADS,
    randomSpawns: true,
    barrels: { count: 8, seed: 5150 },
    barriers: [
      wall(-38, -34, 3.2, 1.4, 3.2, 0.3, 'rock'),
      wall(34, -42, 2.6, 1.2, 2.6, 0.8, 'rock'),
      wall(42, 34, 3.4, 1.5, 3.2, 0.2, 'rock'),
      wall(-34, 42, 2.8, 1.2, 2.8, 1.1, 'rock'),
      wall(0, 0, 3.6, 1.0, 3.6, 0, 'sandbag'),
    ],
  },
  {
    id: 'city',
    name: '高楼大厦',
    tag: '一条主干道 · 一片广场 · 成排的楼当面墙',
    hint: '大路是炮线，楼缝是绕后，广场上什么都没有',
    terrain: 'flat',
    /* 出生垫全在路面、路口与广场上, 避开 14 栋楼与两段矮墙 */
    spawnPads: [
      { x: 0, z: 74 }, { x: 0, z: -74 },
      { x: 0, z: 10 }, { x: 0, z: 44 },
      { x: 40, z: 0 }, { x: 0, z: -40 },
      { x: -60, z: -24 }, { x: 38, z: 26 },
    ],
    randomSpawns: true,
    barrels: { count: 14, seed: 8080 },
    decor: CITY_DECOR,
    barriers: [
      wall(-40, -60, 16, 22, 16, 0.06, 'building'),
      wall(-42, -20, 14, 26, 14, 0, 'building'),
      wall(-40, 12, 16, 18, 16, -0.04, 'building'),
      wall(-40, 56, 18, 24, 16, 0.05, 'building'),
      wall(36, -62, 18, 24, 16, 0, 'building'),
      wall(60, -26, 16, 30, 14, 0.03, 'building'),
      wall(64, 30, 18, 22, 14, 0, 'building'),
      wall(30, 66, 16, 20, 14, -0.03, 'building'),
      wall(0, -94, 24, 18, 14, 0, 'building'),
      wall(0, 90, 20, 24, 16, 0, 'building'),
      wall(-66, -44, 16, 18, 14, 0.08, 'building'),
      wall(66, -60, 14, 20, 12, 0, 'building'),
      /* 广场边上的两段矮墙, 让广场不是一块完全敞开的地 */
      wall(24, -16, 5, 1.2, 1.2, 0.9),
      wall(56, 14, 5, 1.2, 1.2, -0.4),
    ],
  },
  {
    id: 'plateau',
    name: '云贵高原',
    tag: '一层叠一层的山头 · 重车把速度全耗在坡上',
    hint: '轻车小轮好爬，重车请绕着山腰走',
    terrain: 'plateau',
    barrels: { count: 10, seed: 6301 },
    /* 开局站在靠外的山脚, 抬头就能看见中间那座大山, 而不是站在山顶看平地.
     * 八个山脚垫子随机挑, 每一局的山谷走向都不一样.
     *
     * 垫子必须落在 本来就平 的地方: 随机出生会在垫子周围压平,
     * 把垫子压在山腰上就等于在山腰上造一块四米宽的平台, 平台边缘
     * 与山体的高差在三四米内落完, 那是一道四十多度的假坎.
     * 下面八个点是扫描全图找 附近十四米高差不足两米 的缓坡得到的. */
    spawnPads: [
      { x: 63, z: 13 }, { x: 39, z: 43 },
      { x: 0, z: 78 }, { x: -37, z: 62 },
      { x: -77, z: -12 }, { x: -42, z: -34 },
      { x: 5, z: -52 }, { x: 26, z: -43 },
    ],
    randomSpawns: true,
    barriers: [
      wall(-30, -12, 4.2, 2.4, 4.0, 0.4, 'rock'),
      wall(18, -18, 3.6, 2.0, 3.4, 0.1, 'rock'),
      wall(-6, 16, 4.6, 2.6, 4.2, 0.7, 'rock'),
      wall(34, 18, 3.2, 1.8, 3.0, 1.2, 'rock'),
      wall(46, -38, 3.0, 1.8, 2.8, 0.2, 'rock'),
      wall(-12, 40, 3.8, 2.2, 3.6, 1.6, 'rock'),
    ],
  },
  {
    id: 'normandy',
    name: '诺曼底登陆',
    tag: '滩头 · 沙袋与铁刺 · 崖上五座碉堡 · 两道战壕',
    hint: '正面只有两条沟能上崖，崖顶还有一条挖进地里的战壕',
    terrain: 'coast',
    water: true,
    barrels: { count: 8, seed: 1944 },
    decor: NORMANDY_DECOR,
    barriers: NORMANDY_BARRIERS,
    /* 登陆方在滩上, 守方在崖上. 两边各有四块垫子, 随机分配 —— 偶尔玩家也会
     * 抽到崖上, 于是 抢高地 这一局反过来打一遍.
     * 滩上的垫子放在 z = -30 的湿沙带上: 既是水线以上, 又正好在断崖
     * (从 -24 开始) 的压平半径之外, 不会把崖脚拉成一个新的陡坎. */
    spawnPads: [
      { x: -56, z: -30 }, { x: -20, z: -30 }, { x: 20, z: -30 }, { x: 56, z: -30 },
      { x: -48, z: 24 }, { x: -16, z: 24 }, { x: 14, z: 24 }, { x: 48, z: 24 },
    ],
    randomSpawns: true,
  },
  {
    /*
     * 情报箱专用: 一块没有掩体的平地.
     *
     * 箱子是纯数据, 能穿墙, 车不能. 把这张图放进 沙土操场 时, 箱子被顶到
     * 水泥墩后面就成了只能看不能碰的死局, 人机也只会顶着墙原地磨.
     * 这个模式要的是路线与角度, 不是掩体, 于是给它一张干净场地.
     */
    id: 'intel',
    name: '货运场',
    tag: '开阔平地 · 一只箱子 · 没有掩体',
    hint: '绕到箱子背面，用后沿顶住它往对方基地推',
    terrain: 'flat',
    spawnPads: [
      { x: 0, z: 54 }, { x: 0, z: -54 },
      { x: 54, z: 0 }, { x: -54, z: 0 },
      { x: 42, z: 42 }, { x: -42, z: 42 },
      { x: 42, z: -42 }, { x: -42, z: -42 },
    ],
    randomSpawns: true,
    barrels: { count: 0, seed: 20261202 },
    barriers: [],
  },
  {
    /*
     * 一二三木头人的专用图.
     *
     * 一条一百四十米长的直道, 十六米宽, 两边是齐胸的挡墙. 掩体按
     * 四十米一段交错摆, 于是 红灯停下时 总有一个东西能挡住身后的炮线;
     * 而任何一段路上都没有第二条平行路线 —— 想前进, 只能往前.
     *
     * 出生线固定 (spawnLine): 这不是一张 从哪里开局都行 的图,
     * 六台车必须并排站在起跑线上, 车头朝终点.
     */
    id: 'redlight',
    name: '一二三木头人',
    tag: '一条直道 · 红灯别动 · 冲到终点',
    hint: '红灯还在动会挨枪，绿灯只有几秒可以往前挪',
    terrain: 'flat',
    barrels: { count: 0, seed: 7 },
    spawnLine: [
      { x: -15, z: 74, yaw: Math.PI }, { x: -9, z: 74, yaw: Math.PI },
      { x: -3, z: 74, yaw: Math.PI }, { x: 3, z: 74, yaw: Math.PI },
      { x: 9, z: 74, yaw: Math.PI }, { x: 15, z: 74, yaw: Math.PI },
    ],
    barriers: [
      /*
       * 两侧的挡墙: 把这张图收成一条直道, 车不能从侧面绕过去.
       * 用 混凝土 而不是 高楼: 这是跑道不是街, 楼房的窗洞会让人以为能开进去.
       */
      wall(-32, 4, 2.0, 3.4, 148, 0, 'barrier'),
      wall(32, 4, 2.0, 3.4, 148, 0, 'barrier'),
      /* 交错掩体: 每四十米一道, 左右换边, 恰好挡住身后三分之二的车道 */
      wall(-13, 44, 16, 1.5, 1.2, 0, 'sandbag'),
      wall(13, 14, 16, 1.5, 1.2, 0, 'sandbag'),
      wall(-12, -16, 18, 1.5, 1.2, 0, 'sandbag'),
      wall(12, -46, 16, 1.5, 1.2, 0, 'sandbag'),
      /* 终点前的两根门柱: 冲线看得见 */
      wall(-27, -64, 3.0, 2.6, 3.0, 0, 'barrier'),
      wall(27, -64, 3.0, 2.6, 3.0, 0, 'barrier'),
    ],
  },
];

export const DEFAULT_ARENA_ID = ARENAS[0].id;

export function getArena(id) {
  return ARENAS.find((a) => a.id === id) || ARENAS[0];
}

/*
 * 出生点. 返回 [玩家, 敌方, 第三, 第四], 顺序与 createPhysics 建车顺序一致.
 * 场地可以用 spawns 覆盖默认值, 于是 靠得很近的巷战图 不必改 physics.
 *
 * 四人对局按顺序取前 n 个: 两人局永远是原来那两个对着站的位置,
 * 第三四个人也不会把前两个人的开局视角改掉.
 */
export function spawnsOf(arena) {
  const a = arena || ARENAS[0];
  const pick = (base, over) => {
    const p = over ? { ...base, ...over } : { ...base };
    p.y = spawnHeightOf(a.terrain, p.x, p.z);
    return p;
  };
  /* 固定出生线 (木头人): 车必须并排站在起跑线上, 位置与朝向都是图的一部分 */
  if (a.spawnLine && a.spawnLine.length) {
    return a.spawnLine.map((p) => pick({ x: p.x, z: p.z, yaw: p.yaw || 0 }, p));
  }
  /* 只有出生垫的图 (现在所有图都是): 取前四块当 这张图的代表出生点,
   * 供房间页与测试展示; 实际开局仍由 pickSeatSpawns 每局随机抽.
   * 不传 arena 的旧路径 (仿真脚本的干净世界) 仍用固定的四个位置,
   * 否则 正前方十四米 这种夹具会全部失效. */
  if (!a.spawns && a.spawnPads && arena) {
    return a.spawnPads.slice(0, 4).map((p) =>
      pick({ x: p.x, z: p.z, yaw: 0 }, p)
    );
  }
  return [
    pick(SPAWNS.player, a.spawns && a.spawns.player),
    pick(SPAWNS.enemy, a.spawns && a.spawns.enemy),
    pick(SPAWNS.third, a.spawns && a.spawns.third),
    pick(SPAWNS.fourth, a.spawns && a.spawns.fourth),
  ];
}

/* 建图时要压平的全部出生点: 随机出生的图取全部出生垫 */
export function allSpawnsOf(arena) {
  const a = arena || ARENAS[0];
  if (arena && a.spawnLine) {
    return a.spawnLine.map((p) => ({
      x: p.x,
      z: p.z,
      y: spawnHeightOf(a.terrain, p.x, p.z),
      yaw: p.yaw || 0,
    }));
  }
  if (!arena || !a.spawnPads) return spawnsOf(arena);
  return a.spawnPads.map((p) => ({
    x: p.x,
    z: p.z,
    y: spawnHeightOf(a.terrain, p.x, p.z),
    yaw: p.yaw || 0,
  }));
}

function shuffle(list, rand) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = out[i];
    out[i] = out[j];
    out[j] = t;
  }
  return out;
}

/*
 * 选这一局的座位出生点.
 *
 * 所有场地都有自己的出生垫表, 每局随机挑, 于是 同一张图连打两局 开局位置也不同.
 * 挑选规则只有一条: 尽量把两台车拉开 (默认 26 米), 拉不开就退到 14 米, 再不行就随便.
 * 贴在一起开局是最差的体验 —— 双方第一秒就在炮口对炮口.
 *
 * 海岛单独一条: 每台车落在不同的一座岛上. 桥是唯一的通路, 于是 抢桥头 成了
 * 海岛局的第一件事; 抽到对角岛时两座桥都要过, 那一局就是绕岛战.
 */
export function pickSeatSpawns(arena, count, rand = Math.random) {
  const a = arena || ARENAS[0];
  const n = Math.max(1, count);

  if (!a.spawnPads) {
    const base = spawnsOf(a);
    const out = [];
    for (let i = 0; i < n; i++) out.push({ ...base[i % base.length] });
    return pairUpYaw(out);
  }

  const pads = a.spawnPads;
  const chosen = [];

  if (a.terrain === 'islands') {
    const order = shuffle(Array.from({ length: ISLANDS.length }, (_, i) => i), rand);
    for (let i = 0; i < Math.min(n, ISLANDS.length); i++) {
      const I = ISLANDS[order[i]];
      const near = pads.filter((p) => Math.hypot(p.x - I.x, p.z - I.z) < I.r * 0.5);
      const pool = near.length ? near : pads;
      chosen.push(pool[Math.floor(rand() * pool.length)]);
    }
  } else {
    const pool = shuffle(pads, rand);
    /* 先要足够远 (别贴脸), 又不能太远 (AI 在全速冲过来时会把对手连自己一起撞翻,
     * 一局开局跑一百米也浪费时间). 26~70 米是 看得见对手、又留得下走位 的区间;
     * 抽不到就逐级放宽. */
    const passes = [
      { gap: a.spawnGap || 26, max: a.spawnMax || 70 },
      { gap: 14, max: 90 },
      { gap: 0, max: Infinity },
    ];
    for (const pass of passes) {
      for (const p of pool) {
        if (chosen.length >= n) break;
        if (chosen.includes(p)) continue;
        const ok = chosen.every((q) => {
          const d = Math.hypot(q.x - p.x, q.z - p.z);
          return d >= pass.gap && d <= pass.max;
        });
        if (ok) chosen.push(p);
      }
      if (chosen.length >= n) break;
    }
  }

  /* 垫子不够 (不会发生) 时兜底, 免得数组短一截 */
  while (chosen.length < n) chosen.push(pads[chosen.length % pads.length]);

  const out = chosen.slice(0, n).map((p) => ({
    x: p.x,
    z: p.z,
    y: spawnHeightOf(a.terrain, p.x, p.z),
    yaw: 0,
  }));

  return pairUpYaw(out);
}

/* 两两对站: 一号看二号, 二号看一号; 单出来的那台看场地中心 */
function pairUpYaw(out) {
  for (let i = 0; i < out.length; i += 2) {
    const j = i + 1;
    if (j >= out.length) {
      out[i].yaw = Math.atan2(-out[i].x, -out[i].z);
      break;
    }
    const dx = out[j].x - out[i].x;
    const dz = out[j].z - out[i].z;
    out[i].yaw = Math.atan2(dx, dz);
    out[j].yaw = Math.atan2(-dx, -dz);
  }
  return out;
}

/* ---------- 木桥 ---------- */

function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

/*
 * 每局生成一次木桥.
 *
 * 四座岛排成一圈, 候选边只有相邻的四条. 随机丢掉一条, 剩下三条正好是一棵
 * 生成树 —— 四座岛必然连通, 而且 每局缺的那条边不一样, 走法就不一样.
 * 不用完全随机的六条边: 对角那座桥有五十米长, 走一趟要七八秒, 那不是桥,
 * 那是一条路.
 *
 * 端头由 islandEdgePoint 二分到高度 1.0 的位置, 桥面就落在 1.0:
 * 桥与岛面之间只有几厘米的坎, 车不会在桥头磕一下.
 */
export function generateBridges(seed = 20261127) {
  const rand = rng(seed);
  const edges = [];
  for (let i = 0; i < ISLANDS.length; i++) {
    const j = (i + 1) % ISLANDS.length;
    const A = ISLANDS[i];
    const B = ISLANDS[j];
    edges.push({ i, j, dx: B.x - A.x, dz: B.z - A.z });
  }
  /* 丢掉一条: 缺哪条都由这局决定 */
  edges.splice(Math.floor(rand() * edges.length), 1);

  return edges.map((e) => {
    const A = ISLANDS[e.i];
    const B = ISLANDS[e.j];
    const pa = islandEdgePoint(e.i, e.dx, e.dz);
    const pb = islandEdgePoint(e.j, -e.dx, -e.dz);
    const len = Math.hypot(pb.x - pa.x, pb.z - pa.z);
    return {
      a: e.i,
      b: e.j,
      ax: pa.x,
      az: pa.z,
      bx: pb.x,
      bz: pb.z,
      x: (pa.x + pb.x) / 2,
      z: (pa.z + pb.z) / 2,
      len,
      /* 九米宽: 六米四的桥在 AI 手里太窄, 一次转向过度就挂着栏杆掉下去 */
      w: 9.0,
      deck: ISLAND_DECK,
      yaw: Math.atan2(pb.x - pa.x, pb.z - pa.z),
    };
  });
}

/* ---------- 岛间寻路 ---------- */

/*
 * 岛间导航.
 *
 * 一张图只有四座岛三条桥, 用 BFS 就够了. 返回的是一串世界坐标:
 * 每过一座桥给两个点 (这一侧的桥头, 对岸的桥头), 走完最后一个点
 * 就已经站在目标所在的岛上, 之后 AI 照常 追人.
 *
 * 不写 A* 的理由: 四个节点, 三条边, 写 A* 只会让 下一个点在哪 更难查.
 */
export function navRoute(bridges, from, to) {
  if (from < 0 || to < 0 || from === to) return null;
  const adj = new Map();
  const link = (u, v, br, side) => {
    if (!adj.has(u)) adj.set(u, []);
    adj.get(u).push({ v, br, side });
  };
  for (const br of bridges) {
    link(br.a, br.b, br, 'a');
    link(br.b, br.a, br, 'b');
  }

  const prev = new Map();
  const queue = [from];
  prev.set(from, null);
  while (queue.length) {
    const u = queue.shift();
    if (u === to) break;
    for (const e of adj.get(u) || []) {
      if (prev.has(e.v)) continue;
      prev.set(e.v, { from: u, br: e.br, side: e.side });
      queue.push(e.v);
    }
  }
  if (!prev.has(to)) return null;

  /* 从目标往回倒, 得到 从哪座岛出发过哪座桥 */
  const legs = [];
  let cur = to;
  while (cur !== from) {
    const p = prev.get(cur);
    if (!p) return null;
    legs.push(p);
    cur = p.from;
  }
  legs.reverse();

  const points = [];
  for (const leg of legs) {
    const br = leg.br;
    /* side 表示 从哪一端上桥: a 端是 br.ax/br.az */
    const near = leg.side === 'a'
      ? { x: br.ax, z: br.az }
      : { x: br.bx, z: br.bz };
    const far = leg.side === 'a'
      ? { x: br.bx, z: br.bz }
      : { x: br.ax, z: br.az };
    points.push({ x: near.x, z: near.z, y: br.deck });
    points.push({ x: far.x, z: far.z, y: br.deck });
  }
  return points;
}

export function islandZoneAt(x, z) {
  return islandIndexAt(x, z);
}

/* 最近一座岛的岛心: AI 掉进水里时的救命方向 */
export function nearestIslandCenter(x, z) {
  let best = null;
  let bestD = Infinity;
  for (const I of ISLANDS) {
    const d = Math.hypot(x - I.x, z - I.z);
    if (d < bestD) {
      bestD = d;
      best = { x: I.x, z: I.z, y: I.top };
    }
  }
  return best;
}

/* ---------- 血量 ---------- */

/*
 * 掩体的碰撞尺寸与血量随体积走.
 *
 * 一块 6 米长 1.6 米高的墙挨二十发穿甲弹才塌, 而 1 米的矮墩挨三四发就碎 ——
 * 体积大就该更耐打, 否则玩家会觉得 大墙是个便宜掩体.
 *
 * 楼与碉堡按体积算出来的血量本来就接近无穷 (一栋楼要挨几百发),
 * 这一条是有意的: 楼是地图结构, 不是可以清掉的掩体.
 */
export function barrierHp(b) {
  if (b.hp) return b.hp;
  const volume = b.w * b.h * b.d;
  return Math.round(120 + volume * 16);
}

/* 给测试与工具用: 出生垫的高度也由剖面决定 */
export function padHeightOf(arena, pad) {
  return spawnHeightOf((arena || ARENAS[0]).terrain, pad.x, pad.z);
}

export { profileHeight };
