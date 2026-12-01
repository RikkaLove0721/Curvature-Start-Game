/* @file src/mode-help.js | 玩法模式共用的小工具: 定种子随机 / 阵营划分 / 找干地 | 见 .agents/MAP.md */
/*
 * 模式共用的小工具.
 *
 * 站点争夺 / 追猎 / 护送情报箱 三个模式都要回答同两个问题:
 * 这台车属于哪一方, 这个坐标是地面还是水. 各写一份就会在两个模式里
 * 出现两套 组队怎么算 的分支, 而房间里的 组队 开关只有一个.
 *
 * 本模块不 import 任何模式, 于是 模式 → 公共工具 是一条单向边.
 */

/* 固定种子的 LCG. 用 Math.random 的话同一份输入跑不出同一局, 断言就无从写起 */
export function makeRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/*
 * 阵营划分.
 *
 * 组队打开时同队是一方, 否则一个座位一方. 结果写在 st.sideOf / st.sideList,
 * 模式自己的分数与基地归属都按方算, 于是 组队开关 不需要在模式里出现第二次.
 */
export function sideSetup(st, physics) {
  const cars = (physics && physics.cars) || [];
  const m = physics ? physics.match : null;
  const map = new Map();
  st.sideOf = [];
  for (let i = 0; i < cars.length; i++) {
    const key = m && m.team ? `t${m.teams[i] || i}` : `s${i}`;
    if (!map.has(key)) map.set(key, map.size);
    st.sideOf[i] = map.get(key);
  }
  st.sideList = [...map.keys()];
  return st.sideList;
}

/* 一方里的全部座位号 */
export function sideMembers(st, side) {
  const out = [];
  for (let i = 0; i < st.sideOf.length; i++) if (st.sideOf[i] === side) out.push(i);
  return out;
}

/* 这台车是不是还站着 (驾驶员没倒下) */
export function isAlive(car) {
  return !!(car && car.rider && car.rider.alive);
}

/*
 * 找一个干点.
 *
 * 海岛与 诺曼底 两张图有水面. 站点与情报箱如果落在水里, 这一局从开局起
 * 就是死局 —— 车开不进去, 箱子也撞不动. 于是所有 模式自己摆的世界物
 * 都要先过这一道: 在水里就螺旋往外找最近的岸.
 */
export function findDry(physics, x, z) {
  const w = physics && physics.water;
  if (!w || !w.isWaterAt || !w.isWaterAt(x, z)) return { x, z };
  for (let r = 6; r <= 72; r += 6) {
    for (let a = 0; a < 14; a++) {
      const ang = (a / 14) * Math.PI * 2 + r * 0.11;
      const px = x + Math.cos(ang) * r;
      const pz = z + Math.sin(ang) * r;
      if (Math.hypot(px, pz) > 90) continue;
      if (!w.isWaterAt(px, pz)) return { x: px, z: pz };
    }
  }
  return { x, z };
}

/* 水平速度 */
export function flatSpeed(car) {
  const v = car.chassis.linvel();
  return Math.hypot(v.x, v.z);
}
