/* @file src/models.js | 程序化建模 | 见 .agents/MAP.md */
/*
 * 建模.
 *
 * 一个方块在视觉上不再是 一个立方体, 而是 一组几何. 物理层不参与这里的变化:
 * 碰撞体仍然是标准的一格立方, 这里只决定 这一格长什么样.
 *
 * 三条约定:
 * 1. 几何按 种类 缓存. 二十块车架共用一份合并后的几何, 只是各自的材质不同.
 * 2. 身体材质每个方块一份, 因为受损要单独变色. 细节材质共享, 细节不需要变色.
 * 3. 所有几何都以 一格 = 0.5 米 为基准建好, 预设车那种非标准尺寸走通用分支.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { tex, texRepeat } from './textures.js';
import { CELL } from './parts.js';

/* ---------- 几何拼装小工具 ---------- */

function box(w, h, d, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx || ry || rz) {
    g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  }
  g.translate(x, y, z);
  return g;
}

function cyl(rt, rb, h, seg, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, open = false) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg, 1, open);
  if (rx || ry || rz) {
    g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  }
  g.translate(x, y, z);
  return g;
}

function merge(list) {
  if (!list || list.length === 0) return null;
  return list.length === 1 ? list[0] : mergeGeometries(list, false);
}

/* 非标准尺寸的方块按体积放大贴图, 否则三米长的车身上一颗铆钉会被拉成一条线 */
function scaleUV(g, s) {
  const uv = g.attributes.uv;
  if (!uv) return g;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * s, uv.getY(i) * s);
  }
  uv.needsUpdate = true;
  return g;
}

/* ---------- 各零件的几何 ---------- */

/*
 * 车架: 锻铁支架.
 *
 * 这是这一轮改动里最影响观感的一处. 原来的车架是一整块蓝色方块,
 * 于是 车架 这个零件在场上没有任何辨识度 —— 它和装甲看起来完全一样.
 * 换成 四根立柱 加 八根横梁 加 两道斜撑 之后, 它一眼就是一段脚手架,
 * 而且方块之间出现缝隙, 整车不再是一坨实心体.
 */
function buildFrame() {
  const S = CELL;
  const t = 0.052;
  const h = S / 2 - t / 2;
  const body = [];

  for (const x of [h, -h]) {
    for (const z of [h, -h]) body.push(box(t, S, t, x, 0, z));
  }
  for (const y of [h, -h]) {
    for (const z of [h, -h]) body.push(box(S, t, t, 0, y, z));
    for (const x of [h, -h]) body.push(box(t, t, S, x, y, 0));
  }

  /* 斜撑只加在前后两面, 四面都加会密到看不清结构 */
  const diag = Math.hypot(S, S) * 0.96;
  const a = Math.atan2(S, S);
  body.push(box(t * 0.82, diag, t * 0.82, 0, 0, h, 0, 0, a));
  body.push(box(t * 0.82, diag, t * 0.82, 0, 0, -h, 0, 0, -a));

  return { body };
}

/* 装甲: 实心板加一点侧肋与铆钉, 重量感靠厚度差 */
function buildHull() {
  const S = CELL;
  const body = [box(S, S, S)];
  for (const x of [S / 2, -S / 2]) {
    body.push(box(0.016, S * 0.84, 0.07, x, 0, 0));
    body.push(box(0.016, S * 0.84, 0.07, x, 0, 0.14));
  }
  const detail = [box(S * 1.005, 0.04, S * 1.005, 0, S / 2 - 0.01, 0)];
  for (const x of [S * 0.31, -S * 0.31]) {
    for (const z of [S * 0.31, -S * 0.31]) {
      detail.push(cyl(0.027, 0.027, 0.026, 8, x, S / 2 + 0.012, z));
    }
  }
  return { body, detail, detailMat: 'dark' };
}

/*
 * 轻装甲.
 *
 * 一块 收进去一点 的薄板: 四边留缝, 顶面只有两条加强肋.
 * 于是从外面看它 明显比中甲薄, 玩家不用读数值就知道这一格更轻.
 */
function buildHullLight() {
  const S = CELL;
  const body = [box(S * 0.86, S * 0.86, S * 0.9)];
  const detail = [
    box(S * 0.9, 0.02, S * 0.12, 0, S * 0.43, 0),
    box(S * 0.9, 0.02, S * 0.12, 0, S * 0.43, 0.16),
    box(S * 0.9, 0.02, S * 0.12, 0, S * 0.43, -0.16),
  ];
  return { body, detail, detailMat: 'dark' };
}

/*
 * 重装甲.
 *
 * 一整块厚铸件, 四面各压一条加强板, 顶面一圈螺栓.
 * 轮廓上它比中甲 胖 一圈, 于是 重装车 在场上是一眼能认出来的那种钝.
 */
function buildHullHeavy() {
  const S = CELL;
  const body = [
    box(S * 0.99, S * 0.99, S * 0.99),
    box(S * 1.04, S * 0.72, S * 0.1, 0, 0, 0),
  ];
  const detail = [
    box(S * 1.05, 0.05, S * 1.05, 0, -S / 2 + 0.02, 0),
    box(0.06, S * 0.9, S * 1.02, S / 2 - 0.01, 0, 0),
    box(0.06, S * 0.9, S * 1.02, -S / 2 + 0.01, 0, 0),
  ];
  for (const x of [S * 0.34, -S * 0.34]) {
    for (const z of [S * 0.34, -S * 0.34]) {
      detail.push(cyl(0.032, 0.032, 0.03, 8, x, S / 2 + 0.014, z));
    }
  }
  return { body, detail, detailMat: 'dark' };
}


/* 配重: 铸铁块加两道压板, 深色, 一看就沉 */
function buildWeight() {
  const S = CELL;
  const body = [box(S * 0.94, S * 0.94, S * 0.94)];
  const detail = [];
  for (const z of [0.11, -0.11]) {
    detail.push(box(S * 0.99, 0.05, 0.07, 0, S / 2 - 0.018, z));
  }
  detail.push(box(S * 0.99, 0.03, 0.05, 0, -S / 2 + 0.01, 0));
  return { body, detail, detailMat: 'dark' };
}

/*
 * 引擎: 底座 加 缸体 加 散热片 加 两根排气.
 * 依然只占一格, 但比一个橙色方块多出四五个可辨认的部件.
 */
function buildEngine() {
  const body = [
    box(0.46, 0.24, 0.46, 0, -0.115, 0),
    box(0.30, 0.20, 0.32, 0, 0.035, -0.02),
  ];
  const detail = [];
  for (const y of [-0.03, 0.02, 0.07, 0.12]) {
    detail.push(box(0.35, 0.018, 0.30, 0, y, -0.02));
  }
  /* 排气竖管, 从缸体后侧伸出来 */
  for (const x of [0.15, -0.15]) {
    detail.push(cyl(0.031, 0.036, 0.22, 8, x, 0.11, -0.15));
    detail.push(cyl(0.04, 0.04, 0.03, 8, x, 0.225, -0.15));
  }
  /* 空滤 */
  detail.push(cyl(0.075, 0.075, 0.09, 12, 0, 0.15, 0.10));
  return { body, detail, detailMat: 'iron' };
}

/* 油箱: 横躺的圆桶 加 三道箍带 加 加油口 */
function buildTank() {
  const body = [cyl(0.183, 0.183, 0.44, 18, 0, 0.02, 0, Math.PI / 2)];
  const detail = [];
  for (const z of [0.15, 0, -0.15]) {
    detail.push(cyl(0.193, 0.193, 0.032, 18, 0, 0.02, z, Math.PI / 2, 0, 0, true));
  }
  detail.push(cyl(0.05, 0.05, 0.055, 10, 0, 0.205, 0.05));
  detail.push(box(0.44, 0.05, 0.07, 0, -0.14, 0));
  return { body, detail, detailMat: 'iron' };
}

