/* @file src/builder.js | 3D 建造器 | 见 .agents/MAP.md */
import * as THREE from 'three';
import {
  CELL,
  PARTS,
  RIM_COLORS,
  PLAYER_ROTATABLE,
  placeCell,
  setWheelSize,
  removeCell,
  setCellColor,
  cellAt,
  validate,
  analyze,
  ensureSeat,
} from './parts.js';
import {
  MAX_ENGINES,
  beltOf,
  bindBelt,
  bindGun,
  bindPower,
  boundTo,
  engineByEid,
  engineKeyLabel,
  gunOf,
  isAmmoMaker,
  isGunKind,
  isPowerKind,
  isTrackKind,
  makersFeeding,
  pairLineFor,
  trackBelts,
  unbindBelt,
  unbindEngine,
  unbindGun,
  unbindGunTarget,
  unbindPower,
} from './power.js';
import { WHEEL_SIZES } from './vehicle-spec.js';
import { createBlockObject, createTrackBand, createTrackLoop, beltWheelRadius, beltWheelDrop, createWheelMesh } from './models.js';
import { createCharacter } from './character.js';
import { createPilotIdle } from './pilot-idle.js';
import { createWind, waveCloth, restCloth } from './wind.js';
import { tex } from './textures.js';

/*
 * 拼装界面.
 *
 * 这一层只负责 显示蓝图 与 收集鼠标操作, 不碰物理也不碰驾驶场景.
 * 蓝图本身是纯数据, 拼完交给 parts.js 编译成车辆配置.
 *
 * 相机是固定轨道相机, 不是自由飞行相机. 3D 建造最常见的劝退点是玩家迷失方位,
 * 轨道相机把 我在看哪一面 这件事锁死, 只留下 转到哪一面 这一个自由度.
 */

/* 放置与删除的判定阈值: 右键拖动超过这么多像素就当成转视角, 而不是删除 */
const DRAG_THRESHOLD = 4;

/*
 * 一条履带能不能画成一圈闭合链轨.
 *
 * 条件是 同一层、一字排开: 全程同一个 y, 并且只沿 X 或只沿 Z 摆开.
 * 满足时返回链轨要用的 方向 / 跨度 / 中心 / 尺寸, 否则返回 null,
 * 由调用方退回逐节带面 —— L 形与竖直叠放画不出闭合的跑道形.
 *
 * 跨度取 首末两节轮心之间的距离, 也就是 (n-1) 个格. 端头各留一个半圆,
 * 与场上一圈链轨的算法保持一致 (见 models.createTrackLoop).
 */
function beltLoopOf(belt) {
  if (!belt || belt.cells.length < 2) return null;
  const cells = belt.cells;
  if (new Set(cells.map((c) => c.y)).size !== 1) return null;
  const sameX = new Set(cells.map((c) => c.x)).size === 1;
  const sameZ = new Set(cells.map((c) => c.z)).size === 1;
  if (!sameX && !sameZ) return null;

  const axis = sameX ? 'z' : 'x';
  const sorted = cells.slice().sort((a, b) => a[axis] - b[axis]);
  const span = (sorted[sorted.length - 1][axis] - sorted[0][axis]) * CELL;
  if (span <= 0) return null;

  return {
    axis,
    span,
    size: belt.size,
    /* 长轴取两端中点, 短轴取这一排共享的那个坐标 */
    cx: axis === 'z' ? sorted[0].x * CELL : (sorted[0].x + sorted[sorted.length - 1].x) * 0.5 * CELL,
    cy: sorted[0].y * CELL,
    cz: axis === 'z' ? (sorted[0].z + sorted[sorted.length - 1].z) * 0.5 * CELL : sorted[0].z * CELL,
    keys: cells.map((c) => `${c.x},${c.y},${c.z}`),
  };
}

/*
 * 固定机位.
 *
 * 轨道相机只认 theta / phi / radius / target 四个量, 但人想机位的时候想的是
 * 相机站在哪、看哪里. 所以这里统一用 位置 + 注视点 写机位, 进构造函数时
 * 再换算成轨道参数 —— 写机位的人不必在脑子里解球坐标.
 *
 * fov 是逐机位的. 封面与人物特写要的是 产品照 那种长焦压缩感:
 * 焦距短 (fov 大) 时车头离镜头近的一侧会被拉得很宽, 车看起来变形;
 * 换成长焦后可以站远一点拍, 车形才正. 建造与俯视则用默认的 48, 视野宽好操作.
 *
 * 三个机位各有各的用途:
 * - home: 封面. 车头朝画面左上, 相机在车头右前方、约一人高的位置, 略俯.
 *   这是 三分之四前视, 与参考的车辆特写一致: 看得到正面与一侧, 车有体积.
 * - car: 车辆界面. 从车顶正上方略偏后往下看, 车头朝上.
 *   俯视是建造唯一不歧义的角度: 每一格都摊在平面上, 不会互相挡住.
 * - pilot: 人物皮肤. 站到人正前方, 与胸口齐平.
 *   换装要看的是正面与配色, 从斜上方看只会看到头顶和肩膀.
 */
const VIEW_HOME = { cam: [7.88, 3.15, 12.42], target: [1.2, 0.30, 0.2], fov: 20 };
const VIEW_CAR = { cam: [0.05, 7.94, -2.56], target: [0.05, 0.2, 0.15], fov: 48 };
/* 车库视角: 左后方俯视, 车头朝屏幕右侧, 与习惯的阅读方向一致 */
const VIEW_GARAGE = { cam: [-6.63, 5.53, -5.35], target: [0, 0.3, 0], fov: 48 };

/* 相机位置 + 注视点 -> 轨道参数 */
function orbitFrom(cam, target, fov = 48) {
  const dx = cam[0] - target[0];
  const dy = cam[1] - target[1];
  const dz = cam[2] - target[2];
  const radius = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  return {
    theta: Math.atan2(dx, dz),
    phi: Math.acos(Math.max(-1, Math.min(1, dy / radius))),
    radius,
    fov,
    target: new THREE.Vector3(target[0], target[1], target[2]),
  };
}

/*
 * 角度插值走最短弧.
 *
 * 不处理的话, 从 -2.9 转到 +2.9 会横穿整个圆周, 运镜中途能把车甩出画面 ——
 * 而这两个角度其实只差 0.37 弧度.
 */
function lerpAngle(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}


export class Builder {
  constructor(renderer, canvas) {
    this.renderer = renderer;
    this.canvas = canvas;
    /*
     * 建造器默认接管鼠标. 驾驶模式由主循环显式关掉,
     * 否则右键拖动会同时转动建造相机与驾驶视角.
     */
    this.enabled = true;
    this.bp = null;
    this.activePart = 'frame';
    /*
     * 建造器有两种状态, 这是这一轮交互改造的核心:
     *
     * edit  编辑态(默认). 鼠标点车上的方块 = 选中它, 选中之后可以转朝向, 可以删除,
     *       将来的 改设定 也全部挂在选中对象上. 点空地则取消选中.
     * place 放置态. 由左侧零件面板点出来. 鼠标指哪就放哪, 放下一块之后
     *       自动回到 edit —— 于是 连放同一个零件 需要再点一次面板,
     *       这换来的是 编辑 永远是一等状态, 不会被 上一次选过的零件 顶掉.
     *
     * 为什么不让 选中 与 放置 共用左键却靠修饰键区分: 两个高频操作挤在一个键上,
     * 玩家每次都要先想 我现在按下去会发生什么. 状态显式化之后不需要想.
     */
    this.mode = 'edit';
    /* 当前选中的格 {x,y,z}, 没有选中时为 null */
    this.selected = null;
    /* 放置车轮时的尺寸. 与 activePart 同级: 它们一起决定 放下去的是什么 */
    this.activeSize = 'm';
    /*
     * 当前零件的水平朝向, 0 到 3 每档 90 度, R 键旋转.
     * 只对带朝向的零件有意义, 其余零件放下去永远是同一副面孔.
     */
    this.activeRot = 0;
    this.onRotChange = null;
    this.onSelect = null;
    this.onModeChange = null;
    this.onChange = null;
    /*
     * 被拒绝的操作 (目前只有 拆座椅 一种) 用这个回调说一句人话.
     * 不为它单开一个 弹窗 或 按钮态: 拒绝的理由只有一句, 飘一下就够了.
     */
    this.onNotice = null;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xe4ebf0);

