/* @file src/character.js | 人物与换装 | 见 .agents/MAP.md */
/*
 * 人物模型.
 *
 * 三段式: 头 / 上部 / 下部.
 * 这不是为了好看而切, 是为后续换装预留的接口: 玩家会分别给头, 上身, 下身
 * 换皮肤, 于是每一段必须是独立的 Group, 各自持有一份材质,
 * 换装时只改这一段的颜色与贴图, 不重建几何, 也不影响另外两段.
 *
 * 尺寸: 总高 1.8 格 = 0.9 米 (用户指定).
 * 比例按方块人走, 与本作的方块美学一致: 车是方块拼的, 人也该是方块拼的,
 * 否则人站在车边会像贴上去的插画.
 *
 * 原点约定: 原点在脚底正中, 向上生长.
 * 于是放置时 position.y 直接等于地面高度, 不需要再减半高.
 * 朝向约定与车一致: 正 Z 是正面.
 */
import * as THREE from 'three';
import { tex } from './textures.js';
import {
  CLOTHING,
  DEFAULT_LOOK,
  DECO,
  STYLE_LOOK,
  clothById,
  decoById,
  resolveLook,
  UPPER_MAP,
  LOWER_MAP,
} from './clothing.js';

/*
 * 款式表.
 * 几何在下面 (buildUpper / buildLower), 这里只给 款式 id 与它用的贴图 ——
 * 换装界面要的是 有哪些版型, 不是 领子怎么做.
 *
 * look 是这一款的表面参数 (粗糙度 / 金属度). 校服与军装是布, 赛车服与
 * 宇航服是化纤与箔膜 —— 同一个身体上, 这两种反光必须分得开.
 */
export const UPPER_STYLES = {
  work: { id: 'work', name: '工装', map: UPPER_MAP.work, look: STYLE_LOOK.work },
  suit: { id: 'suit', name: '西装', map: UPPER_MAP.suit, look: STYLE_LOOK.suit },
  uniform: { id: 'uniform', name: '校服', map: UPPER_MAP.uniform, look: STYLE_LOOK.uniform },
  santa: { id: 'santa', name: '圣诞装', map: UPPER_MAP.santa, look: STYLE_LOOK.santa },
  racer: { id: 'racer', name: '赛车服', map: UPPER_MAP.racer, look: STYLE_LOOK.racer },
  fatigue: { id: 'fatigue', name: '军装', map: UPPER_MAP.fatigue, look: STYLE_LOOK.fatigue },
  spacesuit: { id: 'spacesuit', name: '宇航服', map: UPPER_MAP.spacesuit, look: STYLE_LOOK.spacesuit },
};
export const LOWER_STYLES = {
  work: { id: 'work', name: '工装裤', map: LOWER_MAP.work, look: STYLE_LOOK.work },
  suit: { id: 'suit', name: '西裤', map: LOWER_MAP.suit, look: STYLE_LOOK.suit },
  uniform: { id: 'uniform', name: '校服裤', map: LOWER_MAP.uniform, look: STYLE_LOOK.uniform },
  santa: { id: 'santa', name: '圣诞裤', map: LOWER_MAP.santa, look: STYLE_LOOK.santa },
  racer: { id: 'racer', name: '赛车裤', map: LOWER_MAP.racer, look: STYLE_LOOK.racer },
  fatigue: { id: 'fatigue', name: '军裤', map: LOWER_MAP.fatigue, look: STYLE_LOOK.fatigue },
  spacesuit: { id: 'spacesuit', name: '宇航裤', map: LOWER_MAP.spacesuit, look: STYLE_LOOK.spacesuit },
};

/* 重导出, 调用方仍可以从 character.js 拿到这些 */
export { CLOTHING, DEFAULT_LOOK, DECO, clothById, decoById, resolveLook };

/* 一格 0.5 米. 与 parts.js 的 CELL 同一个数, 这里复制一份是为了不让
 * 单纯的渲染模块依赖拼装数据模块 (character 不该知道蓝图长什么样) */
const CELL = 0.5;

/*
 * 各段尺寸, 单位米.
 *
 * 竖向合计 0.35 + 0.31 + 0.20 = 0.86, 加上腰与颈两道 0.02 的缝隙正好 0.90,
 * 也就是 1.8 格. 缝隙不是浪费: 方块人如果没有缝隙, 三段会糊成一整根柱子,
 * 头和身体的界线就看不出来了.
 */
export const CHARACTER_SIZE = {
  lower: { w: 0.24, h: 0.35, d: 0.15 },
  upper: { w: 0.30, h: 0.28, d: 0.17 },
  head: { w: 0.21, h: 0.20, d: 0.21 },
  /*
   * 手臂要比直觉上更长更粗一点.
   * 第一版给 0.29 长 / 0.075 宽, 结果在斜视角下手臂和躯干糊成一块,
   * 看起来像两个护肩而不是胳膊 —— 手必须垂到腰线以下, 才能读出 手臂 这个形.
   * 0.34 的长度让手落在髋关节附近, 这是方块人该有的比例.
   */
  arm: { w: 0.085, h: 0.34, d: 0.095 },
  leg: { w: 0.10, h: 0.35, d: 0.125 },
};

/* 腰与颈的缝隙. 脖子那一道必须够宽, 否则脖子做出来也看不见 */
const GAP = 0.02;
const NECK_GAP = 0.05;

/* 三个关节高度, 全部以脚底为 0 */
export const CHARACTER_JOINT = {
  hip: CHARACTER_SIZE.lower.h,
  waist: CHARACTER_SIZE.lower.h + GAP,
  neck: CHARACTER_SIZE.lower.h + GAP + CHARACTER_SIZE.upper.h + NECK_GAP,
  top: CHARACTER_SIZE.lower.h + GAP + CHARACTER_SIZE.upper.h + NECK_GAP + CHARACTER_SIZE.head.h,
};

/*
 * 默认皮肤.
 *
 * 三段各有一个 color, 这就是换装的最小单位: 换皮肤 = 换这三个数 (将来可以
 * 再换成整张贴图). 现在先把 颜色 这一条通道打通, 贴图通道留好接口.
 */
export const DEFAULT_SKIN = {
  id: 'default',
  name: '标准涂装',
  head: { color: 0xd9c3a5, map: 'fabric' },
  upper: { color: 0x5a7f9c, map: 'fabric' },
  lower: { color: 0x3f4d5c, map: 'fabric' },
};

/*
 * 皮肤表.
 * 目前两套: 玩家的默认涂装, 以及敌方驾驶员的深红工装.
 * 后面加西装与头饰时, 款式与配色仍走这张表, 换装界面直接遍历它.
 */
export const SKINS = {
  default: DEFAULT_SKIN,
  /*
   * 敌方驾驶员.
   *
   * 不是为了好看才换色: 两台车都坐人之后, 玩家需要一个 一眼分开敌我 的线索.
   * 车体配色已经分了红蓝, 人再跟着阵营走一次, 混战时不用去数车标.
   * 颜色压得比车体暗, 于是人不会比车更抢眼 —— 他只是车里的一员.
   */
  enemy: {
    id: 'enemy',
    name: '敌方工装',
    head: { color: 0xc9a98b, map: 'fabric' },
    upper: { color: 0x8c3a32, map: 'fabric' },
    lower: { color: 0x3a2c2a, map: 'fabric' },
  },
};

/* 材质参数. 布料是纯漫反射, 金属度归零, 否则布纹会被反射吃掉 */
const FABRIC_LOOK = { roughness: 0.86, metalness: 0.03 };

/* 皮肤参数 到 材质. 每段一份独立材质, 于是换装可以只改一段 */
function makeSegmentMaterial(spec, mapOverride, lookOverride) {
  const mapKey = mapOverride || spec.map;
  const look = lookOverride || FABRIC_LOOK;
  return new THREE.MeshStandardMaterial({
    color: spec.color,
    map: mapKey ? tex(mapKey) : null,
    roughness: look.roughness,
    metalness: look.metalness,
  });
}