/* 火炮: 炮座 加 炮塔 加 炮管. 炮管末端必须落在 muzzle 上, 否则炮口是假的 */
/*
 * 炮.
 *
 * 一根光溜溜的细管子看不出是炮, 加上 后座套筒 / 炮盾 / 双节制退器 之后,
 * 轮廓才有"这是一门炮"的形状, 远处看也能从车架上认出来.
 *
 * 炮管末端必须正好落在 z = 0.57: 炮口位置由 muzzleFromBlocks 按 0.57 算,
 * 差一点就会出现 火光从炮管里面冒出来 或者 火光飘在管子前面 的情况.
 */
function buildGun() {
  const body = [
    box(0.46, 0.28, 0.46, 0, -0.10, 0),
    box(0.32, 0.20, 0.32, 0, 0.07, -0.05),
  ];
  const detail = [
    /* 炮管: z 从 -0.14 到 0.56 */
    cyl(0.055, 0.062, 0.70, 14, 0, 0.085, 0.21, Math.PI / 2),
    /* 后座套筒, 让炮根有粗细变化而不是一根等径的棍 */
    cyl(0.078, 0.078, 0.20, 12, 0, 0.085, 0.02, Math.PI / 2),
    /* 制退器: 两节圆环, 末端收到 0.57 */
    cyl(0.086, 0.086, 0.05, 12, 0, 0.085, 0.50, Math.PI / 2),
    cyl(0.09, 0.09, 0.045, 12, 0, 0.085, 0.5475, Math.PI / 2),
    /* 炮盾 */
    box(0.36, 0.22, 0.05, 0, 0.06, 0.115),
    /* 炮尾 */
    box(0.30, 0.22, 0.14, 0, 0.055, -0.20),
  ];
  return { body, detail, detailMat: 'gun' };
}

/*
 * 木支架.
 *
 * 结构与铁支架同源, 但只有四根立柱加四道横梁, 没有斜撑, 截面也更细.
 * 一眼看过去应该比铁架 空 —— 因为它本来就是拿重量换强度的那一边.
 */
function buildWoodFrame() {
  const S = CELL;
  const t = 0.044;
  const h = S / 2 - t / 2;
  const body = [];

  for (const x of [h, -h]) {
    for (const z of [h, -h]) body.push(box(t, S, t, x, 0, z));
  }
  for (const y of [h, -h]) {
    for (const z of [h, -h]) body.push(box(S, t, t, 0, y, z));
    for (const x of [h, -h]) body.push(box(t, t, S, x, y, 0));
  }

  return { body };
}

/*
 * 铁刺.
 *
 * 一块底座加九根锥刺: 五根朝前, 四根朝斜下. 朝前的那几根是真正结算伤害的,
 * 斜下的几根只是让这块零件从任何角度看都带刺, 不至于像一块普通装甲.
 */
function buildSpike() {
  const S = CELL;
  const body = [box(S * 0.9, S * 0.9, S * 0.36, 0, 0, -0.06)];

  const detail = [];
  /* 朝前: 圆柱收成尖, 轴沿 Z */
  for (const x of [-0.16, 0, 0.16]) {
    for (const y of [-0.13, 0.13]) {
      detail.push(cyl(0.004, 0.036, 0.26, 7, x, y, 0.24, Math.PI / 2));
    }
  }
  /* 朝斜下: 四根, 让侧面与地面方向也有轮廓 */
  for (const s of [1, -1]) {
    detail.push(cyl(0.004, 0.03, 0.2, 6, s * 0.2, -0.06, 0.06, Math.PI / 2, 0, s * 0.6));
  }
  return { body, detail, detailMat: 'gun' };
}

/*
 * 炸弹炮.
 *
 * 与火炮的区别必须一眼看出来: 管更短更粗, 口更大, 侧面挂一个弹鼓.
 * 管子末端同样收到 z = 0.57, 否则炮口特效会飘在管口前面.
 */
function buildMortar() {
  const body = [
    box(0.48, 0.32, 0.46, 0, -0.09, 0),
    box(0.36, 0.24, 0.34, 0, 0.10, -0.04),
  ];
  const detail = [
    /* 粗短炮管: 半径 0.088, z 从 -0.10 到 0.52 */
    cyl(0.088, 0.094, 0.62, 16, 0, 0.10, 0.21, Math.PI / 2),
    /* 炮口加强环 */
    cyl(0.104, 0.104, 0.07, 16, 0, 0.10, 0.535, Math.PI / 2),
    /* 弹鼓: 挂在左侧, 一眼能认出是 炸弹炮 */
    cyl(0.13, 0.13, 0.12, 14, -0.20, 0.02, -0.05, 0, 0, Math.PI / 2),
    /* 炮盾 */
    box(0.40, 0.26, 0.05, 0, 0.07, 0.10),
    /* 炮尾 */
    box(0.32, 0.24, 0.16, 0, 0.06, -0.20),
  ];
  return { body, detail, detailMat: 'gun' };
}

/*
 * 机枪.
 *
 * 细长的管, 一圈散热套, 侧面一个弹箱, 前面两根支架.
 * 它是三种炮里体积最小的一个, 从轮廓上就该像 一根管 而不是 一门炮.
 */
function buildMg() {
  const body = [box(0.34, 0.26, 0.40, 0, -0.10, -0.04)];
  const detail = [
    /* 枪管: 半径 0.026, z 从 -0.06 到 0.56 */
    cyl(0.026, 0.03, 0.62, 10, 0, 0.09, 0.25, Math.PI / 2),
    /* 散热套 */
    cyl(0.046, 0.046, 0.26, 12, 0, 0.09, 0.16, Math.PI / 2),
    /* 消焰器 */
    cyl(0.038, 0.042, 0.06, 10, 0, 0.09, 0.535, Math.PI / 2),
    /* 弹箱, 挂在右侧 */
    box(0.14, 0.16, 0.2, 0.19, 0.04, -0.06),
    /* 两脚架 */
    box(0.02, 0.2, 0.02, 0.13, -0.14, 0.22, 0, 0, 0.32),
    box(0.02, 0.2, 0.02, -0.13, -0.14, 0.22, 0, 0, -0.32),
  ];
  return { body, detail, detailMat: 'gun' };
}

/*
 * 座椅.
 *
 * 一把焊在车架上的椅子: 座垫 + 靠背 + 两根扶手段.
 * 它必须一眼就看出 这是给人坐的, 因为它是整台车的方向源 ——
 * 玩家要能一眼找到自己的座位, 并且看出它朝哪边.
 *
 * 靠背放在 -Z 一侧 (背面), 于是 椅子朝向 = +Z, 与 rot 0 的约定一致.
 * 靠背明显高于座垫, 从俯视图也能看出朝向.
 */
function buildSeat() {
  const body = [
    /* 座垫: 略薄, 落在格子的下半部, 人坐上去正好 */
    box(0.40, 0.09, 0.40, 0, -0.10, 0.02),
    /* 靠背: 朝 -Z 一侧, 高到人的腰 */
    box(0.40, 0.34, 0.07, 0, 0.03, -0.17),
  ];
  const detail = [
    /* 扶手: 两侧各一条, 让椅子像椅子 */
    box(0.05, 0.05, 0.30, 0.19, -0.03, 0.02),
    box(0.05, 0.05, 0.30, -0.19, -0.03, 0.02),
    /* 底座: 把椅子交代到格底, 否则座垫看起来是浮着的 */
    box(0.30, 0.05, 0.12, 0, -0.21, 0.02),
  ];
  return { body, detail, detailMat: 'iron' };
}

/* 预设车那种非标准长宽的方块: 一个板子加一圈包边 */
function buildGeneric(w, h, d) {
  const s = Math.max(w, h, d) / CELL;
  const body = [scaleUV(box(w, h, d), Math.max(0.6, s * 0.75))];
  const detail = [box(w * 1.008, Math.max(0.02, h * 0.09), d * 1.008, 0, h / 2 - h * 0.02, 0)];
  return { body, detail, detailMat: 'dark' };
}

