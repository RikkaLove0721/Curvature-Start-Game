/* @file src/smoke.js | 烟雾场: 雾团的出生, 胀开, 消散 | 见 .agents/MAP.md */
/*
 * 烟雾场.
 *
 * 一团雾是一颗 球: 有出生点, 有半径, 有寿命. 它不参与物理, 也不挡弹道 ——
 * 它挡的是 视野. 于是它的全部数据只有五个数, 场上同时存在一百多团也不会
 * 让物理层多算任何东西.
 *
 * 为什么不用粒子: 粒子是 看得见但不占位置 的东西, 而烟需要的正好相反 ——
 * 它要占一块位置 (挡住那条视线), 又要活三十秒 (粒子池只有三百个名额).
 * 一颗球 + 一个半透明材质, 一百多团烟就是一百多个 mesh, 换来的是一整片
 * 会自己胀开又会自己散掉的墙.
 *
 * 本模块只放数据与纯函数, 渲染在 scene.js.
 */

/* 一团烟的当前半径: 出生后 growTime 内从 r0 胀到 grown 倍, 之后停住 */
export function radiusAt(cfg, age) {
  const t = cfg.growTime > 0 ? Math.min(1, Math.max(0, age / cfg.growTime)) : 1;
  /* 先快后慢: 烟刚出来时胀得最猛, 这是它在真实世界里该有的样子 */
  const k = 1 - Math.pow(1 - t, 2.2);
  return cfg.radius * (1 + (cfg.grownRadius - 1) * k);
}

export function createSmokeField() {
  return { clouds: [], nextId: 1 };
}

/*
 * 丢一团烟.
 *
 * spread 是随机偏移半径: 一条烟墙是由几十团稍微错开的球叠出来的,
 * 全部落在同一点的话, 从侧面看就是一根竖直的柱子, 不像烟.
 */
export function emitSmoke(field, cfg, x, y, z, rand = Math.random) {
  if (!field) return null;
  const a = rand() * Math.PI * 2;
  const d = rand() * (cfg.spread || 0);
  const cloud = {
    id: field.nextId++,
    x: x + Math.cos(a) * d,
    /* 竖直方向也给一点, 否则整片烟的底边是一条直线 */
    y: y + (rand() - 0.2) * (cfg.spread || 0) * 0.6,
    z: z + Math.sin(a) * d,
    /* 每团的大小略有差别, 叠起来才有厚度 */
    scale: 0.85 + rand() * 0.3,
    age: 0,
    r: cfg.radius,
  };
  field.clouds.push(cloud);

  /* 到顶回收最老的: 烟是 消耗品, 不是 永久地形 */
  while (field.clouds.length > (cfg.max || 140)) field.clouds.shift();
  return cloud;
}

/* 每步推进: 长年龄, 算半径, 清掉到寿的 */
export function stepSmoke(field, dt, cfg) {
  if (!field || !field.clouds.length) return 0;
  let removed = 0;
  for (let i = field.clouds.length - 1; i >= 0; i--) {
    const c = field.clouds[i];
    c.age += dt;
    if (c.age >= cfg.life) {
      field.clouds.splice(i, 1);
      removed++;
      continue;
    }
    c.r = radiusAt(cfg, c.age) * c.scale;
  }
  return removed;
}

/*
 * 一条线段被烟雾遮住了多少 (0 到 1).
 *
 * 只给 AI 用: 玩家被烟挡住是 眼睛 的事, 而 AI 没有眼睛 —— 不给它一条规则,
 * 烟对 AI 就完全无效. 这里按 线段穿过的球 累加遮挡度, 于是 躲在烟里
 * 确实能让对手的命中率掉下来, 而不是只骗到人.
 */
export function smokeCover(field, ax, ay, az, bx, by, bz) {
  if (!field || !field.clouds.length) return 0;
  let cover = 0;
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const len2 = dx * dx + dy * dy + dz * dz;
  if (len2 < 1e-6) return 0;

  for (const c of field.clouds) {
    /* 点到线段的最短距离 */
    let t = ((c.x - ax) * dx + (c.y - ay) * dy + (c.z - az) * dz) / len2;
    t = Math.max(0, Math.min(1, t));
    const px = ax + dx * t;
    const py = ay + dy * t;
    const pz = az + dz * t;
    const d = Math.hypot(c.x - px, c.y - py, c.z - pz);
    if (d >= c.r) continue;
    /* 越靠近中心越挡: 边缘擦过只算一点点 */
    cover += 1 - d / c.r;
    if (cover >= 1) return 1;
  }
  return Math.min(1, cover);
}
