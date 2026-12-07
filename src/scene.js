/* @file src/scene.js | 战场渲染与特效 | 见 .agents/MAP.md */
import * as THREE from 'three';
import { CONFIG } from './config.js';
import { DAMAGE_TYPES } from './damage.js';
import { CELL, RIM_COLORS } from './parts.js';
import { createBlockObject, createWheelMesh, createTrackBand, createTrackLoop, beltWheelRadius, beltWheelDrop, createBarrelObject, createBarrierObject, createExplosiveObject, woodMaterial } from './models.js';
import {
  createBuildingObject,
  createSandbagObject,
  createBunkerObject,
  createHedgehogObject,
  createRockObject,
  createBridgeObject,
  createWireFence,
  createBeachPost,
} from './structures.js';
import { createCharacter } from './character.js';
import { createZombieModel, poseZombie } from './zombie.js';
import { BOMBARD, strikeProgress } from './bombard.js';
import { BOMB } from './mode-bomb.js';
import { CORE } from './mode-core.js';
import { POINT } from './mode-point.js';
import { REDLIGHT } from './mode-redlight.js';
import { TEAMS } from './rules.js';
import { ParticleSystem } from './fx.js';
import { tex, texRepeat } from './textures.js';
import { audio } from './audio.js';

const UP = new THREE.Vector3(0, 1, 0);
const BURNT = new THREE.Color(0x2b2320);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

/*
 * 电磁瘫痪的闪电规格.
 *
 * 前两条决定 顶点缓冲多大: 同时被瘫痪的车最多 EMP_ARC_CARS 台,
 * 每台 EMP_ARC_LINES 条电弧, 每条约 EMP_ARC_SEGS 段折线.
 * 超出的车不再放电弧 (场上不会有那么多台同时中弹), 但火花照常冒.
 *
 * 条数给到 6 是因为 WebGL 的线宽恒为 1 像素: 三条线在暗色车体上几乎看不见,
 * 六条再加一圈火星, 才读得出 这台车在漏电.
 */
const EMP_ARC_CARS = 4;
const EMP_ARC_LINES = 6;
const EMP_ARC_SEGS = 4;
/* 每次重抽形状时, 每台车往外蹦几颗火星 */
const EMP_SPARKS = 3;

/*
 * 把一台车的履带轮按 能连成一条直线 分出来.
 *
 * 返回两类东西:
 *   byWheel —— 每个并进链轨的轮子查到自己那条履带, 用来换负重轮与找链轨;
 *   list    —— 每条履带上要画一圈链轨, 带着 长轴方向 / 跨度 / 链轨中心.
 *
 * 只认 同一层、同一行 (或同一列) 的一字排开. L 形与竖直叠放画不出闭合链轨,
 * 由调用方退回逐节带面.
 */