/*
 * 旗帜: 一根短杆 + 一面布.
 *
 * 布要飘, 所以它不能并进 body —— 并进去之后就是一个静态 mesh, 顶点再也拿不到.
 * 这里单独用细分过的 PlaneGeometry, 由场景层每帧按时间改顶点.
 * 杆子偏在一侧, 布向 +Z 展开: 车头朝前时旗面正对侧面, 车库里一眼能看见.
 */
function buildFlag() {
  const body = [cyl(0.020, 0.024, 1.52, 6, -0.21, 0.26, 0)];
  const detail = [
    /* 杆顶小球: 没有它旗杆看起来像根断掉的天线 */
    new THREE.SphereGeometry(0.036, 8, 6).translate(-0.21, 1.03, 0),
  ];
  return { body, detail, detailMat: 'iron', cloth: true };
}

/*
 * 防弹窗: 一圈窄框 + 中间一块很薄的玻璃.
 *
 * 不把整格做成玻璃: 那样从外面看就是一块悬空的蓝片, 读不出 窗.
 * 框用 body 的材质(跟方块同色), 玻璃单独一块, 用透明材质.
 */
function buildGlass() {
  const body = [
    box(0.5, 0.06, 0.5, 0, 0.22, 0),
    box(0.5, 0.06, 0.5, 0, -0.22, 0),
    box(0.06, 0.5, 0.5, 0.22, 0, 0),
    box(0.06, 0.5, 0.5, -0.22, 0, 0),
  ];
  const detail = [box(0.38, 0.38, 0.02, 0, 0, 0)];
  return { body, detail, detailMat: 'glass', glass: true };
}

/*
 * 火枪: 一根粗短的喷管, 前端喇叭口.
 * 与火炮的区别一眼可辨: 炮是细长管, 火枪是短粗的一截, 口部张开.
 *
 * 它现在是红色的: 主色由零件表给, 细节件用 ember (烧红过的铁) ——
 * 于是它即便在黑车架上也能被一眼认成 那根会喷火的东西.
 */
function buildFlamer() {
  const body = [
    cyl(0.075, 0.09, 0.34, 10, 0, 0, 0.16, Math.PI / 2, 0, 0),
    /* 后部燃料罐 */
    cyl(0.10, 0.10, 0.18, 10, 0, 0, -0.10, Math.PI / 2, 0, 0),
  ];
  const detail = [
    /* 喇叭口: open 端才看得出是喷口 */
    cyl(0.13, 0.075, 0.10, 12, 0, 0, 0.34, Math.PI / 2, 0, 0, true),
    box(0.03, 0.03, 0.08, 0, 0.10, 0.30),
    /* 点火嘴: 喇叭口下方一小段, 让 火是从这里出来的 */
    cyl(0.022, 0.022, 0.06, 8, 0, -0.06, 0.36, Math.PI / 2),
  ];
  return { body, detail, detailMat: 'ember' };
}

/*
 * 火箭喷射器.
 *
 * 与推进器的区别靠 姿态 说清: 推进器是横着的喷管, 喷射器是竖着的一节,
 * 喷口朝下, 上面顶着一只小气瓶. 于是 装反了 或者 装在侧面 都能一眼看出.
 *
 * 喷口收到格子下沿以下一点点: 它本来就该是 从车底往下喷 的东西.
 */
function buildThruster() {
  const body = [
    cyl(0.09, 0.10, 0.26, 12, 0, 0.04, 0),
    /* 上部的气瓶: 让它在竖向上有重量感 */
    cyl(0.075, 0.075, 0.12, 12, 0, 0.20, 0),
  ];
  const detail = [
    /* 向下的喇叭口 */
    cyl(0.14, 0.085, 0.10, 14, 0, -0.14, 0, 0, 0, 0, true),
    /* 四根支架: 从喷管接到格子四角, 说明它是 焊在车底 的 */
    box(0.03, 0.03, 0.34, 0.14, 0.02, 0),
    box(0.03, 0.03, 0.34, -0.14, 0.02, 0),
    box(0.34, 0.03, 0.03, 0, 0.02, 0.14),
    box(0.34, 0.03, 0.03, 0, 0.02, -0.14),
  ];
  return { body, detail, detailMat: 'iron' };
}

/*
 * 气炮.
 *
 * 一门 只有口径 没有弹头 的炮: 短粗的筒, 前端一只大喇叭, 后面一只气瓶.
 * 喇叭越大, 玩家越容易读出 这一发是 吹 出去的 而不是 打 出去的.
 */
function buildAir() {
  const body = [
    box(0.44, 0.30, 0.42, 0, -0.08, -0.02),
    /* 储气瓶: 横着贴在炮身下 */
    cyl(0.095, 0.095, 0.34, 12, 0, -0.16, -0.04, Math.PI / 2),
  ];
  const detail = [
    cyl(0.10, 0.085, 0.30, 14, 0, 0.06, 0.22, Math.PI / 2),
    /* 大喇叭口 */
    cyl(0.19, 0.10, 0.14, 16, 0, 0.06, 0.42, Math.PI / 2, 0, 0, true),
    /* 压力表 */
    cyl(0.055, 0.055, 0.03, 12, 0.14, 0.02, 0.10),
    /* 抱箍 */
    box(0.26, 0.03, 0.05, 0, 0.14, 0.20),
  ];
  return { body, detail, detailMat: 'iron' };
}

/*
 * 电磁炮.
 *
 * 一门 一圈一圈线圈 的炮: 三道环箍套在长管上, 后面一只电容罐.
 * 环箍是它的识别特征 —— 从任何角度看过去都能数出那几圈.
 */
function buildEmp() {
  const body = [
    box(0.42, 0.28, 0.40, 0, -0.09, -0.06),
    /* 电容罐: 竖着立在炮尾 */
    cyl(0.10, 0.10, 0.28, 12, 0, 0.10, -0.20),
  ];
  const detail = [
    cyl(0.048, 0.052, 0.72, 12, 0, 0.07, 0.20, Math.PI / 2),
    /* 三道线圈 */
    cyl(0.10, 0.10, 0.05, 14, 0, 0.07, 0.10, Math.PI / 2),
    cyl(0.10, 0.10, 0.05, 14, 0, 0.07, 0.28, Math.PI / 2),
    cyl(0.10, 0.10, 0.05, 14, 0, 0.07, 0.46, Math.PI / 2),
    /* 炮口的叉形电极: 两根细杆, 中间空着 */
    box(0.02, 0.02, 0.10, 0.05, 0.13, 0.54),
    box(0.02, 0.02, 0.10, -0.05, 0.13, 0.54),
  ];
  return { body, detail, detailMat: 'iron' };
}

/*
 * 高射炮.
 *
 * 出厂 45 度朝上, 所以模型本身就把管子做成斜的:
 * 一根细长管从后下方的炮尾斜指前上方, 炮口抬到格子之外.
 *
 * 建模里角度与 guns.aa.elevBase 是同一个 45 度. 如果只改数据不改模型,
 * 玩家会看到 一根平管 打出一条高抛物线 —— 那种不一致比不准更难受.
 */
function buildAa() {
  const A = Math.PI / 4;
  const body = [
    box(0.46, 0.26, 0.44, 0, -0.14, -0.02),
    /* 斜置的炮架 */
    box(0.22, 0.22, 0.30, 0, 0.00, -0.04, -A * 0.4),
  ];
  const detail = [
    /* 炮管: 沿 +Z 抬起 45 度 */
    cyl(0.045, 0.05, 0.72, 12, 0, 0.02, 0.20, -A, 0, 0),
    /* 炮口制退器 */
    cyl(0.062, 0.062, 0.07, 12, 0, 0.02 + Math.sin(A) * 0.55, 0.20 + Math.cos(A) * 0.55, -A),
    /* 复进簧套 */
    cyl(0.075, 0.075, 0.18, 12, 0, 0.02 + Math.sin(A) * 0.06, 0.20 + Math.cos(A) * 0.06, -A),
    /* 两根驻锄: 打高角度时要靠它们把后坐压进车里 */
    box(0.03, 0.03, 0.26, 0.18, -0.12, -0.16, -0.5),
    box(0.03, 0.03, 0.26, -0.18, -0.12, -0.16, -0.5),
  ];
  return { body, detail, detailMat: 'gun' };
}

