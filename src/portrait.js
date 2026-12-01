/* @file src/portrait.js | 人物正面小像 (离屏 3D 渲染) | 见 .agents/MAP.md */
/*
 * 房间卡上的人像.
 *
 * 房间卡以前用 Canvas 2D 拼色块画人: 头是一个肤色方块, 躯干与手臂同色,
 * 画出来只剩一根柱子 —— 玩家看不出这是谁的脸, 也看不出胳膊与腿.
 *
 * 现在改成用真正的角色模型离屏渲染一张正面像:
 * - 同一个 createCharacter, 所以卡上的人与场上站的是同一个人 (换装即时生效);
 * - 一个共享的 WebGLRenderer, 尺寸固定 240x320, 只在房间卡重画时才渲染;
 * - 按 换装 key 缓存渲染结果, 同一套衣服画四张卡只渲染一次.
 *
 * 渲染失败 (显卡不支持第二个 WebGL 上下文) 时返回 false, 调用方落回 2D 色块,
 * 于是房间页永远不会因为没人像而空一块.
 */
import * as THREE from 'three';
import { createCharacter } from './character.js';

const W = 240;
const H = 320;

let renderer = null;
let scene = null;
let camera = null;
let dead = false;

/* 换装 key → 渲染好的图 (HTMLCanvasElement) */
const cache = new Map();
/* 当前摆在场景里的那个人, 换 key 时才重建 */
let current = null;
let currentKey = '';

function lookKey(look) {
  const l = look || {};
  /* 装饰字段在 0.36 之前叫 hat, 缓存键两个名都认, 免得老存档画出另一张脸 */
  return `${l.head || '-'}|${l.upper || '-'}|${l.lower || '-'}|${l.deco || l.hat || '-'}`;
}

function boot() {
  if (renderer || dead) return !!renderer;
  try {
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(W, H, false);
    renderer.setClearAlpha(0);
    if ('outputColorSpace' in renderer) renderer.outputColorSpace = THREE.SRGBColorSpace;

    scene = new THREE.Scene();
    /* 三点光: 主光在右上前方, 补光在左, 背后一盏勾边 —— 方块人才有体积 */
    scene.add(new THREE.HemisphereLight(0xdfe9f2, 0x6a7580, 1.5));
    const key = new THREE.DirectionalLight(0xffffff, 2.1);
    key.position.set(1.6, 2.6, 3.2);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xc8d8e8, 0.9);
    fill.position.set(-2.4, 1.2, 1.6);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xffffff, 1.1);
    rim.position.set(-0.6, 1.8, -2.4);
    scene.add(rim);

    camera = new THREE.PerspectiveCamera(26, W / H, 0.05, 20);
    /*
     * 机位压到胸口高度再稍微抬一点, 正对人物的 +Z 正面.
     * 完全正交的正视图会把鼻子 (鼻梁那块方块) 压平, 斜 8 度才看得出是张脸.
     */
    camera.position.set(0.17, 0.64, 1.95);
    camera.lookAt(0, 0.47, 0);
  } catch (err) {
    dead = true;
    renderer = null;
    return false;
  }
  return true;
}

function ensureModel(look) {
  const key = lookKey(look);
  if (current && currentKey === key) return current;
  if (current) {
    scene.remove(current);
    current.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      const m = o.material;
      if (Array.isArray(m)) m.forEach((x) => x.dispose());
      else if (m) m.dispose();
    });
  }
  currentKey = key;
  current = createCharacter('default', look || {});
  scene.add(current);
  return current;
}

/*
 * 画一张正面像到 ctx 的 (x, y, w, h) 框里.
 * contain 而不是 stretch: 卡面上人物不能被拉扁.
 * 返回 true 表示画上了, false 表示渲染器不可用, 调用方自己兜底.
 */
export function paintPilotPortrait(ctx, x, y, w, h, look) {
  if (!boot()) return false;
  const key = lookKey(look);
  let img = cache.get(key);
  if (!img) {
    ensureModel(look);
    renderer.render(scene, camera);
    /* 复制到一张普通 canvas: 渲染器的画布下一帧会被别人覆盖 */
    const copy = document.createElement('canvas');
    copy.width = W;
    copy.height = H;
    copy.getContext('2d').drawImage(renderer.domElement, 0, 0);
    img = copy;
    cache.set(key, img);
    if (cache.size > 12) {
      /* 缓存只做 换装后重复画同一张卡 的加速, 不当作资源池 */
      const first = cache.keys().next().value;
      if (first !== key) cache.delete(first);
    }
  }
  const scale = Math.min(w / W, h / H);
  const dw = W * scale;
  const dh = H * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  return true;
}
