/* @file src/structures.js | 场外建筑与工事模型 | 见 .agents/MAP.md */
/*
 * 场外建筑与工事.
 *
 * 与 models.js 的分工: models.js 建的是 车上能装的东西 (方块 / 轮子 / 炮),
 * 这里建的是 地图上的东西 —— 楼, 碉堡, 沙袋, 捷克刺猬, 岩石, 木桥.
 *
 * 单独一个文件的理由只有一个: 这些东西以后每张图都要用.
 * 海岛要用木桥与礁石, 城市要用楼与人行道, 诺曼底要用沙袋 / 碉堡 / 刺猬,
 * 下一张图大概还是这几样. 塞进 models.js 会与 零件 的缓存规则互相打架
 * (那边按 一格半米 建几何, 这边按 米 建), 分开最省事.
 *
 * 约定:
 * 1. 所有返回值都以 自身中心 为原点, 物理层把 group 摆到刚体位置即可.
 * 2. 几何不缓存 (每栋楼的尺寸都不一样), 材质缓存 (同一种石头共一份).
 * 3. 不引用物理引擎, 也不改任何状态; 这里只出 Object3D.
 */
import * as THREE from 'three';
import { tex, texRepeat } from './textures.js';

/* ---------- 材质 ---------- */

const mats = {
  concrete: null,
  concreteDark: null,
  sandbag: null,
  rock: null,
  steel: null,
  roof: null,
  wood: null,
  wire: null,
  post: null,
};

function concrete() {
  if (!mats.concrete) {
    mats.concrete = new THREE.MeshStandardMaterial({
      map: tex('concrete'),
      roughness: 0.94,
      metalness: 0.02,
    });
  }
  return mats.concrete;
}

function concreteDark() {
  if (!mats.concreteDark) {
    mats.concreteDark = new THREE.MeshStandardMaterial({
      color: 0x5a6166,
      roughness: 0.82,
      metalness: 0.06,
    });
  }
  return mats.concreteDark;
}

function sandbagMat() {
  if (!mats.sandbag) {
    mats.sandbag = new THREE.MeshStandardMaterial({
      /* 麻袋色: 比土黄灰一点, 免得在沙滩上糊成一片 */
      color: 0x9a8a64,
      roughness: 0.96,
      metalness: 0,
    });
  }
  return mats.sandbag;
}

function rockMat() {
  if (!mats.rock) {
    mats.rock = new THREE.MeshStandardMaterial({
      color: 0x6f6a60,
      roughness: 0.95,
      metalness: 0.02,
      flatShading: true,
    });
  }
  return mats.rock;
}

function steelMat() {
  if (!mats.steel) {
    mats.steel = new THREE.MeshStandardMaterial({
      color: 0x4a4d4f,
      roughness: 0.55,
      metalness: 0.55,
    });
  }
  return mats.steel;
}

function roofMat() {
  if (!mats.roof) {
    mats.roof = new THREE.MeshStandardMaterial({
      color: 0x3b4045,
      roughness: 0.85,
      metalness: 0.05,
    });
  }
  return mats.roof;
}

function woodMat() {
  if (!mats.wood) {
    mats.wood = new THREE.MeshStandardMaterial({
      map: tex('wood'),
      roughness: 0.88,
      metalness: 0.02,
    });
  }
  return mats.wood;
}

function wireMat() {
  if (!mats.wire) {
    mats.wire = new THREE.MeshStandardMaterial({
      color: 0x8a8f92,
      roughness: 0.5,
      metalness: 0.7,
      wireframe: true,
    });
  }
  return mats.wire;
}

function postMat() {
  if (!mats.post) {
    mats.post = new THREE.MeshStandardMaterial({
      color: 0x5a4a38,
      roughness: 0.9,
      metalness: 0,
    });
  }
  return mats.post;
}

/* ---------- 楼的立面 ---------- */

/*
 * 立面贴图.
 *
 * 一张 128 的格子: 一块墙, 中间一扇窗. repeat 按 四米一扇 铺,
 * 于是同一张图能把十六米宽与二十六米高的楼都铺对, 不用为每栋楼画一张.
 *
 * 窗是画上去的而不是摆一堆小方块: 一栋楼两三百个窗格, 十二栋楼就是三千个
 * draw call, 而这局里楼只是背景 —— 没人会贴着楼面数窗框.
 */
