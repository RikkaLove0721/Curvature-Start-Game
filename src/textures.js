/* @file src/textures.js | 程序化贴图 | 见 .agents/MAP.md */
/*
 * 程序化贴图.
 *
 * 全部用 canvas 现场画, 不加载任何外部图片:
 * 单文件产物必须只有一个 html, 任何一张 png 都会把链条断在半路.
 *
 * 一条重要约定: 车身零件的贴图都画成 浅灰为主, 细节为深灰.
 * 因为材质最终颜色是 map × color, 如果贴图本身带满色,
 * 乘上车架那个钢蓝之后会立刻变成一团黑泥. 浅灰底让 颜色 tint 仍然有效,
 * 而木桶这类 贴图自己就是颜色 的东西, 材质色给白色即可.
 */
import * as THREE from 'three';

const cache = new Map();
const hasDOM = typeof document !== 'undefined';

/* 线性同余 + xorshift, 保证每次生成的纹理一致, 便于截图比对 */
function rnd(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function speckle(ctx, w, h, rand, count, alpha, lo, hi) {
  for (let i = 0; i < count; i++) {
    const v = Math.floor(lo + rand() * (hi - lo));
    ctx.fillStyle = `rgba(${v},${v},${v},${alpha})`;
    ctx.fillRect(rand() * w, rand() * h, 1 + rand() * 2, 1 + rand() * 2);
  }
}

function grime(ctx, w, h, rand, count, color, alpha) {
  for (let i = 0; i < count; i++) {
    const x = rand() * w;
    const y = rand() * h;
    const r = 3 + rand() * 14;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${color},${alpha})`);
    g.addColorStop(1, `rgba(${color},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
}

function finish(cv, { repeat = [1, 1], srgb = true } = {}) {
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.anisotropy = 4;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

/* ---------- 铁支架: 锻铁底, 竖向拉丝, 零星锈斑 ---------- */
function paintIron() {
  const S = 128;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(11);

  const base = ctx.createLinearGradient(0, 0, 0, S);
  base.addColorStop(0, '#e2e4e6');
  base.addColorStop(0.5, '#d2d5d8');
  base.addColorStop(1, '#c3c7ca');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, S, S);

  /* 轧制拉丝 */
  for (let i = 0; i < 90; i++) {
    const y = rand() * S;
    ctx.strokeStyle = rand() > 0.5 ? 'rgba(255,255,255,.22)' : 'rgba(90,96,102,.16)';
    ctx.lineWidth = 0.6 + rand() * 1.4;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(S, y + (rand() - 0.5) * 3);
    ctx.stroke();
  }

  /* 锈斑: 铁支架的辨识度一半来自这点脏 */
  for (let i = 0; i < 14; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const r = 2 + rand() * 9;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(150,96,52,.5)');
    g.addColorStop(0.6, 'rgba(128,82,46,.22)');
    g.addColorStop(1, 'rgba(128,82,46,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  speckle(ctx, S, S, rand, 900, 0.16, 70, 200);
  /* 四边压暗一点, 每条梁才有厚度 */
  const edge = ctx.createLinearGradient(0, 0, 0, S);
  edge.addColorStop(0, 'rgba(40,44,48,.22)');
  edge.addColorStop(0.12, 'rgba(40,44,48,0)');
  edge.addColorStop(0.88, 'rgba(40,44,48,0)');
  edge.addColorStop(1, 'rgba(40,44,48,.22)');
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, S, S);

  return cv;
}

/* ---------- 装甲板: 拼板缝 + 铆钉 + 划痕 ---------- */
function paintPlate() {
  const S = 256;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(23);

  ctx.fillStyle = '#dadde1';
  ctx.fillRect(0, 0, S, S);

  /* 两块拼板的接缝, 偏一点才不像瓷砖 */
  ctx.strokeStyle = 'rgba(70,76,82,.55)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, S * 0.46);
  ctx.lineTo(S, S * 0.46);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, S * 0.46 + 2.5);
  ctx.lineTo(S, S * 0.46 + 2.5);
  ctx.stroke();

  /* 铆钉: 上面一排压在缝上, 四角各一颗 */
  const rivet = (x, y) => {
    const g = ctx.createRadialGradient(x - 1.5, y - 1.5, 0.5, x, y, 5);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.55, '#a9aeb4');
    g.addColorStop(1, '#6f757b');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, 4.4, 0, Math.PI * 2);
    ctx.fill();
  };
  for (let i = 0; i < 7; i++) rivet(16 + i * (S - 32) / 6, S * 0.46);
  rivet(18, 18);
  rivet(S - 18, 18);
  rivet(18, S - 18);
  rivet(S - 18, S - 18);

  /* 划痕与油污 */
  for (let i = 0; i < 22; i++) {
    const x = rand() * S;
    const y = rand() * S;
    ctx.strokeStyle = rand() > 0.5 ? 'rgba(255,255,255,.4)' : 'rgba(86,92,98,.3)';
    ctx.lineWidth = 0.8 + rand();
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() - 0.5) * 70, y + (rand() - 0.5) * 22);
    ctx.stroke();
  }
  grime(ctx, S, S, rand, 10, '58,58,52', 0.16);
  speckle(ctx, S, S, rand, 2400, 0.1, 90, 220);

  return cv;
}