function boxMesh(w, h, d, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/*
 * 头.
 *
 * 方块头加两个眼睛方块. 不用贴图画脸: 眼睛做成几何之后, 换头皮肤时
 * 眼睛仍然是眼睛 (跟着走), 而画在贴图上就得每套皮肤都重画一遍脸.
 * 头顶再压一块薄片, 让头顶有一道明暗分界, 不至于像个鸡蛋.
 */
function buildHead(skin) {
  const S = CHARACTER_SIZE.head;
  const mat = makeSegmentMaterial(skin.head);
  const g = new THREE.Group();

  /*
   * 头方块以 头底 为原点向上长.
   *
   * 之前是直接摆在关节点上, 而 boxMesh 的几何是 以中心为原点 的:
   * 于是头有一半沉进躯干, 整个人的实际高度只有 0.80 而不是设计的 0.90,
   * 脖子就算做出来也完全埋在胸腔里 —— 这就是 看不出有脖子 的真正原因.
   *
   * 现在 group 原点 = 头底 = 颈关节, 与 CHARACTER_JOINT 的约定一致.
   */
  const yc = S.h / 2;
  g.add(boxMesh(S.w, S.h, S.d, mat, 0, yc, 0));

  /*
   * 脖子.
   *
   * 之前头与躯干之间只有一道 0.02 的缝, 没有任何几何 ——
   * 远看还像个方块人, 一贴近就是 头浮在肩膀上, 换装看脸的时候尤其明显.
   *
   * 这里做一根比头窄、比缝长的短柱, 上下各咬进躯干与头一点:
   * 只填满 0.02 的缝的话, 接缝处会露出一条亮线, 像套了个项圈.
   *
   * 它挂在 head 这一段, 用头的材质: 脖子是皮肤, 换头不改脖子才奇怪;
   * 而脖子跟着头一起转也无妨 —— 方块人本来就没有颈椎.
   */
  const neckW = S.w * 0.46;
  const neckD = S.d * 0.46;
  /* 从躯干顶再往下咬 0.035, 往头里咬 0.02, 于是缝两侧都被盖住 */
  const neckH = NECK_GAP + 0.055;
  const neck = boxMesh(neckW, neckH, neckD, mat, 0, -(neckH / 2) + 0.02, 0);
  g.add(neck);

  /* 眼睛: 稍微凸出正面一点, 深色, 不参与换装 */
  const eyeMat = new THREE.MeshStandardMaterial({
    color: 0x2b3339,
    roughness: 0.5,
    metalness: 0.1,
  });
  const eyeW = S.w * 0.18;
  const eyeH = S.h * 0.16;
  for (const sx of [1, -1]) {
    const eye = boxMesh(eyeW, eyeH, 0.014, eyeMat, sx * S.w * 0.21, yc + S.h * 0.08, S.d / 2);
    eye.castShadow = false;
    g.add(eye);
  }

  /*
   * 头顶薄片, 做出 头发盖住 的意思.
   * 颜色压到主色的四成: 之前给六成, 在车间的漫射光下几乎和肤色一样,
   * 头顶就是一块平的, 头看起来像个鸡蛋.
   */
  const capMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(skin.head.color).multiplyScalar(0.40).getHex(),
    roughness: 0.94,
    metalness: 0.02,
  });
  const cap = boxMesh(S.w * 1.02, S.h * 0.26, S.d * 1.02, capMat, 0, yc + S.h * 0.40, 0);
  g.add(cap);

  return { group: g, mats: [mat], extra: [eyeMat, capMat] };
}

/*
 * 上部: 躯干加两条手臂.
 *
 * 手臂挂在肩关节上, 是个独立的 pivot 子节点. 现在不动, 但位置是按关节摆的,
 * 于是将来加摆臂动画时只要转这个 pivot, 不需要重新算几何.
 * 手臂属于 上部 这一段: 换上衣皮肤时袖子跟着换, 这是常识.
 */
