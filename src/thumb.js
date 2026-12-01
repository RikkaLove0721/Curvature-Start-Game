/* @file src/thumb.js | 预设俯视缩略图 | 见 .agents/MAP.md */
/*
 * 预设的俯视缩略图.
 *
 * 不渲染 3D: 一个 34 像素见方的小方块里再塞一张 three 截图, 代价与收益完全不成比例 ——
 * 要多一个离屏 renderer, 还要为每台预设摆一次相机, 存预设时还要把像素塞进
 * localStorage (一张 png 的 base64 比整份蓝图大几十倍).
 *
 * 蓝图本身就是一堆格坐标, 直接俯视投影就够了: 一眼能看出 车有多长 / 是宽扁还是窄高 /
 * 轮子在四角还是两侧, 这正是玩家在列表里想分辨的东西.
 *
 * 投影规则:
 * - 一格 = 一个单位方块, 只取 x 与 z, y 只用来决定谁盖住谁 (高处的画在上面);
 * - +z 是车头 (与 muzzleFromBlocks 的取法一致), 屏幕 y 向下增大, 所以翻转一下,
 *   让车头朝上 —— 列表里一排车头朝同一个方向才看得出长短;
 * - 长宽按最大边归一, 小的一边居中, 于是方车不会被拉成扁车.
 *
 * 这里只算几何, 不碰 canvas: 纯函数可以在 node 里断言.
 */

import { PARTS } from './parts.js';

/* 认不出的零件 (老版本预设里的废弃种类) 用一个中性灰兜底, 而不是整块不画 */
const FALLBACK_COLOR = 0x8d959d;

/**
 * 把蓝图投影成俯视图.
 *
 * 返回的每个 rect 都在 0~1 的归一化坐标里 (左上角原点), 乘上画布边长就是像素.
 * rects 已按 y 从低到高排好, 顺序画过去就是正确的前后遮挡.
 */
export function planTopDown(bp, opt = {}) {
  const pad = opt.pad === undefined ? 0.07 : opt.pad;
  const cells = [];

  for (const c of bp.values()) {
    const part = PARTS[c.kind];
    cells.push({
      x: c.x,
      y: c.y,
      z: c.z,
      rot: c.rot || 0,
      /* 旗帜的颜色是逐格的, 优先读它 */
      color: (part && c.color) || (part ? part.color : FALLBACK_COLOR),
      wheel: !!(part && part.wheel),
      steer: !!(part && part.steer),
      /* 座椅在零件表里只有名字, 没有布尔标记, 直接认 kind */
      seat: c.kind === 'seat',
    });
  }

  if (cells.length === 0) {
    return { rects: [], cols: 0, rows: 0, side: 1, seatRot: null };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let seatRot = null;
  for (const c of cells) {
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.z < minZ) minZ = c.z;
    if (c.z > maxZ) maxZ = c.z;
    if (c.seat) seatRot = c.rot;
  }

  const cols = maxX - minX + 1;
  const rows = maxZ - minZ + 1;
  /* 用最大边做基准, 小的一边两侧留白: 保住比例 */
  const side = Math.max(cols, rows);
  const inner = 1 - pad * 2;
  const step = inner / side;
  /* 短边居中的偏移, 单位是格 */
  const offX = (side - cols) / 2;
  const offZ = (side - rows) / 2;

  const rects = cells.map((c) => {
    const u = pad + (c.x - minX + offX) * step;
    /* 翻转 z: 车头 (+z) 画在上方 */
    const v = pad + (maxZ - c.z + offZ) * step;
    return {
      u,
      v,
      size: step,
      color: c.color,
      wheel: c.wheel,
      steer: c.steer,
      seat: c.seat,
      rot: c.rot,
      y: c.y,
    };
  });

  /* 高的盖住低的. y 相同时按 z 排, 保证同一层里前后顺序也稳定 */
  rects.sort((a, b) => a.y - b.y || a.v - b.v);

  return { rects, cols, rows, side, seatRot };
}

/* 0xRRGGBB -> #rrggbb */
export function cssColor(hex) {
  return '#' + (hex >>> 0).toString(16).padStart(6, '0');
}

