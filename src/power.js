/* @file src/power.js | 动力组: 引擎编号, 配对, 按键映射, 轮子出力 | 见 .agents/MAP.md */
/*
 * 动力组.
 *
 * 一条贯穿 建造 → 编译 → 驾驶 的规则:
 * **所有需要动力的东西都必须挂在某一台引擎上, 并按那台引擎的键才生效.**
 *
 * 为什么要有这一层:
 * 之前 引擎 只做一件事 —— 数量直接决定驱动力, 多装一台就更快, 于是最优解
 * 永远是 堆引擎, 玩家不需要做任何取舍. 现在引擎变成 动力总线:
 * - 驱动力改由 动力轮的数量与尺寸 决定, 堆引擎不再变快;
 * - 引擎管的是 谁能被点着 —— 枪, 火枪, 火箭助推都要挂到某台引擎上;
 * - 一台引擎一个键. 挂同一台引擎的两把枪, 按同一个键一起响.
 *
 * 于是 引擎数量 换的是 火力的分组能力: 一台引擎 只能整车齐射,
 * 三台引擎 才能 分开点射. 而每多一台都多一份重量与一个靶子.
 *
 * 本模块是纯数据与纯函数, 不引用 three / rapier, 也不引用 parts.js
 * (parts 会反过来引用这里, 避免成环). 于是 编号 / 配对 / 删除解绑 这些规则
 * 都能在 node 里直接断言.
 */

/* 武器表是 谁能吃弹药 的唯一事实源, 见下面的 GUN_KINDS */
import { WEAPON_FOR_SLOT } from './guns.js';

/* 引擎最多十台: 按键只有 Shift 加数字 1 到 9 这十个 */
export const MAX_ENGINES = 10;

/*
 * 属于动力组的零件.
 *
 * 判据只有一条: 它需不需要 电 才能动. 枪, 火枪, 气炮, 电磁炮, 高射炮,
 * 激光, 烟雾器, 电子护盾, 火箭推进器 与 火箭喷射器 都算 —— 它们都要挂到
 * 某台引擎上, 按那台引擎的键才工作.
 *
 * 维修器故意不在这一列: 它靠引擎带动的液压泵, 但它自己不需要 接线 ——
 * 车上有活引擎它就转, 没有就停. 这一条写在 physics 的 stepRepair 里.
 */
export const POWER_KINDS = [
  'gun',
  'mortar',
  'mg',
  'flamer',
  'air',
  'emp',
  'aa',
  'laser',
  'smoke',
  'shield',
  'booster',
  'thruster',
];

export const ENGINE_KIND = 'engine';

const POWER_SET = new Set(POWER_KINDS);

export function isPowerKind(kind) {
  return POWER_SET.has(kind);
}

export function isEngine(kind) {
  return kind === ENGINE_KIND;
}

/*
 * 引擎的按键.
 *
 * 第 1 台是 Shift (最顺手), 之后依次是 1..9.
 * 不再往后排的理由: 一台车十个引擎已经够荒唐了, 而且手指也按不到更多.
 */
export function engineKeyLabel(index) {
  if (index <= 0) return 'Shift';
  return String(index);
}

export function engineKeyCodes() {
  const codes = ['ShiftLeft'];
  for (let i = 1; i <= 9; i++) codes.push(`Digit${i}`);
  return codes;
}

/*
 * 一条履带 作为一个驱动单元 时, 相对单只轮子的出力倍数.
 *
 * 0.7 是实测定的: 八节履带 (两条) 在平地上跑 17.2m, 同样四只轮子的车跑 25.6m,
 * 起伏地形 12.7m 对 25.3m —— 这才读得出 履带慢, 而且更怕起伏.
 * 给 1.0 以上会让长履带靠 接地轮数 反超轮子车, 与设计相反.
 */
export const TRACK_UNIT_FORCE = 0.7;

/** 第 index 台引擎的按键码 (0 基). 超出范围给 null */
export function engineKeyCode(index) {
  if (index < 0 || index >= MAX_ENGINES) return null;
  return index === 0 ? 'ShiftLeft' : `Digit${index}`;
}

/* 界面上显示的名字. 编号即名字, 于是 删掉 2 之后新放的那台又叫 引擎2 */
export function engineName(eid) {
  return `引擎${eid}`;
}

/* ---------- 蓝图上的查询 ---------- */