function buildUpper(part, style = 'work') {
  const S = CHARACTER_SIZE.upper;
  const A = CHARACTER_SIZE.arm;
  const st = UPPER_STYLES[style] || UPPER_STYLES.work;
  const mat = makeSegmentMaterial(part, st.map, st.look);
  const g = new THREE.Group();

  /* 躯干: 原点在腰部, 向上生长 */
  const torso = boxMesh(S.w, S.h, S.d, mat, 0, S.h / 2, 0);
  g.add(torso);

  const extras = [];

  /*
   * 辅助件材质.
   *
   * 一件衣服上除了底色还有 领子, 袖口, 口袋, 拉链 这些第二种颜色.
   * 它们全部挂在样式自己的分支里做, 颜色要么是这一款固定的色号,
   * 要么是主色压一档 —— 压主色出来的辅助件, 换下装颜色时也跟着走.
   */
  const accent = (color, map, rough, metal) => {
    const m = new THREE.MeshStandardMaterial({
      color,
      map: tex(map || st.map),
      roughness: rough === undefined ? st.look.roughness : rough,
      metalness: metal === undefined ? st.look.metalness : metal,
    });
    extras.push(m);
    return m;
  };
  const tint = (k) => new THREE.Color(part.color).multiplyScalar(k).getHex();

  /*
   * 袖子上的那一件.
   *
   * 袖口 / 袖条 / 压力环 属于 袖子, 而袖子在下面统一建 ——
   * 于是每个样式把自己的 袖上装饰 写成一个函数, 建臂时回调一次.
   * 写在分支里是为了让颜色与几何都留在同一处, 不要散在两个地方.
   */
  let decorateArm = null;

  if (st.id === 'suit') {
    /*
     * 西装: 一件打开的外套.
     *
     * 做法是 一层贴面 而不是真的把躯干切开:
     * 躯干仍是那个方块, 正面叠上 衬衫 V 区 + 两片翻领 + 领带.
     * 这样重心、碰撞、尺寸全都不变, 换回工装时只要把这几片撤掉.
     *
     * 为什么不做成 外套 + 内衬 两层几何:
     * 0.28 米高的躯干上再套一层 2 毫米的壳, 在斜视角下只会看到 z-fighting,
     * 而玩家真正能读出来的只有 领口那道 V 与 一条领带.
     */
    const shirtMat = new THREE.MeshStandardMaterial({
      color: 0xeceff2,
      map: tex('twill'),
      roughness: 0.82,
      metalness: 0.02,
    });
    /* 衬衫: 胸前一条窄面, 比躯干正面突出 1 厘米 */
    const shirt = boxMesh(S.w * 0.235, S.h * 0.74, 0.018, shirtMat, 0, S.h * 0.58, S.d / 2 + 0.004);
    g.add(shirt);
    extras.push(shirtMat);

    /* 翻领: 两片斜置的薄板, 从上往下向外张开 */
    const lapelMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(part.color).multiplyScalar(1.22).getHex(),
      map: tex('twill'),
      roughness: 0.78,
      metalness: 0.03,
    });
    for (const sx of [1, -1]) {
      const lapel = boxMesh(S.w * 0.24, S.h * 0.54, 0.02, lapelMat, sx * S.w * 0.185, S.h * 0.62, S.d / 2 + 0.008);
      /* 上窄下宽: 绕 Z 轴把外侧压低, 于是两条边组成一个 V */
      lapel.rotation.z = sx * 0.26;
      lapel.rotation.y = sx * -0.10;
      g.add(lapel);
    }
    extras.push(lapelMat);

    /* 领带: 深色窄条, 从领口往下, 末端略宽 */
    const tieMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(part.color).multiplyScalar(0.42).getHex(),
      map: tex('twill'),
      roughness: 0.7,
      metalness: 0.03,
    });
    const tie = boxMesh(S.w * 0.068, S.h * 0.44, 0.02, tieMat, 0, S.h * 0.50, S.d / 2 + 0.014);
    g.add(tie);
    const knot = boxMesh(S.w * 0.088, S.h * 0.10, 0.024, tieMat, 0, S.h * 0.76, S.d / 2 + 0.014);
    g.add(knot);
    extras.push(tieMat);
  } else if (st.id === 'uniform') {
    /*
     * 校服: 白底, 蓝色的 肩线 / 翻领 / 门襟.
     *
     * 深圳这类高中校服的辨识度全在那道蓝: 白衬衫加蓝领, 长裤加白侧条.
     * 单给一件白上衣, 在九个方块人里就是一块 白方块 ——
     * 所以蓝色必须做成几何, 不能只是换个色号.
     */
    const blue = accent(0x2f6cb0, 'knit', 0.86, 0.02);
    /* 肩线: 一道蓝压在躯干顶上, 前后都露出来 */
    g.add(boxMesh(S.w * 1.015, 0.018, S.d * 1.015, blue, 0, S.h * 0.965, 0));
    /* polo 领: 两片斜置的蓝, 中间留一个开口 */
    for (const sx of [1, -1]) {
      const leaf = boxMesh(S.w * 0.26, S.h * 0.13, 0.012, blue, sx * S.w * 0.145, S.h * 0.855, S.d / 2 + 0.004);
      leaf.rotation.z = sx * 0.46;
      leaf.rotation.y = sx * -0.14;
      g.add(leaf);
    }
    /* 前襟: 一条蓝线, 衬衫的纽扣门襟 */
    g.add(boxMesh(0.012, S.h * 0.52, 0.012, blue, 0, S.h * 0.42, S.d / 2 + 0.003));
    /* 袖口: 一圈蓝边, 校服短袖的收口 */
    decorateArm = (pivot) => {
      pivot.add(boxMesh(A.w * 1.045, 0.026, A.d * 1.045, blue, 0, -A.h + 0.014, 0));
    };
  } else if (st.id === 'santa') {
    /*
     * 圣诞老人: 正红底, 白毛边与黑腰带.
     *
     * 红衣服本身是最好画的一件 —— 难的是让它不像一块红布.
     * 下摆的白毛, 领口那一圈白, 中间的黑腰带加金扣:
     * 这三样一到位, 隔着半个场地也认得出是谁.
     */
    const fur = accent(0xf4f2ee, 'wool', 0.95, 0.02);
    const belt = accent(0x1a1a1c, 'fabric', 0.5, 0.12);
    const gold = accent(0xd8b24a, 'iron', 0.32, 0.72);
    /* 下摆白毛 */
    g.add(boxMesh(S.w * 1.06, 0.05, S.d * 1.06, fur, 0, 0.028, 0));
    /* 领口白毛 */
    g.add(boxMesh(S.w * 0.56, 0.042, S.d * 1.02, fur, 0, S.h * 0.955, 0));
    /* 黑腰带 + 金扣 */
    g.add(boxMesh(S.w * 1.045, 0.038, S.d * 1.045, belt, 0, S.h * 0.44, 0));
    g.add(boxMesh(0.05, 0.05, 0.012, gold, 0, S.h * 0.44, S.d / 2 + 0.006));
    /* 袖口白毛 */
    decorateArm = (pivot) => {
      pivot.add(boxMesh(A.w * 1.06, 0.03, A.d * 1.06, fur, 0, -A.h + 0.016, 0));
    };
  } else if (st.id === 'racer') {
    /*
     * 赛车服: 藏青底, 白侧条, 前中拉链, 立领.
     *
     * 赛车服的形是 紧身 + 竖条: 一条白条从肩拉到腰, 前中一条浅色拉链线,
     * 领口立起来一圈. 只换一块深蓝会有 工装 的松弛感, 立领一加就收紧.
     */
    const light = accent(0xf2f5f8, 'sheen', 0.38, 0.14);
    const dark = accent(0x0b0f16, 'sheen', 0.72, 0.04);
    const warm = accent(0xe8641e, 'sheen', 0.5, 0.1);
    /* 立领 */
    g.add(boxMesh(S.w * 0.48, 0.032, S.d * 1.02, dark, 0, S.h * 0.974, 0));
    /* 前中拉链 */
    g.add(boxMesh(0.014, S.h * 0.84, 0.012, light, 0, S.h * 0.44, S.d / 2 + 0.003));
    /* 两侧白条 */
    for (const sx of [1, -1]) {
      g.add(boxMesh(S.w * 0.075, S.h * 0.62, 0.014, light, sx * S.w * 0.33, S.h * 0.58, S.d / 2 + 0.002));
    }
    /* 胸前小徽标 */
    g.add(boxMesh(0.03, 0.022, 0.01, warm, -S.w * 0.22, S.h * 0.78, S.d / 2 + 0.008));
    /* 袖上白条 */
    decorateArm = (pivot, sx) => {
      pivot.add(boxMesh(0.01, A.h * 0.82, A.d * 0.94, light, sx * (A.w / 2 + 0.004), -A.h * 0.55, 0));
    };
  } else if (st.id === 'fatigue') {
    /*
     * 绿色军装: 橄榄绿底, 四个口袋, 肩章, 立领.
     *
     * 军装与工装的颜色靠得很近, 于是靠 口袋与肩章 这种硬细节分开.
     * 口袋上沿压一道浅卡其, 0.9 米高的人身上, 这道亮边是唯一能读出来的线.
     */
    const dark = accent(tint(0.72), 'canvas', 0.92, 0.02);
    const pocket = accent(tint(0.86), 'canvas', 0.92, 0.02);
    const khaki = accent(0x8e8a6a, 'canvas', 0.9, 0.03);
    /* 立领 */
    g.add(boxMesh(S.w * 0.46, 0.026, S.d * 1.02, dark, 0, S.h * 0.976, 0));
    /* 两个胸袋, 各带一道浅卡其上沿. 袋布只压一档色, 压成纯黑会读成两块贴纸 */
    for (const sx of [1, -1]) {
      g.add(boxMesh(S.w * 0.22, S.h * 0.24, 0.014, pocket, sx * S.w * 0.21, S.h * 0.60, S.d / 2 + 0.003));
      g.add(boxMesh(S.w * 0.225, 0.008, 0.016, khaki, sx * S.w * 0.21, S.h * 0.715, S.d / 2 + 0.004));
    }
    /* 肩章 */
    for (const sx of [1, -1]) {
      g.add(boxMesh(S.w * 0.20, 0.012, S.d * 0.42, dark, sx * S.w * 0.27, S.h * 0.973, 0));
    }
  } else if (st.id === 'spacesuit') {
    /*
     * 宇航服: 本白底, 灰加强块, 胸口控制面板, 领环.
     *
     * 宇航服的白要压得住: 全白的人在浅色车库里会糊成一片,
     * 于是肩背一圈灰、胸口一块深色面板、领口一圈领环 ——
     * 三块深色把轮廓钉住, 白才有 鼓起来 的体积.
     */
    const grey = accent(0x8e98a2, 'foil', 0.58, 0.08);
    const dark = accent(0x323c47, 'fabric', 0.5, 0.15);
    const lamp = new THREE.MeshStandardMaterial({
      color: 0x6fe0ff,
      emissive: 0x35b6e0,
      emissiveIntensity: 0.7,
      roughness: 0.3,
      metalness: 0.2,
    });
    extras.push(lamp);
    /* 肩背一圈加强 */
    g.add(boxMesh(S.w * 1.03, 0.05, S.d * 1.03, grey, 0, S.h * 0.86, 0));
    /* 胸口控制面板 + 两粒指示灯 */
    g.add(boxMesh(S.w * 0.32, S.h * 0.24, 0.02, dark, 0, S.h * 0.60, S.d / 2 + 0.005));
    g.add(boxMesh(0.016, 0.016, 0.01, lamp, -0.026, S.h * 0.64, S.d / 2 + 0.015));
    g.add(boxMesh(0.016, 0.016, 0.01, lamp, 0.002, S.h * 0.64, S.d / 2 + 0.015));
    /* 领环: 头盔坐在这一圈上 */
    g.add(boxMesh(S.w * 0.54, 0.045, S.d * 0.94, grey, 0, S.h - 0.008, 0));
    /* 袖子上的压力环 */
    decorateArm = (pivot) => {
      for (const y of [-A.h * 0.40, -A.h * 0.72]) {
        pivot.add(boxMesh(A.w * 1.05, 0.022, A.d * 1.05, grey, 0, y, 0));
      }
    };
  } else {
    /* 工装: 胸前一块浅色胸甲片, 让正面有辨识度, 也标出 正面是 +Z */
    const plateMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(part.color).multiplyScalar(1.28).getHex(),
      map: tex(st.map),
      roughness: 0.7,
      metalness: 0.06,
    });
    const plate = boxMesh(S.w * 0.5, S.h * 0.46, 0.02, plateMat, 0, S.h * 0.56, S.d / 2);
    g.add(plate);
    extras.push(plateMat);
  }

  /*
   * 两条手臂: pivot 在肩, 几何从 pivot 往下挂.
   *
   * 这条缝隙与前后偏移是这一版最关键的修正.
   * 之前手臂贴着躯干 (缝 6 毫米, 前后居中), 在斜视角下手臂的下半段
   * 被躯干挡住, 只有肩头露出来, 于是整个人看起来像戴了两个护肩.
   *
   * 两处一起动:
   * - 缝隙拉到 22 毫米, 手臂在侧面完整露出来;
   * - 往前挪 6 毫米, 于是正面看手臂也压在躯干轮廓之外,
   *   不会因为躯干比肩膀深而在正面被吃掉.
   */
  const armGap = 0.022;
  const armFwd = 0.006;
  const arms = [];
  for (const sx of [1, -1]) {
    const pivot = new THREE.Group();
    pivot.position.set(sx * (S.w / 2 + A.w / 2 + armGap), S.h * 0.90, armFwd);
    pivot.name = sx > 0 ? 'armR' : 'armL';
    /* 手臂几何的中心在 pivot 下方半个臂长 */
    const arm = boxMesh(A.w, A.h, A.d, mat, 0, -A.h / 2, 0);
    pivot.add(arm);
    if (decorateArm) decorateArm(pivot, sx);
    g.add(pivot);
    arms.push(pivot);
  }

  return { group: g, mats: [mat], extra: extras, arms };
}