/*
 * 激光炮.
 *
 * 一只方箱 加 一根短粗的发射管 加 前端一枚晶体.
 * 晶体用 glass 材质: 它该看起来像一块 会发光的玻璃, 而不是又一段钢管.
 */
function buildLaser() {
  const body = [
    box(0.44, 0.34, 0.42, 0, -0.06, -0.02),
    box(0.20, 0.20, 0.14, 0, 0.10, -0.16),
  ];
  const detail = [
    /* 发射管 */
    cyl(0.085, 0.085, 0.28, 14, 0, 0.08, 0.24, Math.PI / 2),
    /* 前端晶体: 略微外露的一小节 */
    cyl(0.10, 0.075, 0.10, 14, 0, 0.08, 0.42, Math.PI / 2),
    /* 散热片: 三片竖着贴在炮身两侧 */
    box(0.5, 0.02, 0.10, 0, 0.14, 0.02),
    box(0.5, 0.02, 0.10, 0, 0.14, 0.14),
    box(0.5, 0.02, 0.10, 0, 0.14, -0.10),
  ];
  return { body, detail, detailMat: 'glass' };
}

/*
 * 烟雾器.
 *
 * 一只横躺的罐子, 前端一圈出烟孔, 后面一台小风机.
 * 出烟孔用一圈短柱表示 —— 它该看起来像 会从正面喷出来 的东西.
 */
function buildSmoke() {
  const body = [
    cyl(0.13, 0.13, 0.36, 14, 0, -0.02, -0.04, Math.PI / 2),
    box(0.34, 0.22, 0.30, 0, -0.12, -0.06),
  ];
  const detail = [
    /* 出烟盘 */
    cyl(0.155, 0.155, 0.04, 16, 0, -0.02, 0.16, Math.PI / 2),
    /* 一圈孔 */
    cyl(0.026, 0.026, 0.05, 8, 0, 0.10, 0.17, Math.PI / 2),
    cyl(0.026, 0.026, 0.05, 8, 0, -0.14, 0.17, Math.PI / 2),
    cyl(0.026, 0.026, 0.05, 8, 0.10, -0.02, 0.17, Math.PI / 2),
    cyl(0.026, 0.026, 0.05, 8, -0.10, -0.02, 0.17, Math.PI / 2),
    /* 风机 */
    cyl(0.07, 0.07, 0.04, 14, 0.20, -0.02, -0.06, 0, 0, Math.PI / 2),
  ];
  return { body, detail, detailMat: 'iron' };
}

/*
 * 电子护盾.
 *
 * 一台 发射器: 底座 加 三根立柱 加 顶上的一枚蓝色发射环.
 * 它是唯一 用颜色而不是形状 表达功能 的零件 —— 蓝环与场上的蓝罩 是同一个蓝.
 */
function buildShield() {
  const body = [
    box(0.40, 0.24, 0.40, 0, -0.14, 0),
    /* 中柱 */
    cyl(0.07, 0.07, 0.22, 12, 0, 0.06, 0),
  ];
  const detail = [
    /* 顶部发射环 */
    cyl(0.15, 0.15, 0.035, 18, 0, 0.19, 0),
    /* 三根立柱: 把环撑在底座上, 中间是空的, 于是它不是一块实心方块 */
    box(0.025, 0.20, 0.025, 0.14, 0.06, 0.14),
    box(0.025, 0.20, 0.025, -0.14, 0.06, 0.14),
    box(0.025, 0.20, 0.025, 0, 0.06, -0.16),
    /* 侧面的电容: 一排三只小罐 */
    box(0.36, 0.04, 0.36, 0, -0.24, 0),
  ];
  return { body, detail, detailMat: 'glass' };
}

/*
 * 维修器.
 *
 * 一只工具柜 加 一根折叠臂 加 前端焊枪. 臂必须伸出去:
 * 它要够到 车身上离它最近的那块坏件, 视觉上就该有 够过去 的动作.
 */
function buildRepair() {
  const body = [
    box(0.40, 0.34, 0.36, 0, -0.08, -0.04),
    /* 柜顶的绞盘 */
    cyl(0.08, 0.08, 0.12, 12, 0, 0.14, -0.10, Math.PI / 2),
  ];
  const detail = [
    /* 折叠臂: 两段 */
    box(0.05, 0.05, 0.26, 0, 0.10, 0.12, -0.5),
    box(0.04, 0.04, 0.20, 0, 0.20, 0.28, -1.0),
    /* 焊枪头 */
    cyl(0.03, 0.02, 0.10, 8, 0, 0.28, 0.38, 0.9),
    /* 柜门把手 */
    box(0.14, 0.03, 0.03, 0, 0.02, 0.15),
  ];
  return { body, detail, detailMat: 'iron' };
}

/*
 * 推土铲.
 *
 * 铲面必须向前倾: 竖直的一块板撞上去只是 顶住, 前倾的斜面才会把对方的
 * 车头顺着斜面抬起来 —— 建模朝向就是结算的方向, 这一点与炮管同源.
 *
 * 结构: 一块后置挂架 + 一片前倾铲面 + 两块侧挡 + 一条底刃.
 * 底刃贴到格子下沿之下一点点, 于是从侧面看它是 插进地里 的,
 * 而不是悬在车头前面的一块铁皮.
 */
function buildPlow() {
  const body = [box(0.46, 0.30, 0.34, 0, -0.06, -0.02)];
  const detail = [
    /* 铲面: 前倾 26°, 上沿更靠前 */
    box(0.50, 0.40, 0.05, 0, 0.00, 0.26, 0.46),
    /* 两侧挡板, 与铲面同角度, 防止土从边上漏过去 */
    box(0.05, 0.36, 0.26, 0.245, -0.01, 0.20, 0.46),
    box(0.05, 0.36, 0.26, -0.245, -0.01, 0.20, 0.46),
    /* 底刃: 略微探出铲面, 读起来是 一条能插进土里的口 */
    box(0.52, 0.05, 0.12, 0, -0.20, 0.315),
    /* 两根支臂把铲面接到挂架上 */
    box(0.06, 0.07, 0.30, 0.15, -0.13, 0.10),
    box(0.06, 0.07, 0.30, -0.15, -0.13, 0.10),
  ];
  return { body, detail, detailMat: 'iron' };
}

/*
 * 炸药桶.
 *
 * 一只竖着的桶: 两道箍 + 一个顶盖 + 一圈危险色带.
 * 危险色带用单独的材质 (hazard), 于是它不会被方块主色乘成一块脏红 ——
 * 玩家的第一反应必须是 那是炸的.
 */
function buildExplosive() {
  const body = [cyl(0.185, 0.185, 0.44, 14, 0, 0, 0)];
  const detail = [
    cyl(0.198, 0.198, 0.045, 14, 0, 0.13, 0),
    cyl(0.198, 0.198, 0.045, 14, 0, -0.13, 0),
    cyl(0.10, 0.10, 0.06, 10, 0, 0.235, 0),
    /* 色带: 一圈薄环, 比桶身略粗, 于是从任何角度都看得见 */
    cyl(0.192, 0.192, 0.10, 14, 0, 0.02, 0),
  ];
  return { body, detail, detailMat: 'hazard' };
}

/*
 * 火箭推进器.
 *
 * 一节横放的喷管: 筒身 + 后部喇叭喷口 + 前端头锥.
 * 喷口朝 -Z (零件的背面), 于是 rot 0 时它把车推向 +Z —— 与炮口一样,
 * 朝向由玩家在建造器里转. 它是 按住持续喷 的, 所以模型不需要 用完 的样子.
 */