    this.camera = new THREE.PerspectiveCamera(48, 1, 0.1, 300);
    const g = orbitFrom(VIEW_GARAGE.cam, VIEW_GARAGE.target);
    this.orbit = {
      theta: g.theta,
      phi: g.phi,
      radius: g.radius,
      /* fov 也归轨道状态管: 运镜时它与角度一起插值, 由 _updateCamera 落到相机上 */
      fov: g.fov,
      target: g.target,
    };
    /* 正在进行的运镜. null 表示相机停在某个机位上不动 */
    this._camTween = null;

    this._buildLights();
    this._buildEnvironment();
    this._buildFloor();
    this._buildContact();
    this._buildPilot();

    /*
     * 所有与 格坐标 有关的东西都挂在 stage 上.
     * stage 整体抬到 让轮底正好落在地网格 的高度, 于是三种轮径都能站实,
     * 而内部仍然用纯格坐标, 悬停框与射线判定不用跟着换算.
     */
    this.stage = new THREE.Group();
    this.scene.add(this.stage);

    this.holder = new THREE.Group();
    this.stage.add(this.holder);

    /* 只有悬停预览的圆形几何需要在这里缓存, 零件外观全部交给 models.js */
    this.wheelGeos = new Map();
    this._hoverModel = null;

    this.meshes = new Map();
    /* 履带链轨: 一条履带一圈, 不属于任何一格, 重建时单独摘掉 */
    this.beltLoops = [];

    /*
     * 主页背景的风.
     *
     * 风只吹封面 (机位 home): 车库里旗子必须是直的, 否则玩家每放一块零件
     * 都看到旗在抖, 会以为是自己点出来的. 关掉时机位切换那一处负责
     * 把旗面摆回基准姿态.
     */
    this.cloths = [];
    this.wind = createWind();
    /* 当前机位名, 风的开关跟着它走 */
    this._view = 'garage';

    this.hoverMesh = new THREE.Mesh(
      new THREE.BoxGeometry(CELL * 1.02, CELL * 1.02, CELL * 1.02),
      new THREE.MeshBasicMaterial({
        color: 0x3f9edb,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
      })
    );
    this.hoverMesh.visible = false;
    this.stage.add(this.hoverMesh);
    this._syncHoverShape();