/* ---------- 配重: 深色铸铁 + 斜向警示条 ---------- */
function paintWeight() {
  const S = 256;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(37);

  ctx.fillStyle = '#cfd1d4';
  ctx.fillRect(0, 0, S, S);

  ctx.save();
  ctx.globalAlpha = 0.16;
  ctx.strokeStyle = '#40464c';
  ctx.lineWidth = 14;
  for (let i = -S; i < S * 2; i += 42) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + S, S);
    ctx.stroke();
  }
  ctx.restore();

  for (let i = 0; i < 6; i++) {
    const y = S * (0.2 + i * 0.14);
    ctx.strokeStyle = 'rgba(60,66,72,.5)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(S, y);
    ctx.stroke();
  }

  grime(ctx, S, S, rand, 16, '34,34,32', 0.24);
  speckle(ctx, S, S, rand, 2000, 0.12, 60, 190);

  return cv;
}

/* ---------- 引擎: 铸件砂眼 + 机油渍 ---------- */
function paintEngine() {
  const S = 128;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(53);

  ctx.fillStyle = '#d4d2cf';
  ctx.fillRect(0, 0, S, S);

  for (let i = 0; i < 26; i++) {
    const y = rand() * S;
    ctx.strokeStyle = 'rgba(255,255,255,.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(S, y);
    ctx.stroke();
  }

  grime(ctx, S, S, rand, 12, '22,20,18', 0.32);
  speckle(ctx, S, S, rand, 1400, 0.18, 60, 210);

  const g = ctx.createLinearGradient(0, 0, 0, S);
  g.addColorStop(0, 'rgba(20,20,18,.25)');
  g.addColorStop(0.4, 'rgba(20,20,18,0)');
  g.addColorStop(1, 'rgba(20,20,18,.3)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);

  return cv;
}

/* ---------- 油箱: 立式桶身的箍带与油渍 ---------- */
function paintTank() {
  const S = 128;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(67);

  const base = ctx.createLinearGradient(0, 0, S, 0);
  base.addColorStop(0, '#c8ccc7');
  base.addColorStop(0.35, '#e0e3de');
  base.addColorStop(0.7, '#cbcfc9');
  base.addColorStop(1, '#b9bdb8');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, S, S);

  /* 一道焊缝与底部油泥 */
  ctx.strokeStyle = 'rgba(80,86,80,.45)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, S * 0.3);
  ctx.lineTo(S, S * 0.3);
  ctx.stroke();

  grime(ctx, S, S, rand, 9, '40,44,34', 0.22);
  speckle(ctx, S, S, rand, 1200, 0.14, 70, 200);

  return cv;
}

/* ---------- 火炮: 枪钢 + 顺纹磨损 ---------- */
function paintGun() {
  const S = 128;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(79);

  ctx.fillStyle = '#cfd1d4';
  ctx.fillRect(0, 0, S, S);

  for (let i = 0; i < 60; i++) {
    const y = rand() * S;
    ctx.strokeStyle = rand() > 0.5 ? 'rgba(255,255,255,.25)' : 'rgba(70,76,84,.22)';
    ctx.lineWidth = 0.7 + rand();
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(S, y);
    ctx.stroke();
  }

  grime(ctx, S, S, rand, 8, '26,28,30', 0.26);
  speckle(ctx, S, S, rand, 900, 0.14, 60, 200);

  return cv;
}