function buildBooster() {
  const body = [cyl(0.105, 0.105, 0.34, 10, 0, 0.02, 0.02, Math.PI / 2)];
  const detail = [
    /* 喷口: 向后张开的喇叭 */
    cyl(0.145, 0.10, 0.12, 12, 0, 0.02, -0.22, Math.PI / 2, 0, 0, true),
    /* 头锥: 压扁的锥体, 让它像一枚装上去的弹 */
    cyl(0.02, 0.105, 0.12, 10, 0, 0.02, 0.25, Math.PI / 2),
    /* 两道固定箍 */
    box(0.24, 0.03, 0.04, 0, 0.11, 0.02),
    box(0.24, 0.03, 0.04, 0, -0.07, 0.02),
  ];
  return { body, detail, detailMat: 'iron' };
}

/*
 * 弹药箱: 一只矮木箱, 两道铁箍, 顶上一排露出来的弹头.
 *
 * 与 炸药桶 的区别必须一眼看出来: 炸药桶是竖的铁皮桶, 弹药箱是横的矮木箱.
 * 车尾同时挂着两样东西时, 玩家不该靠颜色猜哪个会炸.
 */
function buildAmmoBox() {
  const body = [box(0.5, 0.38, 0.44, 0, -0.04, 0)];
  const detail = [
    /* 铁箍: 两道, 略宽于箱体, 于是轮廓上有层次 */
    box(0.53, 0.05, 0.46, 0, 0.02, 0),
    box(0.53, 0.05, 0.46, 0, -0.11, 0),
    /* 箱盖上的把手 */
    box(0.16, 0.03, 0.04, 0, 0.16, 0),
    /* 从盖缝里露出来的弹头: 三颗并排, 一眼就知道里面装的是什么 */
    box(0.045, 0.09, 0.045, -0.08, 0.19, 0),
    box(0.045, 0.09, 0.045, 0, 0.19, 0),
    box(0.045, 0.09, 0.045, 0.08, 0.19, 0),
  ];
  return { body, detail, detailMat: 'iron' };
}

/*
 * 制油机: 一只立式罐 加 一根抽油管 加 一个压力表.
 *
 * 它得看起来像 会自己产出东西 的机器, 而不是一只更大的油箱 ——
 * 所以关键在 压力表 与 管子: 静止的容器没有这两样.
 */
function buildOilMaker() {
  const body = [
    box(0.44, 0.42, 0.34, 0, -0.03, 0),
    /* 侧面的曲轴箱, 让轮廓不是一只方罐 */
    cyl(0.13, 0.13, 0.2, 14, 0.16, -0.02, 0, 0, 0, Math.PI / 2),
  ];
  const detail = [
    /* 立管: 从罐顶伸出去再接一段弯头 */
    cyl(0.035, 0.035, 0.24, 10, -0.06, 0.2, -0.06),
    cyl(0.045, 0.045, 0.05, 10, -0.06, 0.33, -0.06),
    /* 压力表: 一片薄圆盘, 贴在朝外那一面 */
    cyl(0.075, 0.075, 0.03, 16, 0.0, 0.08, 0.18),
    /* 散热鳍片 */
    box(0.46, 0.02, 0.36, 0, 0.13, 0),
    box(0.46, 0.02, 0.36, 0, 0.07, 0),
    /* 底座 */
    box(0.46, 0.04, 0.36, 0, -0.23, 0),
  ];
  return { body, detail, detailMat: 'iron' };
}

/*
 * 制弹机: 一台压装机 —— 竖立的冲压头 加 一根送料槽 加 一个弹壳托盘.
 *
 * 送料槽必须朝外伸出来一点, 于是它看起来 指向某处 而不是 立在那儿:
 * 这台机器是给旁边那门炮供弹的, 视觉上就该有方向.
 */
function buildAmmoMaker() {
  const body = [
    box(0.38, 0.32, 0.36, 0, -0.08, 0),
    /* 冲压柱 */
    cyl(0.075, 0.075, 0.26, 12, 0, 0.15, -0.02),
  ];
  const detail = [
    /* 压头 */
    box(0.2, 0.06, 0.18, 0, 0.28, -0.02),
    /* 送料槽: 朝 +Z 伸出去 */
    box(0.12, 0.07, 0.24, 0, 0.06, 0.18),
    /* 弹壳盘 */
    box(0.3, 0.03, 0.16, 0, 0.0, 0.3),
    /* 侧面的飞轮 */
    cyl(0.1, 0.1, 0.04, 14, 0.2, 0.02, -0.02, 0, 0, Math.PI / 2),
    /* 支撑脚 */
    box(0.42, 0.04, 0.4, 0, -0.24, 0),
  ];
  return { body, detail, detailMat: 'iron' };
}

const BUILDERS = {
  frame: buildFrame,
  woodFrame: buildWoodFrame,
  hull: buildHull,
  hullLight: buildHullLight,
  hullHeavy: buildHullHeavy,
  weight: buildWeight,
  spike: buildSpike,
  seat: buildSeat,
  engine: buildEngine,
  tank: buildTank,
  gun: buildGun,
  mortar: buildMortar,
  mg: buildMg,
  flag: buildFlag,
  glass: buildGlass,
  flamer: buildFlamer,
  plow: buildPlow,
  explosive: buildExplosive,
  booster: buildBooster,
  thruster: buildThruster,
  air: buildAir,
  emp: buildEmp,
  aa: buildAa,
  laser: buildLaser,
  smoke: buildSmoke,
  shield: buildShield,
  repair: buildRepair,
  ammoBox: buildAmmoBox,
  oilMaker: buildOilMaker,
  ammoMaker: buildAmmoMaker,
};

/*
 * 材质参数. map 都是 浅灰细节层, 真正的颜色由 方块 color 乘上去,
 * 于是同一个 装甲 零件可以既是钢灰又是敌方那种暗红.
 */
const MATSPEC = {
  frame: { map: 'iron', roughness: 0.58, metalness: 0.72 },
  hull: { map: 'plate', roughness: 0.56, metalness: 0.42 },
  /* 轻甲是薄板 (反光更多), 重甲是铸件 (更粗糙) */
  hullLight: { map: 'plate', roughness: 0.46, metalness: 0.55 },
  hullHeavy: { map: 'plate', roughness: 0.68, metalness: 0.38 },
  weight: { map: 'weight', roughness: 0.72, metalness: 0.48 },
  engine: { map: 'engine', roughness: 0.52, metalness: 0.55 },
  tank: { map: 'tank', roughness: 0.46, metalness: 0.38 },
  /*
   * 炮的 metalness 压低到 0.35. 炮装在车架里侧, 常年背着光,
   * 金属度一高就只剩环境反射, 渲染出来是一块发蓝的黑砖.
   * 降低金属度让漫反射的高光接住光, 炮身才看得出是块钢.
   */
  gun: { map: 'gun', roughness: 0.5, metalness: 0.35 },
  /* 木头几乎是纯漫反射, 金属度归零, 否则木纹会被反射吃掉 */
  woodFrame: { map: 'wood', roughness: 0.88, metalness: 0.03 },
  spike: { map: 'gun', roughness: 0.42, metalness: 0.62 },
  /* 座椅: 座面像皮垫, 金属度低一点, 不然在阴影里是一块黑 */
  seat: { map: 'fabric', roughness: 0.74, metalness: 0.22 },
  mortar: { map: 'gun', roughness: 0.54, metalness: 0.34 },
  mg: { map: 'gun', roughness: 0.44, metalness: 0.58 },
  /* 火枪: 烧过很多次的铁, 粗糙而且几乎不反光 */
  flamer: { map: 'gun', roughness: 0.72, metalness: 0.42 },
  /* 新武器的外壳: 都是 刷过漆的机械件, 比炮身更粗糙一点 */
  air: { map: 'gun', roughness: 0.6, metalness: 0.5 },
  emp: { map: 'engine', roughness: 0.5, metalness: 0.55 },
  aa: { map: 'gun', roughness: 0.52, metalness: 0.45 },
  laser: { map: 'plate', roughness: 0.36, metalness: 0.5 },
  smoke: { map: 'tank', roughness: 0.66, metalness: 0.4 },
  shield: { map: 'engine', roughness: 0.44, metalness: 0.5 },
  repair: { map: 'engine', roughness: 0.7, metalness: 0.34 },
  thruster: { map: 'gun', roughness: 0.7, metalness: 0.44 },
  /* 旗帜的杆与布: 布是纯漫反射, 否则会像塑料 */
  flag: { map: 'fabric', roughness: 0.92, metalness: 0.02 },
  glass: { map: 'plate', roughness: 0.16, metalness: 0.1 },
  /* 推土铲: 铸件, 粗糙, 谁都能看出它是一块用来挨撞的铁 */
  plow: { map: 'plate', roughness: 0.66, metalness: 0.5 },
  /* 炸药桶: 油漆过的薄铁皮, 金属度低一点, 让红漆读得出来 */
  explosive: { map: 'plate', roughness: 0.62, metalness: 0.3 },
  /* 助推器: 烧过的钢管, 与火枪同一档 */
  booster: { map: 'gun', roughness: 0.7, metalness: 0.44 },
  /* 弹药箱是木箱: 纯漫反射, 铁箍已经由细节件单独给了金属感 */
  ammoBox: { map: 'wood', roughness: 0.86, metalness: 0.05 },
  /* 制油机与制弹机是刷过漆的机器: 比装甲粗糙, 金属度略低 */
  oilMaker: { map: 'engine', roughness: 0.62, metalness: 0.42 },
  ammoMaker: { map: 'gun', roughness: 0.58, metalness: 0.5 },
};

