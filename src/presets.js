/* @file src/presets.js | 蓝图存档读写 | 见 .agents/MAP.md */
/*
 * 车辆预设的存取.
 *
 * 蓝图本身是一个 Map<"x,y,z", {x,y,z,kind,rot}>, 直接 JSON 会有两个问题:
 * 键重复 (Map 转对象会丢顺序) 与 体积. 这里用自己的紧凑格式:
 *   { name, cells: [[x,y,z,kind,rot,size?,link?], ...] }
 * 一个数组元素就是一块, 顺序无关, 体积比对象形式小一半.
 *
 * 存储用 localStorage. 单文件产物是 file:// 打开的, 但 localStorage 在
 * file:// 下按文件路径隔离, 所以同一台机器上同一个 html 文件的预设是共享的 ——
 * 对 个人开发 + 分享给朋友 这个定位足够了, 不需要后端.
 */
import { createBlueprint, placeCell, normalizeKind } from './parts.js';
import {
  cellKeyOf,
  isAmmoMaker,
  isPowerKind,
  isTrackKind,
  nearestGun,
  normalizeBindings,
} from './power.js';
import { BASIC_FRAMES, frameBlueprint } from './frames.js';

const KEY = 'curvature.presets.v1';

/*
 * 基础框架的固定前缀.
 *
 * 三台框架由代码直接给出, 不依赖玩家有没有存过东西 ——
 * 新安装的游戏打开 车辆界面 就能看见它们, 而不是面对一个空列表.
 * 前缀让它们与玩家自己存的 p<时间戳> 分得开, 清列表时也能一眼认出.
 */
export const BUILTIN_PREFIX = 'curvature.frame.';

export function isBuiltinPreset(p) {
  if (!p) return false;
  return p.builtin === true || String(p.id || '').startsWith(BUILTIN_PREFIX);
}

/*
 * 三台基础框架的预设形态.
 *
 * 每次现算一遍蓝图再打包: 框架是代码里的常量, 玩家改的是 载入之后 的那份副本,
 * 于是这里永远给出最新版本的骨架, 不会被某次误改带偏.
 */
export function builtinPresets() {
  return BASIC_FRAMES.map((f) => {
    const pack = packBlueprint(frameBlueprint(f.id));
    return {
      id: `${BUILTIN_PREFIX}${f.id}`,
      name: f.name,
      tagline: f.tagline,
      hint: f.hint,
      tier: f.tier,
      builtin: true,
      cells: pack.cells,
      updatedAt: 0,
    };
  });
}

/*
 * 玩家列表 + 基础框架.
 *
 * 存档里可能残留旧版框架 (玩家以前把内置预设一起存进去了), 这里按 id 剔掉,
 * 只保留代码给的那一份. 顺序上框架在前: 新玩家第一眼看到的就是三个能开的起点.
 */
export function withBuiltinPresets(list) {
  const user = (list || []).filter((p) => p && !isBuiltinPreset(p));
  return [...builtinPresets(), ...user];
}

function hasStorage() {
  try {
    return typeof localStorage !== 'undefined';
  } catch {
    /* 隐私模式或某些 file:// 场景下访问会抛 */
    return false;
  }
}

/*
 * 蓝图 -> 紧凑格式.
 *
 * 每格至少五个字段 [x, y, z, kind, rot], 之后按需追加:
 *   第五位 size  只有车轮有
 *   第六位 link  只有动力组与引擎、以及履带 有: 引擎写自己的编号,
 *                动力组物品与履带格写 挂的编号 (null 表示 有意不配对.
 *                老存档没有这一位, 读到就是 未知/兼容)
 *   第七位 gun   只有制弹机有: 它喂的那门炮的格键 ("x,y,z"), null 表示不喂
 *
 * link 必须显式写 null, 不能省略: 省略就与 老存档 分不出来了 ——
 * 而这两者的处理方式完全相反 (老的自动补配对, 新的保持未配对).
 */
export function packBlueprint(bp) {
  const cells = [];
  for (const c of bp.values()) {
    const row = [c.x, c.y, c.z, c.kind, c.rot || 0];
    if (c.size) row.push(c.size);
    if (c.kind === 'engine') {
      if (row.length < 6) row.push(null);
      row.push(c.eid || null);
    } else if (isPowerKind(c.kind) || isTrackKind(c.kind)) {
      if (row.length < 6) row.push(null);
      row.push(c.bind || null);
    } else if (isAmmoMaker(c.kind)) {
      if (row.length < 6) row.push(null);
      /* 制弹机不挂引擎, 第六位只用来占位, 供弹线在第七位 */
      row.push(null);
      row.push(c.gunPair || null);
    }
    cells.push(row);
  }
  return { cells };
}