let facadeTex = null;

function facadeTexture() {
  if (facadeTex !== null) return facadeTex;
  if (typeof document === 'undefined') return (facadeTex = null);

  const S = 128;
  const cv = document.createElement('canvas');
  cv.width = S;
  cv.height = S;
  const ctx = cv.getContext('2d');

  /* 墙基色 */
  ctx.fillStyle = '#b9b3a5';
  ctx.fillRect(0, 0, S, S);
  /* 竖向的抹灰痕 */
  for (let i = 0; i < 26; i++) {
    const x = Math.random() * S;
    ctx.fillStyle = `rgba(120,114,104,${0.05 + Math.random() * 0.08})`;
    ctx.fillRect(x, 0, 1 + Math.random() * 2, S);
  }
  /* 窗: 上沿一道高光, 里面是深灰蓝 */
  const wx = S * 0.18;
  const wy = S * 0.16;
  const ww = S * 0.64;
  const wh = S * 0.52;
  ctx.fillStyle = '#3d4a52';
  ctx.fillRect(wx, wy, ww, wh);
  ctx.fillStyle = 'rgba(255,255,255,0.10)';
  ctx.fillRect(wx, wy, ww, 3);
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.fillRect(wx, wy + wh * 0.52, ww, 2);
  /* 窗框 */
  ctx.strokeStyle = '#8e8779';
  ctx.lineWidth = 3;
  ctx.strokeRect(wx, wy, ww, wh);
  /* 窗台 */
  ctx.fillStyle = '#c9c2b3';
  ctx.fillRect(wx - 3, wy + wh, ww + 6, 4);

  const t = new THREE.CanvasTexture(cv);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  facadeTex = t;
  return t;
}

export function createBuildingObject(w, h, d) {
  const group = new THREE.Group();
  const base = facadeTexture();

  let wallMat;
  if (base) {
    const t = base.clone();
    t.needsUpdate = true;
    t.repeat.set(Math.max(1, Math.round(Math.max(w, d) / 4.2)), Math.max(1, Math.round(h / 4.2)));
    wallMat = new THREE.MeshStandardMaterial({ map: t, roughness: 0.9, metalness: 0.02 });
  } else {
    wallMat = concrete();
  }

  /* 立面用窗贴图, 顶面与底面用素混凝土 */
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(w, h, d),
    [wallMat, wallMat, roofMat(), concrete(), wallMat, wallMat]
  );
  box.castShadow = true;
  box.receiveShadow = true;
  group.add(box);

  /* 楼顶压一层薄檐, 楼的轮廓立刻从 一个盒子 变成 一栋楼 */
  const eave = new THREE.Mesh(new THREE.BoxGeometry(w * 1.04, 0.35, d * 1.04), roofMat());
  eave.position.y = h / 2 + 0.12;
  eave.castShadow = true;
  group.add(eave);

  /* 屋顶上的一小块设备箱. 有了它, 从天上看也认得出这是楼顶 */
  if (h > 12) {
    const unit = new THREE.Mesh(new THREE.BoxGeometry(w * 0.22, 1.4, d * 0.22), concreteDark());
    unit.position.set(w * 0.18, h / 2 + 0.95, -d * 0.16);
    unit.castShadow = true;
    group.add(unit);
  }

  return group;
}

export function createSandbagObject(w, h, d) {
  const group = new THREE.Group();
  const mat = sandbagMat();

  /*
   * 一层层码.
   *
   * 每只袋子比格距略宽, 相邻两行错开半只 —— 不错开的话那面墙看起来像
   * 一排整齐的抽屉, 而不是沙袋.
   */
  const bagW = 0.62;
  const bagH = Math.max(0.28, Math.min(0.42, h / 3.4));
  const rows = Math.max(2, Math.round(h / bagH));
  const cols = Math.max(1, Math.round(w / bagW));
  const bagD = d;
  const geo = new THREE.BoxGeometry(bagW * 0.96, bagH * 0.9, bagD);

  for (let r = 0; r < rows; r++) {
    const y = -h / 2 + bagH * 0.5 + r * bagH;
    const offset = r % 2 ? bagW * 0.5 : 0;
    for (let c = 0; c < cols; c++) {
      const x = -w / 2 + bagW * 0.5 + c * bagW + offset;
      if (x > w / 2) continue;
      const bag = new THREE.Mesh(geo, mat);
      bag.position.set(x + (Math.random() - 0.5) * 0.06, y, (Math.random() - 0.5) * 0.1);
      bag.rotation.y = (Math.random() - 0.5) * 0.12;
      bag.castShadow = true;
      bag.receiveShadow = true;
      group.add(bag);
    }
  }

  /* 顶上压一排沙袋当胸墙 */
  const top = new THREE.Mesh(new THREE.BoxGeometry(w, bagH * 0.6, bagD * 0.75), mat);
  top.position.y = h / 2 - bagH * 0.2;
  top.castShadow = true;
  group.add(top);

  return group;
}