/* ---------- 橡胶: 胎面花纹 ---------- */
function paintRubber() {
  const S = 128;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(97);

  ctx.fillStyle = '#33373c';
  ctx.fillRect(0, 0, S, S);

  /* 斜向胎块. 贴到圆柱上就是胎面花纹 */
  for (let i = -S; i < S * 2; i += 22) {
    ctx.fillStyle = '#22262a';
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 11, 0);
    ctx.lineTo(i + 11 + S, S);
    ctx.lineTo(i + S, S);
    ctx.closePath();
    ctx.fill();
  }

  ctx.fillStyle = 'rgba(255,255,255,.05)';
  for (let i = 0; i < 200; i++) ctx.fillRect(rand() * S, rand() * S, 1, 3);

  return cv;
}

/* ---------- 木桶: 竖向桶板 + 木纹 + 桶箍位置 ---------- */
function paintWood() {
  const S = 256;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(113);

  ctx.fillStyle = '#a8794a';
  ctx.fillRect(0, 0, S, S);

  const staves = 8;
  const w = S / staves;
  for (let i = 0; i < staves; i++) {
    const tone = 0.82 + rand() * 0.34;
    const r = Math.min(255, Math.floor(168 * tone));
    const g = Math.min(255, Math.floor(118 * tone));
    const b = Math.min(255, Math.floor(72 * tone));
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(i * w, 0, w + 1, S);

    /* 木纹 */
    for (let k = 0; k < 26; k++) {
      const x = i * w + rand() * w;
      ctx.strokeStyle = rand() > 0.4 ? 'rgba(84,54,30,.28)' : 'rgba(226,190,150,.22)';
      ctx.lineWidth = 0.6 + rand() * 1.2;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      for (let y = 0; y < S; y += 16) {
        ctx.lineTo(x + Math.sin((y / S) * 6.28 + i) * 1.8, y);
      }
      ctx.stroke();
    }

    /* 板缝 */
    ctx.fillStyle = 'rgba(48,32,20,.6)';
    ctx.fillRect(i * w - 1, 0, 2, S);
  }

  /* 节疤 */
  for (let i = 0; i < 4; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const r = 3 + rand() * 5;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(66,42,24,.85)');
    g.addColorStop(1, 'rgba(66,42,24,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  /* 上下压暗, 桶身是弧面 */
  const shade = ctx.createLinearGradient(0, 0, 0, S);
  shade.addColorStop(0, 'rgba(30,20,12,.35)');
  shade.addColorStop(0.15, 'rgba(30,20,12,0)');
  shade.addColorStop(0.85, 'rgba(30,20,12,0)');
  shade.addColorStop(1, 'rgba(30,20,12,.35)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, S, S);

  return cv;
}

/* ---------- 布料: 布纹织格 + 轻微磨损 ---------- */
/*
 * 人物三段都用这张.
 * 关键是要 浅灰, 因为材质颜色是 map × color —— 贴图自己带色的话,
 * 换皮肤时改 color 就没有效果了, 而换装功能正是靠 color 走的.
 * 织格必须很淡: 人只有 0.9 米高, 站在远处时一块深格就会变成噪点.
 */
function paintFabric() {
  const S = 128;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(173);

  ctx.fillStyle = '#dcdcda';
  ctx.fillRect(0, 0, S, S);

  /* 经纬织格: 每 4 像素一道, 交错明暗, 近看才有布的样子 */
  for (let i = 0; i < S; i += 4) {
    /*
     * 对比度在 0.14 这一版之后提过一次.
     *
     * 原来的 0.13 / 0.11 在 0.9 米高的人物身上几乎是纯色 —— 玩家反馈
     * 衣服就是一块平涂. 提到 0.26 / 0.20 之后, 近景能看出织纹,
     * 远景仍然只是一层很淡的肌理, 不会变成噪点.
     */
    ctx.fillStyle = i % 8 === 0 ? 'rgba(255,255,255,.32)' : 'rgba(112,110,104,.18)';
    ctx.fillRect(i, 0, 2, S);
    ctx.fillStyle = i % 8 === 0 ? 'rgba(255,255,255,.26)' : 'rgba(112,110,104,.14)';
    ctx.fillRect(0, i, S, 2);
  }

  /* 织线起伏: 短促的斜向细线, 让布面不是一块平整的灰 */
  for (let i = 0; i < 260; i++) {
    const x = rand() * S;
    const y = rand() * S;
    ctx.strokeStyle = rand() > 0.5 ? 'rgba(255,255,255,.22)' : 'rgba(110,110,106,.14)';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() - 0.5) * 6, y + (rand() - 0.5) * 6);
    ctx.stroke();
  }

  /* 磨损与污渍: 一点就好. 人物比车小, 脏多了会变成花斑 */
  grime(ctx, S, S, rand, 6, '90,86,80', 0.1);

  /* 四边压暗, 让方块边缘在光照下有厚度 */
  const edge = ctx.createLinearGradient(0, 0, 0, S);
  edge.addColorStop(0, 'rgba(80,78,74,.16)');
  edge.addColorStop(0.14, 'rgba(80,78,74,0)');
  edge.addColorStop(0.86, 'rgba(80,78,74,0)');
  edge.addColorStop(1, 'rgba(80,78,74,.16)');
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, S, S);

  return cv;
}