    /*
     * 选中框.
     *
     * 用线框而不是实心块, 因为它要罩在已放置的零件外面: 实心块会把零件糊掉,
     * 玩家就没法确认 我选中的到底是不是这一块. 线框关掉深度测试并抬高渲染顺序,
     * 于是被别的零件挡住时仍然看得见.
     */
    this.selBox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(CELL * 1.06, CELL * 1.06, CELL * 1.06)),
      new THREE.LineBasicMaterial({ color: 0xffa03c, depthTest: false })
    );
    this.selBox.renderOrder = 11;
    this.selBox.visible = false;
    this.stage.add(this.selBox);

    /*
     * 动力组连线.
     *
     * 选中引擎时把所有挂在它身上的物品连起来, 选中物品时连回它那台引擎.
     * 红线的意义是 这条线在供能 —— 玩家不需要记住 哪门炮挂在几号引擎,
     * 看一眼线就够了. 关掉深度测试, 于是线穿过车架也看得见;
     * 线宽在 WebGL 里不可调, 于是靠颜色与 0.9 的不透明度保证可读.
     */
    this.pairLines = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xd93b2f, transparent: true, opacity: 0.9, depthTest: false })
    );
    this.pairLines.renderOrder = 10;
    this.pairLines.frustumCulled = false;
    this.pairLines.visible = false;
    this.stage.add(this.pairLines);

    /*
     * 供弹线.
     *
     * 制弹机 → 炮 是另一条线, 所以用另一种颜色: 红的是 谁管点火,
     * 蓝的是 谁管补弹. 两条线可能同时存在 (一台制弹机与一门炮 既同引擎又配对),
     * 同色的话就分不出 这一条在说哪件事.
     */
    this.gunLines = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0x2f74bd, transparent: true, opacity: 0.95, depthTest: false })
    );
    this.gunLines.renderOrder = 11;
    this.gunLines.frustumCulled = false;
    this.gunLines.visible = false;
    this.stage.add(this.gunLines);

    /* 配对态: 从哪一格出发去找对面的那一类. null 表示不在配对态 */
    this.pairFrom = null;
    /*
     * 配对态走哪一条线: 'power' 挂引擎 (红), 'feed' 接制弹机 (蓝).
     * 炮同时属于两条线, 于是 走哪条 必须由按下的那个按钮决定.
     */
    this.pairMode = 'power';
    /*
     * 配对态里的 幽灵材质.
     *
     * 不参与配对的方块换成这一份共享的半透明材质, 于是它们在画面上退到背景,
     * 而参与配对的方块保持原样. 用 共享一份 而不是逐块克隆:
     * 细节件的材质本来就是全场景共享的 (见 models.detailMaterial),
     * 逐块改 opacity 会把整台车的螺栓一起变透明.
     */
    this.ghostMat = new THREE.MeshBasicMaterial({
      color: 0x9aa3ad,
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
    });

    /*
     * 重心标记要能透过车身看到, 否则它永远埋在方块内部, 等于没有.
     * 关掉深度测试并提高渲染顺序是唯一干净的做法.
     */
    this.comMark = new THREE.Mesh(
      new THREE.SphereGeometry(0.065, 12, 10),
      new THREE.MeshBasicMaterial({ color: 0xe8613c, depthTest: false })
    );
    this.comMark.renderOrder = 10;
    this.comMark.visible = false;
    this.stage.add(this.comMark);

    this.raycaster = new THREE.Raycaster();
    /* 射线工作面: 就是车库地面网格所在的那一层. 车被 stage 抬高之后,
     * 地面网格不在世界 y=0 上了, 还按 0 交射线, 格子就会偏离鼠标半个车身 */
    this.plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.plane.constant = 0; /* 每帧随 stage 抬升同步, 见 rebuild 与 _updateHover */
    this._ndc = new THREE.Vector2();
    this._hitPoint = new THREE.Vector3();
    this._normal = new THREE.Vector3();

    this._w = 1;
    this._h = 1;
    this._drag = null;

    this._bindEvents();
    this._updateCamera();
    /* 空蓝图也要把工作面对齐到放置层, 否则第一块零件就放偏 */
    this.plane.constant = -this.stage.position.y;
  }

  _buildLights() {
    this.scene.add(new THREE.HemisphereLight(0xd8e8f4, 0x8d8368, 1.05));

    const key = new THREE.DirectionalLight(0xffffff, 2.6);
    key.position.set(6, 12, 8);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    const cam = key.shadow.camera;
    cam.left = -9;
    cam.right = 9;
    cam.top = 9;
    cam.bottom = -9;
    cam.near = 1;
    cam.far = 40;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.02;
    /* 手动改过正交范围后必须重算投影矩阵, 否则阴影相机会用默认值 */
    cam.updateProjectionMatrix();
    this.scene.add(key);
    /* 平行光的 target 必须在场景里, 否则它的世界矩阵不会随场景更新 */
    this.scene.add(key.target);

    const rim = new THREE.DirectionalLight(0xbfd8ee, 0.5);
    rim.position.set(-8, 6, -9);
    this.scene.add(rim);
  }

  /*
   * 车库也需要环境贴图: 铁支架, 轮毂, 炮管都是高金属度材质,
   * 没有环境可反射的话它们在车库里会是一团黑, 零件就白做了.
   */
  _buildEnvironment() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const probe = new THREE.Scene();
    probe.background = new THREE.Color(0xdfe8f0);

    const top = new THREE.Mesh(
      new THREE.SphereGeometry(20, 12, 8),
      new THREE.MeshBasicMaterial({ color: 0xf2f7fb, side: THREE.BackSide })
    );
    probe.add(top);

    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(18, 20),
      new THREE.MeshBasicMaterial({ color: 0xb9c3cb })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -3;
    probe.add(floor);

    this.envRT = pmrem.fromScene(probe, 0.04, 0.5, 60);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.75;
    pmrem.dispose();
    top.geometry.dispose();
    top.material.dispose();
    floor.geometry.dispose();
    floor.material.dispose();
  }

  _buildFloor() {
    /* 实体地板只用来接阴影, 网格线才是视觉主体 */
    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(120, 120),
      new THREE.MeshStandardMaterial({ color: 0xe4ebf0, roughness: 1, metalness: 0 })
    );
    plate.rotation.x = -Math.PI / 2;
    plate.position.y = -CELL / 2 - 0.012;
    plate.receiveShadow = true;
    this.scene.add(plate);

    const grid = new THREE.GridHelper(24, 48, 0x8b9aa6, 0xb7c4cd);
    grid.position.y = -CELL / 2;
    grid.material.transparent = true;
    grid.material.opacity = 0.75;
    this.scene.add(grid);

    /* 一条更深的中线, 标出车头方向 */
    const axis = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, 0.008, 24),
      new THREE.MeshBasicMaterial({ color: 0x6d8291 })
    );
    axis.position.y = -CELL / 2 + 0.004;
    this.scene.add(axis);

    /* 车头方向必须显眼: 前轮才转向, 玩家得知道自己把哪边当车头 */
    const nose = new THREE.Mesh(
      new THREE.ConeGeometry(0.26, 0.8, 4),
      new THREE.MeshBasicMaterial({ color: 0xe8613c })
    );
    nose.rotation.x = Math.PI / 2;
    nose.position.set(0, -CELL / 2 + 0.03, 2.2);
    this.scene.add(nose);

    /*
     * 三样辅助标记. 封面与人物特写时整体藏掉:
     * 那支橙色箭头是给拼装定位用的, 贴近地面拍车时它会变成一个巨大的
     * 橙色三角横在前景, 抢掉整张封面.
     */
    this._guides = [grid, axis, nose];
  }

  /*
   * 车底接影.
   *
   * 一张贴地的软阴影面片, 跟着车体包围盒缩放.
   * 它不是 阴影贴图 的替代, 而是补上 平行光打不出接触暗部 这个物理缺口:
   * 光是从斜上方来的, 轮子正下方本来就不会被自己遮住.
   */
  _buildContact() {
    const geo = new THREE.PlaneGeometry(1, 1);
    const mat = new THREE.MeshBasicMaterial({
      map: tex('contact'),
      transparent: true,
      depthWrite: false,
      opacity: 0.75,
    });
    const m = new THREE.Mesh(geo, mat);
    m.rotation.x = -Math.PI / 2;
    m.renderOrder = 2;
    this.contact = m;
    this.scene.add(m);

    /*
     * 人的脚下也要一小团. 车有接影而人没有时,
     * 人看上去像被贴在半空 —— 两张软阴影的对比会把这个缺口放大.
     */
    const p = new THREE.Mesh(geo, mat.clone());
    p.material.opacity = 0.5;
    p.rotation.x = -Math.PI / 2;
    p.renderOrder = 2;
    p.scale.set(0.62, 0.62, 1);
    this.pilotContact = p;
    this.scene.add(p);
  }

  /*
   * 车库里站一个人.
   *
   * 它有三个用处, 按重要程度排:
   * 1. 当比例尺. 1.8 格高的人站在车边, 车有多大一眼就有数了,
   *    比 质量 1235 千克 这种数字有用得多.
   * 2. 验证人物模型与三段划分. 建造界面是玩家看得最久的界面,
   *    换装功能落地之前, 人得先在这里站对了.
   * 3. 主页背景里的 旁白人物.
   *
   * 站位要同时满足两个相机: 车库视角 (左后方俯视) 与 主页视角 (前侧近景).
   * 两个视角的屏幕右方向都大致指向 世界 +X 偏 +Z, 于是人站在车的右侧偏前,
   * 两种视角下都在画面右半边, 不会挡车.
   */
  _buildPilot() {
    this.pilot = createCharacter('default');
    /*
     * 站位: 车的右侧, 略靠前.
     *
     * 一段换位史, 免得以后重犯:
     * - 车侧后方: 被车架整个挡住, 截图里找不到人.
     * - 车头前方偏左 (旧机位): 旧相机在车的左前方, 于是人在画面正中偏右,
     *   和右侧菜单抢位置.
     * - 现在的封面机位在车头右前方, 屏幕右方向约是 (0.8, -0.6),
     *   于是人放在 (2.45, 1.15) 正好落在画面右侧, 与参考图一致:
     *   车占左三分之二, 人站在车侧.
     *
     * 朝向: 面向相机偏一点, 于是四分之三侧面, 眼睛与正面配色都看得见 ——
     * 封面要交代 这是谁, 纯侧脸与纯背影都做不到.
     */
    this.pilot.position.set(3.0, -CELL / 2, 0.4);
    this.pilot.rotation.y = 0.45;
    if (this.pilotContact) {
      this.pilotContact.position.set(this.pilot.position.x, -CELL / 2 + 0.005, this.pilot.position.z);
    }
    /*
     * 待机动作挂在人身上, 由 render 每帧推进.
     * 默认关着: 建造界面里的人就应当站着当比例尺, 只有主页才让他松下来.
     */
    this.pilotIdle = createPilotIdle(this.pilot);
    this._idleOn = false;
    this._idleT = 0;
    this.scene.add(this.pilot);
  }

  setBlueprint(bp) {
    this.bp = bp;
    this.rebuild();
  }

  setActivePart(kind) {
    this.activePart = kind;
    /* 换零件不自动清朝向: 玩家连放几门同向炮时, 转一次就够了 */
    this._syncHoverShape();
    this._notifyRot();
  }

  /*
   * 进入放置态.
   *
   * 由左侧零件面板调用: 点一次零件 = 进入放置态, 鼠标指哪放哪.
   * 放置成功后自动回到编辑态, 见 _placeAtHover.
   */
  beginPlace(kind) {
    if (kind) this.activePart = kind;
    this._syncHoverShape();
    this._notifyRot();
    this._setMode('place');
    this._clearSelection();
  }

  _setMode(next) {
    if (this.mode === next) return;
    this.mode = next;
    if (next === 'edit') {
      /* 编辑态没有悬停预览块, 那个蓝框只在放置态出现 */
      this.hoverMesh.visible = false;
    }
    if (this.onModeChange) this.onModeChange(this.mode);
  }

  /*
   * 选中一个格. 只有编辑态会选中, 放置态点方块仍然是 继续放置.
   * 选中之后 R 转的是这一块的朝向, 不再是 下一个零件的朝向.
   */
  selectAt(x, y, z) {
    const c = this.bp ? cellAt(this.bp, x, y, z) : null;
    if (!c) {
      this._clearSelection();
      return null;
    }
    this.selected = { x, y, z };
    this._moveSelBox(x, y, z);
    if (this.onSelect) this.onSelect(c, this.selected);
    return c;
  }

  _clearSelection() {
    this.selected = null;
    this.selBox.visible = false;
    if (this.onSelect) this.onSelect(null, null);
  }

  _moveSelBox(x, y, z) {
    this.selBox.position.set(x * CELL, y * CELL, z * CELL);
    this.selBox.visible = true;
  }

  /* 选中的那一块. 每次读都从蓝图拿, 于是 删掉/改过 之后不会拿到旧对象 */
  selectedCell() {
    if (!this.selected || !this.bp) return null;
    return cellAt(this.bp, this.selected.x, this.selected.y, this.selected.z) || null;
  }

  /* ---------- 动力组配对 ---------- */

  /*
   * 配对态.
   *
   * 交互只有一句话: 点 配对, 再点 一个能配的方块. 两条硬规则:
   * - 从引擎出发只能点 动力组物品, 从物品出发只能点 引擎;
   * - 配对期间 不参与配对 的方块变透明且点不中 —— 否则玩家会在车里
   *   一通乱点, 点中装甲就取消选中, 半天配不上.
   *
   * 为什么不用拖拽: 这是一个 三维等轴 视角, 拖一条线要处理 起点遮挡/落点吸附/
   * 中途取消三件事, 而 点两下 已经把同样的事说清楚了.
   */
  pairSourceCell() {
    if (!this.pairFrom || !this.bp) return null;
    return cellAt(this.bp, this.pairFrom.x, this.pairFrom.y, this.pairFrom.z) || null;
  }

  /*
   * 这一格能不能作为配对的起点: 引擎, 动力组物品, 制弹机, 一门炮,
   * 或者 一节履带 (整条履带算一件, 点哪一节都一样).
   */
  canPair(kind) {
    return (
      !!PARTS[kind] &&
      (kind === 'engine' || isPowerKind(kind) || isAmmoMaker(kind) || isGunKind(kind) || isTrackKind(kind))
    );
  }

  /*
   * 进入配对态.
   *
   * mode 必须由调用方给清: 'power' 是 挂引擎 (红线), 'feed' 是 接制弹机 (蓝线).
   *
   * 为什么要把这一条拆成参数:
   * 炮这一类零件同时属于 动力组 与 供弹线 —— 它既要挂引擎才响,
   * 又要接制弹机才补弹. 旧版用 一个按钮 同时表达两件事, 结果
   * 面板上写着 配对制弹机, 实际点下去配的却是引擎 (判定顺序把 动力 放在前面),
   * 而 制弹机 又因为自动就近配对 在别的炮上凭空出现.
   * 现在两条线各有一个入口, 文案与实际行为不可能再对不上.
   *
   * mode 不传时按选中的那一件自己选线 (见 power.pairLineFor): 制弹机走供弹线,
   * 其余走动力线. 按钮不再替它写死某一条, 否则 选中制弹机 会进动力线,
   * 点哪门炮都判不中.
   */
  beginPair(mode) {
    const sel = this.selectedCell();
    if (!sel || !this.canPair(sel.kind)) return false;
    if (sel.kind === 'engine' && !sel.eid) return false;
    const line = mode === undefined ? pairLineFor(sel.kind) : mode;
    this.pairMode = line === 'feed' ? 'feed' : 'power';
    this.pairFrom = { x: sel.x, y: sel.y, z: sel.z };
    this._setMode('edit');
    /*
     * 配对时把镜头拉到三分之四视角.
     *
     * 车库默认是俯视, 俯视下 炮口朝向 与 引擎位置 全叠在一起, 玩家很难
     * 分清 我点的是引擎还是旁边那块装甲. 三分之四视角下 高度差 与 朝向
     * 都读得出来, 而这一步本来就只在配对时发生, 退出时再拉回俯视.
     */
    this.setView('garage', { animate: true });
    this.rebuild();
    if (this.onPairChange) this.onPairChange(this.pairSourceCell());
    return true;
  }

  cancelPair() {
    if (!this.pairFrom) return false;
    this.pairFrom = null;
    this.rebuild();
    this.setView('car', { animate: true });
    if (this.onPairChange) this.onPairChange(null);
    return true;
  }

  /* 从配对态出发, 点中一格: 成功就把两件接上, 并选中 新接的那一件 */
  pairTo(x, y, z) {
    const from = this.pairSourceCell();
    const to = cellAt(this.bp, x, y, z);
    if (!from || !to) {
      this.cancelPair();
      return false;
    }
    let ok = false;
    if (this.pairMode === 'feed') {
      /* 供弹线: 从制弹机点炮, 或者从炮点制弹机, 两个方向是同一件事 */
      if (isAmmoMaker(from.kind) && isGunKind(to.kind)) ok = bindGun(from, to);
      else if (isGunKind(from.kind) && isAmmoMaker(to.kind)) ok = bindGun(to, from);
    } else {
      /*
       * 动力线: 引擎 ↔ 动力组物品, 引擎 ↔ 履带条, 与供弹线互不相干.
       * 履带整条只占一个名额, 于是点其中一节就是点整条.
       */
      if (from.kind === 'engine') {
        if (isTrackKind(to.kind)) {
          const belt = beltOf(this.bp, to);
          ok = belt ? bindBelt(belt, from) : false;
        } else ok = bindPower(to, from);
      } else if (to.kind === 'engine') {
        if (isTrackKind(from.kind)) {
          const belt = beltOf(this.bp, from);
          ok = belt ? bindBelt(belt, to) : false;
        } else ok = bindPower(from, to);
      }
    }
    this.pairFrom = null;
    this.pairMode = 'power';
    this.rebuild();
    this.setView('car', { animate: true });
    this.selectAt(x, y, z);
    if (this.onPairChange) this.onPairChange(null);
    if (this.onBindChange) this.onBindChange(ok);
    return ok;
  }

  /* 面板上的 取消配对: 把选中的那一件从引擎 (或从它喂的炮) 上摘下来 */
  unbindSelected() {
    const sel = this.selectedCell();
    if (!sel) return false;
    let ok = false;
    if (isAmmoMaker(sel.kind)) ok = unbindGun(sel);
    /*
     * 选中的是一门炮: 两条线都要断.
     * 它可能既接着制弹机, 又挂在某台引擎上 —— 只断一条会留下
     * 一条 面板上还写着已配对 的线, 玩家点两下取消才干净.
     */
    else if (isGunKind(sel.kind)) {
      const a = unbindGunTarget(this.bp, sel) > 0;
      const b = unbindPower(sel);
      ok = a || b;
    } else if (isTrackKind(sel.kind)) {
      /* 履带: 整条一起摘, 只摘一节会留下一半挂着一半没挂的同一条 */
      const belt = beltOf(this.bp, sel);
      ok = belt ? unbindBelt(belt) : false;
    } else ok = unbindPower(sel);
    if (ok) {
      this.rebuild();
      if (this.onSelect) this.onSelect(cellAt(this.bp, sel.x, sel.y, sel.z), this.selected);
      if (this.onBindChange) this.onBindChange(true);
    }
    return ok;
  }

  /* 鼠标悬停的这一格 现在能不能被配对点中 */
  _pairTargetOk(cell) {
    const from = this.pairSourceCell();
    if (!from || !cell) return false;
    if (this.pairMode === 'feed') {
      if (isAmmoMaker(from.kind)) return isGunKind(cell.kind);
      if (isGunKind(from.kind)) return isAmmoMaker(cell.kind);
      return false;
    }
    if (from.kind === 'engine') return isPowerKind(cell.kind) || isTrackKind(cell.kind);
    if (isPowerKind(from.kind)) return cell.kind === 'engine';
    if (isTrackKind(from.kind)) return cell.kind === 'engine';
    return false;
  }

  /*
   * 画线.
   *
   * 数据从蓝图现算, 不维护 谁连着谁 的缓存 —— 缓存一定会在 删块/拆车/载入预设
   * 这三条路径上与蓝图不同步, 而这里最多十来条线, 每次重算只要几微秒.
   *
   * 两条线分开画: 红的是 动力组 (谁管点火), 蓝的是 供弹线 (谁管补弹).
   */
  _updatePairLines() {
    const pts = [];
    const gunPts = [];
    const pushTo = (list, a, b) => {
      list.push(a.x * CELL, a.y * CELL, a.z * CELL);
      list.push(b.x * CELL, b.y * CELL, b.z * CELL);
    };
    /* 把一格现有的两组接线都画出来 */
    const drawCell = (c) => {
      if (!c) return;
      if (c.kind === 'engine' && c.eid) {
        for (const o of boundTo(this.bp, c.eid)) pushTo(pts, c, o);
        /* 挂在这台引擎上的履带条: 一条只画一根线, 从锚点出发 */
        for (const b of trackBelts(this.bp)) {
          if (b.bind === c.eid) pushTo(pts, c, b.anchor);
        }
      } else if (isPowerKind(c.kind) && c.bind) {
        const e = engineByEid(this.bp, c.bind);
        if (e) pushTo(pts, c, e);
      } else if (isTrackKind(c.kind) && c.bind) {
        const e = engineByEid(this.bp, c.bind);
        const belt = beltOf(this.bp, c);
        if (e) pushTo(pts, belt ? belt.anchor : c, e);
      }
      /* 制弹机: 它喂的那门炮. 炮: 所有喂它的机器 */
      if (isAmmoMaker(c.kind)) {
        const g = gunOf(this.bp, c);
        if (g) pushTo(gunPts, c, g);
      } else if (isGunKind(c.kind)) {
        for (const m of makersFeeding(this.bp, c)) pushTo(gunPts, c, m);
      }
    };

    drawCell(this.selectedCell());
    /* 配对态里也把 出发那一格 现有的接线画出来, 于是能看出 它已经连着谁 */
    const from = this.pairSourceCell();
    if (from) drawCell(from);

    const apply = (line, list) => {
      const geo = line.geometry;
      geo.setAttribute('position', new THREE.Float32BufferAttribute(list, 3));
      geo.computeBoundingSphere();
      line.visible = list.length > 0;
    };
    apply(this.pairLines, pts);
    apply(this.gunLines, gunPts);
  }

  /*
   * R 键旋转.
   *
   * 编辑态且选中了带朝向的零件 → 改这一块的朝向并立即重建;
   * 否则改的是 下一个要放的零件 的朝向. 两件事共用一个键, 判据是 有没有选中,
   * 于是玩家不需要记两个键.
   */
  rotateActive() {
    const sel = this.selectedCell();
    if (this.mode === 'edit' && sel && PLAYER_ROTATABLE.has(sel.kind)) {
      sel.rot = ((sel.rot || 0) + 1) % 4;
      this.rebuild();
      if (this.onSelect) this.onSelect(sel, this.selected);
      return;
    }
    if (this.mode !== 'place') return;
    if (!PLAYER_ROTATABLE.has(this.activePart)) return;
    this.activeRot = (this.activeRot + 1) % 4;
    this._syncHoverShape();
    this._notifyRot();
  }

  /*
   * 改选中那一格车轮的尺寸.
   *
   * 尺寸是 这一格 的属性, 所以它必须是 选中 之后的操作, 与 转动 并列;
   * 而不是在零件面板里再分三档 —— 那样又回到六个几乎一样的图标.
   */
  /* 改选中那一格的颜色. 只有带 flagColors 的零件会成功 */
  setSelectedColor(color) {
    const sel = this.selectedCell();
    if (!sel || !this.selected) return false;
    if (!setCellColor(this.bp, sel.x, sel.y, sel.z, color)) return false;
    this.rebuild();
    if (this.onSelect) {
      this.onSelect(cellAt(this.bp, sel.x, sel.y, sel.z), this.selected);
    }
    return true;
  }

  setSelectedWheelSize(size) {
    const sel = this.selectedCell();
    if (!sel || !this.selected) return false;
    if (!setWheelSize(this.bp, sel.x, sel.y, sel.z, size)) return false;
    this.rebuild();
    if (this.onSelect) {
      this.onSelect(cellAt(this.bp, sel.x, sel.y, sel.z), this.selected);
    }
    return true;
  }

  _notifyRot() {
    if (this.onRotChange) {
      this.onRotChange(this.activePart, this.activeRot);
    }
  }

  /*
   * 悬停预览要长得像即将放下的东西: 轮子是一根躺着的圆柱, 方块是方块.
   * 轮子还按三档尺寸给出真实大小, 于是玩家在放下去之前就知道它有多高.
   * 带朝向的零件直接换真模型, 只转 Y 轴 —— 一个光秃秃的方框表达不了 炮口朝哪.
   */
  _syncHoverShape() {
    const part = PARTS[this.activePart];
    if (!part) return;
    if (this._hoverModel) {
      this.hoverMesh.remove(this._hoverModel);
      this._hoverModel = null;
    }
    if (part.wheel) {
      this.hoverMesh.geometry = this._wheelGeo(this.activeSize);
      this.hoverMesh.rotation.y = 0;
    } else if (PLAYER_ROTATABLE.has(this.activePart)) {
      /* 炮与铁刺: 预览就是真模型, 转到当前朝向 */
      this.hoverMesh.geometry = new THREE.BoxGeometry(CELL * 1.04, CELL * 1.04, CELL * 1.04);
      const model = createBlockObject(this.activePart, part.color, CELL, CELL, CELL, this.activeRot);
      /* 预览模型压暗一点, 与正式放置区分开 */
      for (const m of model.userData.tintMats || []) {
        m.transparent = true;
        m.opacity = 0.75;
      }
      this.hoverMesh.add(model);
      this._hoverModel = model;
    } else {
      this.hoverMesh.geometry = new THREE.BoxGeometry(CELL * 1.04, CELL * 1.04, CELL * 1.04);
      this.hoverMesh.rotation.y = 0;
    }
  }

  /*
   * 开关鼠标接管. 关掉时同时清掉拖动状态与悬浮框,
   * 避免切回建造时残留一个旧位置的预览块.
   */
  setEnabled(on) {
    this.enabled = !!on;
    if (!this.enabled) {
      this._drag = null;
      this._hover = null;
      this._onCell = null;
      this.hoverMesh.visible = false;
      this.selBox.visible = false;
    }
  }

  /*
   * 全量重建显示对象.
   * 格数在两百以内, 全量重建比增量维护简单得多, 而且不会有残留节点.
   * 几何与材质都是共享的, 所以重建本身几乎不产生开销.
   */
  rebuild() {
    /*
     * 座椅先长出来, 再画车.
     *
     * 放在这里而不是放在 setBlueprint: 放置与删除都会走 rebuild,
     * 于是 从空地开始堆第一块零件 的那一刻就有椅子, 而 把椅子脚下的方块
     * 拆掉 之后它会自己挪到新车顶上 —— 玩家永远不会看到一把悬空的椅子,
     * 也永远不会遇到 没有座椅所以不能试驾 这种无解状态.
     */
    ensureSeat(this.bp);

    /*
     * 每块方块的身体材质是独立的一份, 因为受损要单独变色.
     * 重建时不释放就等于每次放置零件都漏掉几十份材质.
     */
    for (const [, obj] of this.meshes) {
      this.holder.remove(obj.mesh);
      for (const m of obj.mats) m.dispose();
    }
    this.meshes.clear();
    /* 链轨是整条一份, 不在 meshes 里: 自己摘, 几何与材质都是缓存的不释放 */
    for (const loop of this.beltLoops) this.holder.remove(loop);
    this.beltLoops.length = 0;
    /* 旗面跟着方块一起重建, 旧引用必须丢掉, 否则风会吹进已移除的几何里 */
    this.cloths.length = 0;

    if (!this.bp) {
      this.hoverMesh.visible = false;
      this.comMark.visible = false;
      return;
    }

    /*
     * 履带分组.
     *
     * 与场上同一套规则 (power.trackBelts): 相邻同尺寸算一条.
     * 预先算一遍, 循环里只查表 —— 每条履带最多十来节, 但重建一次要问
     * 每一节的每一侧, 现算分组会把这件小事变成几十次 BFS.
     *
     * 一字排开的一条再单独算出链轨: 方向, 跨度, 中心. 整条只画一圈,
     * 于是中间不会留下 一圈套一圈 的轮胎轮廓.
     */
    const beltIdOf = new Map();
    const loopOfCell = new Map();
    for (const b of trackBelts(this.bp)) {
      for (const m of b.cells) beltIdOf.set(`${m.x},${m.y},${m.z}`, b.id);
      const loop = beltLoopOf(b);
      if (!loop) continue;
      for (const m of b.cells) loopOfCell.set(`${m.x},${m.y},${m.z}`, loop);
    }

    for (const c of this.bp.values()) {
      const part = PARTS[c.kind];
      if (!part) continue;

      /*
       * 配对态里, 不参与配对的方块变幽灵.
       *
       * 判定只问一句: 从 出发点 看去, 这一格 是不是可以配的那一类.
       * 出发的那一格自己也要保持实体, 否则玩家点完 配对 会以为车飞了.
       */
      const from = this.pairSourceCell();
      let ghost = false;
      if (from) {
        const isSource = from.x === c.x && from.y === c.y && from.z === c.z;
        /* 能不能配 由 _pairTargetOk 一处说了算: 幽灵与点中判定不可能对不上 */
        ghost = !this._pairTargetOk(c) && !isSource;
      }

      /*
       * 场上长什么样, 建造界面就长什么样: 两处都走 models.js 同一套模型,
       * 否则玩家在车库里看到的车和开出去的车会是两台.
       */
      let mesh;
      /*
       * 车轮的竖向落位.
       *
       * 车轮格在蓝图里只是一个格坐标, 但车轮本身是挂在悬挂下端的:
       * 轮心在 硬点减悬挂静止长度 的位置, 于是轮底离格心 0.86 米.
       *
       * 之前这里直接把轮子摆在格心, 轮底只比格心低一个半径 ——
       * 而整车高度又是按 轮底在 0.86 米 算的, 于是整台车被凭空抬高半米,
       * 在车库里看就是 悬在地板上. 场上一直是按悬挂下垂画的, 两处不一致.
       */
      let yOffset = 0;
      if (part.wheel) {
        /* 尺寸是这一格的属性, 不是零件的属性 */
        const S = WHEEL_SIZES[c.size || part.defaultSize] || WHEEL_SIZES.s;
        /*
         * 并进一条履带的轮子降为负重轮: 半径收小, 不出轮胎圈.
         * 一格 0.5 米, 中号胎径却有 0.88 米, 四节并排时逐只画整轮就是
         * 四只互相穿插的圈 —— 胎面交给整条链轨去画, 这里只留轮毂盘.
         */
        const belt = part.track ? loopOfCell.get(`${c.x},${c.y},${c.z}`) : null;
        const radius = belt ? beltWheelRadius(S.radius) : S.radius;
        const width = part.track ? S.width * (belt ? 1 : 1.75) : S.width;
        mesh = createWheelMesh(
          radius,
          width,
          part.track ? 0x2a2f35 : part.steer ? RIM_COLORS.steer : RIM_COLORS.drive,
          !belt
        );
        yOffset = S.hardPointY - S.suspensionRestLength - (belt ? beltWheelDrop(S.radius, radius) : 0);
      } else {
        /* 旗帜的每一格有自己的颜色, 方块按这一格的颜色建 */
        mesh = createBlockObject(c.kind, c.color || part.color, CELL, CELL, CELL, c.rot || 0);
      }

      /*
       * 履带带面: 退回逐节的一段, 只给画不出闭合链轨的那些履带用
       * (L 形 / 竖直叠放 / 只有单独一节).
       *
       * 只往 +X 与 +Z 画, 一条缝只画一次. 带面做成 轮子 的子节点, 于是
       * 配对幽灵化 / 选中高亮 / 删除重建 都跟着这一格走, 不需要单独维护.
       */
      if (part.track && !loopOfCell.has(`${c.x},${c.y},${c.z}`)) {
        const S = WHEEL_SIZES[c.size || part.defaultSize] || WHEEL_SIZES.s;
        const id = beltIdOf.get(`${c.x},${c.y},${c.z}`);
        for (const d of [[1, 0], [0, 1]]) {
          const nb = this.bp.get(`${c.x + d[0]},${c.y},${c.z + d[1]}`);
          if (!nb || nb.kind !== 'track') continue;
          if (beltIdOf.get(`${nb.x},${nb.y},${nb.z}`) !== id) continue;
          /* 邻节也并进了链轨, 就不要在这条缝上再压一块板 */
          if (loopOfCell.has(`${nb.x},${nb.y},${nb.z}`)) continue;
          const band = createTrackBand(S.radius, S.width, CELL);
          band.position.set(d[0] * CELL * 0.5, 0, d[1] * CELL * 0.5);
          if (d[0]) band.rotation.y = Math.PI / 2;
          mesh.add(band);
        }
      }
      mesh.position.set(c.x * CELL, c.y * CELL + yOffset, c.z * CELL);
      mesh.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });

      /* 轮毂与炮管都是子节点, 射线递归命中后要能从它找回格坐标 */
      const cell = { x: c.x, y: c.y, z: c.z };
      mesh.userData.cell = cell;
      mesh.traverse((o) => {
        o.userData.cell = cell;
      });

      this.holder.add(mesh);
      if (ghost) {
        mesh.traverse((o) => {
          if (!o.isMesh) return;
          o.material = this.ghostMat;
          o.castShadow = false;
          o.receiveShadow = false;
        });
      }
      this.meshes.set(`${c.x},${c.y},${c.z}`, {
        mesh,
        mats: mesh.userData.tintMats || [],
        ghost,
      });
      /* 幽灵方块是配对预览, 不是车上的旗: 不进场, 也就不给风 */
      if (!ghost && mesh.userData.cloth) this.cloths.push(mesh.userData.cloth);
    }

    /*
     * 一条履带一圈链轨.
     *
     * 链轨不属于某一格: 它绕着整排履带轮一圈, 跨了好几个格. 于是挂在
     * holder 上, 单独记账, 重建时先摘掉; 也不参与拾取 (点履带仍然命中
     * 它下面那只轮子, 选中与删除照旧按格走).
     */
    const drawn = new Set();
    for (const [, loop] of loopOfCell) {
      if (drawn.has(loop)) continue;
      drawn.add(loop);
      const S = WHEEL_SIZES[loop.size] || WHEEL_SIZES.m;
      const mesh = createTrackLoop(S.radius, S.width, loop.span);
      mesh.position.set(loop.cx, loop.cy + S.hardPointY - S.suspensionRestLength, loop.cz);
      if (loop.axis === 'x') mesh.rotation.y = Math.PI / 2;
      /* 整条都处于配对幽灵态时, 链轨也跟着半透明 */
      const allGhost = loop.keys.every((k) => this.meshes.get(k) && this.meshes.get(k).ghost);
      mesh.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = !allGhost;
        o.receiveShadow = !allGhost;
        o.raycast = () => {};
        if (allGhost) o.material = this.ghostMat;
      });
      this.holder.add(mesh);
      this.beltLoops.push(mesh);
    }

    /* 轮底落到地网格上: 地面在 -CELL/2, 轮底在 analyze 给出的 ground */
    const info = analyze(this.bp);
    this.stage.position.y = -CELL / 2 - info.ground;

    /*
     * 车底那团接影.
     *
     * 平行光的投影落在车轮外侧, 轮子正下方反而是亮的 ——
     * 低机位看过去, 车就像浮在地板上. 这层贴地的软阴影补的就是这一步接触,
     * 大小按车体包围盒给, 于是换一台更长更宽的车也贴得住.
     */
    if (this.contact) {
      const w = Math.max(0.9, (info.max.x - info.min.x) * CELL + 1.4);
      const d = Math.max(0.9, (info.max.z - info.min.z) * CELL + 1.4);
      const cx = ((info.min.x + info.max.x) / 2) * CELL;
      const cz = ((info.min.z + info.max.z) / 2) * CELL;
      this.contact.position.set(cx, -CELL / 2 + 0.006, cz);
      this.contact.scale.set(w, d, 1);
      this.contact.visible = this.bp.size > 0;
    }

    /*
     * 射线工作面跟着 stage 走, 落在 放置层方块的中心高度 (stage 内 y=0).
     * 工作面与方块层必须同一高度: 相机是斜着看的, 工作面每低 0.6 米,
     * 交点就往远处偏出约两个格 —— 这就是以前 放下去的块不在鼠标底下 的原因.
     * plane 的 constant = -distance, 水平面 y=h 时 constant = -h.
     */
    this.plane.constant = -this.stage.position.y;

    this._updateCom();
    /* 红线要在重建之后重画: 方块可能刚被删掉, 接线也可能刚变过 */
    this._updatePairLines();

    /* 重建之后选中框要跟着走: 选中的格可能被删掉, 也可能改了朝向 */
    if (this.selected && cellAt(this.bp, this.selected.x, this.selected.y, this.selected.z)) {
      this._moveSelBox(this.selected.x, this.selected.y, this.selected.z);
    } else {
      this.selected = null;
      this.selBox.visible = false;
      if (this.onSelect) this.onSelect(null, null);
    }

    if (this.onChange) {
      this.onChange(validate(this.bp));
    }
  }

  /* 三种轮径各一份几何, 建造界面里直接看出大小差别 */
  _wheelGeo(size) {
    const key = WHEEL_SIZES[size] ? size : 's';
    let g = this.wheelGeos.get(key);
    if (!g) {
      const S = WHEEL_SIZES[key];
      g = new THREE.CylinderGeometry(S.radius, S.radius, S.width, 20);
      g.rotateZ(Math.PI / 2);
      this.wheelGeos.set(key, g);
    }
    return g;
  }

  _updateCom() {
    const a = analyze(this.bp);
    if (a.count === 0) {
      this.comMark.visible = false;
      return;
    }
    this.comMark.visible = true;
    this.comMark.position.set(a.com.x, a.com.y, a.com.z);
  }

  _bindEvents() {
    const canvas = this.canvas;

    canvas.addEventListener('mousemove', (e) => {
      if (!this.enabled) return;
      if (this._drag) {
        const dx = e.clientX - this._drag.x;
        const dy = e.clientY - this._drag.y;
        if (Math.abs(dx) > DRAG_THRESHOLD || Math.abs(dy) > DRAG_THRESHOLD) {
          this._drag.moved = true;
        }
        if (this._drag.moved) {
          /* 玩家自己动手转视角了, 正在跑的运镜立刻让位, 否则手一停镜头又飘回去 */
          this._camTween = null;
          this.orbit.theta -= e.movementX * 0.008;
          this.orbit.phi = clamp(this.orbit.phi - e.movementY * 0.006, 0.28, 1.44);
          this._updateCamera();
          this.hoverMesh.visible = false;
          return;
        }
      }
      this._updateHover(e.clientX, e.clientY);
    });

    /*
     * R 旋转, Delete 删除选中块, Esc 退出放置态并取消选中.
     * enabled 已经把模式区分开了 (只有建造模式会开着接管),
     * 驾驶侧不再有 R 键功能, 互不打扰.
     */
    this._onKey = (e) => {
      if (!this.enabled) return;
      if (e.code === 'KeyR' && !e.repeat) {
        e.preventDefault();
        this.rotateActive();
        return;
      }
      if ((e.code === 'Delete' || e.code === 'Backspace') && !e.repeat) {
        if (this.selectedCell()) {
          e.preventDefault();
          this.removeSelected();
        }
        return;
      }
      if (e.code === 'Escape') {
        /* 配对态先退配对: 一次 Esc 只做一件事, 不要连带把选中也清掉 */
        if (this.pairFrom) {
          this.cancelPair();
          return;
        }
        this._setMode('edit');
        this._clearSelection();
      }
    };
    window.addEventListener('keydown', this._onKey);

    canvas.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      if (e.button === 2) {
        this._drag = { x: e.clientX, y: e.clientY, moved: false };
        e.preventDefault();
      }
    });

    canvas.addEventListener('mouseup', (e) => {
      if (!this.enabled) return;

      if (e.button === 2) {
        const d = this._drag;
        this._drag = null;
        /* 右键没拖动 = 删除鼠标下的那一块. 放置态与编辑态都可用,
         * 但只删 真的存在 的格, 不会因为手滑在空地上 删 出一个洞 */
        if (d && !d.moved) {
          this._deleteAtHover();
        }
        return;
      }

      if (e.button === 0) {
        this._updateHover(e.clientX, e.clientY);
        /*
         * 配对态优先: 左键在配对态里不是 选中, 是 选目标.
         * 点空处等于取消配对 —— 这是最自然的退出方式, 与 Esc 等价.
         */
        if (this.pairFrom) {
          const c = this._onCell;
          if (c) this.pairTo(c.x, c.y, c.z);
          else this.cancelPair();
          return;
        }
        if (this.mode === 'place') {
          /* 放置态: 点哪放哪, 放成功后自动回到编辑态 */
          this._placeAtHover();
        } else {
          /* 编辑态: 点方块 = 选中, 点空地 = 取消选中.
           * Shift 左键保留为 删除, 给习惯左手与鼠标没有右键的人一条路 */
          if (e.shiftKey) this._deleteAtHover();
          else this._selectAtHover();
        }
      }
    });

    canvas.addEventListener('contextmenu', (e) => {
      if (this.enabled) e.preventDefault();
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.enabled) return;
        this._camTween = null;
        this.orbit.radius = clamp(this.orbit.radius + e.deltaY * 0.008, 4, 24);
        this._updateCamera();
        e.preventDefault();
      },
      { passive: false }
    );
  }

  /*
   * 鼠标位置解析.
   *
   * 两种状态对 鼠标底下是什么 的关心完全相反:
   * - 编辑态要的是 打中了哪一块, 因为左键是 选中. 于是 _hover 记的就是命中格本身;
   * - 放置态要的是 该往哪一格长, 于是按命中面的法线外推一格 (Minecraft 式放置).
   * 把两者塞进同一个 _hover 会让 选中 永远选中隔壁那块, 所以分开记.
   */
  _updateHover(clientX, clientY) {
    if (!this.bp) return;

    const rect = this.canvas.getBoundingClientRect();
    this._ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(this._ndc, this.camera);

    const targets = [];
    for (const [, obj] of this.meshes) {
      /* 配对态里的幽灵块点不中: 否则点装甲会取消选中, 半天配不上 */
      if (!obj.ghost) targets.push(obj.mesh);
    }
    /* 递归: 轮毂与边框都是子节点, 只测父节点会点不中轮子 */
    const hits = this.raycaster.intersectObjects(targets, true);

    /* 鼠标正指着的方块格, 不受状态影响. 编辑态的选中与右键删除都用它 */
    let onCell = null;

    if (hits.length > 0) {
      const h = hits[0];
      const c = h.object.userData.cell || (h.object.parent && h.object.parent.userData.cell);
      if (!c) {
        this._hover = null;
        this._onCell = null;
        this.hoverMesh.visible = false;
        return;
      }
      onCell = c;

      if (this.mode === 'place') {
        /*
         * 命中面法线转到世界空间后取整, 得到 该往哪个方向贴着长 的格偏移.
         * 这是 Minecraft 式放置的核心: 不为高度另设工作面, 直接长出到邻格.
         */
        this._normal.copy(h.face.normal).transformDirection(h.object.matrixWorld);
        const nx = Math.round(this._normal.x);
        const ny = Math.round(this._normal.y);
        const nz = Math.round(this._normal.z);
        this._hover = { x: c.x + nx, y: c.y + ny, z: c.z + nz, hit: c };
      } else {
        this._hover = null;
      }
    } else if (this.raycaster.ray.intersectPlane(this.plane, this._hitPoint)) {
      const gx = Math.round(this._hitPoint.x / CELL);
      const gz = Math.round(this._hitPoint.z / CELL);
      /* 空地: 编辑态下 命中格 为空, 点下去就是取消选中 */
      onCell = null;
      this._hover = this.mode === 'place'
        ? { x: gx, y: 0, z: gz, hit: null }
        : null;
    } else {
      this._hover = null;
      onCell = null;
    }

    this._onCell = onCell;

    /*
     * 悬停预览块只在放置态出现.
     * 编辑态不画它 —— 一块悬在车旁边的蓝方块会让人以为 点下去会放东西,
     * 而编辑态点下去其实是选中. 编辑态的视觉提示由选中框承担.
     */
    if (this.mode !== 'place' || !this._hover) {
      this.hoverMesh.visible = false;
      return;
    }

    const occupied = cellAt(this.bp, this._hover.x, this._hover.y, this._hover.z);
    this.hoverMesh.position.set(
      this._hover.x * CELL,
      this._hover.y * CELL,
      this._hover.z * CELL
    );
    this.hoverMesh.material.color.setHex(occupied ? 0xc2544a : 0x3f9edb);
    this.hoverMesh.visible = true;
  }

  /*
   * 在指定格放一个当前选中的零件.
   * 单独成方法是给将来的撤销重做与预设载入留接口, 它们不经过鼠标.
   */
  placeAt(x, y, z) {
    if (!this.bp) return false;
    /* 网格是 24 米见方, 格坐标落在正负 8 以内, 车顶高最多 8 格 */
    if (Math.abs(x) > 8 || Math.abs(z) > 8 || y < 0 || y > 8) return false;
    if (cellAt(this.bp, x, y, z)) return false;
    if (!placeCell(this.bp, x, y, z, this.activePart, this.activeRot, this.activeSize)) return false;
    this.rebuild();
    return true;
  }

  removeAt(x, y, z) {
    if (!this.bp) return false;
    const cell = cellAt(this.bp, x, y, z);
    if (!cell) return false;
    /*
     * 座椅拆不掉.
     *
     * 它是人物的定位工具, 也是整车正方向的唯一事实源: 没有它, 人没地方坐、
     * 输入坐标系也失去基准. 于是它不是 零件, 而是 车的一部分 ——
     * 位置由 ensureSeat 自动决定, 唯一的出路是 拆掉它脚下的方块 让它搬家.
     */
    if (cell.kind === 'seat') {
      if (this.onNotice) this.onNotice('座椅是固定的, 拆不掉');
      return false;
    }
    /*
     * 删引擎 = 把它身上挂的动力组物品全部解绑.
     * 不做的话那些炮会指向一个不存在的编号: 既不亮也不响,
     * 玩家只能看到一门 明明装着却怎么都不动 的炮.
     */
    if (cell.kind === 'engine' && cell.eid) unbindEngine(this.bp, cell.eid);
    if (!removeCell(this.bp, x, y, z)) return false;
    if (this.pairFrom && this.pairFrom.x === x && this.pairFrom.y === y && this.pairFrom.z === z) {
      this.pairFrom = null;
    }
    this.rebuild();
    return true;
  }

  /*
   * 放置. 只在放置态有效.
   *
   * 放成功之后立刻回到编辑态 —— 这是用户要的行为:
   * 点一次左侧零件 = 进入放置态, 放完一块就自动退回编辑态.
   * 连续铺很多块同种零件的场景下这确实多一次点击, 但换来的是
   * 鼠标的默认语义永远是 选中/编辑, 而不是 上次选过的零件 顺手放得到处都是.
   */
  _placeAtHover() {
    if (!this._hover) return;
    if (this.placeAt(this._hover.x, this._hover.y, this._hover.z)) {
      this._setMode('edit');
      /* 刚放下的那块直接选中, 于是 放完就能按 R 转 或者按 Delete 撤 */
      this.selectAt(this._hover.x, this._hover.y, this._hover.z);
    }
  }

  /* 右键删除: 删鼠标正指着的那一块, 不是外推的邻格 */
  _deleteAtHover() {
    const c = this._onCell;
    if (!c) return;
    const wasSelected =
      this.selected &&
      this.selected.x === c.x &&
      this.selected.y === c.y &&
      this.selected.z === c.z;
    this.removeAt(c.x, c.y, c.z);
    if (wasSelected) this._clearSelection();
  }

  /* 编辑态左键: 选中鼠标指着的那一块, 点在空地上则取消选中 */
  _selectAtHover() {
    const c = this._onCell;
    if (!c) {
      this._clearSelection();
      return;
    }
    this.selectAt(c.x, c.y, c.z);
  }

  /*
   * 删除当前选中的那一块, 供面板按钮与 Delete 键调用.
   *
   * 删引擎要多做一步: 把它身上挂的动力组物品全部解绑.
   * 不做的话那些炮会指向一个不存在的编号 —— 既不亮也不响,
   * 玩家只能看到一门 明明装着却怎么都不动 的炮.
   */
  removeSelected() {
    const sel = this.selected;
    if (!sel) return false;
    const ok = this.removeAt(sel.x, sel.y, sel.z);
    if (ok) this._clearSelection();
    return ok;
  }

  /*
   * 机位表.
   *
   * 人物机位要从 pilot 的实际位置推, 不写死坐标 ——
   * 人一旦为了构图挪了位置, 写死的机位就会对着空地.
   * 正前方 = 人的本地 +Z, 取 facing 而不是写死方向, 于是人转身机位也跟着转.
   */
  _viewOf(name) {
    if (name === 'home') return orbitFrom(VIEW_HOME.cam, VIEW_HOME.target, VIEW_HOME.fov);
    if (name === 'car') return orbitFrom(VIEW_CAR.cam, VIEW_CAR.target, VIEW_CAR.fov);
    if (name === 'pilot') {
      const p = this.pilot.position;
      /* 人的正面: 本地 +Z 经 rotation.y 旋转后的世界方向 */
      const a = this.pilot.rotation.y;
      const fx = Math.sin(a);
      const fz = Math.cos(a);
      /*
       * 1.9 米外拍全身, 配 36 度视场: 竖直能装下约 1.2 米, 人占七成高.
       * 站得比 1.5 米远, 是为了把 40 度以下的广角换成中焦 ——
       * 贴脸拍时头会被透视放大成一截, 换装要看的是比例而不是大头照.
       */
      const back = 2.7;
      /*
       * 相机要比注视点稍微偏一点 X, 于是人在画面偏右 ——
       * 皮肤面板是左侧抽屉, 把人摆在正中会被面板压住半边肩.
       */
      const side = 0.5;
      return orbitFrom(
        [p.x + fx * back - fz * 0.15, p.y + 0.62, p.z + fz * back + fx * 0.15],
        [p.x - fz * side, p.y + 0.46, p.z + fx * side],
        34
      );
    }
    return orbitFrom(VIEW_GARAGE.cam, VIEW_GARAGE.target, VIEW_GARAGE.fov);
  }

  /*
   * 切机位.
   *
   * animate 默认开着: 主页点 车辆界面/人物皮肤 时的那一下运镜不是装饰,
   * 它告诉玩家 背景里这台车/这个人 就是接下来要改的东西.
   * 直接跳过去会让人以为换了个场景, 而运镜把两屏连成同一处空间.
   *
   * duration 秒. 0.85 秒是反复试出来的: 再快看不出运动方向, 再慢点完菜单还得等它.
   */
  setView(name, opt = {}) {
    const to = this._viewOf(name);
    const animate = opt.animate !== false;
    const duration = opt.duration === undefined ? 0.85 : opt.duration;

    /*
     * 风跟着机位走.
     *
     * 只有封面 (home) 有风: 那里是 站在外面看自己的车; 一旦点进车辆界面
     * 或人物特写, 就是 在车库里摆弄零件, 停风并让旗面立刻回到直的.
     * 停风放在这里而不是 setEnabled: 面板开关也会换机位, 那不算进车库.
     */
    this._view = name;
    this.setWind(name === 'home');

    /*
     * 地面辅助标记跟着机位走.
     *
     * 车头箭头与中轴线是给拼装用的, 贴近地面拍封面时它们会横在前景
     * 变成画面里最抢眼的东西 —— 那是施工标记, 不是车的一部分.
     * 车库与俯视要它们 (玩家得知道哪边是车头), 封面与人物特写不要.
     */
    this.setGuides(name === 'car' || name === 'garage');
    /*
     * 俯视时收起人物: 从正上方看, 人只是一个圆肩色块, 既当不了比例尺
     * 也挡着右侧车架. 封面与人物特写当然要留着 —— 那正是它的用处.
     */
    if (this.pilot) this.pilot.visible = name !== 'car';

    /*
     * 起跳前先把 fov 对齐到当前值.
     *
     * this.fov 只在 _updateCamera 里跟着 orbit.fov 走, 所以这里得保证
     * 两者一致, 否则玩家手动缩放之后切换机位会看到焦距突然一跳.
     */
    this.orbit.fov = this.camera.fov;

    if (!animate || duration <= 0) {
      this._camTween = null;
      this.orbit.theta = to.theta;
      this.orbit.phi = to.phi;
      this.orbit.radius = to.radius;
      this.orbit.fov = to.fov;
      this.orbit.target.copy(to.target);
      this._updateCamera();
      return;
    }

    this._camTween = {
      from: {
        theta: this.orbit.theta,
        phi: this.orbit.phi,
        radius: this.orbit.radius,
        fov: this.orbit.fov,
        target: this.orbit.target.clone(),
      },
      to,
      start: performance.now(),
      dur: duration * 1000,
    };
  }

  /*
   * 地面辅助标记的显隐.
   *
   * 只藏 网格 / 中轴线 / 车头箭头 三样. 地板本身要留着 ——
   * 它接阴影, 抽掉的话车会浮在空中.
   */
  setGuides(on) {
    if (!this._guides) return;
    for (const g of this._guides) g.visible = on;
  }

  /* 每帧推进运镜. 由 render 调用, 于是主页与车库两种模式都不用各自记得这件事 */
  stepCamera() {
    const tw = this._camTween;
    if (!tw) return;
    const k = Math.min(1, (performance.now() - tw.start) / tw.dur);
    /* 平滑起步与刹车. 线性插值在这段距离上看起来像被人拖过去的 */
    const e = k * k * (3 - 2 * k);

    this.orbit.theta = lerpAngle(tw.from.theta, tw.to.theta, e);
    this.orbit.phi = tw.from.phi + (tw.to.phi - tw.from.phi) * e;
    this.orbit.radius = tw.from.radius + (tw.to.radius - tw.from.radius) * e;
    this.orbit.fov = tw.from.fov + (tw.to.fov - tw.from.fov) * e;
    this.orbit.target.lerpVectors(tw.from.target, tw.to.target, e);
    this._updateCamera();

    if (k >= 1) this._camTween = null;
  }

  _updateCamera() {
    const { theta, phi, radius, target } = this.orbit;
    const sp = Math.sin(phi);
    this.camera.position.set(
      target.x + radius * sp * Math.sin(theta),
      target.y + radius * Math.cos(phi),
      target.z + radius * sp * Math.cos(theta)
    );
    this.camera.lookAt(target);

    /*
     * fov 变了必须重算投影矩阵, 否则画面不动 —— three 不会自动感知 fov 的修改.
     * 只有真的变了才重算: updateProjectionMatrix 每帧调用是白费 CPU.
     */
    if (this.orbit.fov !== undefined && Math.abs(this.camera.fov - this.orbit.fov) > 1e-4) {
      this.camera.fov = this.orbit.fov;
      this.camera.updateProjectionMatrix();
    }
  }

  resize(w, h) {
    this._w = w;
    this._h = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /*
   * 主页人物的待机动作开关.
   *
   * 关掉的那一下立刻立正 —— 点进人物皮肤页时, 特写第一帧就必须站直,
   * 否则玩家会看到一个 正在起身 的定格.
   */
  setPilotIdle(on) {
    this._idleOn = !!on;
    this._idleT = 0;
    if (this.pilotIdle) this.pilotIdle.setActive(!!on);
  }

  /*
   * 主页背景的风开关.
   *
   * 关掉的那一下要把旗面摆回基准: 车辆界面里的旗子不能停在一个
   * 被吹歪的定格上.
   */
  setWind(on) {
    this.wind.setActive(!!on);
    if (!on) for (const cloth of this.cloths) restCloth(cloth);
  }

  render() {
    /* 运镜在这里推进: build 与 home 两种模式都走这一条渲染路径 */
    this.stepCamera();
    /*
     * 待机动作与风共用一个时钟: render 没有 dt 参数, 而这一层已经在用
     * performance.now (stepCamera 就是这么算的), 不另起一套.
     */
    const now = performance.now();
    const dt = this._idleT ? Math.min(0.1, (now - this._idleT) / 1000) : 0;
    this._idleT = now;
    if (this._idleOn && this.pilotIdle) this.pilotIdle.update(dt);
    if (this.wind.active) {
      this.wind.step(dt);
      for (const cloth of this.cloths) waveCloth(cloth, this.wind);
    }
    const r = this.renderer;
    r.setScissorTest(false);
    r.setViewport(0, 0, this._w, this._h);
    r.render(this.scene, this.camera);
  }
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