/*
 * 紧凑格式 -> 蓝图.
 *
 * 这里要同时兼容三种历史:
 * - 车轮旧键 (driveS / steerM …) 归一成 新键 + 尺寸;
 * - 没有 link 位的旧车: 动力组物品一律 未配对, 最后由 normalizeBindings
 *   补挂到第一台引擎上 (否则玩家打开旧车会发现炮全哑了);
 * - 有 link 位的新车: 照存档恢复, null 就是 null, 不替玩家做主.
 */
export function unpackBlueprint(data) {
  const bp = createBlueprint();
  const rows = data.cells || [];

  for (const cell of rows) {
    const [x, y, z, rawKind, rot, size] = cell;
    const norm = normalizeKind(rawKind);
    if (!norm.kind) continue;
    placeCell(bp, x, y, z, norm.kind, rot || 0, size || norm.size);
  }

  /*
   * 第二遍: 把编号与配对照存档写回去.
   *
   * 引擎的 eid 在 placeCell 里已经按插入顺序分好了 (1,2,3…),
   * 但存档里的编号可能带空洞 (删过引擎). 这里直接写存档值:
   * 编号唯一性由打包时保证 (每台引擎一个号), 于是不会撞号.
   */
  const engineCellsInOrder = [];
  for (const r of rows) {
    const c = bp.get(`${r[0]},${r[1]},${r[2]}`);
    if (c && c.kind === 'engine') engineCellsInOrder.push({ cell: c, saved: r[6] });
  }
  let sameOrder = true;
  engineCellsInOrder.forEach((e, i) => {
    const want = typeof e.saved === 'number' && e.saved > 0 ? e.saved : i + 1;
    if (want !== i + 1) sameOrder = false;
    e.cell.eid = want;
  });
  /* 存档里的编号若不是 1..n 的排列 (坏档 / 手改), 重新编号 */
  if (!sameOrder) {
    const used = new Set();
    engineCellsInOrder.forEach((e, i) => {
      let id = e.cell.eid;
      if (!id || used.has(id)) id = i + 1;
      while (used.has(id)) id++;
      e.cell.eid = id;
      used.add(id);
    });
  }

  let anyLink = false;
  for (const r of rows) {
    const c = bp.get(`${r[0]},${r[1]},${r[2]}`);
    if (!c || !(isPowerKind(c.kind) || isTrackKind(c.kind))) continue;
    if (r.length < 7) continue;
    anyLink = true;
    const link = r[6];
    c.bind = typeof link === 'number' && link > 0 ? link : null;
  }

  /*
   * 旧存档没有任何 link 位 → 全部自动挂到第一台引擎.
   * 新车 (哪怕全是 null) 不自动补 —— 那是玩家自己的接线决定.
   */
  if (!anyLink) normalizeBindings(bp);

  /*
   * 制弹机的供弹线.
   *
   * 第七位是新加的: 老存档没有这一位, 读到就是 undefined. 那时按 最近的一门炮
   * 补一条 —— 0.21 的编译期本来就是这么配的, 补出来的结果与它一致.
   * 有这一位就照存档恢复, null 就是 玩家自己解开的, 不替他做主.
   */
  let anyGunLink = false;
  for (const r of rows) {
    const c = bp.get(`${r[0]},${r[1]},${r[2]}`);
    if (!c || !isAmmoMaker(c.kind)) continue;
    if (r.length < 8) continue;
    anyGunLink = true;
    c.gunPair = typeof r[7] === 'string' ? r[7] : null;
  }
  if (!anyGunLink) {
    for (const [, c] of bp) {
      if (!isAmmoMaker(c.kind)) continue;
      const g = nearestGun(bp, c);
      c.gunPair = g ? cellKeyOf(g) : null;
    }
  }

  return bp;
}

/*
 * 读全部预设. 返回 [{ id, name, cells, updatedAt }].
 * 解析失败不抛: 一条坏记录不该让整个预设列表变成空的.
 */
export function loadPresets() {
  if (!hasStorage()) return [];
  let raw = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((p) => p && typeof p.name === 'string' && Array.isArray(p.cells));
  } catch {
    return [];
  }
}