/*
 * 下部: 两条腿.
 *
 * 腿同样挂髋关节 pivot, 为走路动画留位.
 * 每条腿分 大腿 + 靴子 两段几何, 靴子用更深一档的颜色 ——
 * 一个纯色柱体看不出是腿, 有靴子就有了 站立 的形.
 */
export function buildLower(part, style = 'work') {
  const S = CHARACTER_SIZE.lower;
  const L = CHARACTER_SIZE.leg;
  const st = LOWER_STYLES[style] || LOWER_STYLES.work;
  const mat = makeSegmentMaterial(part, st.map, st.look);
  const g = new THREE.Group();

  /*
   * 鞋 / 靴规格.
   *
   * 一双鞋决定 这个人站在哪儿: 厚底工装靴, 薄底皮鞋, 白球鞋, 作训靴,
   * 赛车薄靴, 宇航加压靴, 圣诞黑靴 —— 七种鞋的高度、宽深与反光都不同.
   * 全部写在一张表里: 之前是到处 st.id === 'suit' ? ... : ..., 每加一款
   * 就要回到三个地方补三元表达式, 迟早会漏一处.
   *
   * shade 是无固定色时的压暗倍数; 有 color 就直接用那个色.
   */
  const SHOE_SPEC = {
    work: { h: 0.30, w: 1.15, d: 1.14, shade: 0.42, rough: 0.94, metal: 0.02, fwd: 0.012, color: null },
    suit: { h: 0.22, w: 1.10, d: 1.30, shade: 0.40, rough: 0.42, metal: 0.22, fwd: 0.022, color: null },
    uniform: { h: 0.24, w: 1.06, d: 1.30, rough: 0.55, metal: 0.04, fwd: 0.020, color: 0xf4f6f8 },
    santa: { h: 0.27, w: 1.14, d: 1.18, rough: 0.50, metal: 0.08, fwd: 0.014, color: 0x1b1d22 },
    racer: { h: 0.20, w: 1.08, d: 1.34, rough: 0.32, metal: 0.20, fwd: 0.026, color: 0x161d2b },
    fatigue: { h: 0.34, w: 1.18, d: 1.16, rough: 0.62, metal: 0.05, fwd: 0.012, color: 0x14161a },
    spacesuit: { h: 0.30, w: 1.12, d: 1.22, rough: 0.50, metal: 0.14, fwd: 0.016, color: 0x9aa3ac },
  };
  const shoe = SHOE_SPEC[st.id] || SHOE_SPEC.work;
  const shoeH = L.h * shoe.h;
  const shoeMat = new THREE.MeshStandardMaterial({
    color: shoe.color === null || shoe.color === undefined
      ? new THREE.Color(part.color).multiplyScalar(shoe.shade).getHex()
      : shoe.color,
    map: tex(st.map),
    roughness: shoe.rough,
    metalness: shoe.metal,
  });

  /* 腿上的辅助件材质, 与上装用同一套思路: 固定色或主色压一档 */
  const extras = [shoeMat];
  const accent = (color, rough, metal) => {
    const m = new THREE.MeshStandardMaterial({
      color,
      map: tex(st.map),
      roughness: rough === undefined ? st.look.roughness : rough,
      metalness: metal === undefined ? st.look.metalness : metal,
    });
    extras.push(m);
    return m;
  };
  const tint = (k) => new THREE.Color(part.color).multiplyScalar(k).getHex();

  /*
   * 每条腿上的那一件: 侧条 / 靴口毛 / 膝条 / 侧袋 / 绗缝环.
   * 与上装的 decorateArm 同一个套路, 写在样式分支里, 建腿时回调.
   */
  let decorateLeg = null;

  if (st.id === 'uniform') {
    /* 校服长裤: 蓝底, 外侧一道白条 —— 深圳校服裤最好认的就是这道白 */
    const white = accent(0xf4f6f8, 0.86, 0.02);
    decorateLeg = (pivot, sx) => {
      pivot.add(boxMesh(0.022, L.h * 0.88, L.d * 0.86, white, sx * (L.w / 2 + 0.002), -L.h * 0.46, 0));
    };
  } else if (st.id === 'santa') {
    /* 圣诞裤: 红底, 靴口一圈白毛 */
    const fur = accent(0xf4f2ee, 0.95, 0.02);
    decorateLeg = (pivot) => {
      pivot.add(boxMesh(L.w * 1.18, 0.035, L.d * 1.20, fur, 0, -L.h + shoeH + 0.016, 0));
    };
  } else if (st.id === 'racer') {
    /* 赛车裤: 藏青底, 外侧白条 + 膝上深色护块 */
    const white = accent(0xf2f5f8, 0.38, 0.14);
    const dark = accent(0x0b0f16, 0.72, 0.04);
    decorateLeg = (pivot, sx) => {
      pivot.add(boxMesh(0.012, L.h * 0.80, L.d * 0.9, white, sx * (L.w / 2 + 0.003), -L.h * 0.50, 0));
      pivot.add(boxMesh(L.w * 0.86, L.h * 0.13, 0.012, dark, 0, -L.h * 0.28, L.d / 2 + 0.003));
    };
  } else if (st.id === 'fatigue') {
    /* 军裤: 橄榄底, 大腿侧袋 + 口袋压边 */
    const dark = accent(tint(0.72), 0.92, 0.02);
    const khaki = accent(0x8e8a6a, 0.9, 0.03);
    decorateLeg = (pivot, sx) => {
      pivot.add(boxMesh(0.012, L.h * 0.22, L.d * 0.52, dark, sx * (L.w / 2 + 0.004), -L.h * 0.36, 0));
      pivot.add(boxMesh(0.014, 0.008, L.d * 0.54, khaki, sx * (L.w / 2 + 0.004), -L.h * 0.25, 0));
    };
  } else if (st.id === 'spacesuit') {
    /* 宇航裤: 本白底, 两道灰绗缝环 */
    const grey = accent(0x8e98a2, 0.58, 0.08);
    decorateLeg = (pivot) => {
      for (const y of [-L.h * 0.42, -L.h * 0.66]) {
        pivot.add(boxMesh(L.w * 1.04, 0.024, L.d * 1.04, grey, 0, y, 0));
      }
    };
  }

  /*
   * 两条腿必须分得开.
   *
   * 第一版腿中心距只有 0.024×2 + 0.1 ≈ 0.124, 而腿宽 0.1,
   * 间隙只剩 2 毫米 —— 在斜视角下两条腿直接糊成一根柱子, 人就成了 圆规.
   * 现在中心距拉到 腿宽 + 0.05, 中间留出一指宽的缝, 站着的时候才看得出是两条腿.
   */
  const legGap = 0.05;
  const legs = [];
  for (const sx of [1, -1]) {
    const pivot = new THREE.Group();
    pivot.position.set(sx * (L.w / 2 + legGap / 2), S.h, 0);
    pivot.name = sx > 0 ? 'legR' : 'legL';

    /* 腿从髋往下, 中心在 pivot 下方 */
    const leg = boxMesh(L.w, L.h, L.d, mat, 0, -L.h / 2, 0);
    pivot.add(leg);

    /*
     * 鞋: 高度、宽深、前伸、颜色都按这一款的表来.
     * 鞋必须比裤腿深得多 (或干脆换色), 才读得出 站在地上.
     */
    pivot.add(boxMesh(L.w * shoe.w, shoeH, L.d * shoe.d, shoeMat, 0, -L.h + shoeH / 2, shoe.fwd));

    /*
     * 西裤的裤线: 正面一条极窄的亮线.
     * 它是 熨过的西裤 唯一在小尺寸上还能读出来的特征;
     * 不画的话 两条直筒裤腿 和 工装裤 在远处看不出区别.
     */
    if (st.id === 'suit') {
      const crease = boxMesh(L.w * 0.12, L.h * 0.96, 0.012, mat, 0, -L.h / 2, L.d / 2);
      pivot.add(crease);
    }

    if (decorateLeg) decorateLeg(pivot, sx);

    g.add(pivot);
    legs.push(pivot);
  }

  return { group: g, mats: [mat], extra: extras, legs };
}

