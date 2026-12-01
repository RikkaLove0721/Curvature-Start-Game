/* @file src/terrain.js | 地形剖面与顶点 | 见 .agents/MAP.md */
/*
 * 地形.
 *
 * 地形按 剖面 组织: 一个剖面就是一个 (x, z) -> 高度 的纯函数.
 * 场地只是 剖面 + 出生点压平 的组合, 于是加一张地图不需要碰网格生成,
 * 只要再写一个函数.
 *
 * 为什么起伏要压得比直觉低: 炮的有效射程只有二十多米, 而高低差能到四米,
 * 于是 瞄得准 与 打得中 之间隔着一道土坡, 每次命中都像抽奖.
 * 所以平地类剖面的振幅都控在一米出头, 高低差只用来 藏车头 与 抢坡顶,
 * 不用来把战场切成两层. 山地剖面 (高原 / 海岸断崖) 是例外:
 * 那两张图要的就是 爬不上去, 于是坡度的设计目标是 让重车吃力而不是绝对上不去.
 *
 * 出生点必须压平: 车是按 落点高度 摆上去再落地的, 站在斜坡上开局会自己滑,
 * 而玩家看到的第一个画面就是 车在往下溜, 会以为物理坏了.
 *
 * 物理与渲染共用同一份顶点: 平地直接用一个巨大的立方碰撞体,
 * 起伏时才建 trimesh, 两条路径都以同一份 positions 为准.
 */

export const TERRAIN = { size: 320, segments: 120 };

/* 海平面与海床. 只有海岛与海岸两张图用得到 */
export const SEA_LEVEL = 0;
export const SEA_FLOOR = -6;

/*
 * 四座岛的布局.
 *
 * 中心放在四个象限, 半径压到 28: 岛面 (半径 0.72r 以内) 是一片直径四十米的
 * 平地, 从岛面向外 0.3r 收到海床. 这一段坡的坡度控制在 0.34 上下 ——
 * 车能爬上来, 但重车会很吃力, 这就是 海岛 这张图的地形性格.
 *
 * 岛与岛之间只隔二十多米的水, 木桥正好跨得过去; 再远一点, 桥就变成
 * 一段十几秒的赶路, 而炮的射程才二十多米.
 */
export const ISLANDS = [
  { x: -38, z: -38, r: 28, top: 2.9, phase: 0.7 },
  { x: 38, z: -38, r: 27, top: 2.3, phase: 2.1 },
  { x: 38, z: 38, r: 29, top: 3.3, phase: 4.4 },
  { x: -38, z: 38, r: 28, top: 2.6, phase: 5.6 },
];

/* 木桥面比海平面高一米: 车从桥边掉下去才是真的掉进水里 */
export const ISLAND_DECK = 1.0;

