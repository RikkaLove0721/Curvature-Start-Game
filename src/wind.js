/* @file src/wind.js | 主页背景的风 | 见 .agents/MAP.md */
/*
 * 主页封面是静止的: 相机不推, 车不跑, 人只是偶尔换个姿势. 唯一能被风
 * 读出来的东西是旗 —— 于是这里的风只为旗服务, 不做流体, 不吹粒子.
 *
 * 要的不是 均匀抖动, 而是 一阵一阵:
 * 常态只有微风, 布面缓慢起伏; 隔几秒来一股阵风, 布面绷直、抖得更快,
 * 然后慢慢散掉. 间隔与强度都随机, 玩家就猜不到下一次什么时候来.
 *
 * 强度约定 0..1, 0 表示没风 (车辆界面里旗子是直的).
 */

export function createWind(opt = {}) {
  const rand = opt.random || Math.random;
  /* 常态风力. 太小旗子像贴纸, 太大阵风就没有对比了 */
  const base = opt.base === undefined ? 0.28 : opt.base;

  let on = false;
  let strength = 0;
  let target = 0;
  /*
   * 相位不是墙钟时间: 它随风速推进, 于是阵风里同一套正弦会抖得更快,
   * 不需要为 大风 再写一套波形.
   */
  let phase = 0;
  /* 侧摆相位: 慢慢转, 旗面于是前后荡, 读起来像风向在变 */
  let sway = 0;
  let gustLeft = 0;
  let cool = 0.9 + rand() * 2.0;

  return {
    get active() { return on; },
    get strength() { return strength; },
    get phase() { return phase; },
    get sway() { return sway; },

    /*
     * 开关.
     *
     * 关掉就立刻没风: 旗子由调用方摆回基准姿态, 这里只负责强度归零.
     * 再开时从半股微风起步, 免得第一帧布面从 完全平 弹起来.
     */
    setActive(v) {
      const next = !!v;
      if (next === on) return;
      on = next;
      if (!on) {
        strength = 0;
        target = 0;
        gustLeft = 0;
        return;
      }
      strength = base * 0.5;
      target = base;
      cool = 0.9 + rand() * 2.0;
    },

    step(dt) {
      if (!on || !(dt > 0)) return;
      cool -= dt;
      if (gustLeft > 0) {
        gustLeft -= dt;
        /* 阵风结束, 回落到一股普通的微风 */
        if (gustLeft <= 0) target = base * (0.7 + rand() * 0.6);
      } else if (cool <= 0) {
        gustLeft = 0.45 + rand() * 0.85;
        target = 0.68 + rand() * 0.32;
        /* 下一次阵风至少要等这一股收完, 再隔几秒 */
        cool = gustLeft + 2.4 + rand() * 4.0;
      }
      /* 起风快收风慢: 阵风是 一下子上来, 慢慢散掉 */
      const rate = target > strength ? 2.6 : 0.9;
      strength += (target - strength) * (1 - Math.exp(-rate * dt));
      phase += dt * (4.5 + 13.0 * strength);
      sway += dt * 0.45;
    },
  };
}

/*
 * 把一面旗摆成 被风吹 的样子.
 *
 * 与战场里 scene._stepFlags 同一套思路 (波沿旗面展开, 振幅随离杆距离长),
 * 但不共用一份实现: 战场那套是定速巡航, 这里的振幅、相位推进与侧摆
 * 都挂在风上, 硬合并只会让两边都不好调.
 *
 * 局部 +X 是布面法线, +Z 是 离杆的距离.
 */
export function waveCloth(mesh, wind) {
  const geo = mesh.geometry;
  const pos = geo && geo.attributes && geo.attributes.position;
  const base = mesh.userData.base;
  if (!pos || !base) return;

  const s = wind.strength;
  /* 微风 0.55 与战场那套的振幅相当, 阵风顶到 2.2 */
  const amp = 0.55 + 1.65 * s;
  const skew = Math.sin(wind.sway) * 0.32 * s;
  const phase = wind.phase;

  for (let i = 0; i < pos.count; i++) {
    const bx = base[i * 3];
    const by = base[i * 3 + 1];
    const bz = base[i * 3 + 2];
    /* 贴着杆的地方不能动, 否则布会从杆上撕开 */
    const along = Math.max(0, bz + 0.20);
    const ripple =
      Math.sin(along * 9.0 - phase + by * 3.0) * 0.055 +
      Math.sin(along * 15.0 - phase * 1.55) * 0.018;
    pos.setX(i, bx + ripple * along * 2.2 * amp);
    /* 风越大布越下坠, 末端不再是一条直线 */
    pos.setY(i, by - along * (0.10 + 0.06 * s) * along);
    pos.setZ(i, bz + skew * along * along * 0.45);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
}

/* 摆回没风时的样子: 车辆界面要的是一面直的旗 */
export function restCloth(mesh) {
  const geo = mesh.geometry;
  const pos = geo && geo.attributes && geo.attributes.position;
  const base = mesh.userData.base;
  if (!pos || !base) return;
  pos.array.set(base);
  pos.needsUpdate = true;
  geo.computeVertexNormals();
}