/*
 * 装饰.
 *
 * 挂在 head 节点的原点 (颈关节) 上, 头顶在本地 y = head.h, 脸在 z = H.d/2.
 * 返回 null 表示 不戴.
 *
 * 分类口径 (与 clothing.js 的声明一致, 长期有效):
 * 这里全部是 戴上去 的东西 —— 帽子, 头盔, 面具, 口罩, 护目镜, 眼镜, 雪茄.
 * 它们不改头的颜色也不改五官, 只是往头的前面 / 上面 / 侧面挂几何.
 * 肤色与发型属于 头部, 由 buildHead 管; 两边永远不写对方的材质.
 *
 * 所有几何都以头段尺寸 H 为基准. 换头段尺寸时装饰会跟着缩放,
 * 不需要为每个装饰记一套绝对坐标.
 */

/* 装饰的材质. 与段材质同一个原则: 每件一件独立材质, 换装饰时整件换掉 */
function dmat(color, opts = {}) {
  const {
    map = 'fabric', rough = 0.7, metal = 0.05,
    emissive = 0, emissiveIntensity = 0,
  } = opts;
  const m = new THREE.MeshStandardMaterial({
    color,
    map: map ? tex(map) : null,
    roughness: rough,
    metalness: metal,
  });
  if (emissive) {
    m.emissive.setHex(emissive);
    m.emissiveIntensity = emissiveIntensity;
  }
  return m;
}

/*
 * 鸭舌帽: 帽顶 (略大于头的扁盒) + 帽檐 (前伸的薄片) + 帽带 (一圈深色).
 * 只做帽顶的话, 从正面看就是一个方盒扣在头上, 分不出是帽子还是头发;
 * 帽檐是唯一能让 正面 一眼读出来的部件.
 */
function decoCap(H, d) {
  const g = new THREE.Group();
  const crownMat = dmat(d.color, { map: 'fabric', rough: 0.7, metal: 0.03 });
  const crownH = H.h * 0.40;
  g.add(boxMesh(H.w * 1.08, crownH, H.d * 1.08, crownMat, 0, H.h + crownH / 2, 0));

  const brimMat = dmat(new THREE.Color(d.color).multiplyScalar(0.80).getHex(), { map: 'fabric', rough: 0.72, metal: 0.03 });
  const brim = boxMesh(H.w * 0.96, 0.02, H.d * 0.74, brimMat, 0, H.h - 0.012, H.d * 0.58);
  brim.rotation.x = 0.14;
  g.add(brim);

  const bandMat = dmat(new THREE.Color(d.color).multiplyScalar(0.45).getHex(), { rough: 0.8, metal: 0.02 });
  g.add(boxMesh(H.w * 1.10, 0.016, H.d * 1.10, bandMat, 0, H.h + 0.008, 0));

  return { group: g, mats: [crownMat, brimMat, bandMat] };
}

/*
 * 圣诞帽: 红帽筒 + 白毛边 + 倒向一侧的尖头 + 绒球.
 *
 * 圆顶的红帽子在这个方块美学里读不出来 —— 必须是 筒 + 尖头 + 白边 三段,
 * 尖头还得分明地歪出去, 否则从正面看就是一块红色的方砖扣在头上.
 */
function decoSantaHat(H, d) {
  const g = new THREE.Group();
  const red = dmat(d.color, { map: 'wool', rough: 0.93, metal: 0.02 });
  const fur = dmat(0xf7f5f1, { map: 'wool', rough: 0.96, metal: 0.02 });

  const crownH = H.h * 0.50;
  g.add(boxMesh(H.w * 1.06, crownH, H.d * 1.06, red, 0, H.h + crownH / 2 - 0.010, -0.004));

  /* 尖头: 一段更窄的红, 绕 Z 轴倒向右侧 */
  const tipH = H.h * 0.26;
  const tip = boxMesh(H.w * 0.54, tipH, H.d * 0.54, red, 0.030, H.h + crownH + tipH / 2 - 0.024, -0.010);
  tip.rotation.z = -0.36;
  g.add(tip);

  /* 白毛边: 压住 帽筒 与 头 的接缝. 薄一点, 否则整顶帽子以白为主 */
  g.add(boxMesh(H.w * 1.14, 0.028, H.d * 1.14, fur, 0, H.h - 0.004, 0));

  /* 绒球: 挂在尖头末端 */
  g.add(boxMesh(0.040, 0.040, 0.040, fur, 0.066, H.h + crownH + tipH - 0.006, -0.010));

  return { group: g, mats: [red, fur] };
}

/*
 * 赛车头盔: 一整块壳 + 黑面罩 + 白顶条 + 尾翼.
 *
 * 壳把整颗头连头发一起包进去 —— 这是全盔的定义, 也是它和 鸭舌帽 的区别.
 * 壳取队色而不是白色: 白壳在这间高调的车库里连自己的轮廓都没有,
 * 一颗白脑袋加一圈白边, 谁也看不出那是头盔.
 * 面罩另配一圈深色镜框, 于是黑玻璃与红壳之间有一道硬边.
 */