/*
 * 细节件的材质.
 *
 * 这些颜色曾经开到 0x2b~0x35 那么深, 配上 0.85~0.9 的金属度,
 * 在没有直射光的车架内侧就成了一块纯黑 —— 贴图上的铆钉、箍带、排气口
 * 全都看不见. 现在统一提亮并降低金属度, 让漫反射把形体交代清楚.
 */
const DETAIL_LOOK = {
  dark: { color: 0x444b53, roughness: 0.62, metalness: 0.48 },
  iron: { color: 0x5b656f, roughness: 0.5, metalness: 0.72 },
  /* 防弹窗的玻璃面: 半透明, 蓝灰, 高光很紧 */
  glass: { color: 0x9ec6da, roughness: 0.08, metalness: 0.05, transparent: true, opacity: 0.34 },
  gun: { color: 0x6b7681, roughness: 0.44, metalness: 0.6 },
  /*
   * 危险色: 只给炸药桶的箍与色带用.
   *
   * 这一类零件不能用方块主色: 主色会被玩家改成任何颜色 (甚至存档里的旧色),
   * 而 这是会炸的东西 必须由模型自己保证, 不能指望玩家把它涂成红色.
   */
  hazard: { color: 0xd8a63c, roughness: 0.58, metalness: 0.18 },
  /*
   * 烧红过的铁: 火枪的喷口与点火嘴.
   *
   * 它是暗红而不是亮红 —— 亮红在金属度 0.6 下会反成一块粉色的塑料,
   * 而这块零件该读成 被火烤了很多年 的铸铁.
   */
  ember: { color: 0x8a2f24, roughness: 0.82, metalness: 0.45 },
};

const detailCache = new Map();
function detailMaterial(kind) {
  let m = detailCache.get(kind);
  if (!m) {
    const look = DETAIL_LOOK[kind] || DETAIL_LOOK.dark;
    m = new THREE.MeshStandardMaterial({
      color: look.color,
      roughness: look.roughness,
      metalness: look.metalness,
      transparent: !!look.transparent,
      opacity: look.opacity === undefined ? 1 : look.opacity,
    });
    /* 玻璃不写深度: 写了之后它会把后面的车架挖空, 从侧面看是一个洞 */
    if (look.transparent) m.depthWrite = false;
    detailCache.set(kind, m);
  }
  return m;
}

const geoCache = new Map();

function geometryFor(slot, w, h, d) {
  const key = `${slot}|${w.toFixed(3)}|${h.toFixed(3)}|${d.toFixed(3)}`;
  let entry = geoCache.get(key);
  if (entry) return entry;

  const builder = BUILDERS[slot];
  const def = builder ? builder() : buildGeneric(w, h, d);
  entry = {
    body: merge(def.body),
    detail: merge(def.detail),
    detailMat: def.detailMat || 'dark',
    /* 旗帜要单独一块能改顶点的布, 这个标记必须带到缓存里 */
    cloth: !!def.cloth,
  };
  geoCache.set(key, entry);
  return entry;
}

/*
 * 生成一块方块的显示对象.
 * userData.tintMats 是这一块自己的材质数组, 受损时由场景层直接改颜色,
 * 因此不能共享: 共享的话打坏一块会让全车同一零件一起变黑.
 * rot 是水平朝向档位 (0 到 3, 每档 90 度): 炮管与刺尖真正转过去,
 * 而不是只转碰撞体 —— 场上看到的朝向必须就是弹道与铁刺结算的朝向.
 */