export function createBunkerObject(w, h, d) {
  const group = new THREE.Group();

  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), concrete());
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  /* 顶盖: 比堡身大一圈, 于是 从崖下看 能看出那是一个 盖子 */
  const cap = new THREE.Mesh(new THREE.BoxGeometry(w * 1.02, 0.5, d * 1.02), concreteDark());
  cap.position.y = h / 2 + 0.2;
  cap.castShadow = true;
  group.add(cap);

  /* 射击孔: 四面各一条黑缝. 这是碉堡唯一 会说话 的细节 */
  const slitGeo = new THREE.BoxGeometry(w * 0.52, 0.34, 0.12);
  const slitMat = new THREE.MeshBasicMaterial({ color: 0x14181a });
  const front = new THREE.Mesh(slitGeo, slitMat);
  front.position.set(0, h * 0.08, d / 2 + 0.03);
  group.add(front);
  const back = new THREE.Mesh(slitGeo, slitMat);
  back.position.set(0, h * 0.08, -d / 2 - 0.03);
  group.add(back);

  const sideGeo = new THREE.BoxGeometry(0.12, 0.34, d * 0.52);
  const left = new THREE.Mesh(sideGeo, slitMat);
  left.position.set(-w / 2 - 0.03, h * 0.08, 0);
  group.add(left);
  const right = new THREE.Mesh(sideGeo, slitMat);
  right.position.set(w / 2 + 0.03, h * 0.08, 0);
  group.add(right);

  return group;
}

/*
 * 捷克刺猬.
 *
 * 三根工字钢两两交叉. 这里用三根细长的方块按 45 度摆, 不建真正的工字截面 ——
 * 一根梁只有四个面, 在战场距离下看不清截面, 而三根梁交叉的轮廓才是
 * 玩家认出 那是反坦克障碍 的全部信息.
 */
export function createHedgehogObject(w, h, d) {
  const group = new THREE.Group();
  const mat = steelMat();
  const len = Math.max(w, d) * 1.25;
  const thick = Math.min(w, d) * 0.16;

  for (let i = 0; i < 3; i++) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(thick, len, thick), mat);
    beam.castShadow = true;
    beam.rotation.z = Math.PI / 4;
    beam.rotation.y = (i * Math.PI) / 3;
    /* 让三根梁的下端都落在同一高度上 */
    beam.position.y = h * 0.1;
    group.add(beam);
  }

  /* 底座: 埋在沙里的一截, 免得看起来像浮着 */
  const base = new THREE.Mesh(new THREE.BoxGeometry(w * 0.5, h * 0.12, d * 0.5), concreteDark());
  base.position.y = -h / 2 + h * 0.06;
  group.add(base);

  return group;
}

export function createRockObject(w, h, d) {
  const group = new THREE.Group();
  const geo = new THREE.DodecahedronGeometry(Math.max(w, d) * 0.62, 0);
  const rock = new THREE.Mesh(geo, rockMat());
  /* 压扁一点, 让它像 露出地面的岩层 而不是 一颗球 */
  rock.scale.set(w / Math.max(w, d) * 1.05, h / Math.max(w, d) * 0.9, d / Math.max(w, d) * 1.05);
  rock.castShadow = true;
  rock.receiveShadow = true;
  group.add(rock);

  const cap = new THREE.Mesh(geo, rockMat());
  cap.scale.setScalar(0.5);
  cap.position.set(w * 0.35, h * 0.28, -d * 0.3);
  cap.castShadow = true;
  group.add(cap);

  return group;
}

/* ---------- 木桥 ---------- */