export function engineCells(bp) {
  const out = [];
  if (!bp) return out;
  for (const c of bp.values()) {
    if (c.kind !== ENGINE_KIND) continue;
    out.push(c);
  }
  /* 按编号排: 编号就是按键顺序, 于是 排序 与 键位 是同一件事 */
  out.sort((a, b) => (a.eid || 0) - (b.eid || 0));
  return out;
}

export function powerCells(bp) {
  const out = [];
  if (!bp) return out;
  for (const c of bp.values()) {
    if (isPowerKind(c.kind)) out.push(c);
  }
  return out;
}

export function engineByEid(bp, eid) {
  if (!eid) return null;
  for (const c of engineCells(bp)) if (c.eid === eid) return c;
  return null;
}

/*
 * 下一个可用的引擎编号.
 *
 * 取 最小空号 而不是 最大号加一: 玩家删掉 引擎2 之后再放一台,
 * 新放的就该又叫 引擎2 —— 编号是 位置, 不是 历史.
 * 没有空号 (已经十台) 时返回 0, 由调用方拒绝放置.
 */
export function nextEngineId(bp) {
  const used = new Set();
  for (const c of engineCells(bp)) if (c.eid) used.add(c.eid);
  for (let i = 1; i <= MAX_ENGINES; i++) if (!used.has(i)) return i;
  return 0;
}

/* 某台引擎在 按键序列 里的下标 (0 基). 找不到返回 -1 */
export function keyIndexOf(bp, eid) {
  const list = engineCells(bp);
  for (let i = 0; i < list.length; i++) if (list[i].eid === eid) return i;
  return -1;
}

/* ---------- 配对 ---------- */

/*
 * 把一件动力组物品挂到某台引擎上.
 *
 * 只改 动力组物品 这一侧的字段 (bind = eid): 引擎不维护成员列表.
 * 理由与 履带分组 同源 —— 两份数据一定会不同步, 而 一条边只存在一端
 * 就永远不会有 删了物品但引擎还记着它 的幽灵.
 */
export function bindPower(powerCell, engineCell) {
  if (!powerCell || !isPowerKind(powerCell.kind)) return false;
  if (!engineCell || engineCell.kind !== ENGINE_KIND || !engineCell.eid) return false;
  if (powerCell.bind === engineCell.eid) return false;
  powerCell.bind = engineCell.eid;
  return true;
}

export function unbindPower(powerCell) {
  if (!powerCell || !isPowerKind(powerCell.kind)) return false;
  if (!powerCell.bind) return false;
  powerCell.bind = null;
  return true;
}

/* 删引擎时把它身上所有物品解开 */
export function unbindEngine(bp, eid) {
  let n = 0;
  for (const c of powerCells(bp)) {
    if (c.bind === eid) {
      c.bind = null;
      n++;
    }
  }
  return n;
}

/* 未配对的动力组物品. 界面上那条 警告 读的就是这个 */
export function unboundPower(bp) {
  return powerCells(bp).filter((c) => !c.bind || !engineByEid(bp, c.bind));
}

/* 某台引擎挂了哪些物品 */
export function boundTo(bp, eid) {
  return powerCells(bp).filter((c) => c.bind === eid);
}

/* ---------- 履带条 ----------
 *
 * 一条履带是一整件东西, 不是一排各管各的轮子:
 * - 相邻 (六向) 且同尺寸的履带格 连成一条, 就像坦克的链节;
 * - 整条只有 一个 配对名额: 只要挂上一台引擎, 全条一起出力;
 * - 整条共用一条动力线: 挂的那台引擎被打掉, 这条履带就停;
 * - 整条共用一份血量池, 见 physics 的 createCar 与 damage.applyDamage.
 *
 * 为什么按 相邻 而不是 按单独摆的节数去数: 玩家铺履带是 一节一节放下去的,
 * 他要的是 这两节接上了 而不是 我又买了一节. 于是 分组只在摆法上判,
 * 编号 / 配对 / 血量全部按组来做.
 *
 * 六邻接表在这里自带一份: 本模块不能引用 parts (parts 反过来引用这里),
 * 于是把 邻居偏移 与 格键 各写一份. 两处一旦分叉, 表现就是
 * 履带在建造器里连成一条, 到了场上却分成两条 —— 这是一条要保持同步的常量.
 */
export const TRACK_KIND = 'track';

const BELT_NEIGHBORS = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

function beltKeyOf(c) {
  return `${c.x},${c.y},${c.z}`;
}

export function isTrackKind(kind) {
  return kind === TRACK_KIND;
}