function trackBeltsOf(wheels) {
  const byWheel = new Map();
  const list = [];
  const groups = new Map();
  wheels.forEach((w, i) => {
    if (!w.track || !w.cell) return;
    const key = w.trackGroup === undefined ? `solo:${i}` : `g:${w.trackGroup}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  });

  for (const [, idx] of groups) {
    if (idx.length < 2) continue;
    const cells = idx.map((i) => wheels[i].cell);
    if (new Set(cells.map((c) => c.y)).size !== 1) continue;
    const sameX = new Set(cells.map((c) => c.x)).size === 1;
    const sameZ = new Set(cells.map((c) => c.z)).size === 1;
    /* 既不同行也不同列: 不是一字排开 */
    if (!sameX && !sameZ) continue;

    const axis = sameX ? 'z' : 'x';
    const members = idx.slice().sort((a, b) => wheels[a].cell[axis] - wheels[b].cell[axis]);
    const first = wheels[members[0]];
    const last = wheels[members[members.length - 1]];
    const span = Math.abs(last.cell[axis] - first.cell[axis]) * CELL;
    if (span <= 0) continue;

    const belt = {
      axis,
      members,
      span,
      /* 长轴取两端中点, 短轴取这一排共享的那个坐标 */
      cx: axis === 'z' ? first.x : (first.x + last.x) * 0.5,
      cz: axis === 'z' ? (first.z + last.z) * 0.5 : first.z,
    };
    list.push(belt);
    for (const i of members) byWheel.set(i, belt);
  }
  return { byWheel, list };
}

/*
 * 单车视图. 只读物理状态, 不反向写入.
 *
 * 每个方块是一个独立的显示对象组, 不做几何合并:
 * 分块受损要把被打掉的那一块单独隐藏, 合并之后连冒烟的位置都找不到.
 */
class CarView {
  constructor(scene, spec, look = {}) {
    this.spec = spec;
    this.group = new THREE.Group();
    this.blocks = [];
    this.ownedMats = [];
    /* 这一台车上所有会飘的旗面. 逐帧更新时只遍历这个数组 */
    this.cloths = [];

    for (const b of spec.blocks) {
      const obj = createBlockObject(b.slot, b.color, b.w, b.h, b.d, b.rot || 0);
      obj.position.set(b.x, b.y, b.z);
      this.group.add(obj);

      const mats = obj.userData.tintMats || [];
      for (const m of mats) this.ownedMats.push(m);

      /* 旗面存一份引用, 免得每帧再遍历整棵树 */
      if (obj.userData.cloth) this.cloths.push(obj.userData.cloth);

      this.blocks.push({
        obj,
        mats,
        base: new THREE.Color(b.color),
        slot: b.slot,
      });
    }

    /*
     * 履带先分组, 再建轮子.
     *
     * 一条履带在画面上是 一圈链轨 + 几只收小的负重轮.
     * 逐节都画整只大轮子的话, 相邻两节的轮胎就会互相穿模: 一格 0.5 米,
     * 中号轮径却有 0.44 (胎径 0.88), 并排四节就是四只叠在一起的圈.
     */
    const belts = trackBeltsOf(spec.wheels);
    this.beltLoops = [];
    this.beltOfWheel = new Map();

    /* 每个轮子一个根节点负责位置与转向, 内部一个节点负责自转 */
    this.wheels = spec.wheels.map((w, i) => {
      const root = new THREE.Object3D();
      const spin = new THREE.Object3D();
      root.add(spin);

      /* 预设车整台车共用一个轮径, 拼装车逐轮读自己的尺寸 */
      const size = w.radius ? w : spec.wheel;
      const rimColor = spec.preset
        ? spec.colors.rim
        : w.steer
          ? RIM_COLORS.steer
          : RIM_COLORS.drive;

      /*
       * 履带轮: 更宽、更暗, 轮毂用深铁色.
       * 并进一条履带的轮子降为负重轮 (只出轮毂盘, 半径收小), 胎面交给链轨;
       * 单节履带没有链轨, 仍然是那只宽胎轮子.
       */
      const isTrack = !!w.track;
      const belt = belts.byWheel.get(i);
      const radius = belt ? beltWheelRadius(size.radius) : size.radius;
      const width = isTrack ? size.width * (belt ? 1 : 1.75) : size.width;
      const wheelMesh = createWheelMesh(
        radius,
        width,
        isTrack ? 0x2a2f35 : rimColor,
        !belt
      );
      spin.add(wheelMesh);
      /* 负重轮压到链轨内沿上, 不是浮在带子中间 */
      if (belt) spin.position.y = -beltWheelDrop(size.radius, radius);
      this.group.add(root);
      return {
        root,
        spin,
        /* 负重轮比物理轮小, 自转要按 物理半径 / 视觉半径 放大, 否则看着像在拖地 */
        spinScale: belt ? size.radius / radius : 1,
      };
    });

    /*
     * 一条履带画一圈链轨.
     *
     * 链轨挂在车体 group 上而不是某只轮子的 root 里: root 会跟着转向角转,
     * 整圈链轨跟着摆就成了 一条会扭的带子. 悬挂的起伏另算 —— 每帧取这一条
     * 上各节的悬挂长度均值, 把链轨上下带一点, 落地感对得上.
     */
    for (const belt of belts.list) {
      const first = spec.wheels[belt.members[0]];
      const size = first.radius ? first : spec.wheel;
      const loop = createTrackLoop(size.radius, size.width, belt.span);
      loop.position.set(belt.cx, belt.cy, belt.cz);
      if (belt.axis === 'x') loop.rotation.y = Math.PI / 2;
      this.group.add(loop);
      const entry = {
        mesh: loop,
        members: belt.members,
        restLen: size.suspensionRestLength,
        wheelY: first.y === undefined ? size.hardPointY : first.y,
      };
      this.beltLoops.push(entry);
      for (const i of belt.members) this.beltOfWheel.set(i, entry);
    }

    /*
     * 退回逐节带面.
     *
     * 只对 不成一条直线 的履带用 (L 形 / 竖直叠放): 那种形状画不出一圈链轨.
     * 每节只向 +X 与 +Z 两个方向画, 一条缝只被画一次; 带面挂在 前一节 的
     * root 里, 于是它跟着那只轮子的悬挂一起起伏.
     */
    if (spec.wheels.length) {
      const trackByCell = new Map();
      spec.wheels.forEach((w, i) => {
        if (w.track && w.cell) trackByCell.set(`${w.cell.x},${w.cell.y},${w.cell.z}`, i);
      });
      spec.wheels.forEach((w, i) => {
        if (!w.track || !w.cell) return;
        if (this.beltOfWheel.has(i)) return;
        const size = w.radius ? w : spec.wheel;
        for (const d of [[1, 0], [0, 1]]) {
          const j = trackByCell.get(`${w.cell.x + d[0]},${w.cell.y},${w.cell.z + d[1]}`);
          if (j === undefined) continue;
          const nb = spec.wheels[j];
          /* 邻接已经保证同组; 这里再问一句, 免得 换尺寸 之后把两条拼成一条 */
          if (w.trackGroup !== undefined && nb.trackGroup !== undefined && nb.trackGroup !== w.trackGroup) continue;
          /* 邻节也并进了链轨, 就不要在这条缝上再压一块板 */
          if (this.beltOfWheel.has(j)) continue;
          const band = createTrackBand(size.radius, size.width, CELL);
          band.position.set(d[0] * CELL * 0.5, 0, d[1] * CELL * 0.5);
          if (d[0]) band.rotation.y = Math.PI / 2;
          this.wheels[i].root.add(band);
        }
      });
    }

    /*
     * 驾驶员.
     *
     * 人挂在车的 group 里, 于是 车怎么动人就怎么动 —— 不需要每帧同步位置,
     * 也不会出现 车已经翻过去了人还站着 的穿帮.
     *
     * 座位位置与朝向来自 spec.seat: 座位格中心 + 半个格高 (坐垫高度),
     * 人朝向再按座椅的 rot 转一次 (座椅转 90 度, 人也跟着转 90 度).
     */
    this.rider = null;
    if (spec.seat) {
      const seat = spec.seat;
      /*
       * 敌方驾驶员用深红工装. 阵营从 spec 上来, 不是从 car.id 猜 ——
       * id 会被预设 / 自造车 / 测试夹具各写一遍, 而 faction 只有一个来源.
       */
      const ch = createCharacter(spec.faction === 'enemy' ? 'enemy' : 'default', look);

      /*
       * 坐姿定位.
       *
       * 人的原点在脚底, 但坐姿下 脚底 这个参考点没有意义 —— 要定位的是 屁股.
       * 屁股在人体本地的高度 = 下部段高 0.35 (髋关节高度).
       * 于是 让原点落在 座垫高度 - 0.35, 屁股就正好压在座垫上.
       *
       * 座垫在座椅方块中心偏下约 0.10, 座椅格中心在 seat.y.
       * 第一版写成 seat.y + 0.30 - 0.35 = seat.y - 0.05, 整个人沉进车架,
       * 侧面只能看到头和肩, 腿和座椅全被车架吃掉.
       */
      const hipY = 0.35;
      const cushionY = seat.y - 0.10;
      ch.position.set(seat.x, cushionY - hipY, seat.z);
      /* 朝向随座椅: 人看着车前进的方向 */
      ch.rotation.y = ((seat.rot || 0) % 4 + 4) % 4 * -Math.PI / 2;

      /*
       * 坐姿: 大腿水平前伸, 小腿垂下.
       *
       * 只转髋关节 pivot 的话, 整条腿会绕髋画弧, 膝盖会翘到胸前.
       * 所以先转髋到接近水平 (-1.45 弧度 ≈ 83 度), 再把小腿那一截单独转回来 ——
       * 但腿是一整块几何, 没有膝节点. 折中做法: 髋转到 -1.45, 腿整体前伸,
       * 脚落在车头前方的空处, 这正是 坐在敞篷车上 的姿势.
       */
      const segs = ch.userData.segments;
      if (segs && segs.lower && segs.lower.legs) {
        for (const leg of segs.lower.legs) leg.rotation.x = -1.45;
      }
      /* 手臂稍向前, 像扶着东西, 而不是垂在身侧 */
      if (segs && segs.upper && segs.upper.arms) {
        for (const arm of segs.upper.arms) arm.rotation.x = -0.5;
      }

      this.group.add(ch);
      this.rider = ch;
    }

    this.flash = 0;
    this._yawQ = new THREE.Quaternion();

    /*
     * 曲率壳.
     *
     * 曲率态必须有一个 一眼认出 的视觉语言, 而单遍渲染不允许上全屏后处理
     * (见约定八). 折中办法是两层挂在车上的壳:
     * - 内层实心球 (BackSide + 加法混合) 给 体积 —— 车像被包在一个泡泡里;
     * - 外层线框二十面体给 扭曲 —— 线框本身带经纬结构, 转起来就是空间在拧.
     *
     * 半径取 2.4 米: 比车身略大一圈, 于是壳与车之间有余量,
     * 既不会被车架穿得满是黑边, 也不至于大到把整台车藏起来.
     */
    /*
     * 颜色与混合模式.
     *
     * 第一版两层都用加法混合, 结果在浅色天空前整颗球烧成一片白 ——
     * 加法混合的宿命: 底色越亮, 叠上去越接近白, 紫色根本没留下来.
     * 换成普通混合之后色相才守得住: 这层壳要读成 紫色玻璃泡, 不是 白线球.
     */
    this.curveShell = new THREE.Group();
    const shellMat = new THREE.MeshBasicMaterial({
      color: 0x8b6bff,
      transparent: true,
      opacity: 0.2,
      side: THREE.BackSide,
      depthWrite: false,
    });
    const wireMat = new THREE.MeshBasicMaterial({
      color: 0x6b47d8,
      wireframe: true,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const shellGeo = new THREE.IcosahedronGeometry(2.15, 1);
    const wireGeo = new THREE.IcosahedronGeometry(2.25, 1);
    this.curveShell.add(new THREE.Mesh(shellGeo, shellMat));
    this.curveShell.add(new THREE.Mesh(wireGeo, wireMat));
    this.curveShell.visible = false;
    this.curveShell.renderOrder = 3;
    this.curveShell.userData.shellMat = shellMat;
    this.curveShell.userData.wireMat = wireMat;
    this.group.add(this.curveShell);
    this._shellT = 0;

    scene.add(this.group);
  }

  sync(car, dt = 0) {
    const body = car.chassis;
    const t = body.translation();
    const r = body.rotation();

    this.group.position.set(t.x, t.y, t.z);
    this.group.quaternion.set(r.x, r.y, r.z, r.w);

    /*
     * 复位前摇 / 后摇的 前后摇.
     *
     * 只摆渲染层, 不动物理刚体: 物理上的车要么还躺着, 要么已经扶正;
     * 往刚体上加扭矩会把一次复位变成一次自翻. 幅度压在一两度以内,
     * 读感是 车在使劲 / 车在晃, 而不是 车又翻了.
     */
    if (car.uprightPhase) {
      const dur = car.uprightPhase === 'windup' ? CONFIG.reset.windup : CONFIG.reset.recover;
      const k = 1 - Math.max(0, Math.min(1, (car.uprightTimer || 0) / dur));
      const amp = car.uprightPhase === 'windup' ? 0.11 : 0.06;
      this.group.rotateX(Math.sin(k * Math.PI * 4) * amp);
    }

    /*
     * 曲率壳的显隐与转动.
     *
     * 不跟车身走同一个四元数: 壳要自己慢慢转, 否则它跟着车一起翻滚,
     * 看起来就是 车外面刷了一层紫漆. 于是壳是 group 的子节点但只转自己,
     * 车身翻滚时壳保持竖直的转轴 —— 这正是 空间扭曲 与 车身姿态 无关 的读感.
     */
    if (this.curveShell) {
      const on = !!(car.curve && car.curve.active);
      this.curveShell.visible = on;
      if (on) {
        this._shellT += dt;
        /* 反向抵消车身的旋转, 让壳在世界里保持竖直 */
        this.curveShell.quaternion.copy(this.group.quaternion).invert();
        this.curveShell.rotateY(this._shellT * 1.6);
        this.curveShell.rotateX(this._shellT * 0.7);
        /* 呼吸: 半径轻微起伏, 静止的球会读成 贴图 */
        const k = 1 + Math.sin(this._shellT * 7.5) * 0.045;
        this.curveShell.scale.setScalar(k);
        const pulse = 0.28 + Math.sin(this._shellT * 9.0) * 0.08;
        this.curveShell.userData.wireMat.opacity = pulse;
      } else {
        this._shellT = 0;
      }
    }

    /*
     * 车毁之后轮子与驾驶员都不再挂在这台车上.
     *
     * 车架全没了的时候, 悬挂的射线还在把那个空刚体撑在半空 —— 四个轮子与
     * 座位上的人于是悬在天上. 物理层已经把人判倒、把轮子全部退役,
     * 这里把模型也收掉: 该留下的画面是 散落在旁边的碎块,
     * 而不是 一圈浮空的轮胎加一个打不着的人.
     */
    if (car.wrecked) {
      for (const w of this.wheels) w.root.visible = false;
      for (const b of this.beltLoops) b.mesh.visible = false;
      if (this.rider) this.rider.visible = false;
    }

    /*
     * 轮子是车体 group 的子节点, 必须使用车身本地坐标.
     * 悬挂固定在车体上, 所以挂点由车辆数据给出, 行程只沿本地负 Y 变化.
     * 这里不要用 wheelHardPoint, 它返回世界坐标, 直接塞进子节点会被二次变换.
     */
    const W = this.spec.wheel;
    const beltDrop = new Map();
    this.spec.wheels.forEach((w, i) => {
      const len = car.vehicle.wheelSuspensionLength(i) ?? W.suspensionRestLength;
      const root = this.wheels[i].root;
      root.position.set(w.x, (w.y === undefined ? W.hardPointY : w.y) - len, w.z);

      const steer = w.steer ? car.vehicle.wheelSteering(i) ?? 0 : 0;
      this._yawQ.setFromAxisAngle(UP, steer);
      root.quaternion.copy(this._yawQ);

      const view = this.wheels[i];
      view.spin.rotation.x = (car.vehicle.wheelRotation(i) ?? 0) * view.spinScale;

      /* 一条履带上各节的悬挂长度取均值, 链轨跟着上下走一点 */
      const loop = this.beltOfWheel.get(i);
      if (loop) {
        const prev = beltDrop.get(loop);
        beltDrop.set(loop, prev === undefined ? len : prev + len);
      }
    });

    for (const [loop, total] of beltDrop) {
      const avg = total / loop.members.length;
      loop.mesh.position.y = loop.wheelY - avg;
    }
  }

  /* 受损方块往焦黑方向偏, 损伤越重越暗, 肉眼就能看出哪一侧被打烂了 */
  damageBlock(index, ratio) {
    const b = this.blocks[index];
    if (!b) return;
    const k = Math.min(1, ratio) * 0.9;
    for (const m of b.mats) m.color.copy(b.base).lerp(BURNT, k);
  }

  killBlock(index) {
    const b = this.blocks[index];
    if (b) b.obj.visible = false;
  }

  killWheel(index) {
    const w = this.wheels[index];
    if (w) w.root.visible = false;
    /* 一条履带是一整圈: 任何一节退役, 这一圈的链轨一起收掉 */
    const loop = this.beltOfWheel && this.beltOfWheel.get(index);
    if (loop) loop.mesh.visible = false;
  }

  /*
   * 整车画回来.
   *
   * 复活 换的是一台新的物理车, 蓝图没变 —— 于是画面上要做的只有三件事:
   * 把判死的方块与轮子重新打开, 把焦黑的颜色洗掉, 把收起来的人放回座位.
   * 不重建几何: 同一个座位位的方块布局永远一样, 重建只会闪一下.
   */
  restoreAll() {
    this.blocks.forEach((b, i) => {
      b.obj.visible = true;
      this.damageBlock(i, 0);
    });
    for (const w of this.wheels) w.root.visible = true;
    for (const loop of this.beltLoops || []) loop.mesh.visible = true;
    if (this.rider) this.rider.visible = true;
    this.flash = 0;
  }

  hit(strength) {
    this.flash = Math.max(this.flash, Math.min(0.8, strength));
  }

  decayFlash(dt) {
    if (this.flash <= 0) return;
    this.flash = Math.max(0, this.flash - dt * CONFIG.combat.flashDecay);
    const k = this.flash * 0.5;
    /*
     * 受击光偏红且压低绿蓝分量. 三者一起抬会迅速趋白,
     * 看起来像车被冲光而不是被打了一下.
     */
    for (const b of this.blocks) {
      for (const m of b.mats) m.emissive.setRGB(k, k * 0.16, k * 0.05);
    }
  }
}

/*
 * 头顶名称.
 *
 * 一张 canvas 贴图加一个 Sprite: 名字只在开局建一次, 于是每帧只有一次
 * 位置同步, 没有重绘. Sprite 永远正对相机, 车翻过去时字也不会跟着倒过来.
 *
 * 白字配深色描边而不是半透明底牌: 底牌在车身与天空之间是一块明显的矩形,
 * 四个人同屏时四块牌子比四条名字更抢眼. 描边则只在字的外轮廓上,
 * 远看是一行白字, 近看也读得清.
 */
function makeNameSprite(text, height = 0.6, fill = '#ffffff') {
  const dpr = 2;
  const font = '600 40px "Microsoft YaHei", "Segoe UI", sans-serif';
  /*
   * 名字可能带着称号 (「初出茅庐」旅人 36).
   *
   * 称号单独用金色画: 队色在组队时占满了名字本身, 称号再抢同一份颜色就分不出
   * 哪个是队哪个是成就. 两段按整体居中排版 —— 只居中后一段会让前一段顶出画布.
   */
  const tm = /^「([^」]*)」(.*)$/.exec(text || '');
  const title = tm ? `「${tm[1]}」` : '';
  const body = tm ? tm[2] : String(text || '');

  const probe = document.createElement('canvas').getContext('2d');
  probe.font = font;
  const twTitle = title ? Math.ceil(probe.measureText(title).width) : 0;
  const twBody = Math.ceil(probe.measureText(body).width);
  const tw = twTitle + twBody;
  const pad = 16;
  const cw = Math.max(32, tw + pad * 2);
  const ch = 56 + pad;

  const cv = document.createElement('canvas');
  cv.width = cw * dpr;
  cv.height = ch * dpr;
  const ctx = cv.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 9;
  ctx.strokeStyle = 'rgba(10,16,22,.72)';

  /*
   * 两段各自先描边再填色.
   *
   * 若先把两段都描边再分别填色, 后一段的描边会压在前一段的字面上 ——
   * 分界处会出现一道黑缝. 逐段描边 + 填色, 后画的只会盖在自己的描边上.
   */
  let x = cw / 2 - tw / 2;
  const draw = (str, w, color) => {
    if (!str) return;
    const cx = x + w / 2;
    ctx.strokeText(str, cx, ch / 2);
    ctx.fillStyle = color;
    ctx.fillText(str, cx, ch / 2);
    x += w;
  };
  draw(title, twTitle, '#e7c27a');
  /* 描边负责在亮天空与浅车身上读出字, 字色本身承担 这是哪一队 */
  draw(body, twBody, fill);

  const tex = new THREE.CanvasTexture(cv);
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
  });
  const sp = new THREE.Sprite(mat);
  sp.scale.set((height * cw) / ch, height, 1);
  sp.renderOrder = 4;
  sp.userData.own = [tex, mat];
  return sp;
}

export class GameScene {
  constructor(renderer, canvas, terrain, cars, playerCar, opts = {}) {
    this.canvas = canvas;
    this.player = playerCar;
    /* 胜利特写的机位; 为 null 时走正常的第三人称跟车 */
    this.cinema = null;
    this.renderer = renderer;
    /* 碎块落地要知道脚下多高. 起伏场地不能拿固定 0 当地面 */
    this.terrain = terrain;

    this.scene = new THREE.Scene();
    /*
     * 雾要在地形边缘之前把地面吃掉.
     * 地形是 420 米见方, 玩家最远能到 100 米, 于是离他最近的地形边缘只有 110 米,
     * 雾不给够就会出现 世界尽头一条断崖.
     */
    /*
     * 雾起点必须落在场地外面. 场地半径 100, 起点 95 的时候整圈空气墙
     * 都被雾糊成一片灰蓝, 玩家开到边上只会觉得"突然开不动了", 看不见墙.
     */
    this.scene.fog = new THREE.Fog(0xdfe6ea, 140, 320);

    this.camera = new THREE.PerspectiveCamera(66, 1, 0.5, 700);
    /* 基准视野. 曲率态会把视野拉开再收回, 一切以这个数为原点 */
    this.baseFov = 66;
    this.camera.position.set(0, 6, -12);

    this._ownedMats = [];

    this._buildSky();
    this._buildEnvironment();
    this._buildLights();
    this._buildGround(terrain);
    this._buildWater(terrain);
    this._buildBridges(terrain);
    this._buildDecor(terrain);
    this._buildBoundary();

    this.views = new Map();
    /* 车对象本身也留一份: 名字牌是后补的, 需要回头找车 */
    this._cars = cars;
    /*
     * 组队时名字要跟着队色走.
     *
     * 队色只有一个事实来源 (match.teams), 名册上的队色点已经用它,
     * 车顶与头顶的名字也要用同一个 —— 名字还是白的, 玩家就得先去名册数
     * 是第几行, 才敢决定打不打这台车.
     */
    this.teamMode = !!opts.teamMode;
    this.teamKeys = opts.teams || null;
    for (const car of cars) {
      /*
       * 玩家那台车用玩家自己选的换装, 其余车用各自的阵营皮肤.
       * 没有这一条的话, 皮肤页里调了半天, 上了战场还是默认那套工装.
       */
      /*
       * 每个人穿自己的那一套.
       * 单机时只有玩家有换装, 其余车走默认; 联机时四份 look 随名单一起进来,
       * 于是屏幕上是四台不同的车与四个不同的人, 而不是四个撞衫的驾驶员.
       */
      const look = (opts.looks && opts.looks[car.id]) || (car === playerCar ? opts.playerLook || {} : {});
      const view = new CarView(this.scene, car.spec, look);
      this._ownedMats.push(...view.ownedMats);
      this.views.set(car.id, view);
    }

    /*
     * 丧尸与轰炸预警圈.
     *
     * 两者都不属于任何一台车, 于是各自一张 map / 一组对象:
     * 丧尸按 horde 给的 id 存活, 死了就从场景里摘掉;
     * 预警圈按 strike 的下标复用, 场上同时最多两三枚, 池子够用就行.
     */
    this.zombieViews = new Map();
    this.bombMarks = [];
    this.bombGroup = new THREE.Group();
    this.bombGroup.name = 'bombard';
    this.scene.add(this.bombGroup);
    this._bombRingGeo = new THREE.RingGeometry(0.93, 1, 56);
    this._bombRingGeo.rotateX(-Math.PI / 2);
    this._bombFillGeo = new THREE.CircleGeometry(1, 40);
    this._bombFillGeo.rotateX(-Math.PI / 2);

    /*
     * 玩法模式的场上标记.
     *
     * 三个模式各有 一件玩家必须看见而 HUD 说不清的事:
     *   ring  安全圈收到哪了 —— 页脚只有数字, 看不见边就会开车开到掉血;
     *   core  核心落在哪、还剩多久 —— 这是唯一能让 停下 变成收益的地方;
     *   bomb  谁身上有核心 —— 页脚写名字, 但场上四台车同款配色时找不到它.
     *
     * 于是复用轰炸预警圈那套 贴地环 + 填充盘, 只是颜色与含义不同.
     */
    this.modeGroup = new THREE.Group();
    this.modeGroup.name = 'modes';
    this.scene.add(this.modeGroup);
    this.modeMarks = { ring: null, core: null, bomb: null };

    /*
     * 头顶名称: 车顶一个, 驾驶员头上一小个.
     *
     * 两个都建, 是因为它们解决的是两件事: 车顶那个在远处也认得出是谁,
     * 人头上那个在近距离对射时不会被人挡住. 人头那个只在 18 米内显示,
     * 再远就只剩车顶一个, 四人同屏也不至于糊成一排字.
     */
    this.nameTags = new Map();
    for (const car of cars) this._buildNameTags(car);

    /* 断下来的碎块, 每一组一个 group, 位置直接跟刚体走 */
    this.debris = new Map();
    this.props = new Map();
    this.splinters = new Map();
    this.boxGeo = new Map();

    /*
     * 新机制的场上层: 烟雾团, 激光柱, 护盾球.
     *
     * 三者都是 每帧按物理状态重画 的临时物, 于是各自一张 map:
     * key 是物理层的 id (雾团 id / 车+炮位 / 车 id), 消失就删.
     * 只有雾团需要逐团材质 (透明度不同), 激光与护盾共用材质.
     */
    this.fogViews = new Map();
    this.beams = new Map();
    this.shields = new Map();
    this._thrustTimer = 0;

    /*
     * 电磁瘫痪的闪电.
     *
     * 一条 LineSegments 装下全场所有电弧: 顶点按 车 顺序平铺, 每帧重写.
     * 不为每台车建一个对象, 是因为 电弧 只活两秒、形状每帧都变, 建了也是白建 ——
     * 顶点缓冲才是它唯一需要的东西.
     *
     * EMP_ARC_CARS × EMP_ARC_LINES × EMP_ARC_SEGS 段, 每段两个顶点.
     */
    this.empPositions = new Float32Array(EMP_ARC_CARS * EMP_ARC_LINES * EMP_ARC_SEGS * 6);
    const empGeo = new THREE.BufferGeometry();
    empGeo.setAttribute('position', new THREE.BufferAttribute(this.empPositions, 3));
    empGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.empArcs = new THREE.LineSegments(
      empGeo,
      new THREE.LineBasicMaterial({
        /* 与 EMP 伤害类型的颜色同一条紫: 电磁炮打出来的东西处处是这个色 */
        color: 0x9b6bff,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.empArcs.frustumCulled = false;
    this.empArcs.renderOrder = 7;
    this.empArcs.visible = false;
    this.scene.add(this.empArcs);
    /* 电弧的抖动按固定节拍重抽, 每帧重抽只会糊成一片噪点 */
    this._empTimer = 0;
    this._empSpark = 0;
    this._empLocal = new Map();
    this._empQ = new THREE.Quaternion();
    this._empV = new THREE.Vector3();

    /*
     * 地图补给的表现.
     *
     * 每一颗补给是一个 悬浮旋转的小箱子 加一圈贴地光环: 箱子让它可辨认,
     * 光环让它在远处也能被一眼看到 (玩家是开着车在找它, 不是站在地上看).
     * 几何与材质全场上共用一份, 于是九个补给只有九组 mesh, 没有九套资源.
     */
    this.pickupViews = new Map();
    this.pickupGeo = {
      fuel: new THREE.BoxGeometry(0.42, 0.56, 0.24),
      fuelCap: new THREE.CylinderGeometry(0.07, 0.07, 0.1, 10),
      ammo: new THREE.BoxGeometry(0.54, 0.38, 0.4),
      ammoBand: new THREE.BoxGeometry(0.58, 0.06, 0.44),
      ring: new THREE.RingGeometry(0.52, 0.72, 28),
    };
    this.pickupMat = {
      fuel: new THREE.MeshStandardMaterial({ color: 0x4c7a58, roughness: 0.55, metalness: 0.45 }),
      cap: new THREE.MeshStandardMaterial({ color: 0xc8cfd4, roughness: 0.4, metalness: 0.7 }),
      ammo: new THREE.MeshStandardMaterial({ color: 0xa8813c, roughness: 0.72, metalness: 0.3 }),
      band: new THREE.MeshStandardMaterial({ color: 0x5a4726, roughness: 0.8, metalness: 0.2 }),
      /*
       * 光环用普通混合, 不用加法混合.
       *
       * 加法混合在亮天空下的浅色地面上会直接烧成一片白 —— 与曲率壳踩过同一个坑.
       * 补给的光环是 标记, 不是光源: 它的任务是让远处一眼看到颜色,
       * 而颜色只有普通混合才留得住.
       */
      fuelRing: new THREE.MeshBasicMaterial({
        color: 0x3f9e63,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      ammoRing: new THREE.MeshBasicMaterial({
        color: 0xb07a24,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    };

    this._camPos = new THREE.Vector3();
    this._camLook = new THREE.Vector3();
    this._desired = new THREE.Vector3();
    this._ahead = new THREE.Vector3();
    this._tmpQ = new THREE.Quaternion();
    this._yawQ = new THREE.Quaternion();
    this._euler = new THREE.Euler();
    this._carPos = new THREE.Vector3();
    this._beamDir = new THREE.Vector3();
    this._first = true;
    this.shake = 0;
    this.lookYaw = 0;
    this.lookPitch = 0;
    /* 调试用: 相机距离倍率. 1 是正常跟随, 小于 1 贴近车身看清建模细节 */
    this.camScale = 1;
    this.time = 0;

    /*
     * 粒子分两套: 加色混合的用在 火光与火星, 普通混合的用在 尘土与烟.
     * 火花叠在一起应该更亮, 尘土叠在一起只会更脏, 两种效果不能共用一个混合模式.
     */
    this.sparks = new ParticleSystem(this.scene, CONFIG.fx.sparks, THREE.AdditiveBlending);
    this.smoke = new ParticleSystem(this.scene, CONFIG.fx.smoke, THREE.NormalBlending);

    /*
     * 方块碎掉的实体碎块.
     *
     * 之前 打爆一块 只有火星与烟: 火星是加色的点, 烟是半透明的片,
     * 两样都不改变画面里的 物体, 于是玩家看到的是 方块凭空消失.
     * 真正的碎块是实心几何, 会挡光、会落地、会在视野里留下东西 ——
     * 体积感是 消失 与 碎掉 之间唯一的差别.
     *
     * 这些碎块不参与物理: 它们只是一批按抛物线飞出去再落地的小盒子,
     * 走自己的积分. 给每一块开刚体的代价 (求解器里永远多出几十个刚体)
     * 换不来任何可见的收益.
     */
    this.chunks = [];
    this.chunkPool = [];
    this.chunkGeo = new THREE.BoxGeometry(1, 1, 1);
    this.chunkMat = new THREE.MeshStandardMaterial({
      color: 0x9198a0,
      roughness: 0.62,
      metalness: 0.55,
    });
    /*
     * 按颜色缓存的碎块材质.
     *
     * 之前所有碎块共用一个钢灰材质, 于是 一块红色旗帜炸开 与 一块灰装甲炸开
     * 落下来是同一堆铁片 —— 玩家看不出 掉的是我刚装的那块.
     * 现在按被打掉那一块的原色取材质, 缓存键就是颜色值, 同一块颜色的车
     * 只多一份材质实例, 池子回收时直接换材质指针, 不新建网格.
     */
    this.chunkMats = new Map([[0x9198a0, this.chunkMat]]);

    /* 弹道. 曳光是一根被拉长的发光线段, 尾迹另由粒子补 */
    this.tracers = new Map();
    this.tracerPool = [];
    this.tracerGeo = new THREE.BoxGeometry(0.07, 0.07, 1);
    this.tracerMat = {
      ap: new THREE.MeshBasicMaterial({
        color: 0xd8f0ff,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      he: new THREE.MeshBasicMaterial({
        color: 0xffc06a,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      mg: new THREE.MeshBasicMaterial({
        color: 0xffe6a8,
        transparent: true,
        opacity: 0.8,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      /*
       * 火枪的弹丸.
       *
       * 以前这一条没有, 于是 type 'fire' 落到 ap 的浅蓝上 —— 一把喷火的枪
       * 打出一串冰蓝色的曳光. 现在弹体与尾迹同一条红 (0xff4a1c / 0xff3b12),
       * 加色混合让它在任何背景上都读成 火.
       */
      fire: new THREE.MeshBasicMaterial({
        color: 0xff4a1c,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      /*
       * 新弹种各给一条色.
       * 气炮是几乎看不见的气柱 (白), 电磁炮是蓝紫球, 激光没有弹丸.
       */
      air: new THREE.MeshBasicMaterial({
        color: 0xe8f6ff,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
      emp: new THREE.MeshBasicMaterial({
        color: 0xb08bff,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    };
    /* 球状弹丸 (电磁炮) 用球而不是被拉伸的方条 */
    this.orbGeo = new THREE.SphereGeometry(0.22, 12, 10);

    /* 弹坑贴花与冲击波环, 都是小池子 */
    this.scorchGeo = new THREE.CircleGeometry(1, 18);
    this.scorchTex = tex('scorch');
    this.scorchPool = [];
    this.scorchLive = [];

    this.ringGeo = new THREE.RingGeometry(0.34, 0.52, 26);
    this.ringPool = [];
    this.ringLive = [];

    this._v0 = new THREE.Vector3();
    this._v1 = new THREE.Vector3();

    this.resize();
  }

  _buildSky() {
    const geo = new THREE.SphereGeometry(400, 24, 16);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        topColor: { value: new THREE.Color(0x2f74bd) },
        botColor: { value: new THREE.Color(0xeaf0f2) },
      },
      vertexShader: [
        'varying vec3 vP;',
        'void main() {',
        '  vP = position;',
        '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
        '}',
      ].join('\n'),
      fragmentShader: [
        'varying vec3 vP;',
        'uniform vec3 topColor;',
        'uniform vec3 botColor;',
        'void main() {',
        '  float h = normalize(vP).y;',
        '  float t = clamp(h * 1.4 + 0.25, 0.0, 1.0);',
        '  gl_FragColor = vec4(mix(botColor, topColor, pow(t, 1.2)), 1.0);',
        '}',
      ].join('\n'),
    });
    this.sky = new THREE.Mesh(geo, mat);
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);
  }

  /*
   * 环境贴图.
   *
   * 这一条不是锦上添花: PBR 里 metalness 高的材质 只反射环境,
   * 没有 environment 时钢铁与炮管会渲染成近乎全黑, 贴图再细也看不见.
   * 用天空球烘一张 PMREM, 只做一次, 之后所有金属件才真的像金属.
   */
  _buildEnvironment() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const probe = new THREE.Scene();

    const sky = new THREE.Mesh(this.sky.geometry, this.sky.material);
    probe.add(sky);

    /* 补一块地面色, 否则金属下半部反射的是天空, 会亮得不真实 */
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(320, 24),
      new THREE.MeshBasicMaterial({ color: 0x6f7a52 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -12;
    probe.add(floor);

    this.envRT = pmrem.fromScene(probe, 0.03, 0.5, 900);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.62;
    pmrem.dispose();
    sky.material = null;
    floor.geometry.dispose();
    floor.material.dispose();
  }

  _buildLights() {
    this.scene.add(new THREE.HemisphereLight(0xb6d3ea, 0x8a7a58, 0.32));

    const sun = new THREE.DirectionalLight(0xfff1da, 2.1);
    sun.position.set(-30, 46, -16);
    sun.castShadow = true;
    const size = CONFIG.render.shadowMapSize;
    sun.shadow.mapSize.set(size, size);
    const cam = sun.shadow.camera;
    cam.left = -38;
    cam.right = 38;
    cam.top = 38;
    cam.bottom = -38;
    cam.near = 1;
    cam.far = 220;
    sun.shadow.bias = -0.0009;
    sun.shadow.normalBias = 0.03;
    this.scene.add(sun);
    this.scene.add(sun.target);
    this.sun = sun;

    /* 跟随相机的补光, 避免背光面糊成一片黑 */
    const fill = new THREE.DirectionalLight(0xcfe3f5, 0.42);
    this.scene.add(fill);
    this.scene.add(fill.target);
    this.fill = fill;
  }

  _buildGround(terrain) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(terrain.positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(terrain.uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(terrain.indices, 1));
    geo.computeVertexNormals();

    let mat;
    if (terrain.flat) {
      /*
       * 平地必须给贴图. 一块纯色的平地没有尺度感, 车跑起来像在原地不动,
       * 而贴图重复本身就是最便宜的速度参照.
       */
      const rep = terrain.size / 6;
      const map = texRepeat('ground', rep, rep);
      /* 掠射角下不给各向异性, 远处的草地会糊成一片绿浆 */
      if (map && this.renderer.capabilities) {
        map.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
      }
      mat = new THREE.MeshStandardMaterial({
        map,
        roughness: 0.96,
        metalness: 0.0,
      });
    } else {
      geo.setAttribute('color', new THREE.BufferAttribute(terrain.colors, 3));
      /*
       * 起伏地形用 Lambert, 不用 Standard.
       *
       * 地形是全场面积最大的一块: 屏幕上一半像素都在它上面. Standard 的
       * 逐像素粗糙度与镜面项在草地上完全看不出差别, 却把这张网的像素开销
       * 抬到两三倍 —— 云贵高原 200 格的网格实测就是卡在这一项, 换成 Lambert
       * 后同一机位帧时间从 136 毫秒降到 53 毫秒. 顶点色与阴影都保留.
       */
      mat = new THREE.MeshLambertMaterial({
        vertexColors: true,
      });
    }

    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    this.ground = mesh;
  }

  /*
   * 水面.
   *
   * 一整张 700 米的平面盖住整个地形, 只在有水面的图上建.
   *
   * 三条要求: 看得出是水 (有波, 有颜色), 看得出边界 (水面在可视光圈外还在,
   * 于是玩家知道 那一圈不是世界的尽头), 以及 从水下抬头看依然是水.
   * 所以 side 是 DoubleSide, 而 depthWrite 关掉 —— 水是透明的, 写深度
   * 会把水下的车与海床一起吃掉.
   *
   * 波浪在顶点着色器里算: 一张 96 段的平面, 每帧在 CPU 上重算九千个顶点
   * 比这块 GPU 便宜得多, 而 顶点着色器不会让 JS 主线程多背一份循环.
   */
  _buildWater(terrain) {
    if (terrain.waterLevel === null || terrain.waterLevel === undefined) return;
    const size = Math.max(terrain.size, 700);
    const geo = new THREE.PlaneGeometry(size, size, 96, 96);

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uFog: { value: new THREE.Color(0xdfe6ea) },
        uDeep: { value: new THREE.Color(0x0d3440) },
        uShallow: { value: new THREE.Color(0x2d7f86) },
      },
      vertexShader: [
        'uniform float uTime;',
        'varying vec3 vWorld;',
        'void main() {',
        '  vec3 p = position;',
        /* 三道不同方向的低频正弦叠起来, 避免看出单一的条纹 */
        '  float w = sin(p.x * 0.085 + uTime * 0.9) * 0.16',
        '    + sin(p.y * 0.105 - uTime * 0.7) * 0.12',
        '    + sin((p.x + p.y) * 0.045 + uTime * 0.5) * 0.09;',
        '  p.z += w;',
        '  vec4 wp = modelMatrix * vec4(p, 1.0);',
        '  vWorld = wp.xyz;',
        '  gl_Position = projectionMatrix * viewMatrix * wp;',
        '}',
      ].join('\n'),
      fragmentShader: [
        'varying vec3 vWorld;',
        'uniform float uTime;',
        'uniform vec3 uFog;',
        'uniform vec3 uDeep;',
        'uniform vec3 uShallow;',
        'void main() {',
        '  float b = sin(vWorld.x * 0.33 + uTime * 1.1) * sin(vWorld.z * 0.29 - uTime * 0.8);',
        '  float b2 = sin(vWorld.x * 0.07 - vWorld.z * 0.05 + uTime * 0.35);',
        '  vec3 col = mix(uDeep, uShallow, 0.5 + 0.5 * (0.7 * b + 0.3 * b2));',
        /* 远处融进雾: 不这么做, 水面会在雾的起点突然出现一条硬边 */
        '  float d = distance(vWorld, cameraPosition);',
        '  float fog = smoothstep(150.0, 330.0, d);',
        '  col = mix(col, uFog, fog);',
        '  float a = mix(0.72, 1.0, fog) + b * 0.04;',
        '  gl_FragColor = vec4(col, a);',
        '}',
      ].join('\n'),
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = terrain.waterLevel;
    mesh.receiveShadow = false;
    /* 水面不接收阴影: 半透明材质上的阴影会变成一块脏斑 */
    mesh.renderOrder = 2;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this.water = mesh;
    this.waterMat = mat;
  }

  /* 木桥: 纯表现, 物理上的桥面与低栏在 physics.addBridges 里 */
  _buildBridges(terrain) {
    if (!terrain.bridges || !terrain.bridges.length) return;
    this.bridgeGroup = new THREE.Group();
    for (const br of terrain.bridges) {
      this.bridgeGroup.add(createBridgeObject(br));
    }
    this.scene.add(this.bridgeGroup);
  }

  /*
   * 场地装饰.
   *
   * 全是 平的薄片 与 纯视觉物件: 马路, 车道线, 人行道, 广场, 铁丝网, 木桩.
   * 它们不进物理 —— 压过一条车道线不该有任何手感变化, 而给广场铺一层 15 厘米
   * 高的碰撞体只会让车在广场边上磕一下.
   */
  _buildDecor(terrain) {
    const arena = terrain.arena;
    if (!arena || !arena.decor) return;
    const decor = arena.decor;
    const group = new THREE.Group();

    const asphalt = new THREE.MeshStandardMaterial({ color: 0x33363a, roughness: 0.95, metalness: 0.02 });
    const walkway = new THREE.MeshStandardMaterial({ color: 0xa9a69c, roughness: 0.94, metalness: 0.01 });
    const plazaMat = new THREE.MeshStandardMaterial({ color: 0x9c968a, roughness: 0.92, metalness: 0.02 });
    const paint = new THREE.MeshBasicMaterial({ color: 0xeeece2 });
    const paintDim = new THREE.MeshBasicMaterial({ color: 0xe6e3d6, transparent: true, opacity: 0.85 });

    const planeAt = (w, d, x, y, z, mat) => {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(x, y, z);
      /* 薄片不投影: 一块 0.03 米高的路面投出的影只会是一圈锯齿 */
      mesh.receiveShadow = true;
      group.add(mesh);
      return mesh;
    };

    for (const r of decor.roads || []) planeAt(r.w, r.d, r.x, 0.03, r.z, asphalt);
    for (const s of decor.sidewalks || []) {
      planeAt(s.w, s.d, s.x, 0.09, s.z, walkway);
    }
    for (const p of decor.plazas || []) {
      planeAt(p.w, p.d, p.x, 0.055, p.z, plazaMat);
      /* 广场四周一圈深色收边, 让广场从草地上 立 起来 */
      planeAt(p.w * 1.02, 0.6, p.x, 0.075, p.z - p.d / 2, asphalt);
      planeAt(p.w * 1.02, 0.6, p.x, 0.075, p.z + p.d / 2, asphalt);
      planeAt(0.6, p.d, p.x - p.w / 2, 0.075, p.z, asphalt);
      planeAt(0.6, p.d, p.x + p.w / 2, 0.075, p.z, asphalt);
    }
    for (const m of decor.marks || []) {
      planeAt(m.w, m.d, m.x, 0.10, m.z, paintDim);
    }

    for (const w of decor.wires || []) {
      const fence = createWireFence(w.w, 1.4);
      fence.position.set(w.x, 0.05, w.z);
      fence.rotation.y = w.yaw || 0;
      group.add(fence);
    }
    for (const p of decor.posts || []) {
      const post = createBeachPost(1.9);
      const y = terrain.heightAt ? terrain.heightAt(p.x, p.z) : 0;
      post.position.set(p.x, y, p.z);
      post.rotation.y = (p.x * 0.7 + p.z * 0.3) % 1.2;
      group.add(post);
    }

    this.decorGroup = group;
    this.scene.add(group);
  }

  /*
   *
   * 物理上四面是实心的, 但完全不可见会让玩家以为按错了键或者卡住了.
   * 这里给一层极淡的光幕加一条地面光圈: 看得见边界, 又不会挡住视野.
   */
  _buildBoundary() {
    if (!CONFIG.world.boundaryGlow) return;
    const a = CONFIG.world.arena;
    const h = CONFIG.world.wallHeight;

    const geo = new THREE.CylinderGeometry(a, a, h, 128, 1, true);
    geo.translate(0, h / 2, 0);

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(0x8fd8ff) },
      },
      vertexShader: [
        'varying vec2 vUv;',
        'void main() {',
        '  vUv = uv;',
        '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
        '}',
      ].join('\n'),
      fragmentShader: [
        'varying vec2 vUv;',
        'uniform float uTime;',
        'uniform vec3 uColor;',
        'void main() {',
        /* up: 底边 0, 顶边 1 */
        '  float up = 1.0 - vUv.y;',
        /* 向上扫过的横带, 慢一点, 太快会像噪点 */
        '  float bands = 0.5 + 0.5 * sin(vUv.y * 26.0 - uTime * 1.6);',
        /* 竖向细条纹, 让光幕有"布"的质感而不是一层纯色雾 */
        '  float ribs = 0.5 + 0.5 * sin(vUv.x * 900.0);',
        /* 主体: 越靠下越实, 向上淡出 */
        '  float a = pow(up, 1.9) * 0.22 + bands * 0.05 * up + ribs * 0.022 * up;',
        /* 底边一道亮线. 撞墙的时候玩家先看到的就是这条线往脚边压过来 */
        '  a += smoothstep(0.05, 0.0, up) * 0.55;',
        /* 顶边收一道光. 没有这道边, 光幕顶部会和雾糊在一起, 看着像起雾不像有墙 */
        '  a += smoothstep(0.93, 1.0, vUv.y) * 0.22;',
        '  gl_FragColor = vec4(uColor, a);',
        '}',
      ].join('\n'),
    });

    this.wallMat = mat;
    this.wall = new THREE.Mesh(geo, mat);
    this.wall.frustumCulled = false;
    this.wall.renderOrder = 3;
    this.scene.add(this.wall);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(a - 0.22, a, 168),
      new THREE.MeshBasicMaterial({
        color: 0x9fe0ff,
        transparent: true,
        opacity: 0.3,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.015;
    this.scene.add(ring);
    this.boundaryRing = ring;
  }

  resize() {
    const w = this.canvas.clientWidth || innerWidth;
    const h = this.canvas.clientHeight || innerHeight;
    this._w = w;
    this._h = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /*
   * 场景重建时释放显存.
   *
   * 这里刻意 不 遍历 scene 去 dispose 全部几何与材质:
   * 车身几何、贴图、细节材质都是模块级共享的, 一并释放会让下一局的模型
   * 拿着已经销毁的资源去渲染. 只释放这一局独有的东西 ——
   * 每块方块的身体材质、地面、光幕、粒子与贴花.
   */
  dispose() {
    for (const m of this._ownedMats) m.dispose();
    this._ownedMats.length = 0;

    if (this.nameTags) {
      for (const t of this.nameTags.values()) {
        for (const sp of [t.carTag, t.headTag]) {
          if (!sp) continue;
          if (sp.parent) sp.parent.remove(sp);
          for (const own of sp.userData.own || []) own.dispose();
        }
      }
      this.nameTags.clear();
    }

    if (this.ground) {
      this.ground.geometry.dispose();
      this.ground.material.dispose();
    }
    if (this.wall) {
      this.wall.geometry.dispose();
      this.wall.material.dispose();
    }
    if (this.envRT) {
      this.envRT.dispose();
      this.envRT = null;
    }
    if (this.boundaryRing) {
      this.boundaryRing.geometry.dispose();
      this.boundaryRing.material.dispose();
    }

    /*
     * 贴花与冲击波环的池里装的是 { mesh, t, ttl }, 不是 mesh 本身.
     * 早期版本这里直接 s.material.dispose() —— 于是 dispose 一进来就抛
     * undefined, 而它恰好是 backToHome / startBattle 的第一步:
     * 异常把后面的 释放世界 / 挂上 home 类 全部跳过, 玩家看到的是
     * 回到主页之后整块 HUD 原地卡着, 再来一局则连战场都没重开.
     */
    for (const s of this.scorchPool) {
      if (s && s.mesh && s.mesh.material) s.mesh.material.dispose();
    }
    for (const r of this.ringPool) {
      if (r && r.mesh && r.mesh.material) r.mesh.material.dispose();
    }

    this.sparks.dispose();
    this.smoke.dispose();

    /* 补给的表现资源是本局独有的, 与贴花一样要跟着场景一起释放 */
    for (const v of this.pickupViews.values()) this.scene.remove(v.group);
    this.pickupViews.clear();
    for (const geo of Object.values(this.pickupGeo || {})) geo.dispose();
    for (const mat of Object.values(this.pickupMat || {})) mat.dispose();

    this.scene.clear();
  }

  /* ---------- 距离 ---------- */

  _distTo(point) {
    const t = this.player.chassis.translation();
    return Math.hypot(t.x - point.x, t.y - point.y, t.z - point.z);
  }

  _distToCar(car) {
    if (!car || !car.chassis) return 0;
    const a = this.player.chassis.translation();
    const b = car.chassis.translation();
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  }

  /*
   * 撞击表现. 返回 0 到 1 的强度, 供界面层做屏幕反馈.
   *
   * 关键区分: 只有受击方闪烁, 撞人的车不该出现受击特效.
   * 撞击者只是把力传出去, 它自己不受伤, 给它闪光会让人误以为自己也挨了一下.
   */
  onImpact(impact) {
    const C = CONFIG.combat;
    const strength = Math.min(1, impact.force / C.impactForceForFull);

    if (impact.mutual) {
      for (const car of [impact.a, impact.b]) {
        const view = this.views.get(car.id);
        if (view) view.hit(strength);
      }
    } else if (impact.victim) {
      const view = this.views.get(impact.victim.id);
      if (view) view.hit(strength);
    }

    const involved = impact.a === this.player || impact.b === this.player;
    const dist = involved ? 0 : this._distToCar(impact.a);
    if (strength > 0.05) audio.impact(strength, dist);

    if (!involved) return 0;

    /* 我是受击方: 屏幕红闪加全量抖屏 */
    if (impact.victim === this.player) {
      this.shake = Math.max(this.shake, strength * C.shakeForFull);
      return strength;
    }

    /* 我是施动方: 只留一点震动当 撞实了 的手感, 不红闪 */
    if (impact.attacker === this.player) {
      this.shake = Math.max(this.shake, strength * C.shakeForFull * C.ramShakeScale);
      return 0;
    }

    /* 互撞: 双方都算受击, 给中等反馈 */
    this.shake = Math.max(this.shake, strength * C.shakeForFull * 0.85);
    return strength * 0.75;
  }

  /*
   * 炮弹命中.
   *
   * 三条路径必须分开处理:
   * - 打在车上: 火星加金属声, 顺带更新那一块的颜色
   * - 打在地上: 尘土, 弹坑贴花, 冲击波, 一声闷响. 打空也要有反馈,
   *   否则玩家分不清 打偏了 与 没打出去
   * - 打在木桶上: 木屑加清脆的木头声
   */
  applyHit(ev) {
    const type = DAMAGE_TYPES[ev.type];
    const color = type ? type.color : 0xffffff;
    const def = ev.def || null;

    /*
     * 打进水里.
     *
     * 水花不是弹坑: 没有焦痕, 没有黑烟, 只有一圈向外跑的青色涟漪与一片水珠.
     * 这一条也顺手把 水面到底挡不挡子弹 说清楚了 —— 挡, 而且从水面上消失了.
     */
    if (ev.type === 'water') {
      this._ring(ev.point, { x: 0, y: 1, z: 0 }, 0x9fe0ff);
      this._dust(ev.point, { x: 0, y: 1, z: 0 }, 26, 0.4, 0xbfe6ef);
      audio.hitGround(this._distTo(ev.point), 0.5);
      return 0;
    }

    if (ev.prop) {
      const dist = this._distTo(ev.point);
      const stone =
        ev.type === 'stone' ||
        (ev.prop && ev.prop.kind !== 'barrel' && ev.prop.kind !== 'explosive');
      if (ev.destroyed) {
        if (stone) {
          this._stoneBurst(ev.point, ev.prop);
          audio.stoneBreak(dist);
        } else {
          this._woodBurst(ev.point, ev.prop);
          audio.woodBreak(dist);
        }
      } else if (stone) {
        this._dust(ev.point, ev.normal, 4, 0.24, 0xc0c0b8);
        audio.hitStone(dist);
      } else {
        this._chipBurst(ev.point, ev.normal);
        audio.hitWood(dist);
      }
      return 0;
    }

    /*
     * 打在丧尸身上.
     *
     * 血不是火星: 用它自己的暗红, 数量也比金属火花少一半 ——
     * 一枪撂倒一只, 画面要说的是 这枪进了肉, 不是 打在铁上.
     */
    if (ev.zombie) {
      const dist = this._distTo(ev.point);
      this._sparkBurst(ev.point, ev.normal, 0x7d1f16, 10, 6, 0.16);
      this._dust(ev.point, ev.normal, 8, 0.22, 0x3a221b);
      audio.hitGround(dist, 0.45);
      return 0;
    }

    if (!ev.car) {
      /* 打空: 小爆炸加弹坑 */
      this._groundImpact(ev.point, ev.normal, def, color);
      audio.hitGround(this._distTo(ev.point), def && def.type === 'he' ? 1.2 : 0.7);
      /* 冲击波也会震一下镜头, 但按距离衰减: 远处的爆炸只是背景音 */
      this._blastShake(ev.point, def);
      return 0;
    }

    /* 打在车上 */
    this._metalImpact(ev.point, ev.normal, color, def);

    /*
     * 电磁炮命中: 除了金属火花, 再给一圈电.
     *
     * 电弧本身由 _syncEmp 按 car.empTimer 每帧画 (熄火多久就放电多久),
     * 这里只负责 命中那一瞬 的爆点: 一圈紫色电火花加一个冲击环,
     * 于是 打在哪儿 与 整台车开始漏电 是两件能被分开看见的事.
     */
    if (ev.type === 'emp') {
      this._sparkBurst(ev.point, ev.normal, 0xc9a8ff, 16, 8, 0.14);
      this._sparkBurst(ev.point, ev.normal, 0xffffff, 5, 5, 0.06);
      this._ring(ev.point, ev.normal, 0xb08bff);
    }

    if (ev.part) {
      const view = this.views.get(ev.car.id);
      if (view) {
        if (ev.part.kind === 'block') {
          view.damageBlock(ev.part.index, 1 - ev.part.hp / ev.part.maxHp);
          if (ev.destroyed) view.killBlock(ev.part.index);
        } else if (ev.destroyed) {
          /*
           * 履带是整条一起没的: 事件只带着被打中的那一节,
           * 血池空了的时候其余几节在同一帧里判死, 但不会有自己的事件.
           * 这里按池把整条一起摘掉, 否则一条被断掉的履带会剩下几节
           * 悬在车侧, 一直跟着车跑到终点.
           */
          const part = ev.part;
          if (part && part.pool) {
            for (const m of part.pool.members) view.killWheel(m.index);
          } else {
            view.killWheel(ev.part.index);
          }
        }
        view.hit(Math.min(0.5, ev.damage / 60));
      }
    }

    /*
     * 一块方块被打爆, 必须与 打出一个坑 是两种反馈.
     * 前者是 那东西没了: 碎片四散, 一块火星炸开, 声音更宽更长;
     * 后者只是 凹进去一块, 火星与金属声就够了.
     */
    if (ev.destroyed) {
      this._breakBurst(ev.point, ev.normal, color, ev.part);
      audio.breakMetal(this._distTo(ev.point), ev.part && ev.part.slot === 'hull');
    } else {
      audio.hitMetal(this._distTo(ev.point), def ? Math.min(1.4, def.damage / 26) : 1);
    }

    if (ev.car === this.player) {
      const s = Math.min(1, ev.damage / 45);
      const k = def && def.shake ? def.shake : CONFIG.combat.hitShake;
      this.shake = Math.max(this.shake, s * k);
      return s;
    }
    return 0;
  }

  /*
   * 人倒了, 整台车原地炸开.
   *
   * 这是这一局最重的一次画面事件: 它不是 掉一块, 也不是 撕开一截,
   * 而是 这台车不存在了. 于是给的东西必须比 onTear 再高一档:
   * - 一团从车体中心涨开的火球 (两层: 白核 + 橙壳)
   * - 冲击环与向四周散开的烟
   * - 三处延迟的二次小爆点, 让 炸开 是一个有过程的事
   * - 近距离的震屏与一声低到脚底的长爆
   *
   * 爆炸没有伤害, 所以这里不需要关心 谁赢了 —— 结算页那一帧与这里各说各的.
   */
  /*
   * 玩法模式的一次性事件.
   *
   * 模式的推进在 modes.js (纯数据), 但它产生的 该有声音与火花 的时刻
   * 必须由表现层回答一次: 核心爆炸 / 够狠的碰撞 / 核心落地 / 加冕 / 圈又缩了.
   * 没有这一段, 四个模式全程无声无光, 玩家只能靠读页脚判断发生了什么.
   */
  onModeEvent(ev) {
    if (!ev) return;
    const p = ev.point || { x: 0, y: 0, z: 0 };
    const gy = this.terrain && this.terrain.heightAt ? this.terrain.heightAt(p.x, p.z) : 0;
    const at = { x: p.x, y: Math.max(p.y || 0, gy) + 0.25, z: p.z };
    const flat = { x: p.x, y: gy + 0.05, z: p.z };
    const up = { x: 0, y: 1, z: 0 };
    const d = this._distTo(at);

    switch (ev.type) {
      case 'bombBoom': {
        /* 核心贴身着火: 橙色火星 + 一圈冲击环 + 烟, 30 米内才抖 */
        this._sparkBurst(at, up, 0xff8a3a, 34, 11, 0.16);
        this._sparkBurst(at, up, 0xffd27a, 16, 7, 0.1);
        this._dust(at, up, 12, (ev.radius || 9) * 0.3, 0xb9a894);
        this._ring(flat, up, 0xff6a2f);
        this._scorch(flat, up, 2.4);
        if (d < 34) this.shake = Math.max(this.shake, (1 - d / 34) * 0.85);
        break;
      }
      case 'modeShell': {
        /* 模式落的炮弹: 比核心爆炸小一圈, 但同样是 车底真的炸了 */
        this._sparkBurst(at, up, 0xffb055, 20, 8, 0.13);
        this._dust(at, up, 8, (ev.radius || 5.5) * 0.28, 0xb9a894);
        this._ring(flat, up, 0xff8a3a);
        this._scorch(flat, up, 1.4);
        if (d < 24) this.shake = Math.max(this.shake, (1 - d / 24) * 0.55);
        break;
      }
      case 'bumpHit': {
        /* 够狠的碰撞: 一小簇金属火星. 慢慢蹭不给, 于是火花本身就是 这一下算分 的信号 */
        this._metalImpact(at, up, 0xffd9a0, { type: 'ap' });
        if (d < 16) this.shake = Math.max(this.shake, (1 - d / 16) * 0.3);
        break;
      }
      case 'coreSpawn': {
        this._ring(flat, up, 0x4fa8b8);
        this._dust(flat, up, 6, 2.2, 0x8fb8bd);
        break;
      }
      case 'coreCrown': {
        this._sparkBurst(at, up, 0x7fd6e4, 26, 6, 0.13);
        this._ring(flat, up, 0x4fa8b8);
        break;
      }
      case 'bombAttach': {
        this._sparkBurst(at, up, 0xff4a2f, 12, 5, 0.1);
        this._ring(flat, up, 0xd8462f);
        break;
      }
      case 'bombPass': {
        this._sparkBurst(at, up, 0xff8a3a, 10, 4.5, 0.09);
        break;
      }
      case 'pointCapture': {
        /* 站点换手: 一圈青色的环从地面推开, 远处也看得见 点没了 */
        this._ring(flat, up, 0x4fa8b8);
        this._dust(flat, up, 8, 3.2, 0x9fb6bb);
        break;
      }
      case 'huntTake': {
        this._sparkBurst(at, up, 0xd0508f, 18, 8, 0.11);
        this._ring(flat, up, 0xa03a72);
        break;
      }
      case 'redlightWarn': {
        /* 转身: 终点门上闪一圈黄, 远处只看得见这一下 */
        this._ring(flat, up, 0xd8a02f);
        break;
      }
      case 'redlightRed': {
        this._ring(flat, up, 0xc23b2b);
        break;
      }
      case 'redlightGo': {
        this._ring(flat, up, 0x3f9d4f);
        break;
      }
      case 'redlightCaught': {
        /* 被枪打中: 一点红色火星, 与真正的中弹分开 (中弹有金属火花) */
        this._sparkBurst(at, up, 0xd8503a, 10, 5, 0.1);
        break;
      }
      case 'redlightFinish': {
        this._sparkBurst(at, up, 0x7fd6a4, 26, 9, 0.14);
        this._ring(flat, up, 0x3f9d4f);
        break;
      }
      case 'intelPush': {
        this._dust(flat, up, 3, 1.4, 0xc9b590);
        break;
      }
      case 'intelGoal': {
        this._sparkBurst(at, up, 0xd8b25a, 28, 10, 0.14);
        this._ring(flat, up, 0xc9a04a);
        this._dust(flat, up, 10, 3.0, 0xc9b590);
        break;
      }
      case 'intelReset': {
        this._ring(flat, up, 0x4a7fae);
        break;
      }
      default:
        break;
    }
  }

  onCarBlow(ev) {
    const point = { x: ev.x, y: ev.y, z: ev.z };
    const normal = { x: 0, y: 1, z: 0 };
    const dist = this._distTo(point);

    /* 火球核心: 短命的白光 + 稍慢的橙色外壳, 两层的寿命差就是 亮度衰减 */
    this.sparks.emit({
      x: point.x,
      y: point.y,
      z: point.z,
      vx: (Math.random() - 0.5) * 1.2,
      vy: 0.9,
      vz: (Math.random() - 0.5) * 1.2,
      life: 0.24,
      size: 2.4,
      size1: 5.2,
      color: 0xfff4d8,
      alpha: 1,
      drag: 0.15,
      fadePow: 1.1,
    });
    this.sparks.emit({
      x: point.x,
      y: point.y,
      z: point.z,
      vx: (Math.random() - 0.5) * 1.6,
      vy: 0.5,
      vz: (Math.random() - 0.5) * 1.6,
      life: 0.8,
      size: 3.4,
      size1: 1.2,
      color: 0xff9a3c,
      alpha: 0.72,
      drag: 0.35,
      fadePow: 1.5,
    });

    this._sparkBurst(point, normal, 0xffb25e, 46, 20, 0.18);
    this._sparkBurst(point, normal, 0xfff3d0, 22, 12, 0.1);
    this._dust(point, normal, 28, 1.9, 0x8a7f70);
    this._ring(point, normal, 0xffc98a);

    /* 三次延迟小爆点: 用不同的半径与高度, 看起来像车上好几个部位先后烧起来 */
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + Math.random() * 0.8;
      const r = 1 + Math.random() * 1.3;
      this._sparkBurst(
        { x: point.x + Math.cos(a) * r, y: point.y + Math.random() * 0.6 - 0.2, z: point.z + Math.sin(a) * r },
        normal,
        0xff8a3a,
        12,
        10,
        0.12
      );
    }

    audio.explosion(dist, 1.7);
    audio.tear(dist, true);

    const reach = 34;
    if (dist < reach) this.shake = Math.max(this.shake, (1 - dist / reach) * 0.85);
  }

  /*
   * 一截车身被撕下来.
   *
   * 这是整场战斗里最重的一次反馈, 必须一眼看出 车少了一块,
   * 而不是 掉了一块漆. 所以这里同时给: 大团火花, 尘土, 横向散开的碎片,
   * 一声撕裂, 以及 (自己车时) 一次明显的震屏.
   */
  onTear(ev) {
    const point = { x: ev.x, y: ev.y, z: ev.z };
    const n = Math.min(30, 10 + ev.blocks * 3);

    this._sparkBurst(point, { x: 0, y: 1, z: 0 }, 0xffc98a, n, ev.heavy ? 11 : 8, 0.13);
    this._dust(point, { x: 0, y: 1, z: 0 }, Math.min(18, 6 + ev.blocks * 2), ev.heavy ? 0.9 : 0.6, 0x9c8f7c);

    /* 碎片: 慢一点, 重一点, 带重力落下去, 这样看起来才像铁而不是火星 */
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 2 + Math.random() * (ev.heavy ? 8 : 5);
      this.sparks.emit({
        x: point.x + (Math.random() - 0.5) * 0.5,
        y: point.y + (Math.random() - 0.5) * 0.5,
        z: point.z + (Math.random() - 0.5) * 0.5,
        vx: Math.cos(a) * s,
        vy: 1.5 + Math.random() * 4,
        vz: Math.sin(a) * s,
        life: 0.5 + Math.random() * 0.6,
        size: 0.09,
        size1: 0.04,
        color: i % 3 === 0 ? 0xffd9a0 : 0x8e929a,
        gravity: -22,
        drag: 1.4,
        fadePow: 1.2,
      });
    }

    const dist = this._distTo(point);
    audio.tear(dist, ev.heavy);

    if (ev.car === this.player) {
      this.shake = Math.max(this.shake, ev.heavy ? 0.5 : 0.3);
    } else {
      /* 打掉对方一截也是大事, 给一点远处震动当 确认命中 */
      this.shake = Math.max(this.shake, ev.heavy ? 0.16 : 0.08);
    }
  }

  /*
   * 火箭点火.
   *
   * 一次点火必须在画面上一眼认出来, 否则玩家按了 Shift 只看到车突然变快,
   * 会以为是油门卡了一下. 三个元素:
   * - 喷口方向的一束橙色喷流 (粒子往 反方向 飞, 不是往上);
   * - 一团很快涨大的白烟, 把喷口糊住一瞬;
   * - 自己点火时的一次震屏.
   *
   * 火焰往 -dir 喷而不是往上: 助推是 往后推 的, 火也应该往后走.
   */
  onBoost(ev) {
    const p = ev.point;
    const d = ev.dir || { x: 0, z: 1 };
    /*
     * 火焰从喷口往外一点开始, 不是从格子中心.
     * 喷口在零件本地 -0.22 处, 从中心起会被自己的筒身挡住前半截,
     * 看起来像 火从车肚子里冒出来.
     */
    const ox = p.x - d.x * 0.3;
    const oz = p.z - d.z * 0.3;

    /*
     * 亮核.
     *
     * 尺寸要给到 0.9 以上: 火花池里 0.2 的粒子在九米外只有几个像素,
     * 读出来是 火星, 不是 火焰. 炮口焰之所以看得见, 靠的就是这一档尺寸.
     */
    for (let i = 0; i < 4; i++) {
      this.sparks.emit({
        x: ox,
        y: p.y + (Math.random() - 0.5) * 0.1,
        z: oz,
        vx: -d.x * (1.2 + i * 1.4),
        vy: 0.15,
        vz: -d.z * (1.2 + i * 1.4),
        life: 0.26 + i * 0.05,
        size: 1.5 + i * 0.15,
        size1: 2.8,
        color: i === 0 ? 0xfffbe8 : i === 1 ? 0xffe6a8 : 0xffb055,
        alpha: 0.95,
        drag: 0.5,
        fadePow: 1.2,
      });
    }

    /*
     * 火团: 飞得慢的一层, 让整团火有体积.
     * 全用高速粒子的话, 60 毫秒里它们就散成一片稀薄的雾 ——
     * 稀薄的雾在浅色天空前几乎是看不见的.
     */
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 0.5;
      this.sparks.emit({
        x: ox + Math.cos(a) * r * 0.15,
        y: p.y + Math.sin(a) * r * 0.15,
        z: oz + Math.sin(a) * r * 0.15,
        vx: -d.x * (2 + Math.random() * 3) + Math.cos(a) * 0.8,
        vy: 0.4 + Math.random() * 0.8,
        vz: -d.z * (2 + Math.random() * 3) + Math.sin(a) * 0.8,
        life: 0.34 + Math.random() * 0.2,
        size: 1.05,
        size1: 0.22,
        color: i % 3 === 0 ? 0xffd070 : i % 3 === 1 ? 0xff9038 : 0xf26a20,
        gravity: 1.0,
        drag: 2.2,
        fadePow: 1.3,
      });
    }

    /* 喷流尾: 快而细的一束, 给出 被推出去 的方向感 */
    for (let i = 0; i < 22; i++) {
      const s = 9 + Math.random() * 8;
      const jx = (Math.random() - 0.5) * 1.4;
      const jy = (Math.random() - 0.5) * 1.2;
      const jz = (Math.random() - 0.5) * 1.4;
      this.sparks.emit({
        x: ox + jx * 0.04,
        y: p.y + jy * 0.04,
        z: oz + jz * 0.04,
        vx: -d.x * s + jx,
        vy: 0.4 + jy,
        vz: -d.z * s + jz,
        life: 0.26 + Math.random() * 0.22,
        size: 0.5,
        size1: 0.08,
        color: i % 4 === 0 ? 0xfff0c0 : i % 4 === 1 ? 0xffa040 : i % 4 === 2 ? 0xff7a28 : 0xd0541c,
        gravity: 1.2,
        drag: 2.8,
        fadePow: 1.5,
      });
    }

    for (let i = 0; i < 7; i++) {
      const a = Math.random() * Math.PI * 2;
      this.smoke.emit({
        x: ox,
        y: p.y + Math.random() * 0.12,
        z: oz,
        vx: -d.x * (1.6 + Math.random()) + Math.cos(a) * 0.5,
        vy: 0.4 + Math.random() * 0.7,
        vz: -d.z * (1.6 + Math.random()) + Math.sin(a) * 0.5,
        life: 0.5 + Math.random() * 0.5,
        size: 0.22,
        size1: 0.9,
        color: 0x8c8880,
        alpha: 0.42,
        gravity: 0.3,
        drag: 1.6,
        fadePow: 1.0,
      });
    }

    const dist = this._distTo(p);
    audio.boost(dist);
    if (ev.car === this.player) {
      this.shake = Math.max(this.shake, CONFIG.booster.shake);
    }
  }

  /*
   * 曲率启停.
   *
   * 一次进 / 一次出, 各自要有 一次 重反馈, 而中间那段持续状态交给壳与拖尾 ——
   * 否则每帧都在响, 玩家只会去关声音.
   *
   * 进场: 一圈向内收的紫色气浪 + 一声上扫. 出场: 一层向外溃散的白紫烟.
   */
  onCurve(ev) {
    const car = ev.car;
    if (!car) return;
    const t = car.chassis.translation();
    const p = { x: t.x, y: t.y + 0.5, z: t.z };
    const start = ev.type === 'start';

    this.sparks.emit({
      x: p.x,
      y: p.y,
      z: p.z,
      life: start ? 0.3 : 0.22,
      size: start ? 0.9 : 1.4,
      size1: start ? 3.0 : 2.6,
      color: start ? 0xd8ccff : 0x9b86e8,
      alpha: start ? 0.85 : 0.6,
      drag: 0.4,
      fadePow: 1.5,
    });

    for (let i = 0; i < (start ? 26 : 18); i++) {
      const a = Math.random() * Math.PI * 2;
      const s = start ? -3.4 : 5.5;
      this.sparks.emit({
        x: p.x + Math.cos(a) * 2.2,
        y: p.y + (Math.random() - 0.5) * 1.2,
        z: p.z + Math.sin(a) * 2.2,
        vx: Math.cos(a) * s,
        vy: (Math.random() - 0.3) * 1.4,
        vz: Math.sin(a) * s,
        life: 0.3 + Math.random() * 0.25,
        size: 0.3,
        size1: 0.05,
        color: i % 3 === 0 ? 0xe6dcff : i % 3 === 1 ? 0xa88bff : 0x6f52d8,
        drag: 1.8,
        fadePow: 1.4,
      });
    }

    const dist = this._distTo(p);
    if (start) audio.curveIn(dist);
    else audio.curveOut(dist);

    if (ev.car === this.player) {
      this.shake = Math.max(this.shake, start ? 0.26 : 0.14);
    }
  }

  /* 爆炸的震动, 按距离衰减. 远到一定距离就完全不该震 */
  _blastShake(point, def) {
    if (!def) return;
    const d = this._distTo(point);
    const reach = def.splashRadius ? 26 : 14;
    if (d > reach) return;
    const k = (1 - d / reach) * (def.shake || 0.4) * 0.45;
    this.shake = Math.max(this.shake, k);
  }

  /* ---------- 特效 ---------- */

  /* 沿法线向外的一簇火星. 方向很重要: 火星朝墙面里飞看起来像穿模 */
  _sparkBurst(point, normal, color, count, speed, size) {
    for (let i = 0; i < count; i++) {
      const nx = normal.x * 0.8 + (Math.random() - 0.5) * 1.5;
      const ny = normal.y * 0.8 + Math.random() * 1.4;
      const nz = normal.z * 0.8 + (Math.random() - 0.5) * 1.5;
      const s = speed * (0.35 + Math.random() * 0.9);
      this.sparks.emit({
        x: point.x + nx * 0.06,
        y: point.y + ny * 0.06,
        z: point.z + nz * 0.06,
        vx: nx * s,
        vy: ny * s,
        vz: nz * s,
        life: 0.22 + Math.random() * 0.42,
        size: size * (0.6 + Math.random() * 0.9),
        size1: size * 0.25,
        color,
        gravity: -22,
        drag: 2.4,
        fadePow: 1.3,
      });
    }
  }

  _dust(point, normal, count, spread, tone) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * spread;
      this.smoke.emit({
        x: point.x + Math.cos(a) * r * 0.5,
        y: point.y + Math.random() * 0.16,
        z: point.z + Math.sin(a) * r * 0.5,
        vx: Math.cos(a) * r * 0.8 + normal.x * 0.6,
        vy: 0.7 + Math.random() * 1.5,
        vz: Math.sin(a) * r * 0.8 + normal.z * 0.6,
        life: 0.45 + Math.random() * 0.6,
        size: spread * 0.5,
        size1: spread * 1.9,
        color: tone,
        alpha: 0.42,
        gravity: 0.6,
        drag: 1.5,
        fadePow: 1.1,
      });
    }
  }

  _metalImpact(point, normal, color, def) {
    this._sparkBurst(point, normal, color, 10, 9, 0.09);
    this._sparkBurst(point, normal, 0xffffff, 4, 6, 0.05);
    this._dust(point, normal, 3, 0.18, 0x9a938c);
    if (def && def.type === 'he') {
      this._sparkBurst(point, normal, 0xffb055, 8, 6, 0.13);
    }
  }

  /*
   * 方块被打爆的那一下.
   *
   * 与 _metalImpact 的区别在于 东西碎了: 除了火星, 还要有
   * 一块短促的强光 (让人在烟里也能定位), 以及一批带重力的金属碎片.
   * 碎片用加色粒子充当, 不是为了拟真, 是为了让 打掉 这件事有体积感.
   */
  _breakBurst(point, normal, color, part) {
    /*
     * 强光.
     *
     * 第一版只有 0.14 秒的一团 0.8 米亮斑, 在尘土里一闪就没了 ——
     * 玩家只看到 方块不见了. 改成更大更亮、并且多给一层滞后的余辉,
     * 于是 爆开 这件事在烟里也定位得到.
     */
    this.sparks.emit({
      x: point.x,
      y: point.y,
      z: point.z,
      life: 0.18,
      size: 1.1,
      size1: 2.2,
      color: 0xfff2d2,
      alpha: 0.95,
      drag: 0.2,
      fadePow: 1.1,
    });
    this.sparks.emit({
      x: point.x,
      y: point.y,
      z: point.z,
      life: 0.5,
      size: 1.4,
      size1: 0.4,
      color: 0xffa04a,
      alpha: 0.5,
      drag: 0.4,
      fadePow: 1.6,
    });

    this._sparkBurst(point, normal, color, 26, 13, 0.13);
    this._sparkBurst(point, normal, 0xffe1b0, 14, 9, 0.1);
    this._dust(point, normal, 10, 0.42, 0x9a938c);

    /*
     * 浓烟.
     *
     * 粉尘是 扬起来又马上落下 的浅色土, 而方块炸开留下的是 一团灰黑色的烟,
     * 它比火花活得久, 于是镜头拉远之后 那里刚才碎了一块 仍然看得见.
     */
    for (let i = 0; i < 8; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 0.18;
      this.smoke.emit({
        x: point.x + Math.cos(a) * r,
        y: point.y + Math.random() * 0.2,
        z: point.z + Math.sin(a) * r,
        vx: Math.cos(a) * 0.7 + normal.x * 0.5,
        vy: 0.5 + Math.random() * 1.1,
        vz: Math.sin(a) * 0.7 + normal.z * 0.5,
        life: 0.7 + Math.random() * 0.7,
        size: 0.28,
        size1: 1.15,
        color: 0x4a4a48,
        alpha: 0.5,
        gravity: 0.4,
        drag: 1.2,
        fadePow: 1.0,
      });
    }

    /* 碎片往四外飞, 重力给足, 于是它们会落下去而不是飘着 */
    const heavy = part && (part.slot === 'hull' || part.slot === 'weight' || part.slot === 'spike');
    for (let i = 0; i < (heavy ? 14 : 9); i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 2 + Math.random() * 6;
      this.sparks.emit({
        x: point.x,
        y: point.y,
        z: point.z,
        vx: Math.cos(a) * s,
        vy: 1 + Math.random() * 4.5,
        vz: Math.sin(a) * s,
        life: 0.35 + Math.random() * 0.5,
        size: 0.12,
        size1: 0.05,
        color: i % 4 === 0 ? 0xd8dde3 : 0x8b9199,
        gravity: -20,
        drag: 1.5,
        fadePow: 1.2,
      });
    }

    /* 实心碎块: 这是 碎 与 消失 的分界线. 按被打掉那一块的原色染色 */
    this._spawnChunks(point, normal, heavy ? 9 : 7, heavy ? 0.24 : 0.18, part && part.color);

    /* 重块再加一圈冲击波: 装甲板整块掀掉, 该有一点 气浪 的感觉 */
    if (heavy) this._ring(point, normal, 0xffb877);

    /* 打爆一块的重击感: 自己车碎得更明显, 打碎对方也给一点点确认 */
    this.shake = Math.max(this.shake, heavy ? 0.22 : 0.12);
  }

  /*
   * 取一份 这个颜色 的碎块材质.
   *
   * 未给颜色时退回共享的钢灰: 木桶碎片与场地杂物走的是另一套贴图,
   * 那里不需要染色, 也不该为它们新建材质.
   */
  _chunkMat(color) {
    if (color === undefined || color === null) return this.chunkMat;
    let m = this.chunkMats.get(color);
    if (!m) {
      m = this.chunkMat.clone();
      m.color.setHex(color);
      this.chunkMats.set(color, m);
      this._ownedMats.push(m);
    }
    return m;
  }

  /*
   * 实心碎块.
   *
   * 从池子里取, 用完还回去, 于是长时间对战不会一直在建几何.
   * 每块是一个随机扁长的盒子, 初速朝外上方, 落地后弹一下再停下.
   */
  _spawnChunks(point, normal, count, baseSize, color) {
    const mat = this._chunkMat(color);
    for (let i = 0; i < count; i++) {
      const mesh = this.chunkPool.pop() || new THREE.Mesh(this.chunkGeo, mat);
      mesh.material = mat;
      const s = baseSize * (0.5 + Math.random() * 1.1);
      mesh.scale.set(s, s * (0.5 + Math.random() * 0.9), s * (0.6 + Math.random() * 0.8));
      mesh.position.set(
        point.x + (Math.random() - 0.5) * 0.3,
        point.y + (Math.random() - 0.5) * 0.3,
        point.z + (Math.random() - 0.5) * 0.3
      );
      mesh.rotation.set(Math.random() * 3.14, Math.random() * 3.14, Math.random() * 3.14);
      mesh.castShadow = true;
      this.scene.add(mesh);

      const a = Math.random() * Math.PI * 2;
      const sp = 1.6 + Math.random() * 4.2;
      this.chunks.push({
        mesh,
        vx: Math.cos(a) * sp + normal.x * 1.2,
        vy: 1.6 + Math.random() * 3.4 + Math.max(0, normal.y) * 1.5,
        vz: Math.sin(a) * sp + normal.z * 1.2,
        ax: (Math.random() - 0.5) * 14,
        ay: (Math.random() - 0.5) * 14,
        az: (Math.random() - 0.5) * 14,
        life: 1.5 + Math.random() * 0.9,
        ttl: 1.5 + Math.random() * 0.9,
        grounded: 0,
      });
    }
  }

  _updateChunks(dt) {
    if (!this.chunks.length) return;
    const ground = this.terrain && this.terrain.heightAt ? this.terrain.heightAt : () => 0;

    for (let i = this.chunks.length - 1; i >= 0; i--) {
      const c = this.chunks[i];
      c.life -= dt;
      c.vy -= 22 * dt;

      const m = c.mesh;
      m.position.x += c.vx * dt;
      m.position.y += c.vy * dt;
      m.position.z += c.vz * dt;
      m.rotation.x += c.ax * dt;
      m.rotation.y += c.ay * dt;
      m.rotation.z += c.az * dt;

      /* 落地: 弹一下, 摩擦吃掉水平速度, 转两下就停 */
      const h = ground(m.position.x, m.position.z) + (m.scale.y * 0.5);
      if (m.position.y < h) {
        m.position.y = h;
        if (c.vy < -0.6) {
          c.vy = -c.vy * 0.32;
          c.vx *= 0.55;
          c.vz *= 0.55;
          c.ax *= 0.5;
          c.ay *= 0.5;
          c.az *= 0.5;
          c.grounded++;
        } else {
          c.vy = 0;
          c.vx *= 0.82;
          c.vz *= 0.82;
          c.ax *= 0.7;
          c.ay *= 0.7;
          c.az *= 0.7;
        }
      }

      /* 最后 0.4 秒缩小消失, 免得碎块 啪 一下凭空没掉 */
      if (c.life < 0.4) {
        const k = Math.max(0, c.life / 0.4);
        m.scale.multiplyScalar(1 - (1 - k) * dt * 6);
      }

      if (c.life <= 0) {
        this.scene.remove(m);
        this.chunks.splice(i, 1);
        if (this.chunkPool.length < 48) this.chunkPool.push(m);
      }
    }
  }


  _groundImpact(point, normal, def, color) {
    const he = def && def.type === 'he';

    /* 一团短促的强光. 命中如果没有这一下, 玩家很难在尘土里找到落点 */
    this.sparks.emit({
      x: point.x,
      y: point.y + 0.12,
      z: point.z,
      life: 0.16,
      size: he ? 1.5 : 1.0,
      size1: he ? 2.6 : 1.7,
      color: 0xfff0c8,
      alpha: 0.9,
      drag: 0.2,
      fadePow: 1.1,
    });

    this._sparkBurst(point, normal, color, he ? 26 : 12, he ? 10 : 7, he ? 0.16 : 0.09);
    this._sparkBurst(point, normal, 0xffcf8a, he ? 12 : 5, 8, 0.11);
    this._dust(point, normal, he ? 16 : 9, he ? 0.8 : 0.45, 0xb9ab93);

    this._scorch(point, normal, he ? 2.4 : 1.4);
    if (he) this._ring(point, normal, 0xffb877);
  }

  _chipBurst(point, normal) {
    for (let i = 0; i < 8; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 2 + Math.random() * 5;
      this.sparks.emit({
        x: point.x,
        y: point.y,
        z: point.z,
        vx: Math.cos(a) * s,
        vy: 1.5 + Math.random() * 3.5,
        vz: Math.sin(a) * s,
        life: 0.3 + Math.random() * 0.5,
        size: 0.1,
        size1: 0.05,
        color: 0xc79a63,
        gravity: -20,
        drag: 2,
      });
    }
    this._dust(point, normal, 3, 0.22, 0xa08a6c);
  }

  /*
   * 水泥墩被打穿.
   *
   * 与木桶共用入口, 但灰的读法完全不同: 木屑是 一片飞出去的板子,
   * 水泥是 一大团灰压下来. 所以这里不给弹开的碎片, 而是密集的粉尘加碎渣,
   * 并且把烟尘量加大 —— 玩家要能一眼看出 墙没了, 通道打开.
   */
  _stoneBurst(point, prop) {
    const n = prop && prop.w * prop.h > 6 ? 26 : 16;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 1.2 + Math.random() * 4.2;
      this.sparks.emit({
        x: point.x + (Math.random() - 0.5) * (prop ? prop.w : 1),
        y: point.y + (Math.random() - 0.5) * (prop ? prop.h : 1),
        z: point.z + (Math.random() - 0.5) * (prop ? prop.d : 1),
        vx: Math.cos(a) * s,
        vy: 0.6 + Math.random() * 3.2,
        vz: Math.sin(a) * s,
        life: 0.5 + Math.random() * 0.8,
        size: 0.16,
        size1: 0.1,
        color: i % 4 === 0 ? 0x9a9a92 : 0xc4c4bc,
        gravity: -22,
        drag: 2.1,
      });
    }
    this._dust(point, { x: 0, y: 1, z: 0 }, 16, 0.75, 0xbdbdb4);
  }

  _woodBurst(point, prop) {
    const n = prop && prop.large ? 30 : 20;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 2 + Math.random() * 7;
      this.sparks.emit({
        x: point.x + (Math.random() - 0.5) * 0.4,
        y: point.y + (Math.random() - 0.5) * (prop ? prop.height : 0.6),
        z: point.z + (Math.random() - 0.5) * 0.4,
        vx: Math.cos(a) * s,
        vy: 1 + Math.random() * 4.5,
        vz: Math.sin(a) * s,
        life: 0.4 + Math.random() * 0.7,
        size: 0.11,
        size1: 0.06,
        color: i % 3 === 0 ? 0xf0d8b0 : 0xb98a56,
        gravity: -20,
        drag: 1.8,
      });
    }
    this._dust(point, { x: 0, y: 1, z: 0 }, 8, 0.5, 0xbfae92);
    this._sparkBurst(point, { x: 0, y: 1, z: 0 }, 0xffb066, 6, 5, 0.14);
  }

  /*
   * 弹坑. 贴花躺在地面上, 按命中面的法线取向,
   * 于是打在墙上也不会变成一片横插进墙里的黑色圆片.
   */
  _scorch(point, normal, size) {
    let decal = this.scorchPool.pop();
    if (!decal) {
      const mat = new THREE.MeshBasicMaterial({
        map: this.scorchTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        opacity: 0.95,
      });
      decal = { mesh: new THREE.Mesh(this.scorchGeo, mat), t: 0, ttl: 1 };
      decal.mesh.frustumCulled = false;
      decal.mesh.renderOrder = 2;
      this.scene.add(decal.mesh);
    }
    decal.mesh.visible = true;
    decal.mesh.material.opacity = 0.95;
    this._v0.set(point.x + normal.x * 0.02, point.y + normal.y * 0.02, point.z + normal.z * 0.02);
    decal.mesh.position.copy(this._v0);
    this._v1.set(normal.x, normal.y, normal.z);
    decal.mesh.quaternion.setFromUnitVectors(Z_AXIS, this._v1);
    decal.mesh.scale.setScalar(size * (0.8 + Math.random() * 0.35));
    decal.t = 0;
    decal.ttl = CONFIG.fx.scorchLife;
    this.scorchLive.push(decal);
    while (this.scorchLive.length > CONFIG.fx.scorch) {
      const old = this.scorchLive.shift();
      old.mesh.visible = false;
      this.scorchPool.push(old);
    }
  }

  _ring(point, normal, color) {
    let ring = this.ringPool.pop();
    if (!ring) {
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });
      ring = { mesh: new THREE.Mesh(this.ringGeo, mat), t: 0, ttl: 0.34, size: 1 };
      ring.mesh.frustumCulled = false;
      ring.mesh.renderOrder = 4;
      this.scene.add(ring.mesh);
    }
    ring.mesh.visible = true;
    ring.mesh.material.color.setHex(color);
    ring.mesh.material.opacity = 0.9;
    ring.mesh.position.set(point.x + normal.x * 0.04, point.y + normal.y * 0.04, point.z + normal.z * 0.04);
    this._v1.set(normal.x, normal.y, normal.z);
    ring.mesh.quaternion.setFromUnitVectors(Z_AXIS, this._v1);
    ring.mesh.scale.setScalar(0.6);
    ring.t = 0;
    this.ringLive.push(ring);
  }

  _updateScorch(dt) {
    for (let i = this.scorchLive.length - 1; i >= 0; i--) {
      const d = this.scorchLive[i];
      d.t += dt;
      if (d.t >= d.ttl) {
        d.mesh.visible = false;
        this.scorchLive.splice(i, 1);
        this.scorchPool.push(d);
        continue;
      }
      /* 最后三成时间里淡出, 前面一直保持不透明 */
      const k = d.t / d.ttl;
      d.mesh.material.opacity = k < 0.7 ? 0.95 : 0.95 * (1 - (k - 0.7) / 0.3);
    }

    for (let i = this.ringLive.length - 1; i >= 0; i--) {
      const r = this.ringLive[i];
      r.t += dt;
      const k = r.t / r.ttl;
      if (k >= 1) {
        r.mesh.visible = false;
        this.ringLive.splice(i, 1);
        this.ringPool.push(r);
        continue;
      }
      r.mesh.scale.setScalar(0.6 + k * 5.2);
      r.mesh.material.opacity = 0.9 * (1 - k) * (1 - k);
    }
  }

  /* 炮口: 一小簇火光加一缕烟, 同时出声 */
  _muzzle(p, dist) {
    const kind = p.weapon || (p.type === 'he' ? 'bomb' : 'ap');
    const color = kind === 'bomb' ? 0xffb055 : kind === 'mg' ? 0xffe6a8 : 0xcfe8ff;
    const dir = { x: p.vx, y: p.vy, z: p.vz };
    const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
    dir.x /= len; dir.y /= len; dir.z /= len;

    if (kind === 'bomb') {
      /* 重炮的炮口焰必须比别的炮明显: 一团火加一圈冲击尘 */
      this.sparks.emit({
        x: p.x, y: p.y, z: p.z,
        life: 0.18,
        size: 0.9,
        size1: 1.8,
        color: 0xffd08a,
        alpha: 0.9,
        drag: 0.4,
        fadePow: 1.1,
      });
      this._sparkBurst(p, dir, color, 16, 9, 0.16);
      this._dust(p, dir, 5, 0.34, 0xbfb6a8);
    } else if (kind === 'mg') {
      this._sparkBurst(p, dir, color, 2, 5, 0.06);
    } else if (kind === 'air') {
      /*
       * 气炮: 一团白气, 不是火星.
       * 走普通混合的 smoke, 于是它在亮天空下是一团白, 而不是一片过曝的光斑.
       */
      this.smoke.emit({
        x: p.x, y: p.y, z: p.z,
        vx: dir.x * 4,
        vy: dir.y * 4 + 0.5,
        vz: dir.z * 4,
        life: 0.42,
        size: 0.4,
        size1: 1.8,
        color: 0xf2f8ff,
        alpha: 0.55,
        drag: 2.6,
        fadePow: 1.3,
      });
      this._dust(p, dir, 3, 0.22, 0xdfe9f0);
    } else if (kind === 'fire') {
      /* 火枪: 一小团向前的火, 与尾迹同一条红 */
      this.smoke.emit({
        x: p.x, y: p.y, z: p.z,
        vx: dir.x * 3,
        vy: dir.y * 3 + 0.4,
        vz: dir.z * 3,
        life: 0.3,
        size: 0.16,
        size1: 0.6,
        color: 0xff5a1c,
        alpha: 0.38,
        drag: 2.0,
        fadePow: 1.3,
      });
    } else if (kind === 'emp') {
      /* 电磁炮: 蓝紫的电火花, 弹丸本身是球 */
      this._sparkBurst(p, dir, 0xb08bff, 10, 6, 0.12);
    } else {
      this._sparkBurst(p, dir, color, 8, 7, 0.13);
      this._dust(p, dir, 2, 0.16, 0xbfb6a8);
    }

    audio.fire(kind, dist);
  }

  /*
   * 弹道显示.
   *
   * 曳光是 一条被拉长的线段, 长度按本帧位移换算 —— 固定长度在高速下会断成虚线.
   * 尾迹另由粒子补: 每隔一小段时间在弹丸位置丢一颗, 于是能看出弹道是弯的.
   */
  syncProjectiles(list, dt = 1 / 60) {
    const live = new Set();
    const step = Math.max(0.004, dt);

    for (const p of list) {
      live.add(p.id);
      const orb = !!(p.def && p.def.orb);
      let it = this.tracers.get(p.id);
      if (!it) {
        const mat = this.tracerMat[p.type] || this.tracerMat.ap;
        let mesh;
        if (orb) {
          /*
           * 球状弹丸: 不参与 tracerPool —— 池子里的几何是方条,
           * 混着用会出现 一颗球突然被拉成一根棍. 数量很少 (电磁炮),
           * 于是直接建一只新 mesh, 消失时一起释放.
           */
          mesh = new THREE.Mesh(this.orbGeo, mat);
        } else {
          mesh = this.tracerPool.pop() || new THREE.Mesh(this.tracerGeo, mat);
        }
        mesh.material = mat;
        mesh.frustumCulled = false;
        mesh.renderOrder = 5;
        this.scene.add(mesh);
        it = { mesh, trail: 0, orb };
        this.tracers.set(p.id, it);
        this._muzzle(p, this._distTo(p));
      }

      it.mesh.position.set(p.x, p.y, p.z);

      if (orb) {
        /* 球不转向也不拉伸, 只按弹种尺寸呼吸一下 */
        const s = (p.def.fxSize || 1) * (0.85 + Math.random() * 0.25);
        it.mesh.scale.setScalar(s);
      } else {
        it.mesh.lookAt(p.x + p.vx, p.y + p.vy, p.z + p.vz);
        const speed = Math.hypot(p.vx, p.vy, p.vz);
        const stretch = Math.max(0.9, speed * step * 1.5);
        it.mesh.scale.set(1, 1, stretch);
      }

      it.trail -= step;
      if (it.trail <= 0) {
        it.trail = CONFIG.fx.trailInterval;
        const color = p.def ? p.def.tracer : 0xcfe8ff;
        const baseSize = p.def ? (p.def.fxSize || 0.6) * 0.16 : 0.085;

        /*
         * 火枪的尾迹是 散开的烟, 不是火星.
         *
         * 这条分支是 火枪视觉 的全部: 它的弹丸只有九米射程, 真正让人读出
         * 射程与方向的不是那颗弹, 而是它身后那团越远越淡的烟.
         * 走 this.smoke (普通混合) 而不是 sparks, 于是它不会在阳光下烧成白色.
         *
         * 颜色由弹种自己给 (trailColor), 于是 火枪是红的、将来别的枪想改色
         * 只改数据; 没给就退回中性的灰褐.
         */
        if (p.def && p.def.trail === 'smoke') {
          this.smoke.emit({
            x: p.x + (Math.random() - 0.5) * 0.16,
            y: p.y + (Math.random() - 0.5) * 0.16,
            z: p.z + (Math.random() - 0.5) * 0.16,
            vx: (Math.random() - 0.5) * 0.8,
            vy: 0.5 + Math.random() * 0.5,
            vz: (Math.random() - 0.5) * 0.8,
            life: 0.5 + Math.random() * 0.35,
            size: 0.12,
            size1: 0.55,
            color: p.def.trailColor === undefined ? 0x9a8a80 : p.def.trailColor,
            alpha: 0.4,
            drag: 1.2,
            fadePow: 1.4,
          });
        } else {
          this.sparks.emit({
            x: p.x + (Math.random() - 0.5) * 0.05,
            y: p.y + (Math.random() - 0.5) * 0.05,
            z: p.z + (Math.random() - 0.5) * 0.05,
            life: 0.16 + Math.random() * 0.12,
            size: Math.max(0.03, baseSize),
            size1: 0.02,
            color,
            drag: 0.4,
            fadePow: 1.1,
          });
        }
      }
    }

    for (const [id, it] of this.tracers) {
      if (live.has(id)) continue;
      this.scene.remove(it.mesh);
      this.tracers.delete(id);
      /* 球状弹丸不进池子: 池子里只放方条曳光, 混着用会把下一颗拉成棍 */
      if (!it.orb) this.tracerPool.push(it.mesh);
    }
  }

  /* ---------- 碎块 / 木桶 / 木片 ---------- */

  syncDebris(physics) {
    const live = new Set();

    for (const d of physics.debris) {
      live.add(d.id);
      let group = this.debris.get(d.id);
      if (!group) {
        group = this._makeDebris(d);
        this.debris.set(d.id, group);
      }
      const t = d.body.translation();
      const r = d.body.rotation();
      group.position.set(t.x, t.y, t.z);
      group.quaternion.set(r.x, r.y, r.z, r.w);
    }

    for (const [id, group] of this.debris) {
      if (live.has(id)) continue;
      this.scene.remove(group);
      this.debris.delete(id);
    }
  }

  _makeDebris(d) {
    const view = this.views.get(d.carId);
    const spec = view ? view.spec : null;
    const group = new THREE.Group();
    if (!spec) return group;

    for (const idx of d.blocks) {
      const b = spec.blocks[idx];
      if (!b) continue;

      /* 碎块沿用同一套模型, 于是断下来的那截和车上长得一样 */
      const obj = createBlockObject(b.slot, b.color, b.w, b.h, b.d, b.rot || 0);
      obj.position.set(b.x - d.origin.x, b.y - d.origin.y, b.z - d.origin.z);
      group.add(obj);
      this._ownedMats.push(...(obj.userData.tintMats || []));

      /* 原车上同一块必须消失, 否则会有两块重叠并 Z 打架 */
      if (view) view.killBlock(idx);
    }

    for (const w of d.wheels) {
      const R = w.radius ?? spec.wheel.radius;
      const W = w.width ?? spec.wheel.width;
      const wheel = createWheelMesh(R, W, w.steer ? RIM_COLORS.steer : RIM_COLORS.drive);
      wheel.position.set(w.x, w.y, w.z);
      group.add(wheel);

      /* 轮子也离开车身了, 原车上那只必须一起消失 */
      if (view) view.killWheel(w.k);
    }

    this.scene.add(group);
    return group;
  }

  /*
   * 一个场外物该长什么样.
   *
   * 物理层只给 kind 与三个尺寸, 这里把 kind 翻成一个模型.
   * 新的工事只要在 structures.js 里加一个建法, 再在这里加一行,
   * 之后任何一张地图写出 { kind: '级别' } 就自动有了模型与碰撞体.
   */
  _propObject(prop) {
    switch (prop.kind) {
      case 'building':
        return createBuildingObject(prop.w, prop.h, prop.d);
      case 'sandbag':
        return createSandbagObject(prop.w, prop.h, prop.d);
      case 'bunker':
        return createBunkerObject(prop.w, prop.h, prop.d);
      case 'hedgehog':
        return createHedgehogObject(prop.w, prop.h, prop.d);
      case 'rock':
        return createRockObject(prop.w, prop.h, prop.d);
      case 'explosive':
        return createExplosiveObject(prop.radius, prop.height);
      case 'barrel':
        return createBarrelObject(prop.radius, prop.height);
      default:
        return createBarrierObject(prop.w, prop.h, prop.d);
    }
  }

  syncProps(physics) {
    const live = new Set();

    for (const prop of physics.props) {
      if (prop.dead) continue;
      live.add(prop.id);
      let obj = this.props.get(prop.id);
      if (!obj) {
        obj = this._propObject(prop);
        this.scene.add(obj);
        this.props.set(prop.id, obj);
      }
      /*
       * 水泥墩是固定刚体, 摆好就不会动. 每帧读一次平移再写回矩阵是白费,
       * 但它总共才三五面, 省下来的是分支而不是算力 —— 所以仍然走同一条同步,
       * 代价可以忽略, 好处是 掩体被打穿时不用额外写一套移除逻辑.
       */
      const t = prop.body.translation();
      const r = prop.body.rotation();
      obj.position.set(t.x, t.y, t.z);
      obj.quaternion.set(r.x, r.y, r.z, r.w);
    }

    for (const [id, obj] of this.props) {
      if (live.has(id)) continue;
      this.scene.remove(obj);
      this.props.delete(id);
    }
  }

  syncSplinters(physics) {
    const live = new Set();
    if (!this.splinterGeo) this.splinterGeo = new THREE.BoxGeometry(1, 1, 1);

    for (const s of physics.splinters) {
      live.add(s.id);
      let mesh = this.splinters.get(s.id);
      if (!mesh) {
        mesh = new THREE.Mesh(this.splinterGeo, woodMaterial());
        mesh.castShadow = true;
        this.scene.add(mesh);
        this.splinters.set(s.id, mesh);
        mesh.scale.set(s.w, s.h, s.d);
      }
      const t = s.body.translation();
      const r = s.body.rotation();
      mesh.position.set(t.x, t.y, t.z);
      mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }

    for (const [id, mesh] of this.splinters) {
      if (live.has(id)) continue;
      this.scene.remove(mesh);
      this.splinters.delete(id);
    }
  }

  /* ---------- 主更新 ---------- */

  /*
   * 旗帜飘动.
   *
   * 每面旗只有 9×5 个顶点, 全部重算是几微秒的事, 不值得上 shader:
   * shader 要在每台车的材质上注入 uniform 与时间, 而这里只要改写 position.
   *
   * 波沿旗面展开 (z 越远相位越滞后), 振幅随离杆距离增长 ——
   * 贴着杆的地方不能动, 否则布会从杆上撕开.
   */
  _stepFlags(dt) {
    const t = this.time;
    for (const view of this.views.values()) {
      for (const mesh of view.cloths) {
        const geo = mesh.geometry;
        const pos = geo.attributes.position;
        const base = mesh.userData.base;
        if (!pos || !base) continue;

        for (let i = 0; i < pos.count; i++) {
          const bx = base[i * 3];
          const by = base[i * 3 + 1];
          const bz = base[i * 3 + 2];
          /* 局部 z 是 离杆的距离, 0 在杆上 */
          const along = Math.max(0, bz + 0.20);
          const wave =
            Math.sin(along * 9.0 - t * 7.0 + by * 3.0) * 0.055 +
            Math.sin(along * 15.0 - t * 11.0) * 0.018;
          /* 法线方向是局部 +X: 波让布左右摆, 同时末端略微下垂 */
          pos.setX(i, bx + wave * along * 2.2);
          pos.setY(i, by - along * 0.10 * along);
          pos.setZ(i, bz);
        }
        pos.needsUpdate = true;
        geo.computeVertexNormals();
      }
    }
  }

  /*
   * 曲率拖尾.
   *
   * 每一帧沿车身高度撒两颗粒子, 颜色是壳的那一档紫. 它们不做位移,
   * 只是慢慢淡掉 —— 于是车跑过去之后, 身后留下一条 空间被划开 的痕迹.
   *
   * 用粒子而不是 残影网格: 残影要复制整台车的几何, 而粒子是现成的池子.
   * 两颗粒子/帧 @60fps 只吃掉 120 个容量, 火花池有 520.
   */
  _curveTrail(car, dt) {
    const t = car.chassis.translation();
    for (let i = 0; i < 2; i++) {
      this.sparks.emit({
        x: t.x + (Math.random() - 0.5) * 1.6,
        y: t.y + 0.2 + Math.random() * 0.9,
        z: t.z + (Math.random() - 0.5) * 1.6,
        vx: (Math.random() - 0.5) * 0.6,
        vy: 0.15 + Math.random() * 0.3,
        vz: (Math.random() - 0.5) * 0.6,
        life: 0.35 + Math.random() * 0.25,
        size: 0.55,
        size1: 0.1,
        color: i === 0 ? 0xb79bff : 0x7d5cff,
        alpha: 0.5,
        drag: 1.6,
        fadePow: 1.4,
      });
    }
    void dt;
  }

  /*
   * 一颗补给的模型.
   *
   * 两种外形必须一眼分开: 油桶是一只带盖的立式方桶, 弹药箱是一只矮木箱
   * 加两道铁箍. 光环颜色与零件表里的 制油机 / 弹药箱 同色系,
   * 于是 车库里的零件 与 地上捡的东西 在玩家脑子里是同一件事.
   */
  _makePickupView(item) {
    const g = new THREE.Group();
    const fuel = item.kind === 'fuel';
    if (fuel) {
      const body = new THREE.Mesh(this.pickupGeo.fuel, this.pickupMat.fuel);
      g.add(body);
      const cap = new THREE.Mesh(this.pickupGeo.fuelCap, this.pickupMat.cap);
      cap.position.y = 0.33;
      g.add(cap);
    } else {
      const body = new THREE.Mesh(this.pickupGeo.ammo, this.pickupMat.ammo);
      g.add(body);
      for (const y of [0.11, -0.11]) {
        const band = new THREE.Mesh(this.pickupGeo.ammoBand, this.pickupMat.band);
        band.position.y = y;
        g.add(band);
      }
    }
    const ring = new THREE.Mesh(this.pickupGeo.ring, fuel ? this.pickupMat.fuelRing : this.pickupMat.ammoRing);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -0.52;
    g.add(ring);
    this.scene.add(g);
    return { group: g, ring };
  }

  /*
   * 每帧摆一次补给.
   *
   * 位置直接读物理层的 x / z, 只有 高度 加了浮动, 于是 视觉 与 判定 永远
   * 是同一个点 —— 让箱子在地面上浮而判定留在地上, 会出现 明明压过去了却没捡到.
   */
  _syncPickups(physics) {
    const store = physics.pickups;
    if (!store || !store.list) return;
    for (const item of store.list) {
      let view = this.pickupViews.get(item.id);
      if (!view) {
        view = this._makePickupView(item);
        this.pickupViews.set(item.id, view);
      }
      view.group.visible = !!item.active;
      if (!item.active) continue;
      const bob = Math.sin(this.time * 1.7 + item.phase) * 0.07;
      view.group.position.set(item.x, item.y + 0.62 + bob, item.z);
      view.group.rotation.y = this.time * 0.9 + item.phase;
      /* 光环不跟着自转, 否则它会像一片被甩起来的纸 */
      view.ring.rotation.z = -this.time * 0.5;
    }
  }

  /* ---------- 烟雾 / 激光 / 护盾 / 喷焰 ---------- */

  /*
   * 烟雾.
   *
   * 一团烟是一张 软边贴图 的 billboard: 不用球体.
   * 球体在近处会露出多面体的棱, 而且从洞里看过去能看见"球的边界";
   * billboard 永远正对镜头, 边缘是渐隐的, 几十团叠起来才像一整片烟.
   *
   * 贴图是现场画的一张径向渐变, 全场上共用一张 —— 每团雾只有
   * 位置 / 尺寸 / 透明度 三个数在变.
   */
  _fogTexture() {
    if (this._fogTex) return this._fogTex;
    const size = 128;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(size / 2, size / 2, size * 0.05, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.45, 'rgba(255,255,255,0.82)');
    grad.addColorStop(0.78, 'rgba(255,255,255,0.28)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    this._fogTex = tex;
    return tex;
  }

  _syncSmoke(physics) {
    const field = physics.smoke;
    if (!field || !field.clouds.length) {
      /* 场上没有雾: 把残留的 sprite 收掉, 否则上一局的烟会一直挂着 */
      if (this.fogViews.size) {
        for (const [id, m] of this.fogViews) {
          this.scene.remove(m);
          this.fogViews.delete(id);
        }
      }
      return;
    }

    const map = this._fogTexture();
    const live = new Set();
    const life = CONFIG.smoke.life;

    for (const c of field.clouds) {
      live.add(c.id);
      let m = this.fogViews.get(c.id);
      if (!m) {
        m = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map,
            color: 0xf3f6f8,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            depthTest: true,
          })
        );
        m.renderOrder = 6;
        this.scene.add(m);
        this.fogViews.set(c.id, m);
      }
      const fadeIn = Math.min(1, c.age / 1.1);
      const fadeOut = Math.min(1, Math.max(0, (life - c.age) / 4));
      m.material.opacity = 0.58 * fadeIn * fadeOut;
      m.position.set(c.x, c.y, c.z);
      /* 半径 1 的贴图要铺到 2r 宽, 于是 scale 是直径 */
      m.scale.setScalar(c.r * 2);
    }

    for (const [id, m] of this.fogViews) {
      if (live.has(id)) continue;
      this.scene.remove(m);
      m.material.dispose();
      this.fogViews.delete(id);
    }
  }

  /*
   * 激光柱.
   *
   * 两层: 内芯 (细, 亮, 不透明) 加外晕 (粗, 淡). 只有一层细柱的话,
   * 十几米外它就细到不足一个像素 —— 玩家按着键却看不见任何东西.
   *
   * 每帧随机抖一点透明度: 静态的白柱看起来像一根塑料杆, 抖一下才像光.
   */
  _syncBeams(physics, dt) {
    if (!this.beamGeo) {
      this.beamGeo = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
      this.beamGeo.translate(0, 0.5, 0);
    }
    const live = new Set();

    for (const car of physics.cars) {
      if (!car.weapon) continue;
      for (const slot of car.weapon.slots) {
        if (!slot.beam) continue;
        const key = `${car.id}:${slot.block}`;
        live.add(key);
        let g = this.beams.get(key);
        if (!g) {
          const core = new THREE.Mesh(
            this.beamGeo,
            new THREE.MeshBasicMaterial({
              color: 0xffffff,
              transparent: true,
              opacity: 0.85,
              depthWrite: false,
            })
          );
          const glow = new THREE.Mesh(
            this.beamGeo,
            new THREE.MeshBasicMaterial({
              color: 0xbfe4ff,
              transparent: true,
              opacity: 0.18,
              depthWrite: false,
            })
          );
          core.renderOrder = 7;
          glow.renderOrder = 7;
          core.frustumCulled = false;
          glow.frustumCulled = false;
          /* 两段柱共用同一个位姿, 装进一个 group 便于一起摆 */
          g = new THREE.Group();
          g.add(core);
          g.add(glow);
          g.userData.core = core;
          g.userData.glow = glow;
          g.userData.spark = 0;
          this.scene.add(g);
          this.beams.set(key, g);
        }

        const b = slot.beam;
        this._beamDir.set(b.ex - b.x, b.ey - b.y, b.ez - b.z);
        const len = this._beamDir.length() || 0.001;
        this._beamDir.divideScalar(len);
        g.position.set(b.x, b.y, b.z);
        g.quaternion.setFromUnitVectors(UP, this._beamDir);
        const flicker = 0.8 + Math.random() * 0.4;
        g.userData.core.scale.set(0.085, len, 0.085 * flicker);
        g.userData.core.material.opacity = 0.75 * flicker;
        g.userData.glow.scale.set(0.26, len, 0.26);
        g.userData.glow.material.opacity = 0.14 + Math.random() * 0.08;

        /* 光柱落点上撒火星: 一根没有落点的白柱读不出 它在烧什么 */
        g.userData.spark -= dt;
        if (g.userData.spark <= 0) {
          g.userData.spark = 0.045;
          this._sparkBurst(
            { x: b.ex, y: b.ey, z: b.ez },
            { x: -this._beamDir.x, y: -this._beamDir.y, z: -this._beamDir.z },
            0xfff2c4,
            1,
            3.4,
            0.09
          );
        }
      }
    }

    for (const [key, g] of this.beams) {
      if (live.has(key)) continue;
      this.scene.remove(g);
      g.userData.core.material.dispose();
      g.userData.glow.material.dispose();
      this.beams.delete(key);
    }
  }

  /*
   * 护盾球.
   *
   * 两层: 内层淡蓝实心球 (读得出 罩子的厚度), 外层线框 (读得出 它是电的).
   * 能量越低越淡 —— 于是 快破了 这件事自己会说话, 不用再给一条血条.
   */
  _syncShields(physics) {
    if (!this.shieldGeo) {
      this.shieldGeo = new THREE.SphereGeometry(1, 26, 18);
      this.shieldWire = new THREE.SphereGeometry(1, 12, 8);
    }
    const live = new Set();

    for (const car of physics.cars) {
      const s = car.shield;
      if (!s || !s.active) continue;
      live.add(car.id);

      let g = this.shields.get(car.id);
      if (!g) {
        g = new THREE.Group();
        const shell = new THREE.Mesh(
          this.shieldGeo,
          new THREE.MeshBasicMaterial({
            color: 0x63b9ff,
            transparent: true,
            opacity: 0.14,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        const wire = new THREE.Mesh(
          this.shieldWire,
          new THREE.MeshBasicMaterial({
            color: 0xa8dcff,
            wireframe: true,
            transparent: true,
            opacity: 0.22,
            depthWrite: false,
          })
        );
        g.add(shell);
        g.add(wire);
        g.userData.shell = shell;
        g.userData.wire = wire;
        g.renderOrder = 8;
        this.scene.add(g);
        this.shields.set(car.id, g);
      }

      const k = s.slot && s.slot.maxAmmo ? Math.max(0, s.slot.ammo / s.slot.maxAmmo) : 1;
      g.position.set(s.x, s.y, s.z);
      g.scale.setScalar(s.radius);
      g.userData.shell.material.opacity = 0.08 + 0.12 * k;
      g.userData.wire.material.opacity = 0.1 + 0.2 * k;
    }

    for (const [id, g] of this.shields) {
      if (live.has(id)) continue;
      this.scene.remove(g);
      g.userData.shell.material.dispose();
      g.userData.wire.material.dispose();
      this.shields.delete(id);
    }
  }

  /*
   * 电磁瘫痪: 被击中那台车周身放电.
   *
   * 事实源是物理层的 car.empTimer —— 熄火多久就放电多久, 表现不另存一份计时,
   * 于是 电能恢复的那一刻电弧也正好消失, 两件事不会错开.
   *
   * 三条做法:
   * - 一条 LineSegments 装全场电弧, 顶点按车顺序平铺. 电弧只活两秒, 形状每帧都变,
   *   为它建对象树是白建 —— 顶点缓冲才是它唯一需要的东西.
   * - 形状存的是车体本地坐标, 每帧再乘车身四元数: 车在开、在翻, 电弧跟着车壳走.
   * - 起止点落在两块随机方块上, 于是电弧读成 在车身上爬, 而不是套在车外的球.
   */
  _syncEmp(physics, dt) {
    const pos = this.empPositions;
    pos.fill(0);
    this.empArcs.visible = false;

    /*
     * 形状按固定节拍重抽, 而不是每帧.
     *
     * 每帧重抽会糊成一片噪点 (读不出 电流), 而 0.05 秒一跳的折线
     * 才正好落在 人眼读成电弧 的那个频率上.
     */
    this._empTimer -= dt;
    const recut = this._empTimer <= 0;
    if (recut) this._empTimer = 0.05;
    this._empSpark -= dt;
    const spark = this._empSpark <= 0;
    if (spark) this._empSpark = 0.06;

    let used = 0;
    const seen = new Set();

    for (const car of physics.cars) {
      const ttl = car.empTimer || 0;
      if (ttl <= 0) continue;
      const blocks = (car.spec && car.spec.blocks) || [];
      if (blocks.length === 0) continue;
      seen.add(car.id);
      /* 同时瘫痪的车不会那么多; 超出缓冲的只留命中火花, 不再放电弧 */
      if (used >= EMP_ARC_CARS) continue;

      let local = this._empLocal.get(car.id);
      if (!local) {
        local = new Float32Array(EMP_ARC_LINES * EMP_ARC_SEGS * 6);
        this._empLocal.set(car.id, local);
        this._rollEmpArcs(blocks, local);
      } else if (recut) {
        this._rollEmpArcs(blocks, local);
      }

      /*
       * 本地点 → 世界点.
       * 电弧存的是车体本地坐标, 于是车在开、在翻的时候电弧跟着车壳走,
       * 而不是留在原地等车开出去.
       */
      const t = car.chassis.translation();
      const r = car.chassis.rotation();
      this._empQ.set(r.x, r.y, r.z, r.w);
      const base = used * EMP_ARC_LINES * EMP_ARC_SEGS * 6;
      for (let i = 0; i < local.length; i += 3) {
        this._empV.set(local[i], local[i + 1], local[i + 2]).applyQuaternion(this._empQ);
        pos[base + i] = this._empV.x + t.x;
        pos[base + i + 1] = this._empV.y + t.y;
        pos[base + i + 2] = this._empV.z + t.z;
      }
      used++;

      /*
       * 电弧根部往外蹦火星.
       *
       * 只有折线会显得太干净, 而且 1 像素的线在亮地面上很容易被忽略;
       * 火星是加色的大颗粒, 它负责把 这台车在漏电 这件事顶到眼睛里.
       * 位置取电弧上的随机顶点, 于是火星沿车身爬, 而不是在车中心炸开.
       */
      if (spark) {
        for (let s = 0; s < EMP_SPARKS; s++) {
          const k = ((Math.random() * (local.length / 3)) | 0) * 3;
          this.sparks.emit({
            x: pos[base + k],
            y: pos[base + k + 1],
            z: pos[base + k + 2],
            vx: (Math.random() - 0.5) * 4,
            vy: 0.8 + Math.random() * 2.2,
            vz: (Math.random() - 0.5) * 4,
            life: 0.2 + Math.random() * 0.14,
            size: 0.22,
            size1: 0.03,
            color: 0xb08bff,
            alpha: 0.95,
            drag: 2.2,
            fadePow: 1.1,
          });
        }
      }
    }

    for (const id of this._empLocal.keys()) {
      if (!seen.has(id)) this._empLocal.delete(id);
    }

    if (used > 0) {
      this.empArcs.visible = true;
      this.empArcs.geometry.attributes.position.needsUpdate = true;
    }
  }

  /*
   * 抽一次电弧形状: 起止点落在两块随机方块上, 中间几段向外抖.
   *
   * 起点与终点都贴着车壳, 于是电弧读成 在车身上爬, 而不是套在车外的一个球.
   */
  _rollEmpArcs(blocks, out) {
    let i = 0;
    for (let l = 0; l < EMP_ARC_LINES; l++) {
      const a = blocks[(Math.random() * blocks.length) | 0] || blocks[0];
      const b = blocks[(Math.random() * blocks.length) | 0] || blocks[0];
      const ax = a.x + (Math.random() - 0.5) * (a.w || 0.5);
      const ay = a.y + (Math.random() - 0.5) * (a.h || 0.5);
      const az = a.z + (Math.random() - 0.5) * (a.d || 0.5);
      const bx = b.x + (Math.random() - 0.5) * (b.w || 0.5);
      const by = b.y + (Math.random() - 0.5) * (b.h || 0.5);
      const bz = b.z + (Math.random() - 0.5) * (b.d || 0.5);

      let px = ax;
      let py = ay;
      let pz = az;
      for (let s = 0; s < EMP_ARC_SEGS; s++) {
        const k = (s + 1) / EMP_ARC_SEGS;
        const qx = ax + (bx - ax) * k + (Math.random() - 0.5) * 0.36;
        const qy = ay + (by - ay) * k + (Math.random() - 0.5) * 0.36;
        const qz = az + (bz - az) * k + (Math.random() - 0.5) * 0.36;
        out[i++] = px;
        out[i++] = py;
        out[i++] = pz;
        out[i++] = qx;
        out[i++] = qy;
        out[i++] = qz;
        px = qx;
        py = qy;
        pz = qz;
      }
    }
  }

  /*
   * 推进器 / 喷射器的喷焰.
   *
   * 物理层每帧给出 正在喷的位置与朝向 (car.thrusterFx), 这里按固定节拍
   * 往两个粒子系统里丢: 加色的是火芯, 普通混合的是尾烟.
   *
   * 节拍而不是每帧, 是因为 60fps 下四台推进器一帧就有两百多颗粒子,
   * 池子只有五百个名额, 全被火占满之后命中特效就冒不出来了.
   */
  _syncThrust(car, dt) {
    const list = car.thrusterFx;
    if (!list || !list.length) return;
    this._thrustTimer -= dt;
    if (this._thrustTimer > 0) return;
    this._thrustTimer = 0.032;

    for (const t of list) {
      const hot = t.kind === 'thruster';
      this.sparks.emit({
        x: t.x,
        y: t.y,
        z: t.z,
        vx: t.dx * 6 + (Math.random() - 0.5) * 1.2,
        vy: t.dy * 6 + (Math.random() - 0.5) * 1.2,
        vz: t.dz * 6 + (Math.random() - 0.5) * 1.2,
        life: 0.16 + Math.random() * 0.08,
        size: hot ? 0.34 : 0.28,
        size1: 0.05,
        color: hot ? 0xffd9a0 : 0xff9a4a,
        alpha: 0.95,
        drag: 3.2,
        fadePow: 1.1,
      });
      this.smoke.emit({
        x: t.x,
        y: t.y,
        z: t.z,
        vx: t.dx * 2.4,
        vy: t.dy * 2.4 + 0.6,
        vz: t.dz * 2.4,
        life: 0.5 + Math.random() * 0.3,
        size: 0.2,
        size1: 0.62,
        color: 0xd6dde2,
        alpha: 0.32,
        drag: 1.4,
        fadePow: 1.5,
      });
    }
  }

  /*
   * 维修: 一格血被焊回去.
   *
   * 表现层要做两件事 —— 把那一格的颜色刷回去, 以及冒一点焊花.
   * 少了前者, 玩家会看到 血在涨但车还是黑的; 少了后者, 那段修复
   * 会安静得像没发生.
   */
  onRepair(ev) {
    if (!ev || !ev.car) return;
    const view = this.views.get(ev.car.id);
    if (view && ev.part && ev.part.kind === 'block') {
      view.damageBlock(ev.index, Math.max(0, 1 - ev.ratio));
    }
    this._sparkBurst(ev.point, { x: 0, y: 1, z: 0 }, 0xfff0b0, 2, 3.2, 0.07);
  }

  /*
   * 建一台车的两个名字牌.
   *
   * 高度从车的数据里推: 车顶 = 最高一块方块的顶面, 人头 = 座椅面再抬一截.
   * 写死高度的话, 换一台高车名字就会被车身吃掉, 矮车又飘在半空.
   */
  _buildNameTags(car) {
    const view = this.views.get(car.id);
    const name = (car.name || '').trim();
    if (!view || !name) return;
    if (this.nameTags.has(car.id)) return;

    let top = 0.6;
    for (const b of car.spec.blocks) top = Math.max(top, b.y + b.h / 2);
    const seat = car.spec.seat;
    const headY = seat ? seat.y + 1.25 : top + 0.9;

    const fill = this._nameColor(car);
    const carTag = makeNameSprite(name, 0.5, fill);
    carTag.position.set(0, top + 0.95, 0);
    view.group.add(carTag);

    /*
     * 驾驶员头上的小名牌只给别人建.
     *
     * 自己的名字已经在车顶上, 再在头顶挂一个同名的就是在屏幕正中写两遍 ——
     * 而看别人的时候, 车顶那个会被炮管与烟雾挡住, 头顶这个才是 那个人在哪.
     */
    let headTag = null;
    if (car !== this.player) {
      headTag = makeNameSprite(name, 0.3, fill);
      headTag.position.set(0, headY + 0.3, 0);
      view.group.add(headTag);
    }

    this.nameTags.set(car.id, { car, carTag, headTag });
  }

  /*
   * 名字的字色.
   *
   * 组队时取这台车所在队的队色 (与名册上的点、站点圈的方色同一份数据),
   * 自由混战与单机时保持白字 —— 白字在深色描边下最好读, 没有队要分的时候
   * 给名字上色只是让画面变花.
   */
  _nameColor(car) {
    if (!this.teamMode || !this.teamKeys) return '#ffffff';
    const key = this.teamKeys[car.seatIndex | 0];
    if (!key) return '#ffffff';
    const t = TEAMS.find((x) => x.id === key);
    return t ? t.css : '#ffffff';
  }

  /* 名字可能在开局之后才到 (联机客机先建场再收名单), 于是留一个补建的入口 */
  setCarNames(names) {
    if (!names) return;
    for (const car of this._cars || []) {
      const name = names[car.id];
      if (!name) continue;
      car.name = name;
      this._buildNameTags(car);
    }
  }

  /*
   * 胜者特效.
   *
   * 不新建一套粒子: 复用火花池, 从车身向上打一圈金色火星, 再加一次短促的抖动.
   * 结算页已经占了半个屏幕, 这一段只是让 赢家 在画面上先亮一下.
   */
  celebrate(car) {
    if (!car) return;
    const t = car.chassis.translation();
    const point = { x: t.x, y: t.y + 1.2, z: t.z };
    this._sparkBurst(point, { x: 0, y: 1, z: 0 }, 0xffd166, 54, 9, 0.12);
    this._sparkBurst(point, { x: 0, y: 1, z: 0 }, 0xffffff, 18, 5, 0.09);
    this.shake = Math.max(this.shake, 5);
    const view = this.views.get(car.id);
    if (view) view.hit(0.5);
  }

  /*
   * 丧尸.
   *
   * 位置读 horde 写好的 wx / wy / wz: 趴在车上时那三个数是按车的姿态算过的,
   * 渲染层不需要再认识一次四元数. 朝向例外 —— 站在地上按它的 yaw,
   * 趴在车上就跟着车头, 于是 咬车尾 的那只会面朝车尾.
   */
  _syncZombies(physics) {
    const h = physics.horde;
    if (!h) {
      if (this.zombieViews.size) {
        for (const v of this.zombieViews.values()) this.scene.remove(v);
        this.zombieViews.clear();
      }
      return;
    }

    const seen = new Set();
    for (const z of h.list) {
      if (z.state === 'dead') continue;
      seen.add(z.id);
      let v = this.zombieViews.get(z.id);
      if (!v) {
        v = createZombieModel(z.id);
        this.scene.add(v);
        this.zombieViews.set(z.id, v);
      }

      const x = z.wx === undefined ? z.x : z.wx;
      const y = z.wy === undefined ? z.y : z.wy;
      const zz = z.wz === undefined ? z.z : z.wz;
      v.position.set(x, y, zz);

      let yaw = z.yaw || 0;
      if (z.state === 'ride' && z.seat >= 0 && physics.cars[z.seat]) {
        const q = physics.cars[z.seat].chassis.rotation();
        yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.z * q.z));
        /* 趴在车上时脸朝车心: 背对车心的话看起来像骑在上面看风景 */
        if (z.local) yaw += Math.atan2(-z.local.x, -z.local.z);
      }
      v.rotation.y = yaw;
      poseZombie(v, z.phase || 0, z.state);
    }

    for (const [id, v] of this.zombieViews) {
      if (seen.has(id)) continue;
      this.scene.remove(v);
      this.zombieViews.delete(id);
    }
  }

  /*
   * 轰炸预警圈.
   *
   * 三个数就能把 该挪窝了 说清楚: 圈的大小 = 杀伤范围, 圈里的红盘 =
   * 还要等多久 (盘涨满就炸), 圈的数量 = 有几个地方同时要落弹.
   * 圈贴地抬 5 厘米, 于是坡上也不会一半埋进地面.
   */
  _syncBombard(physics) {
    const b = physics.bombard;
    /* 客机的轰炸区不推进, 落点表从 modeState 过线来 (见 mode-ring.js 的 net) */
    const st = physics.modeState;
    const strikes = b && b.strikes && b.strikes.length
      ? b.strikes
      : (st && st.strikes ? st.strikes : []);
    const blast = (b && b.blastRadius) || BOMBARD.radius;
    const warn = (b && b.warn) || BOMBARD.warn;

    while (this.bombMarks.length < strikes.length) {
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xd8462f, transparent: true, opacity: 0.85, depthWrite: false,
      });
      const fillMat = new THREE.MeshBasicMaterial({
        color: 0xd8462f, transparent: true, opacity: 0.16, depthWrite: false,
      });
      const ring = new THREE.Mesh(this._bombRingGeo, ringMat);
      const fill = new THREE.Mesh(this._bombFillGeo, fillMat);
      const group = new THREE.Group();
      group.add(fill, ring);
      group.renderOrder = 2;
      ring.renderOrder = 3;
      this.bombGroup.add(group);
      this.bombMarks.push({ group, ring, fill, ringMat, fillMat });
    }

    this.bombMarks.forEach((m, i) => {
      const s = strikes[i];
      if (!s) {
        m.group.visible = false;
        return;
      }
      m.group.visible = true;
      const gy = physics.terrain && physics.terrain.heightAt ? physics.terrain.heightAt(s.x, s.z) : 0;
      m.group.position.set(s.x, gy + 0.05, s.z);
      const R = blast;
      m.ring.scale.set(R, 1, R);

      const p = strikeProgress(s, warn);
      m.fill.scale.set(R * p, 1, R * p);
      /* 越接近落弹, 红盘越浓, 外圈也越亮: 两件事同一个方向地催 */
      m.fillMat.opacity = 0.1 + p * 0.3;
      m.ringMat.opacity = 0.55 + p * 0.45;
    });
  }

  /* 玩法模式贴地环的懒建: 一个环 + 一个填充盘, 两个材质都能逐帧改 */
  _modeRing(key, color) {
    const m = this.modeMarks[key];
    if (m) return m;
    const ringMat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.8, depthWrite: false,
    });
    const fillMat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.12, depthWrite: false,
    });
    const ring = new THREE.Mesh(this._bombRingGeo, ringMat);
    const fill = new THREE.Mesh(this._bombFillGeo, fillMat);
    const group = new THREE.Group();
    group.add(fill, ring);
    group.renderOrder = 2;
    ring.renderOrder = 3;
    this.modeGroup.add(group);
    const made = { group, ring, fill, ringMat, fillMat, color };
    this.modeMarks[key] = made;
    return made;
  }

  /*
   * 玩法模式的场上标记.
   *
   * 只做 看不见就没法玩 的那三件:
   *   缩圈  安全圈的边 (贴地环, 圈越小越红)
   *   核心  落点与半径 (贴地环 + 一柱光, 圈里有人的充能进度画在填充盘上)
   *   炸弹车 核心在谁头上 (那台车上方浮一个红色八面体, 引信越短跳得越快)
   *
   * 不做的事: 不为每个模式另建一套材质与池子. 三件都复用轰炸预警圈的
   * 环与盘, 各自一份材质就够了 —— 场上同时最多各一个.
   */
  _syncModes(physics) {
    const st = physics.modeState;
    const ring = this.modeMarks.ring;
    const core = this.modeMarks.core;
    const bomb = this.modeMarks.bomb;

    /* ---- 安全圈: 缩圈与钢铁碰碰共用一套环 ---- */
    if (st && (st.id === 'ring' || st.id === 'bump') && st.radius !== undefined) {
      const color = st.id === 'bump' ? 0xd8a02f : 0xd8a02f;
      const m = ring || this._modeRing('ring', color);
      m.group.visible = true;
      const R = Math.max(1, st.radius);
      m.ring.scale.set(R, 1, R);
      m.fill.scale.set(R, 1, R);
      /* 收到最后一档之后改成常红: 此时 圈外 已经是纯粹的死区 */
      const floor = st.id === 'bump' ? 13 : 20;
      const done = R <= floor + 0.01;
      m.ringMat.color.setHex(done ? 0xb03a2b : color);
      m.fillMat.color.setHex(done ? 0xb03a2b : color);
      const pulse = 0.55 + 0.35 * Math.sin(this.time * 2.4);
      m.ringMat.opacity = done ? 0.9 : pulse;
      m.fillMat.opacity = 0.07;
      const gy = physics.terrain && physics.terrain.heightAt ? physics.terrain.heightAt(0, 0) : 0;
      m.group.position.set(0, gy + 0.06, 0);
    } else if (ring) {
      ring.group.visible = false;
    }

    /* ---- 曲率核心 ---- */
    if (st && st.id === 'core' && st.core) {
      const m = core || this._modeRing('core', 0x4fa8b8);
      m.group.visible = true;
      const R = CORE.radius;
      m.ring.scale.set(R, 1, R);
      /* 填充盘 = 场上最好的那个充能进度, 于是 站进去有没有效果 一眼看得出 */
      let best = 0;
      for (let i = 0; i < (st.charge || []).length; i++) best = Math.max(best, st.charge[i] || 0);
      const p = Math.max(0, Math.min(1, best / CORE.chargeTime));
      m.fill.scale.set(Math.max(0.02, R * p), 1, R * p);
      m.fillMat.opacity = 0.12 + p * 0.34;
      m.ringMat.opacity = 0.6 + 0.35 * Math.sin(this.time * 3.1);
      const gy = physics.terrain && physics.terrain.heightAt ? physics.terrain.heightAt(st.core.x, st.core.z) : 0;
      m.group.position.set(st.core.x, gy + 0.06, st.core.z);
      /* 一柱光: 从地面往上, 远处也能看见落点 */
      if (!m.pillar) {
        const geo = new THREE.CylinderGeometry(0.35, 0.35, 9, 10, 1, true);
        const mat = new THREE.MeshBasicMaterial({
          color: 0x4fa8b8, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide,
        });
        m.pillar = new THREE.Mesh(geo, mat);
        m.pillar.position.y = 4.5;
        m.group.add(m.pillar);
      }
      m.pillar.visible = true;
      /* 剩 3 秒时开始闪, 提示 再不进来就没了 */
      const fade = st.core.left < 3 ? (Math.sin(this.time * 12) > 0 ? 1 : 0.25) : 1;
      m.pillar.material.opacity = 0.28 * fade;
    } else if (core) {
      core.group.visible = false;
      if (core.pillar) core.pillar.visible = false;
    }

    /* ---- 炸弹车 ---- */
    if (st && st.id === 'bomb' && st.holder >= 0 && physics.cars[st.holder]) {
      const m = bomb || this._modeRing('bomb', 0xd8462f);
      const car = physics.cars[st.holder];
      const t = car.chassis.translation();
      /* 引信越短跳得越快: 频率从 3 提到 12 弧度每秒 */
      const urgent = 1 - Math.max(0, Math.min(1, st.fuse / BOMB.fuse));
      const hz = 3 + urgent * 9;
      const bob = 0.18 * Math.sin(this.time * hz);
      if (!m.beacon) {
        const geo = new THREE.OctahedronGeometry(0.42, 0);
        const mat = new THREE.MeshBasicMaterial({ color: 0xff4a2f, transparent: true, opacity: 0.92 });
        m.beacon = new THREE.Mesh(geo, mat);
        this.modeGroup.add(m.beacon);
      }
      m.beacon.visible = true;
      m.beacon.position.set(t.x, t.y + 2.4 + bob, t.z);
      m.beacon.rotation.y = this.time * 2.2;
      m.beacon.material.opacity = 0.75 + 0.2 * Math.sin(this.time * hz * 1.3);

      /* 车底一圈红环: 站在人群里也认得出是哪台 */
      m.group.visible = true;
      const gy = physics.terrain && physics.terrain.heightAt ? physics.terrain.heightAt(t.x, t.z) : 0;
      m.group.position.set(t.x, gy + 0.07, t.z);
      const R = 2.6;
      m.ring.scale.set(R, 1, R);
      m.fill.scale.set(Math.max(0.2, R * (1 - urgent)), 1, R * (1 - urgent));
      m.ringMat.opacity = 0.5 + 0.4 * Math.sin(this.time * hz);
      m.fillMat.opacity = 0.16;
    } else if (bomb) {
      bomb.group.visible = false;
      if (bomb.beacon) bomb.beacon.visible = false;
    }

    /* ---- 站点争夺 ---- */
    if (st && st.id === 'point' && st.points && st.points.length) {
      for (let i = 0; i < st.points.length; i++) {
        const p = st.points[i];
        const color = p.owner >= 0 ? this._modeSideColor(st, p.owner) : 0xffc23d;
        const m = this.modeMarks[`pt${i}`] || this._modeRing(`pt${i}`, color);
        m.group.visible = true;
        /*
         * 未占的点用琥珀而不是中性灰: 空地上一枚 8.5 米半径的浅灰环
         * 在亮绿草皮上等于隐形, 玩家开着车找不到该往哪停. 占下之后换方色.
         */
        m.ringMat.color.setHex(color);
        m.fillMat.color.setHex(color);
        m.ring.scale.set(POINT.radius, 1, POINT.radius);
        m.fill.scale.set(POINT.radius, 1, POINT.radius);
        let best = 0;
        let by = -1;
        for (let s = 0; s < (p.charge || []).length; s++) {
          const c = p.charge[s] || 0;
          if (c > best) { best = c; by = s; }
        }
        const q = Math.max(0, Math.min(1, best / POINT.capture));

        /*
         * 抢夺进度: 一枚 从 0 度转到 360 度 的弧, 用 正在抢的那一方 的队色画.
         *
         * 只有一条光柱与一个忽明忽暗的环时, 玩家读到的是 有人在这, 读不到
         * 谁快占下了. 弧画满 = 归属翻转, 于是 差多少 与 谁在抢 是同一个图形.
         * 用 drawRange 而不是每帧重建几何: 环的三角形本来就按角度顺序排列,
         * 画出前 N 个就是前 N 度.
         */
        if (!m.arc) {
          const segs = 96;
          const geo = new THREE.RingGeometry(POINT.radius - 2.1, POINT.radius - 0.35, segs, 1);
          geo.rotateX(-Math.PI / 2);
          const mat = new THREE.MeshBasicMaterial({
            color: 0xffffff, transparent: true, opacity: 0.95,
            depthWrite: false, side: THREE.DoubleSide,
          });
          const arc = new THREE.Mesh(geo, mat);
          arc.position.y = 0.04;
          arc.renderOrder = 5;
          m.group.add(arc);
          m.arc = arc;
          m.arcSegs = segs;
        }
        if (q > 0.004 && by >= 0) {
          const chargeColor = this._modeSideColor(st, by);
          m.arc.visible = true;
          m.arc.material.color.setHex(chargeColor);
          /* 满格那一下闪一档, 让 占下了 有个可见的收尾 */
          m.arc.material.opacity = q > 0.985
            ? 0.75 + 0.25 * Math.sin(this.time * 22)
            : 0.95;
          m.arc.geometry.setDrawRange(0, Math.floor(m.arcSegs * q) * 6);
        } else {
          m.arc.visible = false;
        }

        /*
         * 光柱: 远处也能看到三个点在哪.
         * 有人正在抢时它先换成那一方的颜色 —— 远远看一眼就知道哪个点要被翻.
         */
        if (!m.beam) {
          const geo = new THREE.CylinderGeometry(0.85, 0.85, 9, 12, 1, true);
          const mat = new THREE.MeshBasicMaterial({
            color: 0xffffff, transparent: true, opacity: 0.16,
            depthWrite: false, side: THREE.DoubleSide,
          });
          const beam = new THREE.Mesh(geo, mat);
          m.group.add(beam);
          m.beam = beam;
        }
        m.beam.position.set(0, 4.5, 0);
        m.beam.material.color.setHex(q > 0.004 && by >= 0 ? this._modeSideColor(st, by) : color);
        m.beam.material.opacity = (p.owner >= 0 ? 0.2 : 0.16) + q * 0.18;
        /* 地面填充也往 正在抢的那一方 偏一点, 弧从淡底上过的时候才分得清 */
        m.fillMat.color.setHex(q > 0.004 && by >= 0 ? this._modeSideColor(st, by) : color);
        m.fillMat.opacity = p.owner >= 0 ? 0.16 : 0.05 + q * 0.13;
        m.ringMat.opacity = p.owner >= 0 ? 0.78 : 0.62 + q * 0.34;
        const gy = physics.terrain && physics.terrain.heightAt
          ? physics.terrain.heightAt(p.x, p.z) : 0;
        m.group.position.set(p.x, gy + 0.05, p.z);
      }
    }

    /* ---- 追猎: 猎人车顶一枚红色标记 + 车底一圈 ---- */
    if (st && st.id === 'hunt' && st.hunter >= 0 && physics.cars[st.hunter]) {
      const m = this.modeMarks.hunt || this._modeRing('hunt', 0xc2544a);
      const car = physics.cars[st.hunter];
      const t = car.chassis.translation();
      if (!m.beacon) {
        const geo = new THREE.OctahedronGeometry(0.5, 0);
        const mat = new THREE.MeshBasicMaterial({ color: 0xff5a3c, transparent: true, opacity: 0.92 });
        m.beacon = new THREE.Mesh(geo, mat);
        this.modeGroup.add(m.beacon);
      }
      m.beacon.visible = true;
      m.beacon.position.set(t.x, t.y + 2.6 + 0.2 * Math.sin(this.time * 5.2), t.z);
      m.beacon.rotation.y = this.time * 3.2;
      m.group.visible = true;
      const gy = physics.terrain && physics.terrain.heightAt
        ? physics.terrain.heightAt(t.x, t.z) : 0;
      m.group.position.set(t.x, gy + 0.06, t.z);
      /* 猎人的环比原猎物的更大更亮: 它是威胁, 不是猎物 */
      m.ring.scale.set(3.8, 1, 3.8);
      m.fill.scale.set(3.8, 1, 3.8);
      m.ringMat.color.setHex(0xff5a3c);
      m.fillMat.color.setHex(0xff5a3c);
      m.ringMat.opacity = 0.6 + 0.3 * Math.sin(this.time * 4.6);
      m.fillMat.opacity = 0.14;
    } else if (this.modeMarks.hunt) {
      this.modeMarks.hunt.group.visible = false;
      if (this.modeMarks.hunt.beacon) this.modeMarks.hunt.beacon.visible = false;
    }

    /* ---- 一二三木头人: 终点线 + 门上的灯 ---- */
    if (st && st.id === 'redlight') {
      const m = this.modeMarks.rl || this._modeRing('rl', 0x3f9d4f);
      const gy = physics.terrain && physics.terrain.heightAt
        ? physics.terrain.heightAt(0, REDLIGHT.finishZ) : 0;
      m.group.visible = true;
      m.group.position.set(0, gy + 0.06, REDLIGHT.finishZ);
      m.ring.scale.set(30, 1, 1.6);
      m.fill.scale.set(30, 1, 1.6);
      const color = st.phase === 2 ? 0xc23b2b : st.phase === 1 ? 0xd8a02f : 0x3f9d4f;
      m.ringMat.color.setHex(color);
      m.fillMat.color.setHex(color);
      m.ringMat.opacity = st.phase === 0 ? 0.45 : 0.75 + 0.2 * Math.sin(this.time * 9);
      m.fillMat.opacity = st.phase === 0 ? 0.1 : 0.22;

      if (!m.lamp) {
        const geo = new THREE.SphereGeometry(0.85, 14, 10);
        const mat = new THREE.MeshBasicMaterial({ color: 0x3f9d4f, transparent: true, opacity: 0.92 });
        m.lamp = new THREE.Mesh(geo, mat);
        m.lamp.position.set(0, 7.4, 0);
        m.group.add(m.lamp);
      }
      m.lamp.material.color.setHex(color);
      m.lamp.material.opacity = st.phase === 0 ? 0.9 : 0.7 + 0.3 * Math.sin(this.time * 10);
    }

    /* ---- 护送情报箱: 箱子 + 每方一个基地 ---- */
    if (st && st.id === 'intel' && st.crate) {
      const gyC = physics.terrain && physics.terrain.heightAt
        ? physics.terrain.heightAt(st.crate.x, st.crate.z) : 0;
      let m = this.modeMarks.crate;
      if (!m) {
        const geo = new THREE.BoxGeometry(1.8, 1.4, 1.8);
        const mat = new THREE.MeshStandardMaterial({
          color: 0xc9a04a, emissive: 0x6a4a10, emissiveIntensity: 0.55,
          metalness: 0.3, roughness: 0.5,
        });
        const box = new THREE.Mesh(geo, mat);
        const halo = new THREE.Mesh(
          new THREE.RingGeometry(1.7, 2.2, 36).rotateX(-Math.PI / 2),
          new THREE.MeshBasicMaterial({ color: 0xd8b25a, transparent: true, opacity: 0.5, depthWrite: false }),
        );
        m = { box, halo };
        this.modeGroup.add(box);
        this.modeGroup.add(halo);
        this.modeMarks.crate = m;
      }
      m.box.position.set(st.crate.x, gyC + 1.2 + 0.1 * Math.sin(this.time * 2.2), st.crate.z);
      m.box.rotation.y = this.time * 0.7;
      m.halo.position.set(st.crate.x, gyC + 0.07, st.crate.z);
      m.halo.rotation.y = this.time * 0.7;
      m.halo.material.opacity = 0.35 + 0.2 * Math.sin(this.time * 2.6);

      for (let i = 0; i < st.bases.length; i++) {
        const b = st.bases[i];
        const color = this._modeSideColor(st, b.side);
        const bm = this.modeMarks[`b${i}`] || this._modeRing(`b${i}`, color);
        bm.group.visible = true;
        bm.ringMat.color.setHex(color);
        bm.fillMat.color.setHex(color);
        bm.ring.scale.set(b.r, 1, b.r);
        bm.fill.scale.set(b.r, 1, b.r);
        bm.ringMat.opacity = 0.5 + 0.18 * Math.sin(this.time * 2 + i);
        bm.fillMat.opacity = 0.1;
        const gy = physics.terrain && physics.terrain.heightAt
          ? physics.terrain.heightAt(b.x, b.z) : 0;
        bm.group.position.set(b.x, gy + 0.05, b.z);
      }
    }
  }

  /*
   * 阵营色: 组队时取队伍色, 自由混战时按座位轮换一组车漆色.
   * 站点与基地的地面圈必须与 名册上的队色点 一致, 否则玩家看到两个颜色
   * 却分不清是敌是友.
   */
  _modeSideColor(st, side) {
    const key = st && st.sideList ? st.sideList[side] : null;
    if (typeof key === 'string' && key[0] === 't') {
      const t = TEAMS.find((x) => x.id === key.slice(1));
      if (t) return t.color;
    }
    const palette = [0xc2544a, 0x4a7fae, 0x5f8a4e, 0xc9a04a, 0x7c5678, 0xb08a4e];
    return palette[(side | 0) % palette.length];
  }

  sync(physics, dt, look) {
    this.time += dt;

    for (const car of physics.cars) {
      const view = this.views.get(car.id);
      if (view) {
        view.sync(car, dt);
        view.decayFlash(dt);
      }
      /*
       * 人头上的那个小名字牌只在近处显示.
       * 两个人对射时车顶的牌子会被炮管与烟雾挡住, 而四个人同屏时
       * 四个近处牌子一起亮又会把画面糊满 —— 18 米是这两件事的分界.
       */
      const tag = this.nameTags.get(car.id);
      if (tag) {
        if (tag.headTag) {
          const alive = !car.wrecked && !(car.rider && !car.rider.alive);
          tag.headTag.visible = alive && this._distToCar(car) < 18;
        }
      }
      if (car.curve && car.curve.active) this._curveTrail(car, dt);
      /* 推进器 / 喷射器: 喷焰与尾烟跟着 本帧正在喷的零件 走 */
      this._syncThrust(car, dt);
    }

    this._stepFlags(dt);
    this._syncSmoke(physics);
    this._syncBeams(physics, dt);
    this._syncShields(physics);
    this._syncEmp(physics, dt);

    this.syncDebris(physics);
    this.syncProps(physics);
    this.syncSplinters(physics);
    this._syncPickups(physics);
    this._syncZombies(physics);
    this._syncBombard(physics);
    this._syncModes(physics);

    const body = this.player.chassis;
    const t = body.translation();
    const r = body.rotation();
    this._carPos.set(t.x, t.y, t.z);
    this._tmpQ.set(r.x, r.y, r.z, r.w);

    this._updateCamera(this._carPos, this._tmpQ, dt, look);

    this.sun.position.set(t.x - 30, t.y + 46, t.z - 16);
    this.sun.target.position.set(t.x, t.y, t.z);
    this.sun.target.updateMatrixWorld();

    this.fill.position.copy(this.camera.position);
    this.fill.position.y += 8;
    this.fill.target.position.copy(this._carPos);
    this.fill.target.updateMatrixWorld();

    this.sky.position.copy(this.camera.position);

    if (this.wallMat) this.wallMat.uniforms.uTime.value = this.time;
    if (this.waterMat) this.waterMat.uniforms.uTime.value = this.time;

    this.sparks.update(dt);
    this.smoke.update(dt);
    this._updateScorch(dt);
    this._updateChunks(dt);
  }

  /*
   * 胜利特写.
   *
   * 对局结束时把相机从 第三人称跟车 推到 胜利者车前, 停留一会儿再弹结算.
   * 为什么要这一段: 直接弹结算时, 玩家看到的是 自己还在滑动的车 加上一层数字,
   * 而 我是怎么赢的 这件事被跳过了. 一个 2 秒的正面特写能把 结束 这件事讲清楚.
   *
   * 只给机位, 不改任何物理: 车该滑还滑, 碎片该飞还飞.
   */
  focusOn(car) {
    if (!car) return;
    this.cinema = { car, t: 0 };
  }

  clearFocus() {
    this.cinema = null;
  }

  _cinemaCamera(dt) {
    const c = this.cinema;
    if (!c || !c.car) return false;

    c.t += dt;
    const q = c.car.chassis.rotation();
    const t = c.car.chassis.translation();

    /*
     * 车头方向: 本地 +Z 经四元数旋转.
     * 机位放在 车头前方 5.4 米, 横向偏 2.2 米, 高 1.7 米 ——
     * 于是画面是一台车斜着占了三分之二, 车头朝画面左前, 人坐在车里露出来.
     */
    const fx = 2 * (q.x * q.z + q.w * q.y);
    const fz = 1 - 2 * (q.x * q.x + q.y * q.y);
    /* 右方向 = 车头 × 上 */
    const rx = fz;
    const rz = -fx;

    this._desired.set(
      t.x + fx * 5.4 + rx * 2.2,
      t.y + 1.7,
      t.z + fz * 5.4 + rz * 2.2
    );
    this._ahead.set(t.x, t.y + 0.5, t.z);

    /* 前三帧用硬切而不是平滑: 从车后拉到车前若慢慢插值, 会穿模进车里 */
    const k = c.t < 0.05 ? 1 : 1 - Math.exp(-3.4 * dt);
    this._camPos.lerp(this._desired, k);
    this.camera.position.copy(this._camPos);
    this._camLook.lerp(this._ahead, k);
    this.camera.lookAt(this._camLook);
    this._first = false;
    return true;
  }

  _updateCamera(target, chassisQ, dt, look) {
    if (this._cinemaCamera(dt)) return;

    const C = CONFIG.camera;
    const step = Math.min(dt, 0.1);

    if (look) {
      this.lookYaw = Math.max(
        -C.lookMaxYaw,
        Math.min(C.lookMaxYaw, this.lookYaw + look.x * C.lookSensitivity)
      );
      this.lookPitch = Math.max(
        -C.lookMaxPitch,
        Math.min(C.lookMaxPitch, this.lookPitch + look.y * C.lookSensitivity)
      );
    }

    /* 松手后自动回正, 回正速度与帧长无关 */
    if (!look || !look.active) {
      const k = 1 - Math.exp(-C.lookReturn * step);
      this.lookYaw -= this.lookYaw * k;
      this.lookPitch -= this.lookPitch * k;
    }

    /* 只取偏航, 避免相机跟着车身翻滚, 再叠加鼠标环视偏移 */
    this._euler.setFromQuaternion(chassisQ, 'YXZ');
    this._yawQ.setFromAxisAngle(UP, this._euler.y + this.lookYaw);

    this._desired
      .set(
        0,
        C.height * this.camScale + this.lookPitch * C.lookPitchScale,
        -C.distance * this.camScale
      )
      .applyQuaternion(this._yawQ)
      .add(target);

    const k = this._first ? 1 : 1 - Math.exp(-C.smooth * step);
    this._camPos.lerp(this._desired, k);
    this.camera.position.copy(this._camPos);

    /*
     * 环视时把前视点收回车身. 否则转到侧面或后方时相机仍盯着车头前方,
     * 画面里会没有车, 玩家会失去自己在哪的参照.
     */
    const aheadAmt = C.lookAhead * Math.max(0, Math.cos(this.lookYaw));
    this._ahead.set(0, 0.6, aheadAmt).applyQuaternion(this._yawQ).add(target);
    this._camLook.lerp(this._ahead, this._first ? 1 : 1 - Math.exp(-C.smooth * 1.4 * step));
    this.camera.lookAt(this._camLook);

    if (this.shake > 0.001) {
      const s = this.shake;
      this.camera.position.x += (Math.random() - 0.5) * s;
      this.camera.position.y += (Math.random() - 0.5) * s;
      this.camera.position.z += (Math.random() - 0.5) * s;
      this.shake = Math.max(0, this.shake - dt * CONFIG.combat.shakeDecay);
    }

    /*
     * 曲率态把视野拉开一档.
     *
     * 这不是装饰: 同一台车在视野 66 与 75 下, 玩家对速度的感受差很多.
     * 曲率态本来就是 车比直观看上去更快 的时刻, 视野跟着放大才对得上.
     * 用指数趋近而不是直给, 于是进出曲率都是 一口气吸进去 的过程.
     */
    {
      const on = !!(this.player.curve && this.player.curve.active);
      const want = this.baseFov * (on ? 1.14 : 1);
      const kf = 1 - Math.exp(-6 * step);
      const next = this.camera.fov + (want - this.camera.fov) * kf;
      if (Math.abs(next - this.camera.fov) > 0.01) {
        this.camera.fov = next;
        this.camera.updateProjectionMatrix();
      }
    }

    this._first = false;
  }

  /*
   * 调试入口: 在相机视线落地点放一次地面命中.
   * 无头截图很难恰好截到命中的那一帧, 这个口子让特效可以被稳定观察到.
   *
   * 取景基准必须是相机而不是车头 —— 车停下不动时车头可能正对着镜头,
   * 按车头方向算出来的 9 米落点会跑到相机背后, 截图里永远看不见.
   */
  debugImpact(dist = 9) {
    const t = this.player.chassis.translation();
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    dir.y = 0;
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
    dir.normalize();
    const x = t.x + dir.x * dist;
    const z = t.z + dir.z * dist;
    this._groundImpact({ x, y: 0.02, z }, { x: 0, y: 1, z: 0 }, { type: 'he' }, 0xffa24a);
  }

  /* 单遍渲染. 多一遍相机就是多一倍提交与一次阴影重算, 帧率代价远大于收益 */
  render() {
    const r = this.renderer;
    r.setScissorTest(false);
    r.setViewport(0, 0, this._w, this._h);
    r.render(this.scene, this.camera);
  }
}