/* ---------- 斜纹呢: 西装的布料 ---------- */
/*
 * 与 fabric 的区别不是 更花, 而是 织法不同.
 *
 * 工装是平纹 (横竖两向), 西装是斜纹 —— 一条条 45 度的斜线.
 * 这层差别在小尺寸上几乎看不见纹理本身, 但会让高光沿着一个方向走,
 * 于是 呢料 与 帆布 在同一个光线下是两种质感.
 *
 * 底色仍取浅灰: 材质颜色是 map × color, 贴图带色的话换装就失效了.
 */
function paintTwill() {
  const S = 128;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(229);

  ctx.fillStyle = '#d8d7d3';
  ctx.fillRect(0, 0, S, S);

  /* 45 度斜纹: 每 6 像素一道, 两道亮一道暗, 读起来像呢料的斜向绒毛 */
  ctx.lineWidth = 2;
  for (let i = -S; i < S * 2; i += 6) {
    const light = ((i / 6) | 0) % 3 !== 0;
    ctx.strokeStyle = light ? 'rgba(255,255,255,.26)' : 'rgba(96,94,90,.22)';
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + S, S);
    ctx.stroke();
  }

  /* 极细的绒毛噪点: 呢料的表面不是镜面, 也不该是干净的矢量斜线 */
  for (let i = 0; i < 500; i++) {
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,.14)' : 'rgba(88,86,82,.12)';
    ctx.fillRect(rand() * S, rand() * S, 1, 1);
  }

  grime(ctx, S, S, rand, 4, '84,80,74', 0.06);

  return cv;
}

/* ---------- 细针织: 校服的针织衫 ---------- */
/*
 * 校服上衣与长裤都是针织面料.
 * 与 fabric 的平纹不同, 这里是 竖向的一根根线圈 ——
 * 远看是比平纹更细腻的竖条, 近看能看到一行行的针脚.
 * 依旧浅灰: 颜色由材质 color 乘上去, 换装只改 color.
 */
function paintKnit() {
  const S = 128;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(311);

  ctx.fillStyle = '#deddda';
  ctx.fillRect(0, 0, S, S);

  /* 竖向线圈: 每 3 像素一根, 一深一浅交替 */
  for (let x = 0; x < S; x += 3) {
    ctx.fillStyle = x % 6 === 0 ? 'rgba(255,255,255,.30)' : 'rgba(108,106,100,.16)';
    ctx.fillRect(x, 0, 1.6, S);
  }

  /* 横向针脚: 每 8 像素一行小点, 针织的 一行一行 */
  for (let y = 0; y < S; y += 8) {
    for (let x = 0; x < S; x += 2) {
      ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,.20)' : 'rgba(104,102,96,.12)';
      ctx.fillRect(x + (y % 16 ? 1 : 0), y, 1, 1.4);
    }
  }

  grime(ctx, S, S, rand, 4, '96,94,88', 0.05);
  return cv;
}

/* ---------- 绒面: 圣诞装的毛料 ---------- */
/*
 * 绒面与布的区别不是更脏, 而是 没有方向: 一圈圈极软的明暗,
 * 读起来像短绒而不是织纹. 圣诞装的红必须靠这层绒毛立住,
 * 否则一块纯红方块看起来像塑料.
 */