/*
 * 全部履带条.
 *
 * 返回 [{ id, cells, size, anchor, bind }]:
 * - cells 按格坐标排序, 于是 anchor 永远是最靠前的那一格, 与摆放顺序无关;
 * - bind 取组内第一个非空值: 配对时整条一起写, 只要有一格带着就不算断线.
 *   这样做的原因是 蓝图里没有 组 这个对象, 组的界线随时会被 加一节 / 拆一节 改掉,
 *   把 bind 存在锚点上会在锚点换人时凭空丢掉配对.
 */
export function trackBelts(bp) {
  const out = [];
  if (!bp) return out;

  const seen = new Set();
  for (const c of bp.values()) {
    if (!isTrackKind(c.kind)) continue;
    const k0 = beltKeyOf(c);
    if (seen.has(k0)) continue;
    seen.add(k0);

    const size = c.size || null;
    const cells = [];
    const stack = [c];

    while (stack.length) {
      const cur = stack.pop();
      cells.push(cur);
      for (const d of BELT_NEIGHBORS) {
        const nk = `${cur.x + d[0]},${cur.y + d[1]},${cur.z + d[2]}`;
        if (seen.has(nk)) continue;
        const nb = bp.get(nk);
        if (!nb || !isTrackKind(nb.kind)) continue;
        /* 只和同尺寸的连: 大轮与小轮的周长不同, 拼不成一条履带 */
        if ((nb.size || null) !== size) continue;
        seen.add(nk);
        stack.push(nb);
      }
    }

    cells.sort((a, b) => a.x - b.x || a.y - b.y || a.z - b.z);
    let bind = null;
    for (const m of cells) {
      if (m.bind) {
        bind = m.bind;
        break;
      }
    }
    out.push({ id: out.length, cells, size, anchor: cells[0], bind });
  }

  return out;
}

/* 某一格所在的履带条. 不是履带格给 null */
export function beltOf(bp, cell) {
  if (!bp || !cell || !isTrackKind(cell.kind)) return null;
  const key = beltKeyOf(cell);
  return trackBelts(bp).find((b) => b.cells.some((c) => beltKeyOf(c) === key)) || null;
}

/* 这一格里如果有一条履带, 它现在挂在哪台引擎上 (没挂给 null) */
export function beltEngineOf(bp, cell) {
  const belt = beltOf(bp, cell);
  if (!belt || !belt.bind) return null;
  return engineByEid(bp, belt.bind);
}

/*
 * 整条履带挂到一台引擎上.
 *
 * 只写在履带格这一侧 (bind = eid), 引擎不维护 谁挂着我 的列表 ——
 * 与 bindPower 同一套做法, 于是 删履带 / 删引擎 都不会留下幽灵配对.
 */
export function bindBelt(belt, engineCell) {
  if (!belt || !belt.cells || belt.cells.length === 0) return false;
  if (!engineCell || engineCell.kind !== ENGINE_KIND || !engineCell.eid) return false;
  if (belt.cells.every((c) => c.bind === engineCell.eid)) return false;
  for (const c of belt.cells) c.bind = engineCell.eid;
  return true;
}

export function unbindBelt(belt) {
  if (!belt || !belt.cells) return false;
  let n = 0;
  for (const c of belt.cells) {
    if (c.bind) {
      c.bind = null;
      n++;
    }
  }
  return n > 0;
}

/* 没挂引擎 (或挂的引擎已经不在车上) 的履带条. 面板上的橙色提示读它 */
export function unboundBelts(bp) {
  return trackBelts(bp).filter((b) => !b.bind || !engineByEid(bp, b.bind));
}

/* ---------- 制弹机 → 炮 的配对 ----------
 *
 * 这是第二条配对线, 与 动力组 是两件事:
 * - 动力组 (红) 管的是 这门炮按哪个键才响;
 * - 供弹线 (蓝) 管的是 哪台制弹机给它补弹.
 * 一门炮可以谁都不接, 一台制弹机也可以只喂一门炮 —— 而且只能喂一门.
 *
 * 与 bindPower 同一套做法: 只在这一侧存字段 (maker.gunPair = 那门炮的格键),
 * 炮那一边不留 谁在喂我 的列表. 删炮时按格键把指向它的配对清掉即可.
 */

/* 蓝图的格键格式与 parts.keyOf 必须一致, 否则两边查不到同一格 */
export function cellKeyOf(c) {
  return `${c.x},${c.y},${c.z}`;
}