/*
 * 木桥.
 *
 * 桥面用一整块木板条拼出来的观感: 一条长板 + 一层横向的板缝 (用 repeat 的
 * 木纹来暗示). 两侧的栏杆是 立柱 + 扶手, 只做视觉: 物理上的护栏是两根
 * 低矮的静态条, 见 physics 的 addBridges.
 */
export function createBridgeObject(bridge) {
  const group = new THREE.Group();
  const w = bridge.w;
  const len = bridge.len;
  const mat = woodMat();
  const woodT = mat.map;
  const deckMat = new THREE.MeshStandardMaterial({
    map: woodT ? woodT.clone() : null,
    color: 0x8a6f4c,
    roughness: 0.9,
    metalness: 0.02,
  });
  if (deckMat.map) {
    deckMat.map.needsUpdate = true;
    deckMat.map.repeat.set(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(len / 4)));
    deckMat.map.wrapS = THREE.RepeatWrapping;
    deckMat.map.wrapT = THREE.RepeatWrapping;
  }

  const deck = new THREE.Mesh(new THREE.BoxGeometry(w, 0.22, len), deckMat);
  deck.position.y = -0.11;
  deck.castShadow = true;
  deck.receiveShadow = true;
  group.add(deck);

  /* 桥面板缝: 几道横向的深色细条, 让桥面有 一块块板 的读感 */
  const seamMat = new THREE.MeshBasicMaterial({ color: 0x3c2f20, transparent: true, opacity: 0.35 });
  const seamGeo = new THREE.BoxGeometry(w * 0.98, 0.02, 0.08);
  for (let s = 1.5; s < len; s += 3) {
    const seam = new THREE.Mesh(seamGeo, seamMat);
    seam.position.set(0, 0.005, -len / 2 + s);
    group.add(seam);
  }

  /* 栏杆 */
  const railMat = woodMat();
  const postGeo = new THREE.BoxGeometry(0.16, 1.0, 0.16);
  for (let s = 1; s <= len - 1; s += 3.2) {
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(postGeo, railMat);
      post.position.set(side * (w / 2 - 0.12), 0.5, -len / 2 + s);
      post.castShadow = true;
      group.add(post);
    }
  }
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.14, len), railMat);
    rail.position.set(side * (w / 2 - 0.12), 0.98, 0);
    rail.castShadow = true;
    group.add(rail);
  }

  /* 桥桩: 每四米一对, 一直伸进水里. 没有桩, 桥看起来是浮着的 */
  const pierMat = woodMat();
  const pierGeo = new THREE.CylinderGeometry(0.16, 0.2, 6, 7);
  for (let s = 2; s <= len - 2; s += 4) {
    for (const side of [-1, 1]) {
      const pier = new THREE.Mesh(pierGeo, pierMat);
      pier.position.set(side * (w / 2 - 0.7), -3.1, -len / 2 + s);
      group.add(pier);
    }
  }

  group.position.set(bridge.x, bridge.deck, bridge.z);
  group.rotation.y = bridge.yaw;
  return group;
}

/* ---------- 铁丝网与木桩 (纯视觉) ---------- */

export function createWireFence(w, h = 1.4, d = 1.0) {
  const group = new THREE.Group();
  const mat = wireMat();
  /* 用一张细密的线框平面假装铁丝网, 比真的拉几百根线便宜得多 */
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(w, h, 24, 4), mat);
  plane.position.y = h / 2;
  plane.material.side = THREE.DoubleSide;
  group.add(plane);

  const postGeo = new THREE.BoxGeometry(0.1, h + 0.2, 0.1);
  for (const x of [-w / 2, 0, w / 2]) {
    const post = new THREE.Mesh(postGeo, postMat());
    post.position.set(x, h / 2, 0);
    group.add(post);
  }
  return group;
}

export function createBeachPost(h = 1.8) {
  const group = new THREE.Group();
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.16, h, 7), postMat());
  post.position.y = h / 2;
  post.castShadow = true;
  group.add(post);
  /* 顶上斜插的一根横木 —— 滩头障碍常见的样子 */
  const cross = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.14, 0.14), postMat());
  cross.position.set(0.2, h * 0.7, 0);
  cross.rotation.z = 0.35;
  cross.castShadow = true;
  group.add(cross);
  return group;
}