function clamp01(t) {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

function smoothstep(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/* 单座岛的高度. d 用 岛半径 归一化, 0 是岛心, 1 是岸线外沿 */
function islandShape(i, x, z) {
  const I = ISLANDS[i];
  const d = Math.hypot(x - I.x, z - I.z) / I.r;
  /*
   * 三段: 岛面 / 滩 / 海床.
   *
   * 第一版把 岛面 直接摊到 0.72r, 再一路收到 -6, 算出来的岸坡是 1:1 ——
   * 那不是沙滩, 那是一堵墙. 木桥搭到这种岸上, 车从桥头根本爬不上岛,
   * AI 会卡在桥尾原地磨到时间结束.
   *
   * 现在 0.60r 以内是岛面, 0.60r 到 1.12r 是滩: 高度从岛顶降到 -1,
   * 坡度约 0.23, 车能慢慢爬上来; 1.12r 以外才掉进海床.
   */
  const inner = 0.6;
  const mid = 1.12;
  const deep = 1.42;
  if (d >= deep) return SEA_FLOOR;

  /* 岛面不是绝对平: 一点点低频起伏, 车开上去有颠簸感但不至于翻 */
  const top =
    I.top +
    Math.sin(x * 0.11 + I.phase) * 0.18 +
    Math.cos(z * 0.13 - I.phase) * 0.16;

  if (d <= inner) return top;

  if (d <= mid) {
    const e = (d - inner) / (mid - inner);
    const s = e * e * (3 - 2 * e);
    return top - (top + 1.0) * s;
  }

  const e = (d - mid) / (deep - mid);
  const s = e * e * (3 - 2 * e);
  return -1.0 - (Math.abs(SEA_FLOOR) - 1.0) * s;
}

/* 某一点是否在岛上 (给 AI 与出生点用). 岸线取高度 0.1 的位置 */
export function islandIndexAt(x, z) {
  for (let i = 0; i < ISLANDS.length; i++) {
    const I = ISLANDS[i];
    const d = Math.hypot(x - I.x, z - I.z) / I.r;
    if (d <= 0.95 && islandShape(i, x, z) > 0.1) return i;
  }
  return -1;
}

/* 岛心到岸线的方向上的落点高度, 给木桥找端头 */
export function islandEdgePoint(i, dx, dz) {
  const I = ISLANDS[i];
  const len = Math.hypot(dx, dz) || 1;
  const ux = dx / len;
  const uz = dz / len;
  /*
   * 二分找 高度 1.0 的位置. 岛面高度是单调下降的, 二分比解析解稳 ——
   * 岛面起伏一改, 解析式就得跟着重写, 而单调性不会变.
   */
  let lo = 0.6;
  let hi = 1.08;
  for (let k = 0; k < 24; k++) {
    const mid = (lo + hi) * 0.5;
    const h = islandShape(i, I.x + ux * mid * I.r, I.z + uz * mid * I.r);
    if (h > ISLAND_DECK) lo = mid;
    else hi = mid;
  }
  const d = (lo + hi) * 0.5;
  return { x: I.x + ux * d * I.r, z: I.z + uz * d * I.r };
}

/*
 * 诺曼底崖顶的两道战壕.
 *
 * 战壕是地形本身挖出来的, 不是一个摆在地上的模型 —— 车开进去会真的矮一截,
 * 从滩上抬头看是一条贴地的暗线, 而不是一堵挡在平地上的墙.
 * 中间留二十八米宽的缺口 (正对中央碉堡), 两侧各留一段绕行, 于是战壕不是
 * 一道不可通过的墙, 而是一条 走进去就看不见车顶 的路线.
 */
export const COAST_TRENCHES = [
  { x0: -62, z0: 6, x1: -14, z1: 2, w: 4.6, depth: 1.5 },
  { x0: 14, z0: 2, x1: 64, z1: 6, w: 4.6, depth: 1.5 },
];

/*
 * 战壕的坡面宽度.
 *
 * 原先是 2.6 米的 smoothstep: 它在中点的斜率是平均值的一点五倍,
 * 一米五的沟深摊上去就是 0.58 (三十度), 车爬到一半就会立起来.
 * 改成线性放坡 4.2 米, 坡度恒为 0.357 (十九点六度), 与断崖一致.
 */
const TRENCH_BANK = 4.2;

/* 点到战壕中心线的距离, 换算成下挖深度 */
function trenchCut(x, z) {
  let cut = 0;
  for (const t of COAST_TRENCHES) {
    const dx = t.x1 - t.x0;
    const dz = t.z1 - t.z0;
    const len2 = dx * dx + dz * dz || 1;
    let u = ((x - t.x0) * dx + (z - t.z0) * dz) / len2;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const px = t.x0 + dx * u;
    const pz = t.z0 + dz * u;
    const d = Math.hypot(x - px, z - pz) - t.w * 0.5;
    if (d >= TRENCH_BANK) continue;
    const k = 1 - (d > 0 ? d / TRENCH_BANK : 0);
    if (k * t.depth > cut) cut = k * t.depth;
  }
  return cut;
}

/*
 * 剖面表.
 *
 * flat     平地. 只有木桶与水泥墩当掩体, 用来教玩家 走位 这件事.
 * dunes    丘陵. 一米出头的长波起伏, 坡顶能看见对方车顶, 坡下看不见.
 * ridge    土脊. 一道横贯场地的脊, 断面高约 1.9 米, 只有两个缺口能直穿.
 * islands  海岛. 四座岛浮在一片水里, 岛外全是海床.
 * plateau  高原. 一片抬起来的高地, 三十度上下的坡与深谷交替.
 * coast    海岸. 海, 滩, 一道断崖, 崖上是平地; 断崖留两条能爬上去的沟.
 */
const PROFILES = {
  flat: () => 0,

  /*
   * 丘陵的波长必须短.
   *
   * 第一版用的是 0.07 的频率 (波长九十米), 结果一米五的高差摊在九十米上,
   * 从驾驶位看出去整片地是平的 —— 数据上有起伏, 眼里没有.
   * 现在波长压到三十米上下, 三十米外就能看见一道坡, 同时坡度仍只有六度,
   * 车压上去不会跳.
   */
  dunes: (x, z) =>
    Math.sin(x * 0.21 + 0.6) * 0.5 +
    Math.cos(z * 0.17 - 1.1) * 0.45 +
    Math.sin((x - z) * 0.13) * 0.3,

  ridge: (x, z) => {
    /* 土脊落在两个出生点的中间 (z = -16), 半宽 7 米 */
    const d = Math.abs(z + 16);
    const bank = smoothstep(0, 1, Math.min(1, Math.max(0, 1 - d / 7)));
    /*
     * 两个缺口. 高斯而不是方窗: 方窗的边角是一道硬折线,
     * 车压上去会像撞了个坎, 高斯是真正的缓坡.
     */
    const gapA = Math.exp(-((x + 14) ** 2) / (2 * 3.4 ** 2));
    const gapB = Math.exp(-((x - 12) ** 2) / (2 * 3.4 ** 2));
    return bank * 1.9 * (1 - 0.92 * Math.max(gapA, gapB));
  },

  /*
   * 海岛.
   *
   * 海床有低频起伏 (水下也要看得见坡, 否则从上往下看是一片假的纯色),
   * 四座岛各算一次, 取最高的一层. 不叠加的理由: 岛与岛分开摆,
   * 叠加只会在中间的水域堆出一道谁也没设计的暗礁.
   */
  islands: (x, z) => {
    let h =
      SEA_FLOOR +
      Math.sin(x * 0.19 + 0.4) * 0.35 +
      Math.cos(z * 0.16 - 0.9) * 0.3;
    for (let i = 0; i < ISLANDS.length; i++) {
      const s = islandShape(i, x, z);
      if (s > h) h = s;
    }
    return h;
  },

  /*
   * 云贵高原.
   *
   * 基底接近零, 往上叠一串 5 到 12 米的高斯山头, 山头底宽三十到四十米.
   * 坡度落在 0.2 到 0.3 之间: 轻车贴着山腰能爬, 重车会把速度全耗在坡上.
   * 谷底再挖几口负高斯, 山与山之间才是真的一道沟, 不是一整块平台.
   *
   * 第一版山头只有五到七米, 间距又小, 叠加之后整片地都在七八米,
   * 站在出生点看出去就是一片平地 —— 数据上有山, 眼里没有.
   */
  plateau: (x, z) => {
    /* 山头: [x, z, 高, 半径] */
    const peaks = [
      [-46, -22, 11.0, 24],
      [-14, -52, 9.0, 21],
      [24, -42, 11.5, 24],
      [52, -8, 8.5, 19],
      [-52, 26, 10.0, 21],
      [-16, 34, 11.0, 22],
      [22, 40, 9.5, 20],
      [50, 50, 10.5, 23],
      [-2, 2, 7.5, 18],
      [10, 14, 5.5, 12],
      [-30, 4, 6.0, 14],
    ];
    /* 谷地: [x, z, 深, 半径], 把山头之间的鞍部压下去 */
    const bowls = [
      [-30, -36, 2.6, 13],
      [36, 18, 2.2, 12],
      [-8, 26, 2.0, 11],
      [40, -24, 2.4, 12],
    ];
    /* 小丘: 大山坡太缓, 没有这些小坎就只剩一层沙丘 */
    const knolls = [
      [-8, -8, 3.2, 9],
      [14, -18, 2.6, 8],
      [-24, 6, 3.0, 9],
      [6, 10, 2.4, 8],
      [38, -6, 2.8, 9],
      [-44, 4, 2.6, 9],
    ];
    /*
     * 山头的高度系数.
     *
     * 表里的高度是按 单座山头 估的, 实际地面是十一座山头相加:
     * 两座高十米的山头相距二十米, 中间的鞍部本身就叠到十米以上,
     * 再叠上小丘与碎起伏, 单点坡度实测到 36 度 —— 车开到那儿会直接立起来.
     * 0.55 / 0.6 把实际最大坡度压到 28 度上下, 山看上去还是十五米高,
     * 只是山腰从 陡壁 变回 坡.
     */
    const PEAK_SCALE = 0.55;
    const KNOLL_SCALE = 0.6;
    let h =
      0.9 +
      Math.sin(x * 0.045 + 0.8) * 0.55 +
      Math.cos(z * 0.052 - 0.3) * 0.45 +
      Math.sin((x + z) * 0.031) * 0.35 +
      /* 高频碎起伏: 大山的坡是缓的, 眼里要靠这些小坎才像石头地 */
      Math.sin(x * 0.26 + z * 0.18) * 0.55 +
      Math.cos(x * 0.12 - z * 0.31) * 0.45;
    for (const p of peaks) {
      const d2 = (x - p[0]) ** 2 + (z - p[1]) ** 2;
      h += PEAK_SCALE * p[2] * Math.exp(-d2 / (2 * p[3] * p[3]));
    }
    for (const p of knolls) {
      const d2 = (x - p[0]) ** 2 + (z - p[1]) ** 2;
      h += KNOLL_SCALE * p[2] * Math.exp(-d2 / (2 * p[3] * p[3]));
    }
    for (const p of bowls) {
      const d2 = (x - p[0]) ** 2 + (z - p[1]) ** 2;
      h -= p[2] * Math.exp(-d2 / (2 * p[3] * p[3]));
    }
    return Math.max(0.2, h);
  },

  /*
   * 海岸.
   *
   * -78 以外是海, -78 到 -30 是滩 (坡 0.12, 车能开下去但爬回来慢),
   * -30 到 -24 是一条湿沙带, -24 到 -16 是断崖 (坡 0.36, 车爬不上去),
   * -16 以后是崖上的平地.
   *
   * 断崖在 x = -30 与 x = 30 各开一条沟: 沟里把爬升距离从 8 米拉长到
   * 18 米, 于是一条 0.16 的长坡穿过崖顶, 而不是把崖高砍掉一截.
   * 旧版用 砍高度 的做法: 沟里的崖顶比沟外低两米多, 在 z = -16 处
   * 直接断成一道两米多的竖墙 —— 车爬上沟口就撞墙立起来.
   * 坡面本身也必须线性: smoothstep 的中点斜率是平均值的 1.5 倍,
   * 名义 0.36 的坡实际峰值 0.54 (二十八度), 短轴距车全速冲上去就翻.
   */
  coast: (x, z) => {
    const ripple = Math.sin(x * 0.19) * 0.12 + Math.cos(z * 0.21 + 1.2) * 0.1;
    if (z <= -78) return SEA_FLOOR + ripple;
    if (z <= -30) {
      const t = (z + 78) / 48;
      return SEA_FLOOR + (0.2 - SEA_FLOOR) * t + ripple * 0.6;
    }
    if (z <= -24) return 0.2 + ripple * 0.5;
    const gap = Math.max(
      Math.exp(-((x + 30) ** 2) / (2 * 12 ** 2)),
      Math.exp(-((x - 30) ** 2) / (2 * 12 ** 2))
    );
    /* 沟里坡更长, 一路爬到 z = -8 才与崖上平地齐平; 沟外 8 米到顶 */
    const run = 8 + 10 * gap;
    const climb = Math.min(1, Math.max(0, (z + 24) / run));
    const inland = 3.1 + Math.sin(x * 0.06) * 0.3 + Math.cos(z * 0.07) * 0.25;
    return 0.2 + (inland - 0.2) * climb - trenchCut(x, z);
  },
};

/* 有水的剖面: 返回水面高度, 没有水返回 null */
const WATER = {
  islands: SEA_LEVEL,
  coast: SEA_LEVEL,
};

export function profileWaterLevel(profile) {
  return WATER[profile] !== undefined ? WATER[profile] : null;
}

/* 起伏地形的网格密度. 山地要看得见坡, 海岛要看得见岸线 */
export function segmentsFor(profile) {
  if (profile === 'islands') return 240;
  /* 高原的高差靠低频山形撑, 160 格已经看不出折线; 200 格是四万块三角形,
   * 在弱显卡上是纯负担 */
  if (profile === 'plateau') return 160;
  if (profile === 'coast') return 200;
  return TERRAIN.segments;
}

export function profileNames() {
  return Object.keys(PROFILES);
}

/* 剖面高度, 不含出生点压平. 加新地图时只需要在这里加一项 */
export function profileHeight(profile, x, z) {
  const fn = PROFILES[profile] || PROFILES.flat;
  return fn(x, z);
}

/*
 * 出生点压平.
 *
 * 压平的目标不是 0, 而是 出生点本来该有的高度.
 *
 * 旧版把出生点附近的地面乘一个衰减到 0 的系数, 于是在丘陵上出生点被压成
 * 一个坑, 在海岛与高原上更糟 —— 岛顶三米, 出生点却压到海平面,
 * 车一开局就在一个水坑里. 现在的做法是 把附近的地面渐变到出生点自己的高度:
 * 5 米以内完全平, 10 米外完全按剖面, 中间按距离混合.
 *
 * 半径不能大: 海岛出生垫离桥头只有十一米, 压平半径一旦摸到桥头,
 * 岛岸会被抬到出生点的高度, 桥面就比岸低半米, 车从桥上下来要磕一下.
 * 半平半径 4 米 / 外缘 7 米: 旧版的 5 / 10 会把崖脚与坡面一起拉平,
 * 在断崖前造出一道设计之外的陡坎, 车还没上崖就先被这道坎顶翻.
 */
function spawnGround(profile, spawns, x, z) {
  const h = profileHeight(profile, x, z);
  if (!spawns.length) return h;

  /* 取 最近的那个出生点 作为压平目标; 两个出生点等近时先遇到的说了算 */
  let weight = 0;
  let target = 0;
  for (const s of spawns) {
    const d = Math.hypot(x - s.x, z - s.z);
    if (d >= 7) continue;
    const w = 1 - smoothstep(4, 7, d);
    if (w <= weight) continue;
    weight = w;
    target = s.y !== undefined ? s.y : profileHeight(profile, s.x, s.z);
  }
  if (weight <= 0) return h;
  return h * (1 - weight) + target * weight;
}

/* 场上任意一点的地面高度: 剖面 + 出生点压平 */
export function makeGround(profile, spawns = []) {
  if (profile === 'flat' || !PROFILES[profile]) return () => 0;
  return (x, z) => spawnGround(profile, spawns, x, z);
}

/* 出生点的基准高度: 由剖面算出, 供压平与摆放车辆共用 */
export function spawnHeightOf(profile, x, z) {
  return profileHeight(profile, x, z);
}

function islandColor(y, out) {
  /* 水下: 深水沙褐, 浅水偏黄 */
  if (y < SEA_LEVEL) {
    const t = clamp01((SEA_LEVEL - y) / 5);
    out.r = 0.42 - t * 0.14;
    out.g = 0.4 - t * 0.14;
    out.b = 0.31 - t * 0.11;
    return;
  }
  if (y < 1.5) {
    const t = clamp01(y / 1.5);
    out.r = 0.72 + t * 0.06;
    out.g = 0.66 + t * 0.04;
    out.b = 0.46 + t * 0.02;
    return;
  }
  const t = clamp01((y - 1.5) / 2.2);
  out.r = 0.22 + t * 0.24;
  out.g = 0.36 + t * 0.14;
  out.b = 0.16 + t * 0.1;
}

export function buildTerrain(opts = {}) {
  const profile = opts.profile ?? (opts.flat === false ? 'dunes' : 'flat');
  const spawns = opts.spawns || [];
  const size = opts.size ?? TERRAIN.size;
  const ground = makeGround(profile, spawns);
  const flat = profile === 'flat';
  const waterLevel = profileWaterLevel(profile);

  const seg = flat ? 1 : opts.segments ?? segmentsFor(profile);
  const half = size / 2;
  const cell = size / seg;
  const count = seg + 1;

  const positions = new Float32Array(count * count * 3);
  const colors = new Float32Array(count * count * 3);
  const uvs = new Float32Array(count * count * 2);
  const indices = new Uint32Array(seg * seg * 6);

  const low = { r: 0.23, g: 0.34, b: 0.17 };
  const high = { r: 0.76, g: 0.68, b: 0.47 };
  const tmp = { r: 0, g: 0, b: 0 };

  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count; j++) {
      const x = -half + j * cell;
      const z = -half + i * cell;
      const y = ground(x, z);
      const k = (i * count + j) * 3;
      positions[k] = x;
      positions[k + 1] = y;
      positions[k + 2] = z;

      let r;
      let g;
      let b;
      if (profile === 'islands') {
        islandColor(y, tmp);
        r = tmp.r;
        g = tmp.g;
        b = tmp.b;
      } else if (profile === 'coast') {
        if (y < SEA_LEVEL + 0.05) {
          islandColor(y, tmp);
          r = tmp.r;
          g = tmp.g;
          b = tmp.b;
        } else if (y < 3.2) {
          const t = clamp01(y / 3.2);
          r = 0.74 - t * 0.42;
          g = 0.68 - t * 0.26;
          b = 0.47 - t * 0.25;
        } else {
          r = 0.32;
          g = 0.3;
          b = 0.24;
        }
        /* 战壕底与壕壁刷成翻出来的湿土色.
         * 只靠高度配色的话, 一米五的下挖只是从草绿换到偏黄的绿,
         * 远看还是一条草坡上的阴影; 换成深褐才一眼认出 那条线是挖出来的. */
        const cut = trenchCut(x, z);
        if (cut > 0.05) {
          const t = clamp01(cut / 1.5) * 0.82;
          r = r * (1 - t) + 0.34 * t;
          g = g * (1 - t) + 0.23 * t;
          b = b * (1 - t) + 0.13 * t;
        }
      } else if (profile === 'plateau') {
        /*
         * 分四段配色: 谷底深绿, 山脚转橄榄, 山腰土黄, 山顶灰岩.
         * 全程线性插值会让十三米以上一律糊成同一种沙色,
         * 二十米的高差在眼里还不如一片草坡.
         */
        if (y < 4) {
          const t = clamp01(y / 4);
          r = 0.14 + t * 0.12;
          g = 0.27 + t * 0.08;
          b = 0.11 + t * 0.06;
        } else if (y < 8) {
          const t = (y - 4) / 4;
          r = 0.26 + t * 0.1;
          g = 0.35 + t * 0.02;
          b = 0.17 + t * 0.02;
        } else if (y < 13) {
          const t = (y - 8) / 5;
          r = 0.36 + t * 0.1;
          g = 0.37 - t * 0.04;
          b = 0.19 + t * 0.06;
        } else {
          const t = clamp01((y - 13) / 7);
          r = 0.46 - t * 0.06;
          g = 0.33 + t * 0.06;
          b = 0.25 + t * 0.11;
        }
      } else {
        /*
         * 按高度上色: 低处是草绿, 高处是土黄.
         * 起伏地形没有贴图, 颜色就是唯一的高度线索 —— 玩家得能看出
         * 哪边是坡顶, 否则会以为车在莫名其妙地变慢.
         *
         * 色带的 底 压到 0.5 米: 坡顶大约一米五, 于是坡顶一定是土黄而平地
         * 一定是草绿. 第一版把底放在 -0.6, 一米五的坡只到色带的四分之三,
         * 远看还是一片绿, 高度差在白看.
         */
        const t = Math.min(1, Math.max(0, (y - 0.5) / 1.4));
        r = low.r + (high.r - low.r) * t;
        g = low.g + (high.g - low.g) * t;
        b = low.b + (high.b - low.b) * t;
      }

      const n =
        (Math.sin(x * 0.21 + z * 0.17) * 0.6 + Math.sin(x * 0.083 - z * 0.11) * 0.4) * 0.028;
      colors[k] = r + n;
      colors[k + 1] = g + n;
      colors[k + 2] = b + n * 0.7;

      const u = (i * count + j) * 2;
      uvs[u] = j / seg;
      uvs[u + 1] = i / seg;
    }
  }

  let p = 0;
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < seg; j++) {
      const a = i * count + j;
      const b = i * count + (j + 1);
      const c = (i + 1) * count + j;
      const d = (i + 1) * count + (j + 1);
      indices[p++] = a;
      indices[p++] = c;
      indices[p++] = b;
      indices[p++] = b;
      indices[p++] = c;
      indices[p++] = d;
    }
  }

  return {
    positions,
    colors,
    uvs,
    indices,
    flat,
    profile,
    size,
    heightAt: ground,
    waterLevel,
    /* 桥与场地装饰由 physics 在建世界时挂上来, 表现层从这里读 */
    bridges: opts.bridges || [],
    arena: opts.arena || null,
  };
}