/*
 * 能被 制弹机 供弹的种类.
 *
 * 与 POWER_KINDS 的关系是 包含, 不是相等: 炮, 气炮, 电磁炮, 高射炮, 激光,
 * 烟雾器 与 电子护盾都吃弹药 (护盾吃的是能量, 走同一条补弹路径),
 * 而 火箭推进器 与 火箭喷射器 只烧油, 不属于这一列.
 *
 * 两列都从 guns.WEAPON_FOR_SLOT 派生, 于是 新增一门炮 只需要改武器表 ——
 * 曾经这里与 WEAPON_FOR_SLOT 各抄一份, 结果 火枪 配不上弹, 而面板上
 * 还在说 配对制弹机. 现在只有一处事实.
 */
export const GUN_KINDS = Object.keys(WEAPON_FOR_SLOT);
const GUN_SET = new Set(GUN_KINDS);

export function isGunKind(kind) {
  return GUN_SET.has(kind);
}

export const AMMO_MAKER_KIND = 'ammoMaker';

export function isAmmoMaker(kind) {
  return kind === AMMO_MAKER_KIND;
}

/*
 * 选中这一件时, 面板上那个 配对 按钮该走哪条线.
 *
 * 制弹机没有引擎可挂, 它只属于供弹线; 引擎 / 动力组物品 / 履带走动力线.
 * 这条判断必须收在这里, 不能写在按钮的点击回调里: 旧版把 'power' 写死在
 * 主按钮上, 于是 选中制弹机 → 配对武器 进了动力线, 点任何一门炮都判不中,
 * 玩家看到的是 点了没反应.
 */
export function pairLineFor(kind) {
  return kind === AMMO_MAKER_KIND ? 'feed' : 'power';
}

export function gunCells(bp) {
  const out = [];
  if (!bp) return out;
  for (const c of bp.values()) if (isGunKind(c.kind)) out.push(c);
  return out;
}

export function ammoMakerCells(bp) {
  const out = [];
  if (!bp) return out;
  for (const c of bp.values()) if (c.kind === AMMO_MAKER_KIND) out.push(c);
  return out;
}

/*
 * 把一台制弹机接到一门炮上.
 *
 * 一台只能接一门: 再点第二门就是把线挪过去, 而不是又多一条.
 * 已经接着这一门时返回 true 而不是 false —— 玩家点了一下自己已经接好的炮,
 * 那一下是 确认, 不该弹 这两件配不到一起.
 */
export function bindGun(maker, gun) {
  if (!maker || maker.kind !== AMMO_MAKER_KIND) return false;
  if (!gun || !isGunKind(gun.kind)) return false;
  maker.gunPair = cellKeyOf(gun);
  return true;
}

export function unbindGun(maker) {
  if (!maker || maker.kind !== AMMO_MAKER_KIND) return false;
  if (!maker.gunPair) return false;
  maker.gunPair = null;
  return true;
}

/* 这台制弹机现在接着的那门炮 (格子), 没接或指向空格时给 null */
export function gunOf(bp, maker) {
  if (!maker || !maker.gunPair || !bp) return null;
  const c = bp.get(maker.gunPair);
  return c && isGunKind(c.kind) ? c : null;
}

/* 删炮 / 拆线: 把指着这一格的制弹机全部解开 */
export function unbindGunTarget(bp, gunCell) {
  if (!bp || !gunCell) return 0;
  const key = cellKeyOf(gunCell);
  let n = 0;
  for (const m of ammoMakerCells(bp)) {
    if (m.gunPair === key) {
      m.gunPair = null;
      n++;
    }
  }
  return n;
}

/* 这门炮由哪几台制弹机供弹 */
export function makersFeeding(bp, gunCell) {
  if (!bp || !gunCell) return [];
  const key = cellKeyOf(gunCell);
  return ammoMakerCells(bp).filter((m) => m.gunPair === key);
}

/* 还没接上炮的制弹机. 面板上的橙色提示读它 */
export function unpairedMakers(bp) {
  return ammoMakerCells(bp).filter((m) => !gunOf(bp, m));
}

/*
 * 离得最近的一门炮.
 *
 * 只在 放下制弹机 的那一刻用一次, 给一个 能用 的默认值:
 * 一台新机器默认喂离它最近的炮, 玩家想换再手动点. 编译期不再自己配对 ——
 * 那样玩家改了配对也白改, 下一次编译就被最近的炮覆盖回去了.
 */