export function createBlockObject(slot, color, w = CELL, h = CELL, d = CELL, rot = 0) {
  const group = new THREE.Group();
  const entry = geometryFor(slot, w, h, d);
  const spec = MATSPEC[slot] || { map: 'plate', roughness: 0.58, metalness: 0.4 };

  const bodyMat = new THREE.MeshStandardMaterial({
    color,
    map: tex(spec.map),
    roughness: spec.roughness,
    metalness: spec.metalness,
  });

  if (entry.body) {
    const mesh = new THREE.Mesh(entry.body, bodyMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  if (entry.detail) {
    const mesh = new THREE.Mesh(entry.detail, detailMaterial(entry.detailMat));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  const steps = ((rot % 4) + 4) % 4;
  if (steps) group.rotation.y = steps * -Math.PI / 2;

  /*
   * 旗面.
   *
   * 它是这辆车里唯一一块 顶点会被逐帧改写 的几何, 所以必须单独建、
   * 单独挂到 userData 上: 并进 body 之后场景层就找不到它了.
   * 用 DoubleSide: 旗子会翻面, 单面的话风一吹就从背后消失.
   */
  let cloth = null;
  if (entry.cloth) {
    const geo = new THREE.PlaneGeometry(0.86, 0.60, 10, 4);
    /* 平面默认在 XY, 法线 +Z; 转到 YZ 平面, 法线朝 +X, 于是旗面立在杆的一侧 */
    geo.rotateY(Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({
      color,
      map: tex('fabric'),
      roughness: 0.92,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(-0.20, 0.70, 0.44);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    /* 基准顶点: 飘动是 基准 + 偏移, 不累计, 否则旗子会越吹越歪 */
    mesh.userData.base = Float32Array.from(geo.attributes.position.array);
    group.add(mesh);
    cloth = mesh;
    group.userData.tintMats = [bodyMat, mat];
  }

  group.userData.cloth = cloth;
  if (!group.userData.tintMats) group.userData.tintMats = [bodyMat];
  group.userData.slot = slot;
  return group;
}

/* ---------- 车轮 ---------- */

const wheelGeoCache = new Map();

/*
 * 轮胎用圆环而不是圆柱.
 *
 * 圆柱轮胎把轮辋整个包在里头, 从外面只能看到轮胎的一个截面和中心的一小点轮毂 ——
 * 建造界面里 转向轮/动力轮 靠轮毂颜色区分, 颜色看不见, 这条设计就白费了.
 * 换成圆环之后中间留出洞, 轮辋、辐条、轮毂都露出来, 转起来也真的能看出在转.
 */
function wheelGeometries(radius, width) {
  const key = `${radius.toFixed(3)}|${width.toFixed(3)}`;
  let g = wheelGeoCache.get(key);
  if (g) return g;

  const tube = radius * 0.2;
  const tire = new THREE.TorusGeometry(radius - tube, tube, 8, 22);
  /* 圆环默认躺在 XY 平面, 洞轴是 Z, 转成洞轴沿 X 的车轮 */
  tire.rotateY(Math.PI / 2);

  const rimR = radius * 0.6;
  const spokes = [];
  /* 轮辋盘: 闭合圆柱, 侧面看就是一整片金属 */
  spokes.push(cyl(rimR, rimR, width * 0.62, 18, 0, 0, 0, 0, 0, Math.PI / 2));
  /* 轮毂, 比轮辋再凸出来一点 */
  spokes.push(cyl(radius * 0.2, radius * 0.2, width * 0.92, 10, 0, 0, 0, 0, 0, Math.PI / 2));
  /* 五根辐条, 压在轮辋盘外面, 转起来能看出角度 */
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    spokes.push(box(width * 0.74, rimR * 1.06, radius * 0.14, 0, 0, 0, a, 0, 0));
  }

  g = {
    tire,
    rim: merge(spokes),
    /* 圆环截面宽度是 2*tube, 按目标胎宽把 X 拉长 */
    xScale: width / (tube * 2),
  };
  wheelGeoCache.set(key, g);
  return g;
}

/*
 * 一只轮子. 轮胎用橡胶贴图, 轮毂按职能上色.
 * 场景层会把它塞进一个负责自转的节点里, 建造器则直接摆在格上.
 *
 * tread 给 false 时只出轮毂盘, 不出轮胎圈.
 * 并进一条履带的轮子要的就是这一档: 胎面由整条链轨去画, 每个负重轮再套一只
 * 半径 0.4 米的轮胎圈, 相邻两节就会互相穿模 (一格 0.5 米, 胎径却有 0.88 米).
 */
export function createWheelMesh(radius, width, rimColor, tread = true) {
  const group = new THREE.Group();
  const g = wheelGeometries(radius, width);

  if (tread) {
    const tire = new THREE.Mesh(g.tire, tireMaterial());
    tire.scale.x = g.xScale;
    tire.castShadow = true;
    tire.receiveShadow = true;
    group.add(tire);
  }

  const rim = new THREE.Mesh(
    g.rim,
    new THREE.MeshStandardMaterial({ color: rimColor, roughness: 0.4, metalness: 0.65 })
  );
  rim.castShadow = true;
  group.add(rim);

  return group;
}

let tireMat = null;
function tireMaterial() {
  if (!tireMat) {
    /* 胎面花纹要沿圆周重复多次, 否则一圈只有一道纹, 看起来像块黑橡胶 */
    tireMat = new THREE.MeshStandardMaterial({
      map: texRepeat('rubber', 10, 1),
      roughness: 0.95,
      metalness: 0.02,
    });
  }
  return tireMat;
}

/* ---------- 履带带面 ---------- */

let treadMat = null;
function treadMaterial() {
  if (!treadMat) {
    treadMat = new THREE.MeshStandardMaterial({ color: 0x2a2f35, roughness: 0.62, metalness: 0.55 });
  }
  return treadMat;
}

const bandCache = new Map();

/*
 * 相邻两节履带之间的带面.
 *
 * 一条履带看起来是不是 一条, 靠的就是这一段: 只把履带轮画得更宽更黑,
 * 相邻两节之间仍然露出空隙, 读起来还是 一排轮子而不是 一条链轨.
 * 这里补两块薄板 —— 上沿一块、下沿一块, 正好压在轮子的上下切点高度,
 * 于是轮胎的轮廓还在, 而顶上那条黑带把它们串成了一个整体.
 *
 * 长度取 中心距: 每节只画 朝 +X 与 朝 +Z 的那一半, 两节各自的一半在中间接上,
 * 不会重复画一遍. 略放一点重叠 (t) 让接缝看不出断点.
 */
export function createTrackBand(radius, width, length) {
  /*
   * 几何按 半径|宽度|长度 缓存.
   * 建造器每次放置零件都会全量重建, 一条八节的履带一次就是十四块带面;
   * 不缓存的话每重建一次就漏掉一批几何缓冲.
   */
  const key = `${radius.toFixed(3)}|${width.toFixed(3)}|${length.toFixed(3)}`;
  let geoPair = bandCache.get(key);
  if (!geoPair) {
    const t = 0.05;
    const w = width * 1.75 * 0.94;
    geoPair = [];
    for (const side of [1, -1]) {
      const geo = new THREE.BoxGeometry(w, t, length + t * 2);
      geo.translate(0, side * (radius - t * 0.5), 0);
      geoPair.push(geo);
    }
    bandCache.set(key, geoPair);
  }

  const group = new THREE.Group();
  for (const geo of geoPair) {
    const mesh = new THREE.Mesh(geo, treadMaterial());
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

/* ---------- 履带链轨 ---------- */

/*
 * 并入一条履带的轮子该画多大.
 *
 * 一格 0.5 米, 中号轮径 0.44 —— 轮胎直径比格距还大. 并排四节本来就会变成
 * 四只互相穿插的圈. 负重轮收小之后只出轮毂盘 (盘径是它的 0.6), 盘与盘之间
 * 才留得出缝, 也才装得进链轨里面. 上限 0.40 是给大轮用的: 再大, 两只盘
 * 在 0.5 的格距上又叠回去了.
 */
export function beltWheelRadius(radius) {
  return Math.min(radius * 0.85, 0.4);
}

/* 链轨带的厚度: 负重轮按它下移, 于是轮底正好压在内沿上, 不是浮在带子中间 */
export const TRACK_BAND_T = 0.07;

/*
 * 负重轮要下沉多少才压得住链轨内沿.
 *
 * 链轨外沿就在物理轮底 (radius), 内沿在 radius - TRACK_BAND_T.
 * 负重轮盘径是 wheelRadius*0.6, 盘底落在内沿上才有 轮子压在履带上 的读感.
 */
export function beltWheelDrop(radius, wheelRadius) {
  return Math.max(0, radius - TRACK_BAND_T - wheelRadius * 0.6);
}

const loopCache = new Map();

/*
 * 一圈闭合的链轨.
 *
 * 逐节补带面时, 每节只画 朝 +X / 朝 +Z 的各半段, 四节并排就是四张横板压在
 * 四只轮胎圈上: 中间那一坨全是穿插的圈与板, 读起来是 一堆黑轮子.
 * 整条只画一圈之后, 中间不再有任何重叠 —— 上下两条直边, 两端各一个半圆,
 * 换向只发生在端头, 与坦克链轨的走法一致.
 *
 * 形状在 XY 平面画出 跑道形 截面, 沿 Z 挤出带宽, 再转 90 度:
 * 挤出方向落到 X (轮轴), 长轴落到 Z (车身前后), 与履带轮的摆放直接对齐.
 */
function stadiumPoints(half, r, segments) {
  const pts = [];
  pts.push(new THREE.Vector2(-half, -r));
  pts.push(new THREE.Vector2(half, -r));
  for (let i = 0; i <= segments; i++) {
    const a = -Math.PI / 2 + (i / segments) * Math.PI;
    pts.push(new THREE.Vector2(half + Math.cos(a) * r, Math.sin(a) * r));
  }
  pts.push(new THREE.Vector2(-half, r));
  for (let i = 0; i <= segments; i++) {
    const a = Math.PI / 2 + (i / segments) * Math.PI;
    pts.push(new THREE.Vector2(-half + Math.cos(a) * r, Math.sin(a) * r));
  }
  return pts;
}

function buildLoop(radius, width, span) {
  /* 带厚 7 厘米: 外沿正好压在轮底高度, 车不会看着陷进地里 */
  const t = TRACK_BAND_T;
  /*
   * 带宽跟着负重轮走, 不跟着旧轮胎的宽度走.
   * 旧带面是按 1.75 倍胎宽算的 (那时每节都画整只宽胎), 沿用过来会变成
   * 一条压在窄轮上的宽板子 —— 侧面看就是辆车顶着一张黑桌子.
   */
  const w = width * 1.12;
  const half = Math.max(0.08, span / 2);
  const outer = new THREE.Shape(stadiumPoints(half, radius, 12));
  /* 孔的走向要与外轮廓相反, 否则法线朝里, 整圈链轨会渲染成内壁 */
  outer.holes.push(new THREE.Path(stadiumPoints(half, radius - t, 12).reverse()));
  const band = new THREE.ExtrudeGeometry(outer, { depth: w, bevelEnabled: false, curveSegments: 1 });
  band.translate(0, 0, -w * 0.5);

  /*
   * 履带板: 沿周长每 0.13 米一块, 比带面高出一点.
   * 纯黑的一条带子像橡皮筋, 有板才有 链轨 的机械感.
   * 直边与两端圆弧分开铺, 端点各让半格, 免得转角处叠出两块.
   */
  const ribs = [];
  const rC = radius - t * 0.5;
  const step = 0.13;
  const f = step / (2 * rC);
  const place = (u, v, ang) => {
    const g = new THREE.BoxGeometry(0.075, t * 1.45, w * 1.02);
    g.rotateZ(ang - Math.PI / 2);
    g.translate(u, v, 0);
    ribs.push(g);
  };
  const edge = Math.max(0, half - f);
  const nStraight = Math.max(1, Math.round((edge * 2) / step));
  for (let i = 0; i <= nStraight; i++) {
    const u = -edge + (i / nStraight) * edge * 2;
    place(u, rC, Math.PI / 2);
    place(u, -rC, -Math.PI / 2);
  }
  const nArc = Math.max(3, Math.round((Math.PI * rC) / step));
  for (let i = 0; i <= nArc; i++) {
    const a = -Math.PI / 2 + f + (i / nArc) * (Math.PI - f * 2);
    place(half + Math.cos(a) * rC, Math.sin(a) * rC, a);
    place(-half - Math.cos(a) * rC, Math.sin(a) * rC, Math.PI - a);
  }

  const ribGeo = merge(ribs);
  band.rotateY(Math.PI / 2);
  ribGeo.rotateY(Math.PI / 2);
  return { band, ribs: ribGeo };
}

/*
 * 一整条履带的链轨.
 *
 * 跨度是 首节与末节 轮心之间的距离 (n 节并排就是 (n-1) 个格).
 * 几何按 半径|宽度|跨度 缓存: 建造器每放一块就全量重建一次, 一条八节的履带
 * 一次就是一圈链轨加几十块履带板, 不缓存就是每次重建漏一批缓冲.
 */
export function createTrackLoop(radius, width, span) {
  const key = `${radius.toFixed(3)}|${width.toFixed(3)}|${span.toFixed(3)}`;
  let geo = loopCache.get(key);
  if (!geo) {
    geo = buildLoop(radius, width, span);
    loopCache.set(key, geo);
  }

  const group = new THREE.Group();
  for (const g of [geo.band, geo.ribs]) {
    const mesh = new THREE.Mesh(g, treadMaterial());
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

/* ---------- 木桶 ---------- */

const barrelCache = new Map();

/*
 * 木桶: 桶身 加 三道铁箍 加 顶盖.
 * 桶身用上下略收的圆柱, 中间鼓一点 —— 直筒看起来像水管, 不像桶.
 */
export function createBarrelObject(radius, height) {
  const key = `${radius.toFixed(3)}|${height.toFixed(3)}`;
  let entry = barrelCache.get(key);
  if (!entry) {
    const body = new THREE.CylinderGeometry(radius * 0.93, radius * 0.93, height, 20, 1);
    /* 中间鼓出来: 直接改顶点半径, 比再拼一段几何便宜 */
    const pos = body.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const k = 1 - (y / height) * (y / height) * 2.2;
      pos.setX(i, pos.getX(i) * (0.94 + k * 0.12));
      pos.setZ(i, pos.getZ(i) * (0.94 + k * 0.12));
    }
    pos.needsUpdate = true;
    body.computeVertexNormals();

    const bands = [];
    for (const f of [0.36, 0, -0.36]) {
      const r = radius * (1.0 + (1 - f * f) * 0.1);
      bands.push(cyl(r, r, height * 0.075, 20, 0, f * height, 0, 0, 0, 0, true));
    }
    const lid = cyl(radius * 0.86, radius * 0.86, height * 0.05, 18, 0, height / 2, 0);

    entry = {
      body,
      bands: merge(bands),
      lid,
      wood: new THREE.MeshStandardMaterial({
        map: tex('wood'),
        roughness: 0.86,
        metalness: 0.04,
      }),
      hoop: new THREE.MeshStandardMaterial({ color: 0x4a4038, roughness: 0.5, metalness: 0.8 }),
    };
    barrelCache.set(key, entry);
  }

  const group = new THREE.Group();
  const shell = new THREE.Mesh(entry.body, entry.wood);
  shell.castShadow = true;
  shell.receiveShadow = true;
  group.add(shell);

  const bands = new THREE.Mesh(entry.bands, entry.hoop);
  bands.castShadow = true;
  group.add(bands);

  const lid = new THREE.Mesh(entry.lid, entry.wood);
  lid.castShadow = true;
  group.add(lid);

  return group;
}

/*
 * 场地上的炸药桶.
 *
 * 与木桶共用 桶身 的几何, 但整只刷成红的并且顶上多一圈黄色警示带 ——
 * 它现在是地图上的随机生成物, 玩家没有 我自己装的 这层记忆,
 * 于是 会炸 这件事必须由模型自己说清, 不能靠颜色巧合.
 */
export function createExplosiveObject(radius, height) {
  const group = new THREE.Group();
  const body = new THREE.CylinderGeometry(radius * 0.95, radius * 0.95, height, 18, 1);
  const shell = new THREE.Mesh(
    body,
    new THREE.MeshStandardMaterial({ color: 0xa63a2c, roughness: 0.62, metalness: 0.34 })
  );
  shell.castShadow = true;
  shell.receiveShadow = true;
  group.add(shell);

  const band = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 1.02, radius * 1.02, height * 0.16, 18, 1, true),
    new THREE.MeshStandardMaterial({ color: 0xe0b53a, roughness: 0.58, metalness: 0.2 })
  );
  band.position.y = height * 0.12;
  group.add(band);

  const cap = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.9, radius * 0.9, height * 0.06, 16),
    new THREE.MeshStandardMaterial({ color: 0x6b4a2a, roughness: 0.8, metalness: 0.3 })
  );
  cap.position.y = height / 2;
  group.add(cap);

  return group;
}

/* 碎木片: 断掉的桶板与车体碎块共用同一套木头材质 */
let splinterMat = null;
export function woodMaterial() {

  if (!splinterMat) {
    splinterMat = new THREE.MeshStandardMaterial({
      map: tex('wood'),
      roughness: 0.88,
      metalness: 0.02,
    });
  }
  return splinterMat;
}

/*
 * 水泥墩.
 *
 * 几何按尺寸逐个建: 场地上只有三五面墙, 缓存反而要维护一条 key 表,
 * 而每面墙的长宽高都不一样, 复用的机会接近零.
 *
 * 顶上压一条深色警示带. 没有它的话, 浅灰的墙在浅灰的地上边界很糊,
 * 玩家会分不清 这面墙有多高, 也就不知道该不该拿它当掩体.
 */
let concreteMat = null;
let concreteBandMat = null;

export function createBarrierObject(w, h, d) {
  if (!concreteMat) {
    concreteMat = new THREE.MeshStandardMaterial({
      map: tex('concrete'),
      roughness: 0.94,
      metalness: 0.02,
    });
    concreteBandMat = new THREE.MeshStandardMaterial({
      color: 0x4a5259,
      roughness: 0.7,
      metalness: 0.1,
    });
  }

  const group = new THREE.Group();

  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), concreteMat);
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  const bandH = Math.min(0.12, h * 0.12);
  const band = new THREE.Mesh(new THREE.BoxGeometry(w * 1.01, bandH, d * 1.01), concreteBandMat);
  band.position.y = h / 2 - bandH;
  band.castShadow = true;
  group.add(band);

  return group;
}