function decoRaceHelmet(H, d) {
  const g = new THREE.Group();
  const shell = dmat(d.color, { map: 'sheen', rough: 0.34, metal: 0.12 });
  const visor = dmat(0x0b0e13, { map: null, rough: 0.22, metal: 0.15 });
  const frame = dmat(0x1c222b, { map: 'sheen', rough: 0.5, metal: 0.1 });
  const white = dmat(0xf2f4f8, { map: 'sheen', rough: 0.4, metal: 0.1 });

  const shellW = H.w * 1.16;
  const shellH = H.h * 1.14;
  const shellD = H.d * 1.16;
  const cy = H.h * 0.53;
  g.add(boxMesh(shellW, shellH, shellD, shell, 0, cy, 0));

  /* 镜框: 比面罩大一圈的深色板, 先铺一层, 再压黑玻璃 */
  g.add(boxMesh(H.w * 1.06, H.h * 0.32, 0.014, frame, 0, H.h * 0.62, shellD / 2 + 0.004));
  g.add(boxMesh(H.w * 1.00, H.h * 0.25, 0.012, visor, 0, H.h * 0.62, shellD / 2 + 0.014));
  /* 下巴护条 */
  g.add(boxMesh(H.w * 1.02, 0.026, 0.028, shell, 0, H.h * 0.30, shellD / 2 + 0.004));
  /* 头顶白条 */
  g.add(boxMesh(0.032, 0.014, shellD * 1.01, white, 0, cy + shellH / 2 + 0.004, 0));
  /* 尾翼: 后脑一块向下的斜板 */
  const fin = boxMesh(H.w * 0.86, 0.016, 0.05, white, 0, cy + shellH / 2 - 0.008, -shellD * 0.56);
  fin.rotation.x = -0.22;
  g.add(fin);
  /* 侧面通风口 */
  for (const sx of [1, -1]) {
    g.add(boxMesh(0.014, 0.03, 0.05, frame, sx * (shellW / 2 + 0.002), H.h * 0.55, -0.01));
  }

  return { group: g, mats: [shell, visor, frame, white] };
}

/*
 * 宇航头盔: 大壳 + 一块大玻璃面罩 + 领环.
 *
 * 它必须比赛车盔更大更圆 (壳比头宽出四分之一), 否则两个人站在一起
 * 分不出 谁戴的是哪一顶. 面罩取浅蓝而不是黑: 宇航盔读的是 看得见脸 的球面玻璃,
 * 赛车盔读的是 看不见脸 的黑面罩.
 */
function decoSpaceHelmet(H, d) {
  const g = new THREE.Group();
  const shell = dmat(d.color, { map: 'foil', rough: 0.52, metal: 0.10 });
  const glass = dmat(0x1f6f92, { map: null, rough: 0.14, metal: 0.25, emissive: 0x2f9fc4, emissiveIntensity: 0.30 });
  const ring = dmat(0x7d8791, { map: 'iron', rough: 0.4, metal: 0.35 });
  const blue = dmat(0x2f6f9e, { map: 'sheen', rough: 0.4, metal: 0.2 });

  const shellW = H.w * 1.26;
  const shellH = H.h * 1.22;
  const shellD = H.d * 1.28;
  const cy = H.h * 0.55;
  g.add(boxMesh(shellW, shellH, shellD, shell, 0, cy, 0));

  /* 面罩开口一圈灰框: 白壳上唯一的深色分割, 没有它头就是个白盒子 */
  g.add(boxMesh(H.w * 1.04, H.h * 0.46, 0.016, ring, 0, H.h * 0.60, shellD / 2 + 0.004));
  /* 大面罩: 一整块蓝玻璃盖住整张脸 */
  g.add(boxMesh(H.w * 0.96, H.h * 0.38, 0.014, glass, 0, H.h * 0.60, shellD / 2 + 0.014));
  /* 下颌一圈灰块, 让壳的下半截有重量 */
  g.add(boxMesh(H.w * 1.00, 0.026, 0.030, ring, 0, H.h * 0.28, shellD / 2 + 0.002));
  /* 领环: 头盔坐在这一圈上 */
  g.add(boxMesh(H.w * 0.86, 0.034, H.d * 0.84, ring, 0, -0.006, 0));
  /* 顶部一道蓝条 */
  g.add(boxMesh(0.030, 0.012, shellD * 0.98, blue, 0, cy + shellH / 2 + 0.004, 0));

  return { group: g, mats: [shell, glass, ring, blue] };
}

/*
 * 小丑面具: 白底板 + 两个菱形黑眼 + 红鼻头 + 红嘴角.
 *
 * 面具盖住整张脸, 但五官是 画在面具上的几何 —— 于是玩家换肤色时
 * 面具还是那个面具, 不会跟着变色. 这正是 装饰与头部分开 的意义.
 */
function decoClownMask(H, d) {
  const g = new THREE.Group();
  const white = dmat(d.color, { map: 'fabric', rough: 0.62, metal: 0.02 });
  const red = dmat(0xa81d1f, { map: 'fabric', rough: 0.5, metal: 0.04 });
  const black = dmat(0x17191d, { map: null, rough: 0.4, metal: 0.1 });

  /* 底板: 比白板大一圈的黑板垫在后面, 于是白板在浅色脸前有一道黑边 */
  g.add(boxMesh(H.w * 1.02, H.h * 0.95, 0.010, black, 0, H.h * 0.47, H.d / 2 + 0.006));
  /* 白板: 盖住整张脸, 比头略窄, 免得从两侧看见板厚 */
  g.add(boxMesh(H.w * 0.95, H.h * 0.88, 0.018, white, 0, H.h * 0.49, H.d / 2 + 0.014));

  /* 眼睛: 两个 45 度的方块, 转过来就是菱形 */
  for (const sx of [1, -1]) {
    const eye = boxMesh(0.034, 0.034, 0.010, black, sx * H.w * 0.21, H.h * 0.65, H.d / 2 + 0.024);
    eye.rotation.z = Math.PI / 4;
    g.add(eye);
  }

  /* 红鼻头: 比脸突出 3 厘米, 从侧面也看得见 */
  g.add(boxMesh(0.044, 0.044, 0.032, red, 0, H.h * 0.53, H.d / 2 + 0.034));

  /* 红嘴: 两段斜条, 拼成一个笑 */
  for (const sx of [1, -1]) {
    const lip = boxMesh(0.054, 0.013, 0.012, red, sx * H.w * 0.15, H.h * 0.30, H.d / 2 + 0.022);
    lip.rotation.z = sx * 0.26;
    g.add(lip);
  }

  return { group: g, mats: [white, red, black] };
}

/*
 * 黑色口罩: 一块盖住口鼻的黑布 + 鼻夹 + 两条耳绳.
 *
 * 口罩只盖下半张脸 —— 眼睛必须露出来, 否则它就成了面具.
 * 耳绳是 戴口罩 与 贴一块黑方块 的唯一区别.
 */
function decoBlackMask(H, d) {
  const g = new THREE.Group();
  const cloth = dmat(d.color, { map: 'fabric', rough: 0.85, metal: 0.02 });
  const strap = dmat(0x2c3138, { map: 'fabric', rough: 0.6, metal: 0.05 });

  /* 布面: 从鼻梁下盖到下巴 */
  g.add(boxMesh(H.w * 0.90, H.h * 0.42, 0.022, cloth, 0, H.h * 0.26, H.d / 2 + 0.010));
  /* 鼻夹: 顶沿一道细金属 */
  g.add(boxMesh(0.052, 0.012, 0.010, strap, 0, H.h * 0.395, H.d / 2 + 0.020));
  /* 耳绳: 沿脸侧向后 */
  for (const sx of [1, -1]) {
    g.add(boxMesh(0.008, 0.008, H.d * 0.72, strap, sx * H.w * 0.50, H.h * 0.27, H.d * 0.06));
  }

  return { group: g, mats: [cloth, strap] };
}

/*
 * 蓝色玻璃护目镜: 深色镜框 + 发光蓝玻璃 + 头带.
 *
 * 它是 科技感 的那一件: 玻璃自发光 (emissive), 于是逆光也亮.
 * 镜框压深、玻璃压亮, 两块一起才读得出 护目镜 而不是 眼罩.
 */