function paintWool() {
  const S = 128;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(337);

  ctx.fillStyle = '#dcdbd7';
  ctx.fillRect(0, 0, S, S);

  /* 软绒毛: 大量低反差小斑, 方向随机 */
  for (let i = 0; i < 900; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const r = 1.5 + rand() * 4;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const dark = rand() > 0.5;
    g.addColorStop(0, dark ? 'rgba(108,104,98,.14)' : 'rgba(255,255,255,.18)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  /* 极短的绒线, 顺带一点毛边感 */
  for (let i = 0; i < 700; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const a = rand() * Math.PI;
    ctx.strokeStyle = rand() > 0.5 ? 'rgba(255,255,255,.14)' : 'rgba(110,106,100,.10)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * 2.2, y + Math.sin(a) * 2.2);
    ctx.stroke();
  }

  return cv;
}

/* ---------- 粗帆布: 军装的作训面料 ---------- */
/*
 * 比工装布更粗一档: 经纬两向都是明显的粗线, 一格一格像麻袋.
 * 这个 粗 是军装与工装在小尺寸上唯一的区别 —— 颜色接近, 只能靠织法分.
 */
function paintCanvas() {
  const S = 128;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(353);

  ctx.fillStyle = '#d6d4ce';
  ctx.fillRect(0, 0, S, S);

  /* 经线: 每 8 像素一道粗亮的横线 */
  for (let y = 0; y < S; y += 8) {
    ctx.fillStyle = 'rgba(255,255,255,.26)';
    ctx.fillRect(0, y, S, 2.6);
    ctx.fillStyle = 'rgba(96,94,86,.20)';
    ctx.fillRect(0, y + 4, S, 1.6);
  }
  /* 纬线: 竖着压过去, 交错的地方自然变亮 */
  for (let x = 0; x < S; x += 8) {
    ctx.fillStyle = 'rgba(255,255,255,.20)';
    ctx.fillRect(x, 0, 2.4, S);
    ctx.fillStyle = 'rgba(96,94,86,.16)';
    ctx.fillRect(x + 4, 0, 1.4, S);
  }

  /* 帆布的棉结: 短的不规则小结 */
  for (let i = 0; i < 240; i++) {
    const x = rand() * S;
    const y = rand() * S;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(90,88,80,.22)' : 'rgba(255,255,255,.22)';
    ctx.fillRect(x, y, 1 + rand() * 2, 1 + rand() * 2);
  }

  grime(ctx, S, S, rand, 7, '74,72,64', 0.08);
  return cv;
}

/* ---------- 光面: 赛车服的涤纶 ---------- */
/*
 * 赛车服的关键不是花纹, 是 反光: 一条条斜向的柔亮带,
 * 像化纤布被灯扫过. 粗糙度已经在 STYLE_LOOK 里压到 0.42,
 * 这里的亮带只是让高光有个方向.
 */
function paintSheen() {
  const S = 128;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(367);

  ctx.fillStyle = '#d8d9da';
  ctx.fillRect(0, 0, S, S);

  /* 45 度柔亮带: 很宽很淡, 与 twill 的细斜纹不是一回事 */
  for (let i = -S; i < S * 2; i += 26) {
    const g = ctx.createLinearGradient(i, 0, i + S, S);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.5, 'rgba(255,255,255,.22)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.strokeStyle = g;
    ctx.lineWidth = 16;
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + S, S);
    ctx.stroke();
  }

  /* 极细的顺纹拉丝 */
  for (let i = 0; i < 420; i++) {
    const y = rand() * S;
    ctx.strokeStyle = rand() > 0.5 ? 'rgba(255,255,255,.13)' : 'rgba(100,102,104,.10)';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(S, y + (rand() - 0.5) * 2);
    ctx.stroke();
  }

  return cv;
}

/* ---------- 绗缝箔膜: 宇航服的保温层 ---------- */
/*
 * 菱形绗格加软脊: 每一格中间微鼓, 格边压出一道浅沟.
 * 宇航服在 0.9 米高的人身上, 唯一还能读出来的就是这层 一格一格 的鼓包;
 * 印个徽章或写 NASA 都会缩成一团脏点.
 */
function paintFoil() {
  const S = 256;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(383);

  ctx.fillStyle = '#e0e0dc';
  ctx.fillRect(0, 0, S, S);

  const step = 32;
  /* 菱形格: 斜线两组交错, 组成一格一格的绗缝 */
  for (let i = -S; i < S * 2; i += step) {
    ctx.strokeStyle = 'rgba(112,112,106,.30)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + S, S);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(i, S);
    ctx.lineTo(i + S, 0);
    ctx.stroke();
  }

  /* 每格中间的软鼓: 盖在格心上, 把 菱形 抹成 鼓包 */
  for (let y = 0; y < S; y += step) {
    for (let x = 0; x < S; x += step) {
      const cx = x + (y % (step * 2) ? 0 : step / 2);
      const cy = y + step / 2;
      const g = ctx.createRadialGradient(cx, cy, 1, cx, cy, step * 0.62);
      g.addColorStop(0, 'rgba(255,255,255,.20)');
      g.addColorStop(0.7, 'rgba(255,255,255,.05)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(cx - step, cy - step, step * 2, step * 2);
    }
  }

  /* 折痕: 箔膜的褶子是直的短线段 */
  for (let i = 0; i < 40; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const a = (rand() * Math.PI) / 2 + 0.4;
    ctx.strokeStyle = rand() > 0.5 ? 'rgba(255,255,255,.20)' : 'rgba(104,104,98,.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * (8 + rand() * 22), y + Math.sin(a) * (8 + rand() * 22));
    ctx.stroke();
  }

  return cv;
}

/* ---------- 地面: 干草地与裸土 ---------- */
function paintGround() {
  const S = 512;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(131);

  ctx.fillStyle = '#7b8455';
  ctx.fillRect(0, 0, S, S);

  /*
   * 平地上最怕 大色块. 一旦有几团明显的亮斑或暗斑, 贴图一重复,
   * 整个场地就会变成一张一眼看穿的方格地毯.
   * 所以这里的做法是 低对比大斑 加 高密度小点:
   * 远处看是均匀的草色, 近处看有颗粒.
   */
  for (let i = 0; i < 140; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const r = 10 + rand() * 46;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const dark = rand() > 0.5;
    g.addColorStop(0, dark ? 'rgba(96,106,66,.16)' : 'rgba(146,148,102,.15)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  /* 碎草茎 */
  for (let i = 0; i < 2600; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const l = 2 + rand() * 5;
    const a = rand() * Math.PI;
    ctx.strokeStyle =
      rand() > 0.5 ? `rgba(112,124,72,${0.16 + rand() * 0.2})` : `rgba(160,164,112,${0.1 + rand() * 0.18})`;
    ctx.lineWidth = 0.7 + rand() * 0.8;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
    ctx.stroke();
  }

  /* 细石子 */
  for (let i = 0; i < 900; i++) {
    const v = 118 + rand() * 90;
    ctx.fillStyle = `rgba(${v},${v - 6},${v - 26},${0.18 + rand() * 0.22})`;
    ctx.fillRect(rand() * S, rand() * S, 1 + rand() * 2, 1 + rand() * 2);
  }

  return cv;
}

/*
 * 弹坑贴花.
 *
 * 关键在于「不要圆」: 只用径向渐变或规则圆环, 贴到地上就是一块靶心,
 * 一眼假. 这里全部用不规则多边形和散落的土块拼 ——
 *   1. 抛土: 环形的碎土块, 每块各自偏移, 深浅不一
 *   2. 坑底: 几团互相偏移的暗斑叠出来, 边缘锯齿
 *   3. 裂纹: 从坑底向外拉的折线
 */
function paintScorch() {
  const S = 128;
  const C = S / 2;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(151);
  ctx.clearRect(0, 0, S, S);

  /* 不规则团块. 半径带正弦扰动 + 随机抖动, 避免出现完美的圆 */
  const blob = (cx, cy, r, jag, seedPhase) => {
    const n = 16;
    ctx.beginPath();
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      const k = 1 + Math.sin(a * 3 + seedPhase) * jag * 0.55 + (rand() - 0.5) * jag;
      const x = cx + Math.cos(a) * r * k;
      const y = cy + Math.sin(a) * r * k;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.closePath();
  };

  /* 1. 抛土: 沿坑口散一圈碎土块, 越靠外越细越淡 */
  for (let i = 0; i < 54; i++) {
    const a = rand() * Math.PI * 2;
    const r = S * (0.30 + Math.pow(rand(), 0.7) * 0.19);
    const cx = C + Math.cos(a) * r;
    const cy = C + Math.sin(a) * r;
    const rr = 2 + rand() * 9 * (1.25 - (r / S - 0.3) * 2.2);
    const v = 96 + rand() * 62;
    blob(cx, cy, Math.max(1.5, rr), 0.5, rand() * 6.28);
    ctx.fillStyle = `rgba(${v},${v - 10},${v - 30},${0.14 + rand() * 0.26})`;
    ctx.fill();
  }

  /* 2. 坑底: 三团偏移的暗斑, 叠在一起边缘就不再是圆 */
  const cores = [
    [-S * 0.03, S * 0.02, S * 0.235],
    [S * 0.05, -S * 0.04, S * 0.195],
    [-S * 0.08, -S * 0.06, S * 0.145],
  ];
  for (const [dx, dy, r] of cores) {
    blob(C + dx, C + dy, r, 0.34, rand() * 6.28);
    ctx.fillStyle = 'rgba(24,21,18,.82)';
    ctx.fill();
  }

  /* 坑底最深处: 一小团近黑, 位置偏一点, 做出下沉的错觉 */
  blob(C - S * 0.02, C - S * 0.01, S * 0.115, 0.4, rand() * 6.28);
  ctx.fillStyle = 'rgba(9,8,7,.88)';
  ctx.fill();

  /* 坑口内侧的一圈暗边, 从土色过渡到焦黑 */
  for (let i = 0; i < 26; i++) {
    const a = rand() * Math.PI * 2;
    const r = S * (0.24 + rand() * 0.07);
    blob(C + Math.cos(a) * r, C + Math.sin(a) * r, 3 + rand() * 7, 0.55, rand() * 6.28);
    ctx.fillStyle = `rgba(30,26,22,${0.18 + rand() * 0.3})`;
    ctx.fill();
  }

  /* 3. 裂纹, 从坑底向外拉的折线 */
  for (let i = 0; i < 34; i++) {
    const a = rand() * Math.PI * 2;
    const r0 = S * (0.1 + rand() * 0.13);
    const r1 = r0 + 7 + rand() * 28;
    const mid = (r0 + r1) * 0.5;
    ctx.strokeStyle = `rgba(16,14,11,${0.16 + rand() * 0.3})`;
    ctx.lineWidth = 0.7 + rand() * 2;
    ctx.beginPath();
    ctx.moveTo(C + Math.cos(a) * r0, C + Math.sin(a) * r0);
    ctx.lineTo(C + Math.cos(a + 0.11) * mid, C + Math.sin(a + 0.11) * mid);
    ctx.lineTo(C + Math.cos(a - 0.06) * r1, C + Math.sin(a - 0.06) * r1);
    ctx.stroke();
  }

  /* 焦渣与飞散的小土粒 */
  for (let i = 0; i < 170; i++) {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * S * 0.32;
    const v = 16 + rand() * 44;
    ctx.fillStyle = `rgba(${v},${v - 3},${v - 7},${0.22 + rand() * 0.42})`;
    ctx.fillRect(C + Math.cos(a) * r, C + Math.sin(a) * r, 1 + rand() * 2, 1 + rand() * 2);
  }
  for (let i = 0; i < 70; i++) {
    const a = rand() * Math.PI * 2;
    const r = S * (0.30 + Math.sqrt(rand()) * 0.2);
    const v = 116 + rand() * 46;
    ctx.fillStyle = `rgba(${v},${v - 8},${v - 26},${0.14 + rand() * 0.24})`;
    ctx.fillRect(C + Math.cos(a) * r, C + Math.sin(a) * r, 1 + rand() * 2.4, 1 + rand() * 2.4);
  }

  return cv;
}

/* ---------- 水泥: 浅灰底, 细骨料, 几道裂纹与污渍 ---------- */
function paintConcrete() {
  const S = 256;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  const rand = rnd(421);

  ctx.fillStyle = '#c9c9c4';
  ctx.fillRect(0, 0, S, S);

  /* 骨料: 大量极细的深浅小点, 这是水泥与塑料最容易区分的地方 */
  speckle(ctx, S, S, rand, 2600, 0.20, 120, 210);
  /* 模板浇筑留下的横向水痕 */
  for (let i = 0; i < 9; i++) {
    const y = rand() * S;
    ctx.fillStyle = `rgba(150,150,146,${0.05 + rand() * 0.07})`;
    ctx.fillRect(0, y, S, 1 + rand() * 3);
  }
  /* 污渍 */
  grime(ctx, S, S, rand, 16, '96,94,88', 0.07);

  /* 裂纹: 从边缘出发折几次线, 每段随机偏转 */
  ctx.strokeStyle = 'rgba(118,116,110,0.55)';
  for (let i = 0; i < 4; i++) {
    let x = rand() * S;
    let y = rand() * S;
    ctx.lineWidth = 0.6 + rand() * 0.9;
    ctx.beginPath();
    ctx.moveTo(x, y);
    const seg = 4 + Math.floor(rand() * 4);
    for (let k = 0; k < seg; k++) {
      x += (rand() - 0.5) * 46;
      y += (rand() - 0.2) * 40;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  return cv;
}

/* ---------- 接影: 车底那团软阴影 ---------- */
function paintContact() {
  const S = 128;
  const C = S / 2;
  const cv = canvas(S, S);
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, S, S);

  /*
   * 中心浓、边界 0 的椭圆.
   *
   * 单靠平行光的投影, 车底与地面之间没有 压暗 这一层, 低机位看就像悬空 ——
   * 阴影落在车轮外侧, 轮子底下反而是亮的. 这层接影补的就是这个洞.
   */
  const g = ctx.createRadialGradient(C, C, S * 0.06, C, C, S * 0.5);
  g.addColorStop(0, 'rgba(18,26,34,0.55)');
  g.addColorStop(0.55, 'rgba(18,26,34,0.28)');
  g.addColorStop(1, 'rgba(18,26,34,0)');
  ctx.fillStyle = g;
  ctx.save();
  /* 压扁成椭圆: 车比人宽得多, 圆形的接影会从车角漏出去 */
  ctx.translate(C, C);
  ctx.scale(1, 0.62);
  ctx.translate(-C, -C);
  ctx.fillRect(0, -S, S, S * 3);
  ctx.restore();

  return cv;
}

const PAINTERS = {
  iron: { size: 128, paint: paintIron },
  plate: { size: 256, paint: paintPlate },
  weight: { size: 256, paint: paintWeight },
  engine: { size: 128, paint: paintEngine },
  tank: { size: 128, paint: paintTank },
  gun: { size: 128, paint: paintGun },
  rubber: { size: 128, paint: paintRubber },
  wood: { size: 256, paint: paintWood },
  fabric: { size: 128, paint: paintFabric },
  twill: { size: 128, paint: paintTwill },
  knit: { size: 128, paint: paintKnit },
  wool: { size: 128, paint: paintWool },
  canvas: { size: 128, paint: paintCanvas },
  sheen: { size: 128, paint: paintSheen },
  foil: { size: 256, paint: paintFoil },
  concrete: { size: 256, paint: paintConcrete },
  contact: { size: 128, paint: paintContact },
  ground: { size: 512, paint: paintGround },
  scorch: { size: 128, paint: paintScorch },
};

/*
 * 取一张贴图. 第一次调用时生成, 之后共享同一个 texture.
 *
 * repeat 只在第一次生效: 调用方要么固定 repeat, 要么自己 clone.
 * 这里不按 repeat 缓存, 因为绝大多数贴图都是 1x1, 按 repeat 建索引只会多一层无用分支.
 */
export function tex(name, repeat) {
  if (!hasDOM) return null;
  const spec = PAINTERS[name];
  if (!spec) return null;

  let t = cache.get(name);
  if (!t) {
    t = finish(spec.paint(), { repeat: repeat || [1, 1] });
    cache.set(name, t);
  } else if (repeat) {
    t = t.clone();
    t.needsUpdate = true;
    t.repeat.set(repeat[0], repeat[1]);
  }
  return t;
}

/* 木桶与地面这类 贴图自己就是颜色 的东西, 需要独立 repeat, 因此单独给一份 */
const clones = new Map();
export function texRepeat(name, rx, ry) {
  if (!hasDOM) return null;
  const key = `${name}|${rx}|${ry}`;
  let t = clones.get(key);
  if (t) return t;
  const base = tex(name);
  if (!base) return null;
  t = base.clone();
  t.needsUpdate = true;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  clones.set(key, t);
  return t;
}

export function disposeTextures() {
  for (const t of cache.values()) t.dispose();
  for (const t of clones.values()) t.dispose();
  cache.clear();
  clones.clear();
}