export function nearestGun(bp, cell) {
  let best = null;
  let bestD = Infinity;
  for (const g of gunCells(bp)) {
    const d = Math.hypot(g.x - cell.x, g.y - cell.y, g.z - cell.z);
    if (d < bestD) {
      bestD = d;
      best = g;
    }
  }
  return best;
}

/*
 * 补齐编号与配对.
 *
 * 两件事:
 * 1. 没有编号的引擎格 (旧存档, 预设车蓝图) 按出现顺序补 1..n;
 * 2. 没有配对且存在引擎时, 把动力组物品 与 履带条 挂到 编号最小 的那台引擎上.
 *
 * 第二条是 兼容 用的: 这个机制上线之前存下来的车, 枪都没有 bind 字段.
 * 不补的话, 玩家打开旧车会发现所有炮都不响 —— 那不能叫 新机制,
 * 那叫 存档坏了. 新建的车不补: 玩家自己决定挂哪台.
 */
export function normalizeBindings(bp) {
  const engines = engineCells(bp);
  let next = 1;
  for (const e of engines) {
    if (!e.eid) {
      while (engines.some((x) => x !== e && x.eid === next)) next++;
      e.eid = next;
    }
    next = Math.max(next, e.eid + 1);
  }
  const sorted = engineCells(bp);
  const first = sorted.length ? sorted[0] : null;
  if (!first) return 0;

  let n = 0;
  for (const c of powerCells(bp)) {
    if (!c.bind || !engineByEid(bp, c.bind)) {
      c.bind = first.eid;
      n++;
    }
  }

  /*
   * 履带条也补一次.
   *
   * 这一条是给 旧车 用的: 履带要挂引擎这个规则上线之前存下来的车,
   * 格子上没有 bind 位, 不补的话打开旧车会看到一台 履带转不动 的车 ——
   * 与 炮全哑 是同一种 存档看起来坏了 的错.
   * 新建的车只在 normalizeBindings 被显式调用时补 (出厂接线), 建造器里
   * 玩家自己放的履带保持未挂, 由面板提示去挂 —— 这是有意的.
   */
  for (const belt of trackBelts(bp)) {
    if (belt.bind && engineByEid(bp, belt.bind)) continue;
    for (const c of belt.cells) c.bind = first.eid;
    n++;
  }
  return n;
}

/* ---------- 轮子出力 ---------- */

/*
 * 动力轮的出力表.
 *
 * 这三行就是 速度由轮子决定 的全部内容:
 * - force 是 每只轮子 的驱动力. 原来总量只由引擎数给, 再按轮数摊薄 ——
 *   于是 多加轮子只是把同一份力分得更细, 并不会更快.
 *   现在总量是 各轮之和, 于是 四轮车 真的比 两轮车 有劲.
 * - speed 是 这套轮子能撑到的极速. 大轮 转一圈走得更远, 于是更快,
 *   代价是车更高, 重心更飘.
 *
 * 数值口径按 起始车 对齐: 起始车是 两只小轮, 3100×2 = 6200N,
 * 与 引擎时代 一台引擎 7200N 同量级 —— 老车不会因为一次重构突然不会开.
 * 多装轮子 是 更强的加速, 极速则由尺寸的加权平均决定, 于是 堆轮 也要付重量与体积.
 */
export const WHEEL_POWER = {
  s: { force: 3100, speed: 20 },
  m: { force: 3900, speed: 24 },
  l: { force: 5000, speed: 27 },
};

export function wheelPower(size) {
  return WHEEL_POWER[size] || WHEEL_POWER.m;
}

/*
 * 从一组驱动轮算出整车动力.
 *
 * 极速取 按轮数加权平均 而不是 取最大: 取最大的话, 一只大轮就能把
 * 四只小轮的车拉到 27, 于是 混装 变成免费的升级. 平均之后 混装 是
 * 在两条曲线之间取中间值, 那才是 选择.
 */
export function driveFromWheels(wheels) {
  let force = 0;
  let speedSum = 0;
  let n = 0;
  for (const w of wheels || []) {
    if (!w.drive) continue;
    const p = wheelPower(w.size);
    force += p.force;
    speedSum += p.speed;
    n++;
  }
  if (n === 0) return { forcePerWheel: 0, maxSpeed: 0, wheels: 0, totalForce: 0 };
  return {
    /* 物理层逐轮取 w.force; 这个字段留给 预设车 与 旧调用点 */
    forcePerWheel: force / n,
    maxSpeed: speedSum / n,
    wheels: n,
    totalForce: force,
  };
}