function decoGlassGoggles(H, d) {
  const g = new THREE.Group();
  const frame = dmat(0x1f2a33, { map: 'sheen', rough: 0.4, metal: 0.3 });
  const glass = dmat(d.color, { map: null, rough: 0.08, metal: 0.55, emissive: 0x39c6f0, emissiveIntensity: 0.55 });

  /* 镜框: 一整条横过眼睛 */
  g.add(boxMesh(H.w * 1.08, H.h * 0.30, 0.024, frame, 0, H.h * 0.60, H.d / 2 + 0.008));
  /* 蓝玻璃: 比镜框再往前 1 厘米 */
  g.add(boxMesh(H.w * 0.98, H.h * 0.22, 0.012, glass, 0, H.h * 0.60, H.d / 2 + 0.024));
  /* 头带: 沿两侧向后 */
  for (const sx of [1, -1]) {
    g.add(boxMesh(0.016, 0.020, H.d * 0.90, frame, sx * (H.w * 0.54 + 0.006), H.h * 0.60, -0.006));
  }

  return { group: g, mats: [frame, glass] };
}

/*
 * 皇家眼镜: 金框 + 深色镜片 + 鼻梁 + 镜腿 + 鼻梁上一枚小金冠.
 *
 * 眼镜不遮眼, 只压一条金边在眼前 —— 在 0.9 米高的人身上,
 * 金框与深镜片的对比是唯一能读出来的东西, 镜架的厚度倒无所谓.
 */
function decoRoyalGlasses(H, d) {
  const g = new THREE.Group();
  const gold = dmat(d.color, { map: 'iron', rough: 0.34, metal: 0.55 });
  const lens = dmat(0x171c22, { map: null, rough: 0.2, metal: 0.15 });

  for (const sx of [1, -1]) {
    /* 金框: 一块略大的金板, 镜片压在上面, 于是四周露出一圈金边 */
    g.add(boxMesh(0.070, 0.052, 0.008, gold, sx * 0.050, H.h * 0.60, H.d / 2 + 0.008));
    g.add(boxMesh(0.058, 0.040, 0.008, lens, sx * 0.050, H.h * 0.60, H.d / 2 + 0.014));
  }

  /* 鼻梁 */
  g.add(boxMesh(0.026, 0.010, 0.010, gold, 0, H.h * 0.62, H.d / 2 + 0.010));
  /* 镜腿: 两条向后 */
  for (const sx of [1, -1]) {
    g.add(boxMesh(0.010, 0.010, H.d * 0.86, gold, sx * (H.w * 0.50 + 0.002), H.h * 0.60, -0.004));
  }
  /* 鼻梁上一枚小金冠: 皇家 这两个字全压在这一块上 */
  g.add(boxMesh(0.020, 0.012, 0.010, gold, 0, H.h * 0.685, H.d / 2 + 0.010));

  return { group: g, mats: [gold, lens] };
}

/*
 * 雪茄: 一根从嘴右角伸出去的细圆柱 + 灰烬 + 火头.
 *
 * 圆柱是唯一一处不是方块的地方 —— 烟本来就不是方的, 用方块削一根
 * 反而看不出来是雪茄. 火头给 emissive, 于是它在一片漫射光里是亮的.
 */
function decoCigar(H, d) {
  const g = new THREE.Group();
  const body = dmat(d.color, { map: 'wood', rough: 0.8, metal: 0.02 });
  const ash = dmat(0x6e6a62, { map: null, rough: 0.9, metal: 0.02 });
  const ember = dmat(0xff5a1e, { map: null, rough: 0.5, metal: 0.05, emissive: 0xff3c00, emissiveIntensity: 1.1 });

  const R = 0.013;
  const LEN = 0.085;

  /* 先建一根沿 +Z 的烟, 再整根掰到嘴右角、朝前偏右斜着伸出去.
   * 正对着镜头放的雪茄只剩一个圆头, 看不出是烟 —— 长度要在侧向上露出来. */
  const stick = new THREE.Group();
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(R, R * 0.92, LEN, 10), body);
  cyl.rotation.x = Math.PI / 2;
  cyl.position.set(0, 0, LEN / 2);
  cyl.castShadow = true;
  cyl.receiveShadow = true;
  stick.add(cyl);
  stick.add(boxMesh(0.026, 0.026, 0.012, ash, 0, 0, LEN + 0.002));
  stick.add(boxMesh(0.020, 0.020, 0.010, ember, 0, 0, LEN + 0.011));

  const pivot = new THREE.Group();
  pivot.position.set(H.w * 0.24, H.h * 0.17, H.d / 2 - 0.004);
  pivot.rotation.y = 0.86;
  pivot.rotation.x = 0.10;
  pivot.add(stick);
  g.add(pivot);

  return { group: g, mats: [body, ash, ember] };
}

const DECO_BUILDERS = {
  cap: decoCap,
  santaHat: decoSantaHat,
  raceHelmet: decoRaceHelmet,
  spaceHelmet: decoSpaceHelmet,
  clownMask: decoClownMask,
  blackMask: decoBlackMask,
  glassGoggles: decoGlassGoggles,
  royalGlasses: decoRoyalGlasses,
  cigar: decoCigar,
};

function buildDeco(decoId) {
  const item = DECO[decoId] || DECO.none;
  if (item.id === 'none') return null;
  const build = DECO_BUILDERS[item.id];
  if (!build) return null;
  return build(CHARACTER_SIZE.head, item);
}

/*
 * 组装一个人物.
 *
 * 返回的 Group 上挂 userData.segments, 每一段都有:
 *   node      该段的 Group (可以整体替换)
 *   mats      该段的主材质数组 (换装改颜色/贴图就改这里)
 *   skin      当前皮肤的这一段配置
 * 三段的关节节点 (armR/armL/legR/legL) 直接挂在 root 下面可以查得到,
 * 将来做动画时不用再翻结构.
 *
 * look 是 款式 + 装饰 的可选配置:
 *   { upper: 'u_suit_0', lower: 'l_suit_0', head: 'h_skin_1', deco: 'cap' }
 * 只给颜色不给款式时, 两段都是工装、不戴装饰 —— 与这一版之前的行为一致.
 */
export function createCharacter(skinId = 'default', look = {}) {
  const skin = SKINS[skinId] || DEFAULT_SKIN;
  const picked = resolveLook(look);
  /*
   * 颜色来源.
   *
   * 玩家 (default) 用 选中的单品 的颜色; 敌方 (enemy) 用阵营皮肤,
   * 因为敌车是编译出来的, 它的 look 永远是空的 —— 若也走单品解析,
   * 敌方驾驶员会穿上玩家的衣服, 两台车就分不出来了.
   */
  const fromLook = skinId !== 'enemy';
  const colorOf = (part) =>
    fromLook && picked[part]
      ? picked[part].color
      : skin[part].color;

  const style = {
    upper: fromLook && picked.upper ? picked.upper.style : 'work',
    lower: fromLook && picked.lower ? picked.lower.style : 'work',
  };

  const upperSkin = { color: colorOf('upper'), map: UPPER_STYLES[style.upper].map };
  const lowerSkin = { color: colorOf('lower'), map: LOWER_STYLES[style.lower].map };
  const headSkin = { color: colorOf('head'), map: 'fabric' };

  const root = new THREE.Group();
  root.name = 'character';

  const lower = buildLower(lowerSkin, style.lower);
  lower.group.position.y = 0;
  lower.group.name = 'segLower';
  root.add(lower.group);

  const upper = buildUpper(upperSkin, style.upper);
  upper.group.position.y = CHARACTER_JOINT.waist;
  upper.group.name = 'segUpper';
  root.add(upper.group);

  const head = buildHead({ head: headSkin });
  head.group.position.y = CHARACTER_JOINT.neck;
  head.group.name = 'segHead';
  root.add(head.group);

  root.userData.segments = {
    head: { node: head.group, mats: head.mats, extra: head.extra },
    upper: { node: upper.group, mats: upper.mats, extra: upper.extra, arms: upper.arms },
    lower: { node: lower.group, mats: lower.mats, extra: lower.extra, legs: lower.legs },
  };
  root.userData.skinId = skin.id;
  root.userData.height = CHARACTER_JOINT.top;
  /*
   * 当前每段的颜色/贴图.
   *
   * 换款式时要重建那一段的几何, 而重建需要 这一段的基色 ——
   * 没有这份快照的话, 换西装会把玩家调过的颜色退回默认配色.
   */
  root.userData.skin = {
    head: { ...headSkin },
    upper: { ...upperSkin },
    lower: { ...lowerSkin },
  };
  /* 当前的款式与装饰: 换装时靠它知道 要不要重建几何 */
  root.userData.style = { ...style };
  root.userData.deco = 'none';
  root.userData.look = {
    upper: picked.upper ? picked.upper.id : null,
    lower: picked.lower ? picked.lower.id : null,
    head: picked.head ? picked.head.id : null,
    deco: 'none',
  };

  if (picked.deco && picked.deco.id !== 'none') setDeco(root, picked.deco.id);

  return root;
}