/**
 * 把投影画到 canvas 上.
 *
 * 只用 2D context, 不给 node 用 —— 单测只断言 planTopDown 的几何.
 * 画法: 普通零件画成小方块, 车轮画成圆 (一眼能分出轮子), 座椅上点一个亮块
 * 并用一个小三角指出车头朝向.
 */
export function drawTopDown(ctx, plan, w, h) {
  if (!ctx || !plan) return;
  ctx.clearRect(0, 0, w, h);
  if (plan.rects.length === 0) return;

  const S = Math.min(w, h);
  /* 每块之间留一点缝, 不然相邻同色块糊成一坨, 看不出格数 */
  const gap = Math.max(0.5, S * 0.012);

  for (const r of plan.rects) {
    const x = r.u * w;
    const y = r.v * h;
    const s = r.size * S;
    const fill = cssColor(r.color);
    ctx.fillStyle = fill;

    if (r.wheel) {
      /* 轮子: 内切圆, 留一点边模拟轮毂 */
      ctx.beginPath();
      ctx.arc(x + s / 2, y + s / 2, Math.max(1, s / 2 - gap), 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillRect(x + gap / 2, y + gap / 2, Math.max(1, s - gap), Math.max(1, s - gap));
    }
  }

  /*
   * 座椅: 画成一个指向前方的楔形.
   *
   * 一开始是 亮圆点 + 小三角, 但 34px 的图里一格只有 4.9px,
   * 三角从圆心伸出去才 2px, 缩到屏幕上就是一团糊 —— 实测截图里完全看不出来.
   * 于是改成占满整格的楔形: 底边贴着格子的后沿, 顶点顶到前沿,
   * 整格 4.9px 都用来表达方向, 小图里也能一眼看出车头朝哪。
   */
  const seat = plan.rects.find((r) => r.seat);
  if (seat) {
    const x = seat.u * w;
    const y = seat.v * h;
    const s = seat.size * S;
    const cx = x + s / 2;
    const cy = y + s / 2;
    const dir = [
      [0, -1],
      [-1, 0],
      [0, 1],
      [1, 0],
    ][((seat.rot % 4) + 4) % 4];

    /* 先用浅色铺满整格, 让座椅在白底/深色车架之间有个底 */
    ctx.fillStyle = '#e8eef4';
    ctx.fillRect(x + gap / 2, y + gap / 2, Math.max(1, s - gap), Math.max(1, s - gap));

    /* 楔形: 顶点在前沿中点, 底边是后沿的两角 */
    const fwd = s * 0.46;
    const back = s * 0.4;
    const half = s * 0.36;
    ctx.fillStyle = '#2f74bd';
    ctx.beginPath();
    ctx.moveTo(cx + dir[0] * fwd, cy + dir[1] * fwd);
    ctx.lineTo(cx - dir[0] * back - dir[1] * half, cy - dir[1] * back + dir[0] * half);
    ctx.lineTo(cx - dir[0] * back + dir[1] * half, cy - dir[1] * back - dir[0] * half);
    ctx.closePath();
    ctx.fill();
  }
}

/**
 * 按设备像素比建一张缩略图画布.
 *
 * dpr 不处理的话, 高分屏上 34px 的画布会被摊成 34 个物理像素,
 * 方块边缘全是毛刺 —— 这种小图最显糊.
 */
export function makeThumbCanvas(bp, cssSize = 34) {
  const dpr = typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? Math.min(devicePixelRatio, 3) : 1;
  const canvas = document.createElement('canvas');
  canvas.className = 'thumb';
  canvas.width = Math.round(cssSize * dpr);
  canvas.height = Math.round(cssSize * dpr);
  canvas.style.width = `${cssSize}px`;
  canvas.style.height = `${cssSize}px`;

  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.scale(dpr, dpr);
    /* 缩放之后按 css 尺寸算几何, 于是 pad 与缝宽看起来是一致的 */
    drawTopDown(ctx, planTopDown(bp), cssSize, cssSize);
  }
  return canvas;
}