export function savePresets(list) {
  if (!hasStorage()) return false;
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

/*
 * 新增一条预设.
 *
 * id 用时间戳 + 随机后缀: 玩家可能连点两次 保存, 同一毫秒也会撞.
 * 名字去重不在这里做 —— 重名是允许的 (玩家可能就想存三个 一号车),
 * 界面靠 id 区分, 不靠名字.
 */
export function addPreset(list, name, bp) {
  const pack = packBlueprint(bp);
  const item = {
    id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: name || '未命名',
    cells: pack.cells,
    updatedAt: Date.now(),
  };
  return [...list, item];
}

/* 覆盖保存: 名字与内容一起换, id 不变 */
export function updatePreset(list, id, patch) {
  return list.map((p) => {
    if (p.id !== id) return p;
    const next = { ...p, ...patch, updatedAt: Date.now() };
    if (patch.bp) {
      next.cells = packBlueprint(patch.bp).cells;
      delete next.bp;
    }
    return next;
  });
}

export function removePreset(list, id) {
  return list.filter((p) => p.id !== id);
}

export function getPreset(list, id) {
  return list.find((p) => p.id === id) || null;
}

/* ============================================================
 * 出战车辆
 *
 * 一台, 且只有一台. 它是 真正开出去的那台车, 也是玩家随手改车的工作区:
 * 在车库里动一块方块, 改的就是它, 不需要 保存 就已经生效.
 *
 * 预设因此回到它本来的位置: 快照. 载入预设 = 把快照铺到工作区上;
 * 存为预设 = 把工作区拍一张快照; 覆盖预设 = 用工作区盖掉那张快照.
 * 这条分工是这一版换掉 默认车辆 的原因: 旧模型里 改车 会顶掉预设,
 * 于是玩家想试试一个零件就得先复制一台车.
 * ============================================================ */

const DEPLOY_KEY = 'curvature.deployed.v1';

/*
 * 预设 -> 出战车辆的形态.
 *
 * from 记着 这台是从哪张快照来的. 有了它, 列表才能分出
 *   from 相同且内容相同  → 就是这张预设 (出战中)
 *   from 相同但内容不同  → 从这张改出来的 (已改)
 * 没有 from 就是玩家从零拼的, 列表里不会有任何一行被点亮.
 */
export function deployedFromPreset(p) {
  if (!p) return null;
  return {
    name: p.name || '出战车',
    from: p.id || null,
    cells: (p.cells || []).map((r) => r.slice()),
    updatedAt: Date.now(),
  };
}

/*
 * 两份 cells 是不是同一台车.
 *
 * 不能直接 JSON.stringify 比, 也不能逐位比数组:
 *   - 打包顺序跟着 Map 的插入顺序走, 删一块再放回去内容一样而顺序不同;
 *   - 老预设只存五个字段 [x,y,z,kind,rot], 新车会多出 size / link / gun 位,
 *     字段数不同但同一台车, 逐位比会把 出战中 误判成 已改.
 * 于是两边都还原成蓝图再比: 坐标集, 零件, 朝向, 轮径, 接线, 供弹线.
 * 引擎编号 (eid) 不参与: 删一台再补一台, 号码会变而车没变.
 */
export function sameCells(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  const A = unpackBlueprint({ cells: a });
  const B = unpackBlueprint({ cells: b });
  if (A.size !== B.size) return false;
  for (const [key, c] of A) {
    const d = B.get(key);
    if (!d) return false;
    if (c.kind !== d.kind) return false;
    if ((c.rot || 0) !== (d.rot || 0)) return false;
    if ((c.size || null) !== (d.size || null)) return false;
    if ((c.bind || null) !== (d.bind || null)) return false;
    if ((c.gunPair || null) !== (d.gunPair || null)) return false;
  }
  return true;
}

export function loadDeployed() {
  if (!hasStorage()) return null;
  let raw = null;
  try {
    raw = localStorage.getItem(DEPLOY_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const d = JSON.parse(raw);
    if (!d || !Array.isArray(d.cells)) return null;
    return {
      name: typeof d.name === 'string' && d.name ? d.name : '出战车',
      from: typeof d.from === 'string' ? d.from : null,
      cells: d.cells.filter((r) => Array.isArray(r) && r.length >= 4),
      updatedAt: Number(d.updatedAt) || 0,
    };
  } catch {
    return null;
  }
}

export function saveDeployed(d) {
  if (!hasStorage() || !d) return false;
  try {
    localStorage.setItem(DEPLOY_KEY, JSON.stringify({
      name: d.name || '出战车',
      from: d.from || null,
      cells: d.cells || [],
      updatedAt: Date.now(),
    }));
    return true;
  } catch {
    return false;
  }
}