/*
 * 把一份 换装选择 应用到已有的人物上.
 *
 * 顺序有讲究: 先款式, 再颜色.
 * 换款式会重建几何, 重建用的是 userData.skin 里的颜色; 之后再刷一次颜色,
 * 于是 换西装 → 换颜色 与 换颜色 → 换西装 走的是同一条终态,
 * 不会出现 换了西装之后颜色跳回上一次 的一帧.
 */
export function applyLook(root, look = {}) {
  if (!root) return root;
  const picked = resolveLook(look);

  for (const part of ['upper', 'lower']) {
    const item = picked[part];
    if (!item) continue;
    const styleTable = part === 'upper' ? UPPER_STYLES : LOWER_STYLES;
    const st = styleTable[item.style] || styleTable.work;
    if ((root.userData.style[part] || 'work') !== st.id) {
      setSegmentStyle(root, part, st.id);
    }
    applySegmentSkin(root, part, { color: item.color, map: st.map });
  }

  if (picked.head) {
    applySegmentSkin(root, 'head', { color: picked.head.color, map: 'fabric' });
  }

  setDeco(root, picked.deco ? picked.deco.id : 'none');
  root.userData.look = {
    upper: picked.upper ? picked.upper.id : null,
    lower: picked.lower ? picked.lower.id : null,
    head: picked.head ? picked.head.id : null,
    deco: picked.deco ? picked.deco.id : 'none',
  };
  return root;
}

/* 三段的键, 换装界面按这个顺序排: 头, 上, 下 */
export const SEGMENTS = ['head', 'upper', 'lower'];

export const SEGMENT_LABEL = {
  head: '头部',
  upper: '上部',
  lower: '下部',
};

/*
 * 给某一段换皮肤.
 *
 * 只改材质, 不重建几何: 几何与关节位置和皮肤无关, 重建只会带来一次无谓的
 * 显隐抖动. color 与 map 都是可选的, 只传 color 就是纯换色.
 * 返回 false 表示这一段或这个人物不存在, 界面可以据此不给反馈.
 */
export function applySegmentSkin(root, segment, spec) {
  const seg = root && root.userData && root.userData.segments;
  if (!seg || !seg[segment]) return false;

  for (const m of seg[segment].mats) {
    if (spec.color !== undefined) m.color.setHex(spec.color);
    if (spec.map !== undefined) m.map = spec.map ? tex(spec.map) : null;
    /* 贴图换了必须置脏, 否则材质不会重新编译 */
    m.needsUpdate = true;
  }
  /* 同步快照, 之后换款式时用这份颜色重建 */
  if (root.userData.skin && root.userData.skin[segment]) {
    if (spec.color !== undefined) root.userData.skin[segment].color = spec.color;
    if (spec.map !== undefined) root.userData.skin[segment].map = spec.map;
  }
  return true;
}

/* 只释放一棵子树的几何与材质, 不动父节点 */
function disposeSubtree(node) {
  node.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry.dispose();
    /* 材质可能被同一段的多个 mesh 共享, dispose 第二次是安全的 */
    if (o.material && o.material.dispose) o.material.dispose();
  });
}

/*
 * 换款式.
 *
 * 款式是几何, 颜色是材质 —— 这两件事必须分开, 否则 换西装 会把玩家
 * 调好的颜色一起冲掉. 这里重建该段时用的是 userData.skin 里的当前颜色,
 * 于是 换款式 与 换颜色 可以任意顺序来回切.
 *
 * 只重建被换的那一段: 三段各自是独立 Group, 头和另一条腿完全不受影响,
 * 所以换装时不会出现全身闪一下.
 */
export function setSegmentStyle(root, segment, styleId) {
  const S = root && root.userData && root.userData.segments;
  if (!S || !S[segment] || segment === 'head') return false;

  const table = segment === 'upper' ? UPPER_STYLES : LOWER_STYLES;
  const st = table[styleId];
  if (!st) return false;
  if (root.userData.style && root.userData.style[segment] === st.id) return true;

  const skinPart = (root.userData.skin && root.userData.skin[segment]) || DEFAULT_SKIN[segment];
  const build = segment === 'upper' ? buildUpper : buildLower;
  const next = build(skinPart, st.id);

  const cur = S[segment].node;
  const parent = cur.parent || root;
  next.group.position.copy(cur.position);
  next.group.name = cur.name;
  parent.remove(cur);
  disposeSubtree(cur);
  parent.add(next.group);

  S[segment].node = next.group;
  S[segment].mats = next.mats;
  S[segment].extra = next.extra;
  if (segment === 'upper') S[segment].arms = next.arms;
  if (segment === 'lower') S[segment].legs = next.legs;

  root.userData.style[segment] = st.id;
  if (root.userData.look && root.userData.look.style) {
    root.userData.look.style[segment] = st.id;
  }
  return true;
}

/*
 * 换装饰.
 *
 * 装饰挂在 head 节点里, 于是头一转, 帽子/头盔/口罩跟着转.
 * 换的时候只替换 head 下的那个 deco 节点 —— 头的几何、肤色与头发一点都不动.
 * 这是 装饰与头部分开 这条规则的落点: 换面具不需要碰 applySegmentSkin.
 *
 * 一个槽位只戴一件: 先摘旧的再挂新的. 连着点两顶帽子不会叠出两层几何.
 */
export function setDeco(root, decoId) {
  const S = root && root.userData && root.userData.segments;
  if (!S || !S.head) return false;
  const item = decoById(decoId);

  const headNode = S.head.node;
  for (const old of headNode.children.filter((c) => c.name === 'deco')) {
    headNode.remove(old);
    disposeSubtree(old);
  }

  if (item.id !== 'none') {
    const built = buildDeco(item.id);
    if (built) {
      built.group.name = 'deco';
      headNode.add(built.group);
      S.head.decoMats = built.mats;
    }
  } else {
    S.head.decoMats = null;
  }

  root.userData.deco = item.id;
  if (root.userData.look) root.userData.look.deco = item.id;
  return true;
}

/* 整身换一套皮肤 */
export function applySkin(root, skinId) {
  const skin = SKINS[skinId] || DEFAULT_SKIN;
  for (const s of SEGMENTS) applySegmentSkin(root, s, skin[s]);
  root.userData.skinId = skin.id;
  return root;
}

/* 释放: 人物只有一份几何, 不缓存, 所以销毁时要显式释放 */
export function disposeCharacter(root) {
  root.traverse((o) => {
    if (o.isMesh) {
      o.geometry.dispose();
      /* 材质可能被多段共享, 交给调用方按 mats/extra 收; 这里只兜底 */
      if (o.material && o.material.dispose) o.material.dispose();
    }
  });
}
