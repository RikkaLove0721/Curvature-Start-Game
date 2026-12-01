/* @file src/fx.js | 粒子系统 | 见 .agents/MAP.md */
/*
 * 粒子.
 *
 * 一个 Points 装下所有粒子, 一次 draw call.
 * 不能给每颗粒子建一个 Mesh —— 命中特效最密集的时候一帧能冒出几十颗,
 * 那样光提交就够把帧率拖垮.
 *
 * 每个粒子有自己的 尺寸 与 透明度, 所以不能用 PointsMaterial,
 * 这里用一个很小的 ShaderMaterial 手工算点大小与圆形衰减.
 */
import * as THREE from 'three';

const VERT = `
attribute float aSize;
attribute float aAlpha;
attribute vec3 aColor;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vColor = aColor;
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * 460.0 / max(0.001, -mv.z);
  gl_Position = projectionMatrix * mv;
}
`;

const FRAG = `
varying float vAlpha;
varying vec3 vColor;
void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  float r = length(d);
  if (r > 0.5) discard;
  /* 边缘柔化, 中心接近实心, 这样近看也不像方块 */
  float a = smoothstep(0.5, 0.06, r) * vAlpha;
  if (a <= 0.002) discard;
  gl_FragColor = vec4(vColor, a);
}
`;

const tmpColor = new THREE.Color();

export class ParticleSystem {
  constructor(scene, capacity, blending = THREE.NormalBlending) {
    this.capacity = capacity;
    this.cursor = 0;

    const geo = new THREE.BufferGeometry();
    this.positions = new Float32Array(capacity * 3);
    this.colors = new Float32Array(capacity * 3);
    this.sizes = new Float32Array(capacity);
    this.alphas = new Float32Array(capacity);

    const posAttr = new THREE.BufferAttribute(this.positions, 3);
    const colAttr = new THREE.BufferAttribute(this.colors, 3);
    const sizeAttr = new THREE.BufferAttribute(this.sizes, 1);
    const alphaAttr = new THREE.BufferAttribute(this.alphas, 1);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    sizeAttr.setUsage(THREE.DynamicDrawUsage);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);

    geo.setAttribute('position', posAttr);
    geo.setAttribute('aColor', colAttr);
    geo.setAttribute('aSize', sizeAttr);
    geo.setAttribute('aAlpha', alphaAttr);
    /* 粒子到处飞, 包围盒没有意义, 关掉剔除 */
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending,
    });

    this.geometry = geo;
    this.material = mat;
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
    scene.add(this.points);

    this.parts = [];
    for (let i = 0; i < capacity; i++) {
      this.parts.push({
        alive: false,
        x: 0, y: 0, z: 0,
        vx: 0, vy: 0, vz: 0,
        t: 0, ttl: 1,
        s0: 0.1, s1: 0.2,
        r: 1, g: 1, b: 1,
        a0: 1,
        gravity: 0,
        drag: 0,
        fadePow: 1.6,
      });
    }
  }

  emit(o) {
    const p = this.parts[this.cursor];
    this.cursor = (this.cursor + 1) % this.capacity;

    p.alive = true;
    p.x = o.x; p.y = o.y; p.z = o.z;
    p.vx = o.vx || 0;
    p.vy = o.vy || 0;
    p.vz = o.vz || 0;
    p.t = 0;
    p.ttl = o.life || 0.4;
    p.s0 = o.size ?? 0.2;
    p.s1 = o.size1 ?? p.s0 * 1.6;
    p.a0 = o.alpha ?? 1;
    p.gravity = o.gravity ?? 0;
    p.drag = o.drag ?? 1.6;
    p.fadePow = o.fadePow ?? 1.6;

    const c = o.color;
    if (typeof c === 'number') {
      tmpColor.setHex(c);
      p.r = tmpColor.r; p.g = tmpColor.g; p.b = tmpColor.b;
    } else if (c) {
      p.r = c.r; p.g = c.g; p.b = c.b;
    } else {
      p.r = 1; p.g = 1; p.b = 1;
    }
    return p;
  }

  update(dt) {
    const { positions, colors, sizes, alphas, parts, capacity } = this;
    let live = 0;

    for (let i = 0; i < capacity; i++) {
      const p = parts[i];
      if (!p.alive) {
        alphas[i] = 0;
        sizes[i] = 0;
        continue;
      }

      p.t += dt;
      const k = p.t / p.ttl;
      if (k >= 1) {
        p.alive = false;
        alphas[i] = 0;
        sizes[i] = 0;
        continue;
      }

      /* 阻尼用指数衰减, 与帧长无关 */
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp;
      p.vz *= damp;
      p.vy = p.vy * damp + p.gravity * dt;

      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      const i3 = i * 3;
      positions[i3] = p.x;
      positions[i3 + 1] = p.y;
      positions[i3 + 2] = p.z;
      colors[i3] = p.r;
      colors[i3 + 1] = p.g;
      colors[i3 + 2] = p.b;
      sizes[i] = p.s0 + (p.s1 - p.s0) * k;
      alphas[i] = p.a0 * (1 - Math.pow(k, p.fadePow));
      live++;
    }

    this.live = live;
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.aColor.needsUpdate = true;
    this.geometry.attributes.aSize.needsUpdate = true;
    this.geometry.attributes.aAlpha.needsUpdate = true;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
    this.points.parent?.remove(this.points);
  }
}
