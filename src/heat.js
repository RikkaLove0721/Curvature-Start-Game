/* @file src/heat.js | 过热与冷却 | 见 .agents/MAP.md */
/*
 * 过热.
 *
 * 一件东西 一直工作 就必须有代价, 而这条代价做成 热量 而不是 弹药,
 * 是因为它与弹药回答的是两个不同的问题:
 * - 弹药 = 一共能打多久 (战略, 车库决定);
 * - 热量 = 一次能连续用多久 (战术, 驾驶时决定).
 *
 * 三段状态:
 * - 正常: 工作时热量上涨, 松开后按 cool 冷却;
 * - 过热: 热量顶到 1 就锁死, 此时按什么都没反应;
 * - 恢复: 锁死期间按 overCool (更慢) 冷却, 归零才解锁.
 *
 * 为什么要 归零才解锁 而不是 掉到 70% 就解锁:
 * 后者会让玩家养成 顶满 松一秒 再顶满 的节奏, 于是过热形同虚设;
 * 归零解锁则把 一次长工作 变成 一次明确的交换, 中间那段空白是真的空白.
 *
 * 本模块是纯函数, 不引用 three / rapier, 也不碰零件账本, 因此可以直接断言.
 */

/* 满格热量. 用 1 而不是 100, 于是它天然就是一个百分比 */
export const HEAT_MAX = 1;

/* 缺省参数: 没有给 heat 配置的零件永远不热 */
const NO_HEAT = { rate: 0, cool: 0, overCool: 0 };

export function createHeat() {
  return { heat: 0, overheated: false };
}

/*
 * 推进一步.
 *
 * firing 是 这一帧想不想工作 (按键按着 且 有弹药 且 没被别的条件拦住).
 * 注意 传入 true 只是 想干, 热量的账由这里算; 调用方要自己判断
 * 这一次是不是真的干成了 (比如弹药是 0 时不该积热).
 *
 * 返回 { heat, overheated, justOverheated, justCooled }:
 * 后两个是边沿信号, 供音效与提示用, 计算本身只依赖前两个.
 */
export function stepHeat(state, firing, dt, cfg) {
  const C = cfg || NO_HEAT;
  const rate = C.rate || 0;
  let heat = state && state.heat ? state.heat : 0;
  let over = !!(state && state.overheated);
  let justOverheated = false;
  let justCooled = false;

  if (dt <= 0) return { heat, overheated: over, justOverheated, justCooled };

  if (firing && !over && rate > 0) {
    heat += rate * dt;
    if (heat >= HEAT_MAX) {
      heat = HEAT_MAX;
      over = true;
      justOverheated = true;
    }
  } else if (!firing && heat > 0) {
    const cool = over ? C.overCool || 0 : C.cool || 0;
    heat = Math.max(0, heat - cool * dt);
    if (over && heat <= 0) {
      over = false;
      justCooled = true;
    }
  } else if (firing && !over && rate <= 0) {
    heat = 0;
  }

  return { heat, overheated: over, justOverheated, justCooled };
}

/*
 * 这件东西现在能不能工作.
 * 三个条件缺一不可: 没锁死, 有热量配置时热量没顶满, 有弹药.
 * 分开写成一个函数, 是为了让 炮 / 激光 / 烟雾 / 助推 都能用它,
 * 而不是各自重复一遍 热量 < 1 的判断.
 */
export function canWork(heat, ammo) {
  if (heat && heat.overheated) return false;
  if (ammo !== undefined && ammo !== null && ammo <= 0) return false;
  return true;
}
