/* @file src/main.js | 主循环, 模式切换, HUD, 面板, 临时菜单 | 见 .agents/MAP.md */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { CONFIG, AUTHOR, PERSONALITIES, DIFFICULTY } from './config.js';
import { createPhysics, stepPhysics, respawnCar, requestUpright } from './physics.js';
import { riderRatio } from './rider.js';
import { AIDriver } from './ai.js';
import { GameScene } from './scene.js';
import { Builder } from './builder.js';
import { Input } from './input.js';
import { WHEEL, WHEEL_SIZES } from './vehicle-spec.js';
import { compileEnemy, enemyCarKey, randomReferenceKey } from './enemy-cars.js';
import { WEAPONS, WEAPON_ORDER, totalAmmo } from './guns.js';
import { mobility, structureRatio, wheelState } from './damage.js';
import { gunsOf, weaponsOf } from './powertrain.js';
import { createHorde, zombieWorld } from './horde.js';
import { createBombard } from './bombard.js';
import { createMatch, teamSuffix } from './match.js';
import {
  PARTS,
  PART_GROUPS,
  RIM_COLORS,
  PLAYER_ROTATABLE,
  starterBlueprint,
  compile,
  validate,
  createBlueprint,
  splitComponents,
} from './parts.js';
import { breakPart } from './breakage.js';
import {
  beltOf,
  boundTo,
  engineKeyLabel,
  gunOf,
  isAmmoMaker,
  isGunKind,
  isPowerKind,
  isTrackKind,
  keyIndexOf,
  makersFeeding,
  trackBelts,
} from './power.js';
import { audio } from './audio.js';
import { createHome } from './home.js';
import { applyLook } from './character.js';
import { unpackBlueprint, packBlueprint } from './presets.js';
import { getArena } from './arenas.js';
import { getHpTier, MAX_SEATS, MAX_BOTS, getMode, getTimeLimit, teamOf, timeLabel, autoTeam } from './rules.js';
import { costOf, nextPriceWithCounts, groupCounts, priceGroup, COST_TIERS, getCostTier, costLimitOf, tierOf } from './cost.js';
import { createRoom, paintSpec, PALETTES } from './room.js';
import { Net } from './net.js';
import { NetBattle } from './net-battle.js';
import { enemyBlueprint } from './enemy-cars.js';
import { createModeState, hasModeImpl, modeOver, modeHud, modeRows } from './modes.js';

const view = document.getElementById('view');
const hudSpeed = document.getElementById('speed');
const hudHint = document.getElementById('hint');
const overlay = document.getElementById('loading');
const impactLayer = document.getElementById('impact');
const credit = document.getElementById('credit');

/*
 * 右上角的名册.
 *
 * 原来那一格是 最近对手 的一台车, 现在改成 场上所有车手 的一份名单:
 * 每行两个细条 (人 / 车), 于是 谁快倒了 一眼看得出来, 不必先切视角找人.
 */
const rosterRows = document.getElementById('rosterRows');
const rosterClock = document.getElementById('rosterClock');
const rosterFoot = document.getElementById('rosterFoot');
/* 每一局建一次: 座位号 -> 行里的几个节点 */
const rosterMap = new Map();
const weaponPanel = document.getElementById('weapon');
const weaponList = document.getElementById('weaponList');
const hitmark = document.getElementById('hitmark');
const toast = document.getElementById('toast');

const statusMap = document.getElementById('statusMap');
const statusPct = document.getElementById('statusPct');
const statusMob = document.getElementById('statusMob');
const statusArm = document.getElementById('statusArm');
const statusWheel = document.getElementById('statusWheel');
const statusCrew = document.getElementById('statusCrew');

const fuelBar = document.getElementById('fuelBar');
const fuelText = document.getElementById('fuelText');
const hullBar = document.getElementById('hullBar');
const curveBar = document.getElementById('curveBar');
const curveText = document.getElementById('curveText');
const curveWrap = document.getElementById('curveWrap');
const hullText = document.getElementById('hullText');
const flipHud = document.getElementById('flipHud');
const flipLabel = document.getElementById('flipLabel');
const flipTime = document.getElementById('flipTime');
const flipFill = document.getElementById('flipFill');

const paletteEl = document.getElementById('palette');
const stCells = document.getElementById('stCells');
const stMass = document.getElementById('stMass');
const stWheels = document.getElementById('stWheels');
const stEngine = document.getElementById('stEngine');
const stFuel = document.getElementById('stFuel');
const stGun = document.getElementById('stGun');
const stSupport = document.getElementById('stSupport');
const stCom = document.getElementById('stCom');
const stIssues = document.getElementById('stIssues');
const statsBox = document.getElementById('stats');
const stCost = document.getElementById('stCost');
const stCostBox = document.getElementById('stCostBox');
const stCostTier = document.getElementById('stCostTier');
const stCostBar = document.getElementById('stCostBar');
const stCostNote = document.getElementById('stCostNote');
const costPanel = document.getElementById('costPanel');
const costList = document.getElementById('costList');
const costGroups = document.getElementById('costGroups');
const costHeadTotal = document.getElementById('costHeadTotal');
const costTierLine = document.getElementById('costTierLine');
const costNote = document.getElementById('costNote');
const btnCost = document.getElementById('btnCost');
const costClose = document.getElementById('costClose');
const buildTip = document.getElementById('buildTip');
const rotTip = document.getElementById('rotTip');
const buildBarKeys = document.getElementById('buildBarKeys');
const selectCard = document.getElementById('selectCard');
const selBind = document.getElementById('selBind');
const selBindInfo = document.getElementById('selBindInfo');
const btnPair = document.getElementById('btnPair');
const btnPairFeed = document.getElementById('btnPairFeed');
const btnUnpair = document.getElementById('btnUnpair');
const selectName = document.getElementById('selectName');
const selectInfo = document.getElementById('selectInfo');
const selectSize = document.getElementById('selectSize');
const selSizeRange = document.getElementById('selSizeRange');
const selSizeName = document.getElementById('selSizeName');
const selectColors = document.getElementById('selectColors');
const btnRotateSel = document.getElementById('btnRotateSel');
const btnDeleteSel = document.getElementById('btnDeleteSel');
const btnClear = document.getElementById('btnClear');
const btnPresets = document.getElementById('btnPresets');
const btnHome = document.getElementById('btnHome');
const outcomeEl = document.getElementById('outcome');
const outcomeText = document.getElementById('outcomeText');
const outcomeSub = document.getElementById('outcomeSub');
const outcomeStats = document.getElementById('outcomeStats');
const osTime = document.getElementById('osTime');
const osAcc = document.getElementById('osAcc');
const osDealt = document.getElementById('osDealt');
const btnOutcomeAgain = document.getElementById('btnOutcomeAgain');
const btnOutcomeHome = document.getElementById('btnOutcomeHome');
const btnDrive = document.getElementById('btnDrive');
/* 临时菜单 (Esc) */
const pauseEl = document.getElementById('pauseMenu');
const btnPauseResume = document.getElementById('btnPauseResume');
const btnPauseAgain = document.getElementById('btnPauseAgain');
const btnPauseHome = document.getElementById('btnPauseHome');
const btnPauseRoom = document.getElementById('btnPauseRoom');
const bestBanner = document.getElementById('bestBanner');
const bestName = document.getElementById('bestName');
const bestAcc = document.getElementById('bestAcc');
const bestDealt = document.getElementById('bestDealt');
const bestKey1 = document.getElementById('bestKey1');
const bestKey2 = document.getElementById('bestKey2');
const menuRoomDot = document.getElementById('menuRoomDot');
/* 未配对警告 */
const powWarn = document.getElementById('powWarn');
const powWarnText = document.getElementById('powWarnText');

const AUTO = { steer: 0, throttle: 1, brake: false, boost: false, curve: false };

/*
 * 弹药的显示口径.
 *
 * 制弹机补弹是连续量, 于是 slot.ammo 会变成 23.47 这种数. 物理层需要它
 * (补弹与打空判定都按小数算才平滑), 但仪表上 半发子弹 只是一串噪声.
 * 向上取整: 0.4 发在物理上还能打出这一发, 写成 0 会让玩家以为自己空了.
 */
function ammoText(n) {
  const v = Number.isFinite(n) ? n : 0;
  return String(Math.max(0, Math.ceil(v - 1e-6)));
}

/*
 * 版本号由构建期注入 (见 version.js). 源码里不写死版本,
 * 于是迭代版本只需要改 src/VERSION 一处.
 */
const VERSION = typeof __VERSION__ !== 'undefined' ? __VERSION__ : '0.0.0';

/*
 * 调试模式: 把异常写到页面标题上.
 *
 * 无头截图看不到控制台, 而标题会跟着画面一起被截下来 ——
 * 一张图就能判断这一帧之前有没有崩过. 正常游玩时不装这两个钩子,
 * 免得把控制台的报错吞掉或者篡改标题.
 */
const DEBUG = /(?:^|[?&#])(?:dbg|fx|fxf|shoot|drive|auto|stats|warp|look|cam|ai|diff)\b/.test(
  location.search + location.hash
);
if (DEBUG) {
  const _ce = console.error.bind(console);
  console.error = (...a) => {
    document.title = 'CONSOLE ' + a.map((x) => String(x)).join(' ').slice(0, 300);
    _ce(...a);
  };
  addEventListener('error', (e) => {
    document.title = 'ERR ' + (e.message || e);
    _ce(e.error || e);
  });
}

try {
  credit.textContent = `${AUTHOR.name} · ${AUTHOR.site}`;

  await RAPIER.init();

  const renderer = new THREE.WebGLRenderer({
    canvas: view,
    antialias: true,
    powerPreference: 'high-performance',
  });
  /*
   * 像素比直接决定填充率. 高分辨率屏按物理像素渲染等于四倍像素量,
   * 这是笔记本上掉帧的第一原因, 所以上限收到 1.5 并在帧时超标时继续降.
   */
  let pixelRatio = Math.min(devicePixelRatio || 1, CONFIG.render.maxPixelRatio);
  renderer.setPixelRatio(pixelRatio);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;

  const input = new Input();
  const builder = new Builder(renderer, view);
  builder.setEnabled(true);
  /* 初始就是建造模式, R 键归建造器旋转零件 */
  input.setBuildMode(true);
  /* 调试入口: 仅带 dbg 参数时暴露, 供无头交互验收读取内部状态 */
  if (DEBUG) window.__builder = builder;
  if (DEBUG) window.__audio = audio;
  /* 主循环状态的只读探针: 联机时 为什么没在动 要先看 mode 与 paused */
  if (DEBUG) {
    window.__dbgState = () => ({ mode, paused, netMenuOpen, battle: !!netBattle, host: netBattle && netBattle.isHost });
  }

  /*
   * 主页.
   *
   * 主页不自己渲染, 它只是一个 DOM 覆盖层, 背景透出建造器的 3D 场景.
   * 于是这里把 builder 传进去 (保存预设要读当前拼装),
   * 并在进入车库时把相机从 特写 拉回 车库视角.
   */
  const home = createHome({
    version: VERSION,
    author: `${AUTHOR.name} · ${AUTHOR.site}`,
    builder,
    /*
     * 单人游戏不再直接进战场: 先到房间卡选模式 / 地图 / 造物强度, 加减人机.
     * 与联机房间是同一页, 于是 单机 与 联机 的操作记忆可以互相迁移.
     */
    onPlay: () => {
      openSoloRoom();
    },
    /* 多人游戏: 开的是 建房 / 加入 那一页; 页面自己会去连本地房间服务器 */
    onMulti: () => {
      openNetLobby();
    },
    onGarage: () => {
      /* 从主页进车库: 与任何一场无关, 不提场次 */
      garageCostTier = null;
      /* 从主页进车库: 切回建造模式, 相机运到车的俯视机位 */
      mode = 'build';
      builder.setPilotIdle(false);
      builder.setEnabled(true);
      builder.setView('car');
      input.setBuildMode(true);
      document.body.classList.add('building');
      document.body.classList.remove('home');
    },
    /*
     * 分页打开时把背景运到对应特写.
     *
     * 这是 点进车辆界面/人物皮肤 时的那一下运镜: 背景不是换图, 而是相机
     * 真的飞过去. 于是玩家看到的是 同一处空间里的同一台车/同一个人,
     * 而不是 换了个界面.
     */
    onPageOpen: (name) => {
      if (name === 'skinPage') {
        /*
         * 看皮肤要先站直. 待机动作里人是抱臂或躺着的, 那个姿势
         * 既看不出比例也挡着衣服 —— 所以这里先立正, 再飞过去.
         */
        builder.setPilotIdle(false);
        builder.setView('pilot');
      } else if (name === 'garagePage') builder.setView('car');
      /* 出战与帮助不需要特写, 背景留在封面 */
      else builder.setView('home');
    },
    onPageClose: () => {
      /* 车库里关预设面板时仍在建造, 留着俯视; 主页里关面板就回封面 */
      builder.setView(mode === 'build' ? 'car' : 'home');
      /* 回到封面, 人重新开始待机 */
      if (mode !== 'build') builder.setPilotIdle(true);
      /* 从房间卡点进来的 换车 / 皮肤: 关掉侧栏就把房间页放回去 */
      if (room && room.isOpen()) room.showView();
    },
    onApplySkin: (choice) => {
      applyLook(builder.pilot, choice);
    },
  });
  /* 把存档里的换装在开局就应用一次, 否则玩家上次调的款式要等改动才出现 */
  applyLook(builder.pilot, home.getSkin());
  /* 开场就站在主页封面, 人一开始就该有待机动作 */
  builder.setPilotIdle(true);

  /* ---------- 联机与房间 ---------- */

  /*
   * 联机客户端与房间卡.
   *
   * room 只认识 DOM 与名单, 不认识物理; net 只认识消息.
   * 两者在这里合流: 房间说 开打, 就带着名单进 startBattle;
   * 房主说 设置变了, 就由 room 自己把新状态推给客机.
   */
  const net = new Net();
  let room = null;

  /* 本地玩家现在的 名字 / 换装 / 出战车辆, 房间卡与联机档案都读这一份 */
  function myCarBp() {
    /* 车库里的拼装 就是 出战车辆 (每次改动都已写回存档), 于是只有一条来源 */
    return packBlueprint(builder.bp);
  }

  function getMe() {
    return {
      name: home.getName(),
      look: home.getSkin(),
      bp: myCarBp(),
      car: home.getDeployedName(),
    };
  }

  room = createRoom({
    net,
    getMe,
    getCarBp: () => packBlueprint(builder.bp),
    onStart: (cfg) => startBattle(cfg),
    onExit: (kind) => {
      /*
       * 退出房间 是唯一真的离房的入口: 回主页 / 再打一局 / 大厅返回 都不离房.
       * 回主页之后左上角显示 房间 XXXX, 点它就能回到原处.
       */
      if (kind === 'net') net.leave();
      updateNetButton();
      backToHome();
    },
    /*
     * 卡上的 换车 / 皮肤 打开的是同一套面板.
     * 打开前先把房间页收起来, 关上时再放回来 —— 房间状态留在内存里, 不重来.
     */
    onGarage: () => {
      /* 从房间进车库: 记住本场档次, 造价块才会报 本场 ≤X 与超了多少 */
      garageCostTier = room.getCostTier();
      room.hideView();
      home.openGarage();
      /* 打开面板本身不碰蓝图, 不会触发 onChange: 造价块得手动刷一次 */
      refreshCost();
    },
    onSkin: () => {
      room.hideView();
      home.openSkin();
    },
  });

  /* 调试出口: 验收脚本要能不开主页就打开房间页 / 读这一场选了什么 */
  if (DEBUG) window.__room = room;
  if (DEBUG) window.__startBattle = startBattle;

  /*
   * 主菜单上的 多人游戏 一项要能看出 我还挂着一间房:
   * 退到主页不退出房间, 于是那一个小圆点就是 回房间的入口还在 的提示.
   */
  function updateNetButton() {
    const btn = menuRoomDot && menuRoomDot.parentElement;
    if (!btn) return;
    btn.classList.toggle('inroom', net.inRoom);
    btn.title = net.inRoom ? `已在房间 ${net.room}` : '创建或加入房间';
  }

  function openSoloRoom() {
    builder.setPilotIdle(false);
    home.hide();
    document.body.classList.add('home');
    document.body.classList.remove('building');
    if (room) room.openRoom('solo');
  }

  function openNetLobby() {
    builder.setPilotIdle(false);
    home.hide();
    document.body.classList.add('home');
    document.body.classList.remove('building');
    /* 一进多人游戏就去连房间服务器: 状态栏不该写着 正在连接 却根本没发起连接 */
    net.connect();
    if (room) {
      room.openLobby();
      room.renderLobby();
    }
  }


  /*
   * 联机消息的分发.
   *
   * net 只负责把消息变成事件, 这里决定 每条事件该动房间还是动战场:
   * 房间设置 → room, 开局 / 按键 / 快照 → startBattle 与 netBattle.
   */
  function onNetGo(d) {
    if (!d || !Array.isArray(d.seats) || d.seats.length < 2) return;
    const cfg = {
      mode: d.mode || 'dm',
      arena: d.arena || 'yard',
      hp: d.hp || 'standard',
      /* 对局规则必须整包下发: 少一个 timeLimit, 客机就把歼灭战开成无限时 */
      timeLimit: d.timeLimit || 0,
      team: !!d.team,
      bombard: !!d.bombard,
      seats: d.seats,
      isHost: false,
      netKind: 'net',
      mySeat: 0,
    };
    /*
     * 座位号不等于数组下标: 有人中途退出时分到的座位会是 2 或 3.
     * 车是按数组顺序建的, 于是这里必须按座位号找回自己的下标.
     */
    const idx = cfg.seats.findIndex((s2) => s2.seat === net.mySeat);
    cfg.mySeat = idx >= 0 ? idx : 0;
    startBattle(cfg);
  }

  net.on('status', () => room.renderLobby());
  net.on('lan', () => room.renderLobby());
  /*
   * 建房 / 入房之后留在多人游戏页, 而不是直接跳进房间:
   * 玩家要先把 房号 + 联机网址 看清楚, 复制给朋友, 再点 联机房间 去选车.
   */
  net.on('created', () => {
    updateNetButton();
    if (room) {
      room.attachNet();
      room.renderLobby();
    }
  });
  net.on('joined', () => {
    updateNetButton();
    if (room) {
      room.attachNet();
      room.renderLobby();
    }
    /* 客机把自己的 名字 / 换装 / 车辆 发给房主, 别人才画得出你的卡 */
    room.sendProfile();
  });
  net.on('err', (msg) => room.setLobbyStatus(msg, true));
  net.on('room', (d) => room.applyRemote(d));
  net.on('peers', () => {
    updateNetButton();
    if (net.isHost) room.hostPush();
    else room.render();
  });
  net.on('profile', () => {
    if (net.isHost) room.hostPush();
  });
  /* 客机重新打开房间页时要一份最新名单 (回主页再回来时不重连) */
  net.on('sync', () => {
    if (net.isHost) room.hostPush();
  });
  net.on('go', onNetGo);
  net.on('input', (d) => {
    if (netBattle && netBattle.isHost) netBattle.receiveInput(d);
  });
  /*
   * 客机按 R: 复位请求落到房主这一侧执行.
   * 客机的位姿由快照驱动, 自己改一次会被下一条快照打回去;
   * 房主扶正之后, 位姿自然随快照回到客机.
   */
  net.on('reset', (d) => {
    if (!netBattle || !netBattle.isHost || !physics) return;
    const car = netBattle.cars[(d.seat | 0) || 0];
    if (car) requestUpright(car, physics);
  });
  net.on('snap', (s2) => {
    if (netBattle && !netBattle.isHost) netBattle.receiveSnapshot(s2);
  });
  net.on('left', () => {
    updateNetButton();
    /* 房主走了 / 掉线: 房间没了, 把玩家送回主页而不是留在空房间里 */
    if (room.isOpen() && room.kind === 'net') {
      room.close();
      backToHome();
    }
  });

  /*
   * 主界面背后摆哪台车.
   *
   * 0.41 起只有一台车: 出战车辆. 它就是玩家开出去的那台, 也是他在车库里
   * 随手改的那台 —— 于是 封面 / 车库 / 战场 永远是同一台,
   * 不再有 封面是预设车、开出去却是半成品 这种落差可讲.
   */
  function applyDeployedCar() {
    const d = home.getDeployed();
    if (!d) return false;
    builder.setBlueprint(unpackBlueprint(d));
    return true;
  }
  if (DEBUG) window.__home = home;

  /*
   * 浏览器不允许在用户手势之前创建 AudioContext, 因此把 第一次交互 当成音频开关.
   * 放在捕获阶段并且只做一次, 不会干扰建造器的鼠标事件.
   */
  const wakeAudio = () => {
    audio.ensure();
    removeEventListener('pointerdown', wakeAudio, true);
    removeEventListener('keydown', wakeAudio, true);
  };
  addEventListener('pointerdown', wakeAudio, true);
  addEventListener('keydown', wakeAudio, true);

  /* 运行时状态. 建造与驾驶共用同一个渲染器, 各自持有自己的场景与相机 */
  /*
   * 四种模式:
   * home  主页. 场景还是车库, 但相机被拉去看 车 + 人 的特写.
   * build 车库. 拼装界面, 玩家在造车.
   * drive 战场.
   * over  结算. 战场冻结, 只等玩家点返回.
   */
  let mode = 'home';
  let physics = null;
  let gameScene = null;
  let ai = null;
  /* 多台人机各一个控制器: 单人局里也可能有三台 */
  let ais = new Map();
  /* 联机对局: 房主跑物理, 客机只收快照. 单机时是 null */
  let netBattle = null;
  /* 这一局的名单与设置. 结算 回房间 之后再用它开下一局 */
  let battleCfg = null;
  /* 联机菜单 (不暂停): 与暂停菜单共用一个卡片, 靠 body 上的 net 类换按钮 */
  let netMenuOpen = false;
  /*
   * 临时菜单是否打开.
   *
   * 它不只是显示开关: 打开时主循环整段跳过物理推进 (见 frame).
   * 否则玩家在菜单里选 回主页 的那几秒, 车还在往前冲 —— 回来时已经撞墙了.
   * 联机对局不走这条路 (见 netMenuOpen): 四个人在打, 一个人点开菜单不该冻住别人.
   */
  let paused = false;
  let impactLevel = 0;
  let hitFlash = 0;
  /*
   * 击杀反馈的余韵.
   * 被击毁的那一下给一次更长的红闪, 与 挨打 的 0.18 秒分开 ——
   * 一个是 我又吃了一发, 一个是 这一局结束了.
   */
  let killFlash = 0;
  let toastLeft = 0;
  let disabledShown = false;
  let fuelWarned = false;

  /* 结算只播一次: outcome 在物理层已经锁定, 这里再锁一层显示 */
  let outcomeShown = false;
  /*
   * 这一局是否已经记进个人档案.
   *
   * 与 outcomeShown 分开: 那个管 结算面板弹一次, 这个管 战绩只记一笔.
   * 两者现在同一个入口 (showOutcome), 但 结算 有可能为了 再打一局 被重置,
   * 用一个旗子代替另一个等于把 战绩会重复记 这件事埋进将来的改动里.
   */
  let battleRecorded = false;
  /*
   * 当前这一局的结果.
   * 房主与单机直接来自 physics.outcome; 客机来自快照里的胜者座位,
   * 两者都存进这里, 于是运镜结束时弹出的永远是同一份结果.
   */
  let pendingOutcome = null;
  /*
   * 胜利运镜的截止时刻 (performance.now 毫秒). 大于 0 表示 正在看赢家.
   *
   * 用绝对时间而不是 剩余秒数 累减: 帧长在低帧率机器上会被 clamp 到 0.1,
   * 于是一台 5fps 的机器上 2.4 秒会变成 5 秒以上 —— 运镜不该受帧率影响.
   */
  let cinemaUntil = 0;
  /* 空输入: 运镜期间用它顶替玩家操作 */
  const IDLE = { steer: 0, throttle: 0, brake: false, fire: false, boost: false, curve: false };

  /*
   * 对手. 人格按固定顺序轮换, 于是连着开几局能碰到全部三张面孔;
   * 难度默认普通, 用 ?diff= 或 #diff= 指定, 取 dummy / normal / master.
   */
  const PERSONALITY_ORDER = ['brawler', 'skirmisher', 'gunner'];
  let personalityCursor = Math.floor(Math.random() * PERSONALITY_ORDER.length);
  let aiPersonality = PERSONALITY_ORDER[personalityCursor];
  let aiDifficulty = 'normal';

  /* ---------- 建造界面 ---------- */

  /*
   * 面板按 结构 动力 行动 武器 分组.
   * 十二个零件平铺会让玩家在轮子的六种组合里迷路, 分组把 我在选什么 这件事说清楚.
   */
  for (const group of PART_GROUPS) {
    const head = document.createElement('div');
    head.className = 'head';
    head.textContent = group.name;
    paletteEl.appendChild(head);

    for (const kind of group.items) {
      const part = PARTS[kind];
      /* 轮子用轮毂色做色标, 与场上的车一一对应 */
      const dot = part.wheel ? RIM_COLORS[part.steer ? 'steer' : 'drive'] : part.color;
      const kg = Math.round(part.density * 0.125);

      /*
       * 组件栏右侧显示的是 现在再放一件要多少钱, 不是静价.
       * 递增规则下同一件东西的价格会变, 玩家点下去之前就该看到变了多少 ——
       * 否则他会在总价跳一截之后才发现 原来放第三门炮这么贵.
       *
       * 不参与递增的零件 (铁支架 / 木支架, 见 cost.BASIC_PARTS) 不能带上
       * 放得越多越贵 这句: 它们的单价是固定的, 写上之后玩家会去算一个
       * 根本不存在的加价.
       */
      const grows = !!priceGroup(kind);
      const btn = document.createElement('button');
      btn.dataset.kind = kind;
      btn.title = `${part.hint}\n约 ${kg}kg · ${grows ? '同类比价: 放得越多, 每件越贵' : '单价固定, 放多少件都是这个价'}`;
      btn.innerHTML =
        `<i style="background:#${dot.toString(16).padStart(6, '0')}"></i>` +
        `<span class="n">${part.name}</span>` +
        `<span class="m">--</span>`;
      btn.addEventListener('click', () => {
        /* 点一次零件 = 进入放置态, 放完一块自动回到编辑态 */
        builder.beginPlace(kind);
        syncPalette();
      });
      paletteEl.appendChild(btn);
    }
  }

  function syncPalette() {
    /* 只有放置态才高亮, 编辑态不高亮任何零件 —— 高亮等于说 现在点下去会放东西 */
    for (const btn of paletteEl.querySelectorAll('button')) {
      btn.classList.toggle(
        'active',
        builder.mode === 'place' && btn.dataset.kind === builder.activePart
      );
    }
  }
  syncPalette();

  /* ---------------- 造价 ---------------- */

  /*
   * 组件栏的单价.
   *
   * 涨价那一档换成橙色而不是加一个箭头: 组件栏只有 152px,
   * 加符号会把 三字名 + 价格 挤成两行; 颜色变一下就够说明 这件比出厂贵.
   */
  /*
   * 从房间进车库时, 本场用的是哪一档造价.
   * null = 从主页直接进车库, 那就不提场次, 只说 这台车是什么定位.
   */
  let garageCostTier = null;

  function refreshPalettePrice() {
    const counts = groupCounts(builder.bp);
    for (const btn of paletteEl.querySelectorAll('button')) {
      const el = btn.querySelector('.m');
      if (!el) continue;
      const kind = btn.dataset.kind;
      const price = nextPriceWithCounts(counts, kind);
      const base = nextPriceWithCounts({}, kind);
      el.textContent = `${price}元`;
      el.classList.toggle('up', price > base);
    }
  }

  /*
   * 统计面板上的造价块.
   *
   * 进度条的分母是 当前这一档的上限, 于是 条子满了 = 再放一件就换档.
   * 副行直接报 还差多少 升下一档 —— 比起抽象的上限数字, 玩家更想知道 我还能加多少.
   */
  function refreshCost() {
    const c = costOf(builder.bp);
    const tier = tierOf(c.total);
    const limit = tier.max;
    const last = COST_TIERS[COST_TIERS.length - 1];
    const idx = COST_TIERS.findIndex((t) => t.id === tier.id);
    const next = idx >= 0 ? COST_TIERS[idx + 1] : null;

    stCost.textContent = String(c.total);
    stCostTier.textContent = `${tier.name}车`;
    stCostBox.dataset.tier = tier.id;

    const pct = limit === Infinity ? 100 : Math.min(100, Math.round((c.total / limit) * 100));
    stCostBar.style.width = `${pct}%`;

    stCostNote.classList.remove('bad');
    if (garageCostTier) {
      /*
       * 从房间进来的: 唯一重要的事是 我这台能不能进这一场.
       * 档位名与上限都写出来, 超了多少也写出来 —— 让玩家在改装时就看见门槛, 而不是等开局被拦.
       */
      const lim = costLimitOf(garageCostTier);
      const name = getCostTier(garageCostTier).name;
      if (c.total > lim) {
        stCostNote.textContent = `本场${name}场 ≤${lim} · 超了 ${c.total - lim} 元`;
        stCostNote.classList.add('bad');
      } else {
        stCostNote.textContent = `本场${name}场 ≤${lim} · 还剩 ${lim - c.total} 元`;
      }
    } else if (tier.max === Infinity) {
      stCostNote.textContent = `超出${last.name}上限 ${last.max} · 减掉 ${c.total - last.max} 元才能出战`;
    } else if (next) {
      /* 多算一块钱: 正好等于上限仍是这一档, 要再多一块才换档 */
      stCostNote.textContent = `${tier.name}上限 ${limit} · 再 ${limit - c.total + 1} 元升${next.name}`;
    } else {
      stCostNote.textContent = `${tier.name}上限 ${limit} · 还剩 ${limit - c.total} 元`;
    }

    if (costPanel && costPanel.classList.contains('on')) renderCostPanel(c);
  }

  /*
   * 造价菜单.
   *
   * 三块: 头部总价, 递增组 (哪一类在涨价), 明细行 (按小计降序).
   * 明细行给 小计, 单价只在小字里出现一次 —— 玩家要的是 这一项吃了我多少钱.
   */
  function renderCostPanel(c) {
    const cost = c || costOf(builder.bp);

    costHeadTotal.textContent = String(cost.total);

    costGroups.innerHTML = '';
    for (const g of cost.groups) {
      if (!g.count) continue;
      const chipEl = document.createElement('span');
      chipEl.className = 'cp-g' + (g.mult > 1.001 ? ' up' : '');
      chipEl.textContent = g.mult > 1.001
        ? `${g.name} ×${g.count} · 单价 ×${g.mult.toFixed(2)}`
        : `${g.name} ×${g.count}`;
      costGroups.appendChild(chipEl);
    }

    costList.innerHTML = '';
    if (!cost.items.length) {
      const empty = document.createElement('div');
      empty.className = 'cp-empty';
      empty.textContent = '车上还没有零件';
      costList.appendChild(empty);
    } else {
      for (const it of cost.items) {
        const row = document.createElement('div');
        row.className = 'cp-row' + (it.scaled ? ' up' : '');
        /*
         * 单价只在涨价行露出来, 而且跟着 数量 走而不是跟着金额走:
         * 金额列只留小计, 一眼扫下去就是 谁最贵; 单价挤在金额右边会把两列糊成一团.
         */
        const unit = it.scaled ? `<small>@${it.unit}</small>` : '';
        row.innerHTML =
          `<span class="nm">${PARTS[it.kind] ? PARTS[it.kind].name : it.kind}</span>` +
          `<span class="ct">×${it.count}${unit}</span>` +
          `<span class="pr">${it.subtotal}</span>`;
        costList.appendChild(row);
      }
    }

    const tier = tierOf(cost.total);
    const last = COST_TIERS[COST_TIERS.length - 1];
    const idx = COST_TIERS.findIndex((t) => t.id === tier.id);
    const prev = idx > 0 ? COST_TIERS[idx - 1] : null;

    costTierLine.innerHTML = `<b>${tier.name}车</b><span>${
      tier.max === Infinity ? `超过 ${last.max} 元` : `${prev ? prev.max : 0} ~ ${tier.max} 元`
    }</span>`;

    costNote.className = 'cp-note';
    if (tier.max === Infinity) {
      costNote.classList.add('bad');
      costNote.textContent =
        `超出${last.name}场上限 ${last.max}, 任何一场都进不去. 减掉 ${cost.total - last.max} 元才能出战.`;
    } else if (tier.id === 'light') {
      /* 差一块钱: 加满到上限仍是轻量, 再多一块才换档 */
      costNote.textContent = `轻量场 (≤${tier.max}) 能直接出战. 再加 ${tier.max - cost.total + 1} 元就是标准车, 轻量场就放不下了.`;
    } else if (tier.id === 'standard') {
      costNote.textContent = `标准场 (≤${tier.max}) 能出战, 轻量场放不下. 再加 ${tier.max - cost.total + 1} 元就是重装车.`;
    } else {
      costNote.textContent = `只有重装场放得下, 还剩 ${last.max - cost.total} 元余量.`;
    }
  }

  function setCostPanel(on) {
    if (!costPanel) return;
    costPanel.classList.toggle('on', on);
    statsBox.classList.toggle('off', on);
    btnCost.classList.toggle('active', on);
    if (on) renderCostPanel();
  }

  if (btnCost) btnCost.addEventListener('click', () => {
    audio.ui();
    setCostPanel(!costPanel.classList.contains('on'));
  });
  if (costClose) costClose.addEventListener('click', () => {
    audio.ui();
    setCostPanel(false);
  });

  /*
   * 朝向提示. 选中的是炮或铁刺时, 提示最前面多一句 当前朝向,
   * 玩家不用靠转一圈试出来 现在放下去的炮口朝哪.
   */
  const ROT_LABEL = ['朝前', '朝左', '朝后', '朝右'];
  builder.onRotChange = (kind, rot) => {
    /*
     * 用零件表判定 能不能转, 而不是在这里再列一遍零件名.
     * 之前写死的是 炮 + 铁刺, 于是新加推土铲与助推之后,
     * 玩家按 R 真的转了, 但横幅不显示朝向 —— 转没转过去只能靠猜.
     */
    const turnable = PLAYER_ROTATABLE.has(kind);
    /* 行内样式写的是 display:none, 所以显示时必须显式给一个值 */
    rotTip.style.display = turnable ? 'inline' : 'none';
    if (turnable) {
      rotTip.textContent = `${PARTS[kind].name}${ROT_LABEL[rot % 4]} · `;
    }
  };
  builder.onRotChange(builder.activePart, builder.activeRot);

  /*
   * 状态与选中的界面反馈.
   *
   * 建造器自己是纯逻辑, 界面这边只做两件事:
   * - 换状态时把底部横幅从 编辑 切到 放置, 于是玩家一眼知道点下去会发生什么;
   * - 选中方块时弹出选中卡, 显示零件名与 旋转/删除 两个按钮.
   *   两个按钮都调用建造器的公开入口, 不进内部字段.
   */
  builder.onModeChange = () => {
    syncPalette();
    syncBuildBanner();
  };
  builder.onSelect = (cell) => {
    syncSelectCard(cell);
  };
  /* 被拒绝的操作 (拆座椅) 飘一句就够了, 不值得弹窗 */
  builder.onNotice = (text) => showToast(text, 1.6);
  /* 首屏就是编辑态, 横幅按当前状态铺一次, 免得吃 index.html 里的静态文案 */
  syncBuildBanner();

  function syncBuildBanner() {
    if (builder.pairFrom) {
      /*
       * 配对态: 横幅必须说清 现在点的是什么.
       * 玩家在这个状态下点错一下就会退出去, 所以文案要压过一切.
       * 走哪条线由 builder.pairMode 决定 —— 'feed' 是供弹, 其余是动力组.
       */
      const src = builder.pairSourceCell();
      const feed = builder.pairMode === 'feed';
      let want = '一台引擎';
      if (feed) want = isAmmoMaker(src && src.kind) ? '一门炮' : '一台制弹机';
      else if (src && src.kind === 'engine') want = '一个动力组物品';
      buildBarKeys.innerHTML = `<b>${feed ? '供弹配对' : '动力配对'}</b> · 点${want} · 右键拖动转视角 · <kbd>Esc</kbd> 取消`;
      return;
    }
    if (builder.mode === 'place') {
      buildBarKeys.innerHTML =
        '<b>放置态</b> · 左键放下 ' + PARTS[builder.activePart].name +
        ' · 右键删除 · <kbd>Esc</kbd> 退出';
    } else {
      buildBarKeys.innerHTML =
        '<b>编辑态</b> · 左键选中 · <kbd>R</kbd> 转朝向 · <kbd>Del</kbd> 删除 · 右键拖动转视角';
    }
  }

  /*
   * 轮径的三档. 顺序与滑块一致: 小 → 中 → 大.
   * 用数组而不是对象, 因为滑块给的是下标, 而 下标到档位 必须是一次查表.
   */
  const SIZE_ORDER = ['s', 'm', 'l'];
  const SIZE_LABEL = { s: '小', m: '中', l: '大' };

  function syncSelectCard(cell) {
    if (!cell) {
      selectCard.style.display = 'none';
      return;
    }
    const part = PARTS[cell.kind];
    if (!part) {
      selectCard.style.display = 'none';
      return;
    }
    /* 显式写成 flex 而不是空串: 样式表里 #selectCard 就是 display:none,
     * 置空只会退回那条规则, 卡片永远不出现 */
    selectCard.style.display = 'flex';
    selectName.textContent = part.name;
    selectInfo.textContent = part.hint;
    /* 只有带朝向的零件才给 转动 按钮, 其余的按了也没用 */
    btnRotateSel.style.display = PLAYER_ROTATABLE.has(cell.kind) ? 'block' : 'none';
    if (PLAYER_ROTATABLE.has(cell.kind)) {
      btnRotateSel.textContent = `转动 · ${ROT_LABEL[(cell.rot || 0) % 4]}`;
    }
    /*
     * 座椅没有 删除 按钮.
     *
     * 它不是玩家放的, 也不该由玩家拆: 位置由车体自动决定.
     * 按钮收起来比 点了再告诉他不行 更直接 —— 建造器那一层的拦截
     * (builder.removeAt) 只是兜底, 免得别的入口绕过界面删掉它.
     */
    const fixed = cell.kind === 'seat';
    btnDeleteSel.style.display = fixed ? 'none' : 'block';
    btnDeleteSel.textContent = fixed ? '固定座椅' : '删除';

    /*
     * 车轮才给尺寸滑块.
     *
     * 滑块是三档而不是连续值: 物理层的三个轮径是定死的参数表,
     * 连续拖动会让人以为能调出 0.37 米这种不存在的轮子.
     */
    if (part.wheel) {
      selectSize.style.display = 'flex';
      const idx = SIZE_ORDER.indexOf(cell.size || part.defaultSize || 'm');
      selSizeRange.value = String(idx < 0 ? 1 : idx);
      selSizeName.textContent = SIZE_LABEL[cell.size || part.defaultSize || 'm'];
    } else {
      selectSize.style.display = 'none';
    }

    /*
     * 旗帜的七色.
     *
     * 色板按 flagColors 现场生成而不是写死七个按钮: 颜色表在零件表里,
     * 想加第八种颜色时只改数据, 界面自动跟上.
     */
    if (part.flagColors && part.flagColors.length) {
      selectColors.style.display = 'flex';
      selectColors.innerHTML = '';
      const cur = cell.color || part.flagColors[0];
      for (const color of part.flagColors) {
        const b = document.createElement('button');
        b.style.background = '#' + color.toString(16).padStart(6, '0');
        if (color === cur) b.classList.add('on');
        b.title = '#' + color.toString(16).padStart(6, '0');
        b.addEventListener('click', () => builder.setSelectedColor(color));
        selectColors.appendChild(b);
      }
    } else {
      selectColors.style.display = 'none';
    }

    /*
     * 接线行.
     *
     * 三种来源共用一行:
     * - 引擎: 报编号与按键, 给 配对 按钮 (从引擎出发去点一个物品);
     * - 动力组物品: 报 挂在几号引擎 / 未配对, 给 配对 与 取消配对;
     * - 制弹机 / 炮: 报 供弹线 (蓝线) 接的是谁, 给 配对武器 / 取消配对.
     * 结构件这三样都不是, 整行收起来.
     */
    const engineCell = cell.kind === 'engine';
    const powerCell = isPowerKind(cell.kind);
    const makerCell = isAmmoMaker(cell.kind);
    const gunCell = isGunKind(cell.kind);
    const trackCell = isTrackKind(cell.kind);
    if (!engineCell && !powerCell && !makerCell && !gunCell && !trackCell) {
      selBind.style.display = 'none';
    } else {
      selBind.style.display = 'flex';
      const pairing = !!builder.pairFrom;

      if (engineCell) {
        const key = engineKeyIndexLabel(cell);
        /* 履带条也算一件: 一条履带挂在这台引擎上, 与一件动力组物品同权 */
        const belts = trackBelts(builder.bp).filter((b) => b.bind === cell.eid).length;
        const n = boundTo(builder.bp, cell.eid).length + belts;
        selBindInfo.textContent = `引擎${cell.eid} · 按键 ${key} · 已挂 ${n} 件`;
        btnPair.textContent = pairing ? '点一个物品或履带…' : '配对物品';
        btnPair.style.display = 'block';
        if (btnPairFeed) btnPairFeed.style.display = 'none';
        btnUnpair.style.display = 'none';
      } else if (makerCell) {
        const g = gunOf(builder.bp, cell);
        if (g) {
          const idx = keyIndexOf(builder.bp, g.bind);
          const keyTxt = isPowerKind(g.kind) && idx >= 0 ? ` · 引擎${g.bind}` : '';
          selBindInfo.textContent = `供弹 → ${PARTS[g.kind].name}${keyTxt}`;
          btnPair.textContent = '改配别的武器';
          btnUnpair.style.display = 'block';
        } else {
          selBindInfo.textContent = '未配武器 · 不会补弹';
          btnPair.textContent = pairing ? '点一门炮…' : '配对武器';
          btnUnpair.style.display = 'none';
        }
        btnPair.style.display = 'block';
        if (btnPairFeed) btnPairFeed.style.display = 'none';
      } else if (gunCell) {
        /*
         * 炮同时属于两条线, 于是这里必须给出两个入口:
         * - 红线: 挂引擎 (按哪个键才响);
         * - 蓝线: 接制弹机 (谁给它补弹).
         * 旧版只有一个按钮, 文案写 配对制弹机, 实际走的是引擎那条 —— 这一处
         * 就是 玩家点了半天发现配错 的根源.
         */
        const n = makersFeeding(builder.bp, cell).length;
        const idx = keyIndexOf(builder.bp, cell.bind);
        const engineTxt = cell.bind ? `引擎${cell.bind} · ${idx < 0 ? '?' : keyLabel(idx)}` : '未挂引擎';
        const feedTxt = n > 0 ? `${n} 台补弹` : '无补弹';
        selBindInfo.textContent = `${engineTxt} · ${feedTxt}`;
        btnPair.textContent = pairing && builder.pairMode === 'power'
          ? '点一台引擎…'
          : cell.bind
            ? '改挂引擎'
            : '配对引擎';
        btnPair.style.display = 'block';
        if (btnPairFeed) {
          btnPairFeed.textContent = pairing && builder.pairMode === 'feed'
            ? '点一台制弹机…'
            : '配对制弹机';
          btnPairFeed.style.display = 'block';
        }
        btnUnpair.style.display = cell.bind || n > 0 ? 'block' : 'none';
      } else if (trackCell) {
        /*
         * 履带是一整条, 面板按 条 说话.
         *
         * 玩家点的是其中一节, 但配对与解绑作用于整条 —— 于是这里必须把
         * 这条有几节、挂在哪台引擎写清楚, 否则他会以为还要给其余几节各挂一台.
         */
        const belt = beltOf(builder.bp, cell);
        const n = belt ? belt.cells.length : 1;
        const eid = belt ? belt.bind : null;
        const idx = eid ? keyIndexOf(builder.bp, eid) : -1;
        const engineTxt = eid
          ? `已挂 引擎${eid} · 按键 ${idx < 0 ? '?' : keyLabel(idx)}`
          : '未挂引擎 · 不会出力';
        selBindInfo.textContent = `履带 ${n} 节 · ${engineTxt}`;
        btnPair.textContent = pairing
          ? '点一台引擎…'
          : eid
            ? '改挂引擎'
            : '配对引擎';
        btnPair.style.display = 'block';
        if (btnPairFeed) btnPairFeed.style.display = 'none';
        btnUnpair.style.display = eid ? 'block' : 'none';
      } else {
        if (cell.bind) {
          const idx = keyIndexOf(builder.bp, cell.bind);
          selBindInfo.textContent = `已挂 引擎${cell.bind} · 按键 ${idx < 0 ? '?' : keyLabel(idx)}`;
          btnPair.textContent = '改挂别的引擎';
          btnUnpair.style.display = 'block';
        } else {
          selBindInfo.textContent = '未配对 · 装上也不会响';
          btnPair.textContent = pairing ? '点一台引擎…' : '配对引擎';
          btnUnpair.style.display = 'none';
        }
        btnPair.style.display = 'block';
        if (btnPairFeed) btnPairFeed.style.display = 'none';
      }
      selectCard.classList.toggle('pairing', pairing);
    }
  }

  /* 引擎格 → 它在按键序列里的名字. 找不到给 Shift */
  function engineKeyIndexLabel(cell) {
    const idx = keyIndexOf(builder.bp, cell.eid);
    return idx < 0 ? 'Shift' : keyLabel(idx);
  }

  function keyLabel(index) {
    return engineKeyLabel(index);
  }

  selSizeRange.addEventListener('input', () => {
    const size = SIZE_ORDER[Number(selSizeRange.value)] || 'm';
    selSizeName.textContent = SIZE_LABEL[size];
    builder.setSelectedWheelSize(size);
  });

  btnRotateSel.addEventListener('click', () => builder.rotateActive());
  btnDeleteSel.addEventListener('click', () => builder.removeSelected());

  /*
   * 配对按钮.
   *
   * 点它不弹对话框, 直接进入 配对态: 其余方块变幽灵, 可配的那一类保持实体,
   * 然后玩家点一下目标就接上了. 全程两步, 与 点零件 → 放下 同一套心智.
   */
  btnPair.addEventListener('click', () => {
    if (builder.pairFrom) {
      builder.cancelPair();
    } else {
      /*
       * 不写死走哪条线: 由选中的那一件决定 (制弹机 → 供弹, 其余 → 动力).
       * 旧版这里传 'power', 于是 选中制弹机 → 配对武器 永远配不上任何炮.
       */
      builder.beginPair();
    }
  });
  /*
   * 供弹线的入口.
   *
   * 只有炮与制弹机用得上它 —— 别的零件那一格会把这个按钮藏起来.
   * 单独一个按钮而不是 长按 / 右键: 两条线的结果完全不同 (一条决定 响不响,
   * 一条决定 有没有弹), 让玩家必须选一次, 比让他猜 这一次会连哪条 更省事.
   */
  if (btnPairFeed) {
    btnPairFeed.addEventListener('click', () => {
      if (builder.pairFrom) {
        builder.cancelPair();
      } else {
        builder.beginPair('feed');
      }
    });
  }
  btnUnpair.addEventListener('click', () => builder.unbindSelected());

  /* 配对态进出时刷一次卡: 按钮文案要跟着变成 点一个… */
  builder.onPairChange = () => {
    syncSelectCard(builder.selectedCell());
    syncBuildBanner();
  };
  /* 接线成功/失败给一句反馈, 否则玩家不知道刚才那一下算不算数 */
  builder.onBindChange = (ok) => {
    showToast(ok ? '已配对' : '这两件配不到一起', 1.4);
  };

  builder.onChange = (info) => {
    const P = CONFIG.powertrain;
    const fuelMax = P.fuelBase + info.tanks * P.fuelPerTank;

    refreshCost();
    refreshPalettePrice();

    stCells.textContent = String(info.count);
    stMass.textContent = `${Math.round(info.mass)} kg`;
    stWheels.textContent = `${info.driveWheels} / ${info.steerWheels}`;
    stEngine.textContent = String(info.engines);
    stFuel.textContent = `${info.tanks} · ${fuelMax}`;

    /*
     * 武器一栏按弹种分开报.
     * 三门炮的弹药量差了一个数量级 (18 / 4 / 160), 合成一个总数会让人
     * 以为 多装炮 = 多弹药, 而实际上 装什么炮 决定的是 打什么仗.
     */
    const w = info.weapons || { ap: 0, bomb: 0, mg: 0 };
    const list = [];
    if (w.ap) list.push(`穿甲×${w.ap}`);
    if (w.bomb) list.push(`炸弹×${w.bomb}`);
    if (w.mg) list.push(`机枪×${w.mg}`);
    stGun.textContent = list.length ? list.join(' · ') : '0';

    /*
     * 补给一栏.
     *
     * 三件补给各自的收益不是同一个量纲 (箱 ×发 / 台 ×油/秒 / 台 ×弹/秒),
     * 于是只报数量: 车库这一栏回答的是 我挂了什么, 不是 我多了多少.
     * 真正的手感差异在战场上的油条与弹药数里.
     */
    const sup = [];
    if (info.ammoBoxes) sup.push(`弹箱×${info.ammoBoxes}`);
    if (info.oilMakers) sup.push(`制油×${info.oilMakers}`);
    if (info.ammoMakers) sup.push(`制弹×${info.ammoMakers}`);
    stSupport.textContent = sup.length ? sup.join(' · ') : '无';

    /* 重心高是从地面量起的, 三种轮径混装时地面以最先触地的轮子为准 */
    stCom.textContent = `${(info.com.y - info.ground).toFixed(2)} m`;

    if (info.ok) {
      /*
       * 能开, 但可能有 没接线的动力组物品.
       * 那不是 拦下 的理由 (玩家可以先开车再接线), 但必须说出来 ——
       * 否则他会在战场上发现炮不响, 然后以为游戏坏了.
       */
      const warn = (info.warnings || []).join('；');
      stIssues.className = warn ? 'issues warn' : 'issues ok';
      stIssues.textContent = warn || '可以试驾';
      btnDrive.disabled = false;
    } else {
      stIssues.className = 'issues';
      stIssues.textContent = info.issues.join('；');
      btnDrive.disabled = true;
    }

    /*
     * 车库里的每一次改动都写回 出战车辆.
     *
     * 这是这一版的核心: 没有 保存 按钮挡在前面, 也没有 预设 会被改动牵连 ——
     * 玩家随手拆一块看看, 关掉面板去开一局, 开的就是改完的那台;
     * 想留住这个状态才去点 覆盖 / 存为预设.
     * 落盘由 home 自己做节流判断 (内容没变就不写), 这里不必再管.
     */
    home.noteBuild(builder.bp);
  };

  /* 车库里的 预设 按钮: 打开与主页同一套预设管理面板 */
  btnPresets.addEventListener('click', () => home.openGarage());
  /*
   * 回主页的出口.
   * 没有它的话, 玩家点进车辆界面之后就只能一路 试驾 才出得来 ——
   * 而建造界面是个 想去就去 的地方, 不是一条单向隧道.
   */
  btnHome.addEventListener('click', () => backToHome());

  btnClear.addEventListener('click', () => {
    builder.setBlueprint(createBlueprint());
  });

  /*
   * 面板与回调就绪后才能装载蓝图, 否则第一次校验结果没有人接收.
   *
   * 有出战车辆就摆它, 没有就摆起始车 —— 后者同时被记成第一台出战车辆,
   * 于是玩家第一次进游戏就已经有一台 可以随便改 的车, 而不是 必须先存一个预设.
   */
  if (!applyDeployedCar()) {
    builder.setBlueprint(starterBlueprint());
    home.adoptDeployed(builder.bp, '起始车');
  }

  btnDrive.addEventListener('click', () => {
    const check = validate(builder.bp);
    if (!check.ok) return;
    /* 试驾 = 开现在车库里这台, 与房间里的设置无关 */
    startBattle(quickConfig());
  });

  /* ---------- 驾驶 ---------- */

  /*
   * 收掉上一局的世界.
   *
   * 这里必须吞掉异常: 释放显存或 wasm 世界时任何一处出错, 都不该让
   * 回到主页 / 再来一局 走到一半停下 —— 那样留下的是一屏永远不会再刷新的 HUD,
   * 而玩家看到的只是 界面卡住了, 完全查不到真正出错的地方.
   * 出错就记一条日志, 换局照常继续.
   */
  function disposeBattle() {
    if (netBattle) {
      try {
        netBattle.dispose();
      } catch (err) {
        console.warn('[net] 释放联机同步失败', err);
      }
      netBattle = null;
    }
    ais.clear();
    if (gameScene) {
      try {
        gameScene.dispose();
      } catch (err) {
        console.warn('[scene] 释放战场场景失败', err);
      }
      gameScene = null;
    }
    if (physics) {
      try {
        physics.world.free();
      } catch (err) {
        console.warn('[physics] 释放物理世界失败', err);
      }
      physics = null;
    }
  }

  /*
   * 把一份名单编译成物理层要的车.
   *
   * 每个人开自己的车 (蓝图随房间消息传过来);
   * 人机开的是名单里定的那台参考车, 并按自己的难度档叠参数 ——
   * 车与难度分开传, 于是 同一台车换个难度 不需要换蓝图.
   */
  function compileSeats(seats) {
    return seats.map((seat, i) => {
      let spec;
      if (seat.bot) {
        const level = seat.level || aiDifficulty;
        const diff = DIFFICULTY[level] || DIFFICULTY.normal;
        const key = seat.enemyKey || enemyCarKey(level);
        spec = compileEnemy(key, diff.car);
        spec = paintSpec(spec, PALETTES[seat.palette] || PALETTES[0]);
      } else {
        const bp = seat.bp ? unpackBlueprint(seat.bp) : builder.bp;
        spec = compile(bp, { id: `seat${i}`, name: seat.name, wheel: WHEEL });
      }
      /* id 必须是座位号: 场景按 id 找车, 两台同 id 会让第二台画不出来 */
      spec = { ...spec, id: `seat${i}`, name: seat.name };
      return { spec, name: seat.name, bot: !!seat.bot, look: seat.look || {}, level: seat.level || null };
    });
  }

  /* 车库 试驾 / 调试直进战场: 一个人对一台人机, 用当前拼装 */
  function quickConfig() {
    /*
     * 调试直进战场: 规则也从地址栏读, 于是验收脚本能不点房间卡就开一局
     * 歼灭战 / 末日危机 / 组队 / 轰炸区.
     */
    const q = new URLSearchParams(
      location.search.replace(/^\?/, '') || location.hash.replace(/^#/, ''),
    );
    const mode = q.get('mode') || 'dm';
    const modeDef = getMode(mode);
    /*
     * 人机数可以按地址栏配 (0..5): 六座局的验收脚本靠它一次拉满,
     * 不必去房间卡上点五次 添加人机. 默认仍然是一台.
     */
    const botQ = Number(q.get('bots'));
    const bots = q.has('bots')
      ? Math.max(1, Math.min(MAX_BOTS, Number.isFinite(botQ) ? Math.round(botQ) : 1))
      : 1;
    const seats = [{
      seat: 0, name: home.getName(), look: home.getSkin(),
      bp: packBlueprint(builder.bp), bot: false, team: 'red',
    }];
    for (let i = 0; i < bots; i++) {
      seats.push({
        seat: i + 1,
        name: `人机 ${i + 1}`,
        look: {},
        bp: null,
        bot: true,
        palette: i % 5,
        level: 'normal',
        enemyKey: randomReferenceKey(),
        team: autoTeam(i + 1),
      });
    }
    return {
      mode,
      arena: q.get('arena') || modeDef.arena || 'yard',
      hp: 'standard',
      timeLimit: Number(q.get('t')) || 120,
      team: q.has('team') ? true : q.get('team') === '1' || !!modeDef.team,
      bombard: q.has('bombard') ? true : q.get('bombard') === '1',
      netKind: 'solo',
      isHost: true,
      mySeat: 0,
      seats,
    };
  }

  function startBattle(cfg) {
    togglePause(false);
    closeNetMenu();
    /* 新一局: 上一次的结算状态要清掉, 否则一开打就弹出上一局的结果 */
    outcomeShown = false;
    battleRecorded = false;
    pendingOutcome = null;
    cinemaUntil = 0;
    document.body.classList.remove('cinema');
    outcomeEl.classList.remove('on');
    hideBest();
    /*
     * 进战场前把主页与所有分页收干净.
     *
     * 这里必须由 startBattle 自己做, 不能指望调用方:
     * 车库 → 预设 → 直接点试驾 是不会经过主页的, 分页就挂在战场上,
     * 挡着瞄准还停在那里. 主页本身也一起收掉 —— 隐藏操作是幂等的,
     * 从结算 再打一局 回来时重复调用没有副作用.
     */
    home.hide();
    if (room) room.hideView();

    const conf = cfg || battleCfg || quickConfig();
    battleCfg = conf;
    conf.seats = conf.seats.slice(0, MAX_SEATS);
    conf.mySeat = Math.max(0, Math.min(conf.seats.length - 1, conf.mySeat | 0));

    /*
     * 规则归一化.
     *
     * 配置可能来自房间卡, 也可能来自调试直进战场 (quickConfig): 两边都从这里
     * 收口一次, 于是 少传一个字段 只会退回默认, 不会把 undefined 带进物理层.
     * 死斗没有计时, 于是 timeLimit 只在限时模式里生效.
     */
    const modeDef = getMode(conf.mode);
    conf.mode = modeDef.id;
    conf.timeLimit = modeDef.timed ? getTimeLimit(conf.timeLimit) : 0;
    /*
     * 模式自带的场地优先.
     *
     * 一二三木头人跑在一条专用直道上: 换了图就不是这个模式了.
     * 房间卡已经把地图锁住, 这里再收口一次 —— 调试直进战场 (地址栏) 与
     * 老房主发来的配置都绕过了房间卡, 只有这里能保证 模式与图 不会对不上.
     */
    conf.arena = modeDef.arena || conf.arena;
    /* 站点 / 情报箱 默认组队: 没有阵营, 这两个模式的 归属 就无从谈起 */
    conf.team = !!conf.team || !!modeDef.team;
    conf.bombard = !!conf.bombard;
    conf.seats.forEach((s, i) => {
      if (conf.team && !s.team) s.team = autoTeam(i);
    });

    /*
     * 每局换一个人格, 按固定顺序轮换而不是纯随机:
     * 纯随机可能连着三局都是同一个, 玩家就永远学不会 行为与名字的对应.
     */
    if (forcedPersonality) aiPersonality = forcedPersonality;
    else aiPersonality = PERSONALITY_ORDER[personalityCursor++ % PERSONALITY_ORDER.length];
    if (forcedDiff) aiDifficulty = forcedDiff;

    /* 每次进战场都是新世界: 上一局的场景与 wasm 世界一起收掉 */
    disposeBattle();

    const arena = getArena(conf.arena);

    /*
     * 造物强度必须在建世界之前写进配置:
     * 零件的血量是在 createCar 时按 hpOf(slot) 算死的, 建完再改就来不及了.
     */
    CONFIG.combat.partHpScale = getHpTier(conf.hp).scale;

    const seats = compileSeats(conf.seats);
    const looks = {};
    seats.forEach((s, i) => {
      looks[`seat${i}`] = s.look;
    });

    /*
     * 规则机.
     *
     * 三个人都要它: 组队 与 末日危机 的 谁能打谁 要问它;
     * 歼灭战 / 末日危机的 分数与计时 也在它身上.
     * 死斗 + 不组队 时它只当一个 空壳, 判胜仍走 physics.outcome.
     */
    const match = createMatch({
      mode: conf.mode,
      team: conf.team,
      bombard: conf.bombard,
      timeLimit: conf.timeLimit,
      respawn: modeDef.respawn || 0,
      seats: conf.seats.map((s) => ({ name: s.name, team: s.team || '' })),
    });

    /*
     * 玩法模式的状态.
     *
     * 老三个模式没有实现, 于是这里是 null, 物理层那一句 if 直接跳过 ——
     * 它们那条路径一个字节都没改. 新模式的状态要拿到 座位数 / 名字 / 场地半径,
     * 全是建世界之前就知道的东西.
     */
    const modeState = hasModeImpl(conf.mode)
      ? createModeState(conf.mode, {
        seats: conf.seats.length,
        names: conf.seats.map((s) => s.name),
        arenaRadius: CONFIG.world.arena,
        seed: 20261129 + conf.seats.length * 7,
        /* 阵营按 组队开关 分: 站点 / 情报箱 的归属都由这两个字段推出来 */
        team: conf.team,
        teams: conf.seats.map((s) => s.team || ''),
      })
      : null;

    /*
     * 轰炸区.
     *
     * 缩圈的 圈外持续轰炸 也走这一套: 节拍更快, 杀伤半径小一点,
     * 落点被 zone 限制在 安全圈之外 —— 圈里落弹的话, 躲进安全区反而更危险.
     */
    const ringShell = conf.mode === 'ring';
    const bombard = (conf.bombard || ringShell)
      ? createBombard(ringShell
        ? {
          first: 4.5,
          every: 3.2,
          warn: 1.2,
          blastRadius: 7,
          damage: 170,
          radius: CONFIG.world.arena,
          zone: () => (modeState && modeState.radius ? modeState.radius + 1.5 : 0),
        }
        : { arenaRadius: CONFIG.world.arena })
      : null;

    physics = createPhysics(RAPIER, {
      arena,
      specs: seats.map((s) => ({ spec: s.spec, name: s.name, bot: s.bot })),
      playerIndex: conf.mySeat,
      match,
      /* 丧尸场与轰炸区: 各自一个纯数据对象, 由物理层每步推进 */
      horde: conf.mode === 'horde' ? createHorde() : null,
      bombard,
      modeState,
    });
    /* 这一局的枪械强度: 竞技模式整体压低, 娱乐模式各模式自己定 (见 rules.js) */
    physics.modeGunScale = modeDef.gun === undefined ? 1 : modeDef.gun;
    /* 缩圈的轰炸区交给模式自己读: 客机的落点表要从 modeState 过线 */
    if (ringShell && modeState) modeState.bombard = physics.bombard;
    gameScene = new GameScene(renderer, view, physics.terrain, physics.cars, physics.player, {
      /* 每个人都穿自己在皮肤页选的那一套, 于是四个人同屏也分得清 */
      playerLook: seats[conf.mySeat].look,
      looks,
      /* 组队时名字跟着队色走, 与名册上的队色点同一份数据 */
      teamMode: match.team,
      teams: match.teams,
    });
    /* 调试出口: 验收脚本要能读 血量 / 胜负 / 座位 这些运行时状态 */
    if (DEBUG) window.__physics = physics;
    if (DEBUG) window.__scene = gameScene;
    if (camScale > 0) gameScene.camScale = camScale;
    /* look 参数顺带当初始环视角度用, 方便从任意侧面截图 */
    if (lookDeg) gameScene.lookYaw = (lookDeg * Math.PI) / 180;

    /*
     * 人机控制器: 一人一个, 目标在每一帧重算成 最近的活人.
     * 单机里 physics.enemy 也是这么来的 (见 updateTargets), 于是 HUD 与 AI
     * 指向同一台车 —— 否则面板写着 追猎者, AI 却去追游荡者.
     */
    ais = new Map();
    physics.cars.forEach((car, i) => {
      if (!seats[i].bot) return;
      ais.set(i, new AIDriver(car, physics.player, {
        personality: PERSONALITY_ORDER[(personalityCursor + i) % PERSONALITY_ORDER.length],
        /*
         * 难度按座位走: 房间里一台木桩 + 一台大师 是合法的组合.
         * 调试参数 diff 优先, 因为验收脚本要能一次把整局压到某一档.
         */
        difficulty: forcedDiff || seats[i].level || aiDifficulty,
      }));
    });
    /* 旧路径里的 ai 仍然指向 第一个敌人, 结算页与提示都读它 */
    ai = ais.size ? [...ais.values()][0] : null;

    netBattle = conf.netKind === 'net'
      ? new NetBattle({
        net,
        isHost: !!conf.isHost,
        mySeat: conf.mySeat,
        physics,
        scene: gameScene,
      })
      : null;
    if (DEBUG) window.__netbattle = netBattle;
    if (netBattle) {
      netBattle.onOver = (seat, wst, res) => {
        /*
         * 客机的收局在快照里: 歼灭战 / 末日危机的规则机结果先由 applyMatch
         * 落到 physics.match.result, 这里只负责把它交给结算页.
         * 死斗没有规则机结果, 仍走 winnerSeat.
         */
        if (res) {
          const winner = res.winnerSeat !== null ? physics.cars[res.winnerSeat] : null;
          playOutcome({
            mode: res.mode,
            winner,
            draw: !!res.draw,
            clock: res.clock || physics.clock || 0,
            bestSeat: res.bestSeat,
            wstats: wst || null,
          });
          return;
        }
        const winner = physics.cars[seat] || null;
        playOutcome({ winner, draw: !winner, clock: physics.clock || 0, wstats: wst || null });
      };
      /*
       * 客机收到一份不含模式状态的快照: 对面是 0.39.x 的老房主.
       * 这时圈不会缩、核心不会落, 与其让玩家对着一个不动的世界打,
       * 不如说清楚 —— 提示一次, 下一局换成同一版本再开.
       */
      netBattle.onModeMissing = () => {
        showToast('房主版本较旧 · 玩法模式需要两端同一版本, 这一局的模式读数不会更新', 6);
      };
      document.body.classList.add('netgame');
    } else {
      document.body.classList.remove('netgame');
    }

    impactLevel = 0;
    hitFlash = 0;
    toastLeft = 0;
    disabledShown = false;
    fuelWarned = false;
    toast.classList.remove('on');


    /* 开局先让车落到地面. 客机不跑物理, 位置由房主的快照决定 */
    if (!netBattle || netBattle.isHost) {
      for (let i = 0; i < 90; i++) stepOnce();
      physics.pendingHits.length = 0;
      /*
       * 这 90 步只是为了把车从出生高度落稳, 不该算进对局时间 ——
       * 倒计时从 120 秒起跳, 玩家看到的却已经是 118 秒, 读起来像计时坏了.
       */
      if (physics.match) {
        physics.match.clock = 0;
        physics.match.events.length = 0;
      }
    }

    mode = 'drive';
    audio.ensure();
    audio.startEngine();
    /*
     * 战场里把音乐压下去而不是停掉.
     *
     * 停掉之后再回来要重新起, 而且 忽然没声 听起来像出错;
     * 压到 18% 则保留了一层底色, 引擎与炮声仍然清清楚楚在它前面。
     */
    audio.duckMusic(true);
    builder.setEnabled(false);
    input.setBuildMode(false);
    /*
     * 进战场必须把 主页 与 建造 两个 body 状态都摘掉.
     *
     * 之前只摘了 building, 于是 从主页点 单人游戏 → 出战 时 body 还挂着 home,
     * 而 CSS 里 body.home #weapon / #enemy / #status 全部 display:none ——
     * 玩家看到的是 所有 HUD 一起消失, 而不是只有弹药框.
     * 直进战场的调试参数 (skipHome) 恰好会摘掉 home, 所以这个坑只在真实路径上出现.
     */
    document.body.classList.remove('building');
    document.body.classList.remove('home');
    buildWeaponPanel();
    buildStatusMap();
    buildRoster();
    updateHud();

    /*
     * 开局报一句: 场地 + 这一局玩的是什么.
     * 场地决定打法, 模式决定这一局怎么算赢 —— 都要在开跑前知道.
     * 模式名一律取规则表里的那一条, 不在这里按人数拼 死斗:
     * 拼一次就把 追猎 / 站点 也说成死斗.
     * 木头人 的场地名与模式名是同一个词, 这时不重复念两遍.
     */
    const modeName = getMode(conf.mode).name;
    const alone = arena.name === modeName;
    const who = conf.seats.length > 2 ? `${conf.seats.length} 人 · ${modeName}` : modeName;
    showToast(`${alone ? '' : arena.name + ' · '}${who}`, 4);
    hudHint.classList.remove('fade');
    setTimeout(() => hudHint.classList.add('fade'), 7000);
  }

  function backToBuild() {
    togglePause(false);
    mode = 'build';
    audio.stopEngine();
    /* 建造界面里的人是比例尺, 站着才有用 */
    builder.setPilotIdle(false);
    /* 回车库就没有引擎在争频段了, 音乐还原到正常音量 */
    audio.duckMusic(false);
    document.body.classList.add('building');
    builder.setEnabled(true);
    /* 回车库同样落在 车辆界面 的俯视机位, 与从主页点进来是同一个地方 */
    builder.setView('car');
    input.setBuildMode(true);
    impactLayer.style.opacity = '0';
    hitmark.style.opacity = '0';
    /* 造价菜单只在车库里有意义, 每次进来都回到统计面板 */
    setCostPanel(false);
    builder.rebuild();
  }

  /*
   * 回到房间卡.
   *
   * 与 backToHome 的区别只有一条: 房间还在.
   * 联机对局里 按 Esc → 回房间 不该退房, 单机里 回房间 就是 再开一局 的入口.
   * 于是这里只收战场, 然后把房间页放回来.
   */
  function backToRoom() {
    togglePause(false);
    closeNetMenu();
    mode = 'home';
    outcomeShown = false;
    pendingOutcome = null;
    outcomeEl.classList.remove('on');
    hideBest();
    audio.stopEngine();
    audio.duckMusic(false);
    disposeBattle();
    document.body.classList.remove('building');
    document.body.classList.remove('cinema');
    document.body.classList.remove('netgame');
    document.body.classList.add('home');
    ai = null;
    builder.setEnabled(false);
    builder.setPilotIdle(true);
    builder.setView('home');
    input.setBuildMode(false);
    impactLayer.style.opacity = '0';
    hitmark.style.opacity = '0';
    home.hide();
    if (!room) return;
    if (!room.isOpen()) room.openRoom(net.inRoom ? 'net' : 'solo');
    else room.showView();
  }

  /*
   * 回到主页.
   *
   * 与 backToBuild 的区别: 这里要把战场收掉 (释放 wasm 世界), 并把相机
   * 拉回主页特写. 不这样做的话, 从战场退回主页再进车库, 车库会停在
   * 上一局的相机位置上.
   */
  function backToHome() {
    togglePause(false);
    mode = 'home';
    outcomeShown = false;
    outcomeEl.classList.remove('on');
    audio.stopEngine();
    audio.duckMusic(false);
    disposeBattle();
    /*
     * 先把 主页 这个 body 状态挂上, 再收别的东西.
     * 之前所有收尾都在挂类之前, 收到一半出错就停在 战场 HUD 还亮着 的状态.
     */
    document.body.classList.remove('building');
    document.body.classList.remove('cinema');
    document.body.classList.add('home');
    ai = null;
    ais.clear();
    netBattle = null;
    document.body.classList.remove('netgame');
    closeNetMenu();
    builder.setEnabled(false);
    builder.setPilotIdle(true);
    builder.setView('home');
    input.setBuildMode(false);
    impactLayer.style.opacity = '0';
    hitmark.style.opacity = '0';
    home.show();
    home.refreshPresets();
    /*
     * 回到主界面时把出战车辆摆回来.
     *
     * 车库里的拼装 本身就是 出战车辆, 于是正常情况下这一句是空操作;
     * 它守的是 战场里被改动过 / 房间卡换过车 的那条路 ——
     * 封面永远跟着同一台车走, 不会停在某一局的临时状态上.
     */
    applyDeployedCar();
  }

  /*
   * 全场最佳.
   *
   * 版式照守望摇篮的 POTG 卡: 标签 / 黄色大名字 / 本局数据.
   * 不再逐字打点 —— 三行字有各自的淡入延迟 (见 index.html 的 .tag .nm .st),
   * 视线会自然从上往下读完, 又不至于像打字机那样拖住结算.
   *
   * 数据取胜者的账: 单机与房主直接读 car.stats, 客机读快照里带过来的
   * 三个数 (shots / hits / dealt), 否则客机那三行永远是 0.
   */
  function bestNumbers(car, raw, m, seat) {
    /* 歼灭战 / 末日危机的全场最佳看分与击杀, 不看命中率 */
    if (m && (m.mode === 'annihilation' || m.mode === 'horde') && seat !== null && seat !== undefined) {
      return {
        acc: String(Math.round(m.scores[seat] || 0)),
        dealt: String(m.mode === 'horde' ? m.zombieKills[seat] || 0 : m.kills[seat] || 0),
      };
    }
    const s = raw
      ? { shots: raw[0] || 0, hits: raw[1] || 0, dealt: raw[2] || 0 }
      : (car && car.stats) || {};
    const shots = s.shots || 0;
    const hits = Math.min(s.hits || 0, shots);
    return {
      acc: shots > 0 ? `${Math.round((hits / shots) * 100)}%` : '--',
      dealt: Math.round(s.dealt || 0),
    };
  }

  function showBest(name, car, raw, m, bestSeat) {
    if (!bestBanner) return;
    if (bestName) bestName.textContent = name || '无人';
    const n = name ? bestNumbers(car, raw, m, bestSeat) : { acc: '--', dealt: '--' };
    if (bestAcc) bestAcc.textContent = n.acc;
    if (bestDealt) bestDealt.textContent = n.dealt;
    /* 复位再挂上, 于是连打两局时三行字会重新淡入一次 */
    bestBanner.classList.remove('on');
    void bestBanner.offsetWidth;
    bestBanner.classList.add('on');
  }

  function hideBest() {
    if (bestBanner) bestBanner.classList.remove('on');
  }

  /* 车的名字: 联机时是玩家名, 单机时是人机序号 */
  function carName(car) {
    if (!car) return '';
    if (car.name) return car.name;
    return (car.spec && car.spec.name) || '无名的车';
  }

  /*
   * 结算前的演出: 先给赢家一个特写与一圈金色火星, 同时把 全场最佳 打出来,
   * 3.2 秒后再弹结算面板.
   *
   * 平局没有赢家可看, 直接弹面板 —— 但 全场最佳 仍要打一句 无人.
   *
   * 全场最佳 与 赢家 可以不是同一个人: 歼灭战看分, 末日危机看分,
   * 死斗看 活到最后. 于是 o.bestSeat 由规则机给, 没给就退回赢家.
   * 组队时名字后面挂一个（红队）, 否则四个人同屏只写名字分不出谁跟谁一伙.
   */
  function playOutcome(o) {
    if (outcomeShown) return;
    outcomeShown = true;
    pendingOutcome = o || null;
    const winner = o && !o.draw ? o.winner : null;
    const m = physics ? physics.match : null;

    const bestSeat =
      o && o.bestSeat !== undefined && o.bestSeat !== null
        ? o.bestSeat
        : winner
          ? winner.seatIndex
          : null;
    const bestCar =
      bestSeat !== null && bestSeat !== undefined && physics ? physics.cars[bestSeat] : null;
    const bestLabel = bestCar ? carName(bestCar) + teamSuffix(m, bestSeat) : '';

    paintBestKeys(m);

    if (winner && gameScene) {
      gameScene.focusOn(winner);
      gameScene.celebrate(winner);
      showBest(bestLabel, bestCar, o && o.wstats, m, bestSeat);
      cinemaUntil = performance.now() + 3200;
      document.body.classList.add('cinema');
    } else {
      showBest(bestLabel, bestCar, null, m, bestSeat);
      showOutcome(o);
    }
  }

  /* 三行数据的抬头随模式换: 歼灭战与末日危机看的是 分 与 击杀 */
  function paintBestKeys(m) {
    if (!bestKey1 || !bestKey2) return;
    if (m && m.mode === 'annihilation') {
      bestKey1.textContent = '得分';
      bestKey2.textContent = '击杀';
    } else if (m && m.mode === 'horde') {
      bestKey1.textContent = '得分';
      bestKey2.textContent = '击杀丧尸';
    } else if (m && physics && physics.modeState) {
      bestKey1.textContent = '得分';
      bestKey2.textContent = '击杀';
    } else {
      bestKey1.textContent = '命中率';
      bestKey2.textContent = '造成伤害';
    }
  }

  /*
   * 结算界面.
   *
   * 三种结果: 赢 / 输 / 平. 文案不写 击杀, 因为没有击杀 —— 是把人打倒.
   * 副行报 全场最佳 与 这一局有几个人, 于是玩家知道自己赢的是哪一场混战.
   */
  function showOutcome(o) {
    if (DEBUG) window.__outcomeAt = performance.now();
    gameScene && gameScene.clearFocus && gameScene.clearFocus();
    const draw = o.draw;
    const winner = draw ? null : o.winner;
    /*
     * 组队时队友赢也算自己赢: 否则四个人里三个人打得好, 只有最后那一下的人加胜场.
     * sameSideOf 在非组队 / 末日危机下自己会给出 false / true, 这里不再分叉.
     */
    const won = !!winner && (winner === physics.player || sameSideOf(physics.player, winner));
    const m = physics ? physics.match : null;
    const mode = getMode(m ? m.mode : 'dm');
    const mySeat = physics.player ? physics.player.seatIndex | 0 : 0;

    /*
     * 记一笔战绩与成就.
     *
     * 只在这一处记: 结算面板是这一局唯一 收场 的地方, 再打一局 / 回房间
     * 都会重新走 startBattle, 于是 battleRecorded 一定被复位.
     * 数据全部取玩家自己那一本账 (m.kills 按座位, car.stats 是玩家车的).
     */
    if (!battleRecorded) {
      battleRecorded = true;
      const st = (physics.player && physics.player.stats) || {};
      const got = home.recordBattle({
        mode: m ? m.mode : 'dm',
        won,
        draw: !!draw,
        kills: m && m.kills ? m.kills[mySeat] || 0 : 0,
        zombieKills: m && m.zombieKills ? m.zombieKills[mySeat] || 0 : 0,
        damage: st.dealt || 0,
        shots: st.shots || 0,
        hits: st.hits || 0,
      });
      for (const a of got) showToast(`称号解锁 · ${a.name}`, 3.4);
    }

    outcomeText.textContent = draw ? '平 局' : won ? '胜 利' : '败 北';
    outcomeText.className = 'res ' + (draw ? 'draw' : won ? 'win' : 'lose');

    if (draw) {
      outcomeSub.textContent =
        m && m.mode === 'horde' ? `${mode.name} · 时间到 · 谁都没有得分` : '最后一个人也倒下了';
    } else {
      const seat = winner ? winner.seatIndex : null;
      const name = carName(winner) + teamSuffix(m, seat);
      const bestScore = m && seat !== null ? Math.round(m.scores[seat] || 0) : 0;
      const myScore = m ? Math.round(m.scores[mySeat] || 0) : 0;

      if (m && m.mode === 'annihilation') {
        outcomeSub.textContent = won
          ? `${mode.name} · 时间到 · 你的分数 ${myScore}`
          : `${mode.name} · 时间到 · ${name} 以 ${bestScore} 分获胜`;
      } else if (m && m.mode === 'horde') {
        const last = m.result && m.result.reason === 'lastAlive';
        outcomeSub.textContent = won
          ? `${mode.name} · ${last ? '最后的幸存者' : '时间到'} · 你的分数 ${myScore}`
          : `${mode.name} · ${last ? '最后的幸存者' : '时间到'} · ${name} 获胜`;
      } else {
        const many = physics.cars.length > 2 ? `${physics.cars.length} 人混战` : '死斗';
        outcomeSub.textContent = won ? `${many} · 你活到了最后` : `${many} · 全场最佳是 ${name}`;
      }
    }

    /*
     * 联机客机的命中率与伤害也随快照同步了 (每台车一份 stats),
     * 于是这里不再压暗, 与单机读同一套统计.
     */
    paintStats(o.clock || 0);

    /* 单机与房主可以 再打一局; 客机只能回房间等房主开下一局 */
    const again = document.getElementById('btnOutcomeAgain');
    const homeBtn = document.getElementById('btnOutcomeHome');
    if (again) {
      again.textContent = netBattle ? '回房间' : '再打一局';
      again.onclick = () => {
        outcomeEl.classList.remove('on');
        hideBest();
        outcomeShown = false;
        if (netBattle) backToRoom();
        else startBattle();
      };
    }
    if (homeBtn) {
      homeBtn.textContent = battleCfg && battleCfg.netKind === 'net' ? '回主页' : '回房间';
      homeBtn.onclick = () => {
        outcomeEl.classList.remove('on');
        hideBest();
        outcomeShown = false;
        if (battleCfg && battleCfg.netKind === 'net') backToHome();
        else backToRoom();
      };
    }

    outcomeEl.classList.add('on');
    hitmark.style.opacity = '0';
  }

  /*
   * 结算页的对局数据.
   *
   * 只取玩家自己的账: 对手打得多准与玩家无关, 摆两列数字只会让人不知道在看谁.
   * 命中率的定义是 直击命中 / 开火数, 溅射不算命中 ——
   * 否则一发爆破弹炸到六块零件, 命中率会跳到六倍.
   * 一发没打出去时显示 -- 而不是 0%, 因为 没开枪 和 一枪没中 是两件事.
   */
  function paintStats(seconds) {
    const s = (physics.player && physics.player.stats) || { shots: 0, hits: 0, dealt: 0 };
    const m = Math.floor(seconds / 60);
    const sec = Math.floor(seconds % 60);
    osTime.innerHTML = `${m}<small>分</small>${String(sec).padStart(2, '0')}<small>秒</small>`;

    if (s.shots > 0) {
      const acc = Math.round((Math.min(s.hits, s.shots) / s.shots) * 100);
      osAcc.textContent = `${acc}%`;
    } else {
      osAcc.textContent = '--';
    }
    osDealt.textContent = Math.round(s.dealt);
    /*
     * 没开过枪就把两列压暗: 一局纯靠撞赢下来的, 命中率那一格没有意义,
     * 亮着会让人以为统计出错.
     */
    outcomeStats.classList.toggle('dim', s.shots === 0);
  }

  /* 结算页两个按钮的点击行为随模式变化, 由 showOutcome 每次重写 (见上) */

  /*
   * 复活.
   *
   * 规则机只给 哪个座位 该复活了; 换车 / 刷表现 / 接回 AI 三件事在这里做.
   * 物件引用必须一起换掉: ais 里的 self 还指着上一台残骸的话, 那台人机的
   * 控制器会一直对着一具空刚体打方向.
   */
  function drainRespawns() {
    const m = physics.match;
    if (!m || !m.events || !m.events.length) return;
    for (const ev of m.events) {
      if (ev.type !== 'respawn') continue;
      const fresh = respawnCar(physics, ev.seat);
      if (!fresh) continue;

      const view = gameScene && gameScene.views.get(fresh.id);
      if (view && view.restoreAll) view.restoreAll();
      if (gameScene) gameScene.player = physics.player;

      const driver = ais.get(ev.seat);
      if (driver) driver.self = fresh;

      const mine = (physics.player && physics.player.seatIndex === ev.seat);
      if (mine) {
        /* 新车的统计从零开始, 分数在规则机里, 于是这里只清提示状态 */
        disabledShown = false;
        fuelWarned = false;
        showToast('已复活 · 车辆状态重置', 2.4);
      } else {
        showToast(`${fresh.name || '对手'} 复活`, 1.8);
      }
    }
  }

  /*
   * 最近的敌人.
   *
   * 多个人同屏时 HUD 与 AI 都必须指向同一台车: 面板写着 A 的血量,
   * AI 却在追 B, 玩家会以为血条坏了. 于是每一帧按距离重选一次,
   * physics.enemy 只是 当前镜头里的对手, 不再代表 唯一对手.
   *
   * 组队时跳过队友: 人机不该对着同队的人追一局. 末日危机里目标换成丧尸 ——
   * 车手之间免伤, 对着一台打不烂的车开炮等于不开炮.
   */
  function nearestEnemy(car) {
    const m = physics.match;
    let best = null;
    let bd = Infinity;

    if (m && m.mode === 'horde' && physics.horde) {
      for (const z of physics.horde.list) {
        if (z.state === 'dead') continue;
        const p = zombieWorld(z, physics.cars, {});
        const a = car.chassis.translation();
        const d = Math.hypot(a.x - p.x, a.z - p.z);
        if (d < bd) {
          bd = d;
          best = zombieTargetOf(z);
        }
      }
      if (best) return best;
    }

    for (const other of physics.cars) {
      if (other === car) continue;
      if (other.rider && !other.rider.alive) continue;
      if (sameSideOf(car, other)) continue;
      const a = car.chassis.translation();
      const b = other.chassis.translation();
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      if (d < bd) {
        bd = d;
        best = other;
      }
    }
    if (best) return best;

    /* 全队都活着 / 没有可打的目标: 退回 任意一台别人的车, 只是为了不空转 */
    return physics.cars.find((c) => c !== car) || null;
  }

  /* 同队判定: 与物理层同一个口径, 只是包一层空值 */
  function sameSideOf(a, b) {
    const m = physics.match;
    if (!m || !a || !b) return false;
    if (m.mode === 'horde') return true;
    if (!m.team) return false;
    const ta = m.teams[a.seatIndex | 0];
    const tb = m.teams[b.seatIndex | 0];
    return !!ta && ta === tb;
  }

  /*
   * 给 AI 用的丧尸适配器.
   *
   * AIDriver 只认识 chassis.translation / linvel 与 rider.alive 这几样,
   * 于是丧尸不用进物理世界, 只要在这里装成一台 速度为零的车.
   * 每次取用它都现算位置: 趴在车上的丧尸是跟着车动的.
   */
  function zombieTargetOf(z) {
    const pos = () => zombieWorld(z, physics.cars, {});
    return {
      isZombie: true,
      zombie: z,
      rider: { alive: true },
      chassis: {
        translation: () => {
          const p = pos();
          return { x: p.x, y: p.y, z: p.z };
        },
        linvel: () => ({ x: 0, y: 0, z: 0 }),
      },
    };
  }

  function updateTargets() {
    physics.enemy = nearestEnemy(physics.player);
    for (const [i, driver] of ais) {
      const self = physics.cars[i];
      const target = nearestEnemy(self);
      if (target) driver.target = target;
    }
  }

  function stepOnce() {
    /* 客机不推进物理: 位置与损坏都由房主的快照决定 (见 frame) */
    if (netBattle && !netBattle.isHost) return;

    /*
     * 运镜期间玩家不再操控: 胜负已定, 再让他补一炮没有意义,
     * 而 镜头已经切走却还在开火 会让特写里突然冒出一发流弹.
     */
    const playerInput = cinemaUntil > 0 ? IDLE : autoDrive ? AUTO : input.state();
    if (autoFire) {
      /* 调试开火: 所有引擎键一起点亮, 于是每门炮都响, 截图才拍得到弹道 */
      for (let i = 0; i < playerInput.engines.length; i++) playerInput.engines[i] = true;
    }

    updateTargets();

    /*
     * 每个座位一份输入: 本地玩家用键鼠, 人机用 AI, 其余座位用房主收到的远程按键.
     * 顺序必须与 physics.cars 一致 —— 物理层按下标取输入.
     */
    const myIndex = physics.player.seatIndex | 0;
    const inputs = physics.cars.map((car, i) => {
      if (i === myIndex) return playerInput;
      const driver = ais.get(i);
      if (driver) return driver.update(CONFIG.fixedDt);
      if (netBattle) return netBattle.inputFor(i);
      return IDLE;
    });

    const impacts = stepPhysics(physics, inputs);
    for (const imp of impacts) {
      const s = gameScene.onImpact(imp);
      if (s > 0) impactLevel = Math.max(impactLevel, s);
      for (const driver of ais.values()) {
        if (imp.a === driver.self || imp.b === driver.self) driver.notifyImpact();
      }
    }
    drainPropHits();
    drainPickups();
    /* 复活: 规则机只给座位号, 换车由这里做 */
    drainRespawns();
    /* 断结构的事件在物理层产生, 每步都得取走, 否则会一直堆着 */
    drainTears();
    drainBlows();
    drainBoosts();
    drainCurve();
    drainRepairs();
  }

  /*
   * 车撞木桶.
   *
   * 物理层已经算完冲量, 这里只补声音. 用力度换算音量,
   * 于是 蹭一下 与 整个车头撞进去 听得出区别.
   */
  function drainPropHits() {
    const list = physics.propHits;
    if (list.length === 0) return;
    for (const h of list) {
      const t = h.car.chassis.translation();
      const force = Math.min(1, h.force / 26000);
      audio.impact(0.4 + force * 0.6, h.car === physics.player ? 0 : 20);
      void t;
    }
    list.length = 0;
  }

  /*
   * 地图补给被捡走.
   *
   * 只在 玩家自己捡到 时给提示与声音: 敌人捡了补给不该在玩家屏幕上弹字,
   * 但声音要给一点点 (远处一声闷响), 于是 玩家知道 那边有东西被拿走了.
   */
  function drainPickups() {
    const list = physics.pickupEvents;
    if (!list || list.length === 0) return;
    for (const ev of list) {
      const mine = ev.car === physics.player;
      if (netBattle) netBattle.notePickup(ev);
      audio.hitWood(mine ? 0 : 14);
      if (!mine) continue;
      const n = Math.round(ev.amount);
      showToast(ev.kind === 'fuel' ? `捡到油桶 · 油量 +${n}` : `捡到弹药箱 · 弹药 +${n}`, 1.8);
    }
    list.length = 0;
  }

  /* 命中事件集中在这里消费: 物理层只负责记录, 播放什么由渲染层决定 */
  function drainHits() {
    const hits = physics.pendingHits;
    if (hits.length === 0) return;
    for (const ev of hits) {
      const s = gameScene.applyHit(ev);
      if (s > 0) impactLevel = Math.max(impactLevel, s);
      /*
       * 房主把命中现象转给客机: 客机不跑物理, 不知道 打中了哪儿.
       * 只转表现, 不转伤害 —— 伤害已经包含在下一份快照的血量里.
       */
      if (netBattle) netBattle.noteHit(ev);
      if (ev.car && ev.car !== physics.player) {
        hitFlash = 0.18;
        for (const driver of ais.values()) {
          if (driver.self === ev.car) driver.notifyHit();
        }
      }
    }
    hits.length = 0;
  }

  /*
   * 击杀反馈: 人倒了, 那台车原地炸开.
   *
   * 表现层负责火球与震屏, 这里只补 击毁 的那一句提示与音频总线 ——
   * 提示必须说 是谁 被击毁, 否则混战里四个座位同时响, 玩家不知道死了哪一台.
   */
  function drainBlows() {
    const list = physics.blows;
    if (!list || list.length === 0) return;
    for (const ev of list) {
      if (netBattle) netBattle.noteBlow(ev);
      gameScene.onCarBlow(ev);
      if (ev.car === physics.player) {
        showToast('你的车被击毁', 2.6);
        /* 只有自己这台车没了才压红屏: 打爆别人的车把屏幕染红, 读起来像 我挨打了 */
        killFlash = 1.0;
      } else {
        showToast(`击毁 ${ev.name || '对手'}`, 2.6);
      }
    }
    list.length = 0;
  }

  /* 结构断裂同样要消费: 撕裂声, 碎屑, 震屏都在这里发生 */
  function drainTears() {
    const list = physics.tears;
    if (!list || list.length === 0) return;
    for (const ev of list) {
      if (netBattle) netBattle.noteTear(ev);
      gameScene.onTear(ev);
      if (ev.car === physics.player && ev.heavy) {
        showToast('车身被撕开一截', 2.2);
      }
    }
    list.length = 0;
  }

  /* 推进器点火的那一帧: 一声喷流. 喷焰本身由 scene 每帧按状态画 */
  /*
   * 玩法模式的一次性事件: 核心爆炸 / 够狠的碰撞 / 核心落地 / 加冕 / 圈缩小.
   *
   * 模式在 modes.js 里算, 但 该响一声 / 该冒一团火 的时刻只有这里知道
   * 车在哪, 于是声音按 到玩家的距离 衰减, 页面上的字只提示与玩家有关的那几条.
   */
  function drainModeEvents() {
    const list = physics.modeEvents;
    if (!list || list.length === 0) return;
    const me = physics.player ? physics.player.chassis.translation() : { x: 0, y: 0, z: 0 };
    for (const ev of list) {
      gameScene.onModeEvent(ev);
      /* 房主把这一条也转给客机: 客机不跑模式, 不知道炸了 / 缩了 */
      if (netBattle) netBattle.noteModeEvent(ev);
      const p = ev.point || me;
      const d = Math.hypot((p.x || 0) - me.x, (p.z || 0) - me.z);

      if (ev.type === 'bombBoom') {
        audio.breakMetal(d, true);
        audio.impact(1, d);
        const c = ev.car;
        if (c === physics.player) showToast('核心在你车上炸了', 2.6);
        else if (c && c.name) showToast(`${c.name} 的核心炸了`, 2.2);
      } else if (ev.type === 'bumpHit') {
        audio.hitMetal(d, 1);
      } else if (ev.type === 'bombAttach') {
        audio.ui();
        const c = ev.car;
        if (c === physics.player) showToast('核心贴到你车上了 · 先慢三秒, 之后会加速', 3);
        else if (c && c.name) showToast(`核心贴到了 ${c.name}`, 2.4);
      } else if (ev.type === 'bombPass') {
        audio.ui();
        const c = ev.car;
        const from = ev.from;
        if (c === physics.player) showToast('核心到你手上了 · 三秒内传不出去', 2.8);
        else if (from === physics.player) showToast('甩掉了', 1.6);
      } else if (ev.type === 'coreSpawn') {
        audio.ui();
        showToast('曲率核心落地 · 停进去充能', 2.6);
      } else if (ev.type === 'coreCrown') {
        audio.breakMetal(d, false);
        const c = ev.car;
        if (c === physics.player) showToast('加冕 · 推力与回血强化三十秒', 3);
        else if (c && c.name) showToast(`${c.name} 拿到核心`, 2.2);
      } else if (ev.type === 'ringShrink') {
        audio.ui();
        showToast(`安全圈收到 ${Math.round(ev.radius || 0)} 米`, 2.2);
      } else if (ev.type === 'pointCapture') {
        audio.ui();
        const st = physics.modeState;
        const mine = st && physics.player ? st.sideOf[physics.player.seatIndex] : -1;
        const key = (st && st.points) ? (st.points.find((p) => p.x === ev.point.x && p.z === ev.point.z) || {}).key : '';
        showToast(ev.side === mine ? `${key || ''} 点拿下了` : `敌方拿下 ${key || ''} 点`, 2.2);
      } else if (ev.type === 'huntTake') {
        audio.ui();
        const c = ev.car;
        if (c === physics.player) showToast('你现在是猎人 · 追杀其余人', 2.8);
        else if (c && c.name) showToast(`${c.name} 成了猎人`, 2.2);
      } else if (ev.type === 'modeShell') {
        audio.breakMetal(d, true);
        audio.impact(1, d);
      } else if (ev.type === 'redlightWarn') {
        /* 只留声音与灯, 不再给文字提示: 木头人转没转身要自己看 */
        audio.ui();
      } else if (ev.type === 'redlightGo') {
        audio.ui();
      } else if (ev.type === 'redlightCaught') {
        audio.impact(0.6, d);
      } else if (ev.type === 'redlightFinish') {
        audio.breakMetal(d, false);
        const c = ev.car;
        if (c && c !== physics.player && c.name) showToast(`${c.name} 冲线了`, 2.4);
      } else if (ev.type === 'intelPush') {
        audio.hitWood(d);
      } else if (ev.type === 'intelGoal') {
        audio.breakMetal(d, true);
        const c = ev.car;
        if (c && c !== physics.player && c.name) showToast(`${c.name} 把情报箱送进基地`, 2.8);
        else if (c === physics.player) showToast('情报箱送达', 2.4);
      } else if (ev.type === 'intelReset') {
        audio.ui();
        showToast('情报箱掉进水里 · 已放回场中', 2.2);
      }
    }
    list.length = 0;
  }

  function drainBoosts() {
    const list = physics.boosts;
    if (!list || list.length === 0) return;
    for (const ev of list) {
      if (netBattle) netBattle.noteBoost(ev);
      gameScene.onBoost(ev);
    }
    list.length = 0;
  }

  /* 曲率启停: 一次进 / 一次出, 各一次重反馈 */
  function drainCurve() {    const list = physics.curveEvents;
    if (!list || list.length === 0) return;
    for (const ev of list) {
      if (netBattle) netBattle.noteCurve(ev);
      gameScene.onCurve(ev);
      if (ev.car === physics.player && ev.type === 'start') {
        showToast('曲率启动 · 炮闩锁死, 车体承压', 2.0);
      }
    }
    list.length = 0;
  }

  /*
   * 维修.
   *
   * 物理层已经把血加回去了, 这里只做两件事: 把那一格的颜色刷回健康色,
   * 以及在焊点上冒一点火花. 一格一格的刷新才是 它在修 的读法 ——
   * 如果只在修完时刷一次, 玩家会以为 维修器 是个定时回血 buff.
   */
  function drainRepairs() {
    const list = physics.repairs;
    if (!list || list.length === 0) return;
    for (const ev of list) {
      if (netBattle) netBattle.noteRepair(ev);
      gameScene.onRepair(ev);
    }
    list.length = 0;
  }

  /* ---------- 武器面板 ---------- */

  /*
   * 一辆车上可以同时装三种炮, 于是面板不再是一行 当前弹种,
   * 而是 一条炮位一行. 打掉哪一门, 那一行就变灰 ——
   * 玩家不需要读文字就知道自己还剩几条火力通道.
   */
  let weaponRows = [];
  /* 推进那一条单独记: 它没有 slot 也没有弹药, 只有 最热的那一块 */
  let boostRow = null;

  function buildWeaponPanel() {
    weaponList.innerHTML = '';
    weaponRows = [];
    boostRow = null;

    const w = physics.player.weapon;
    if (!w || w.slots.length === 0) {
      const p = document.createElement('div');
      p.className = 'wrow';
      p.innerHTML = '<span class="n">无武器</span>';
      weaponList.appendChild(p);
      buildBoostRow();
      return;
    }

    for (const slot of w.slots) {
      const def = WEAPONS[slot.weapon];
      const row = document.createElement('div');
      row.className = 'wrow';
      /*
       * 键位角标.
       *
       * 这门炮由 它挂的那台引擎的键 点火, 所以键位必须写在炮名旁边:
       * 玩家在战场上没法回头去看车库里的接线图.
       * 未接线 (engine < 0) 时角标写 断, 整行压暗 —— 它永远不响.
       */
      const unlinked = slot.engine === undefined || slot.engine < 0;
      const keyTxt = unlinked ? '断' : engineKeyLabel(slot.engine);
      if (unlinked) row.classList.add('unlinked');
      row.innerHTML =
        `<span class="n">${def.short}</span>` +
        `<em class="k">${keyTxt}</em>` +
        '<div class="bar"><i></i></div>' +
        `<b class="a">${ammoText(slot.ammo)}</b>`;

      /*
       * 操作行: 开关 + 仰角 (只有高射炮有仰角).
       *
       * 这两个控件直接读写 slot 上的字段, 不经过 input ——
       * 三门炮各有各的开关, 而 input 是整台车共用的一份.
       * 开关永远在; 仰角滑块只有 elevAdjust 的炮才有, 没有的那门
       * 把开关并进上面的弹药行, 于是 HUD 少一行.
       */
      const ctl = document.createElement('div');
      ctl.className = 'wctl';

      const sw = document.createElement('button');
      sw.className = 'sw on';
      sw.textContent = '开';
      sw.title = '关掉这门炮 (省得它跟着一起响)';
      sw.addEventListener('click', () => {
        slot.enabled = !slot.enabled;
        paintSlot(slot, sw, row);
      });

      const elev = document.createElement('input');
      elev.className = 'elev';
      elev.type = 'range';
      /*
       * 偏角滑块.
       *
       * 只给 高射炮 一门炮 (WEAPONS.aa.elevAdjust). 其余炮的仰角是出厂值 0,
       * 驾驶时不需要也不该调 —— 一根永远停在 0° 的滑块只占 HUD 的地方.
       * 机制本身没有删: slot.elev 仍然参与瞄准 (见 weapons.fireOne), 想给
       * 别的炮重新开口, 在那门炮的数据里加一行 elevAdjust: true 即可.
       *
       * 上下限逐门取: 高射炮用自己的 45 度基准再上下 15 度 (30 到 60).
       * 两个数都从武器表读, 于是 界面能拉到的范围 与 物理层实际接受的范围
       * 不可能对不上. 烟雾器与护盾不往任何方向扔东西, 自然也没有这条.
       */
      const elevBase = def.elevBase || 0;
      const elevCap = def.elevLimit === undefined ? CONFIG.weapons.elevLimit ?? Math.PI / 12 : def.elevLimit;
      const usable = !!def.elevAdjust && !['smoke', 'shield'].includes(def.key);
      const minDeg = Math.round(((elevBase - elevCap) * 180) / Math.PI);
      const maxDeg = Math.round(((elevBase + elevCap) * 180) / Math.PI);
      /* 旧存档里的越界值要在这里收回来, 否则滑块显示 15 度而物理还在按 45 度打 */
      slot.elev = Math.max(elevBase - elevCap, Math.min(elevBase + elevCap, slot.elev || 0));
      elev.min = String(minDeg);
      elev.max = String(maxDeg);
      elev.step = '3';
      elev.value = String(Math.round(((slot.elev || 0) * 180) / Math.PI));
      elev.title = `上下偏角 · ${minDeg}° 到 ${maxDeg}°`;

      const deg = document.createElement('span');
      deg.className = 'deg';
      deg.textContent = `${Math.round(((slot.elev || 0) * 180) / Math.PI)}°`;

      elev.addEventListener('input', () => {
        const d = Number(elev.value) || 0;
        /* 存弧度: 物理层算 tan 时不想再管单位 */
        slot.elev = (d * Math.PI) / 180;
        deg.textContent = `${d}°`;
      });

      if (usable) {
        ctl.appendChild(sw);
        ctl.appendChild(elev);
        ctl.appendChild(deg);
        weaponList.appendChild(row);
        weaponList.appendChild(ctl);
      } else {
        /*
         * 不调仰角的炮: 开关并进弹药行, 不再单独占一行.
         *
         * 三门炮就是三行滑块加三个开关, 而只有高射炮真的需要它 ——
         * 剩下那些行占的是 HUD 的地方, 换来的是一条永远停在 0° 的滑条.
         * 收进弹药行之后, 每门炮少一行高度, 开关仍然点得到.
         */
        sw.classList.add('inline');
        sw.title = '关掉这门炮 (省得它跟着一起响)';
        row.appendChild(sw);
        weaponList.appendChild(row);
      }

      weaponRows.push({
        row,
        bar: row.querySelector('i'),
        ammo: row.querySelector('.a'),
        slot,
        sw,
      });
    }

    buildBoostRow();
  }

  /*
   * 推进器仪表.
   *
   * 以前这里报 还剩几块没喷 (一次性零件). 现在推进器是 连续 的, 于是这条
   * 改成报 最热的那一块 的余量: 玩家要知道的是 还能按多久, 而不是 还剩几块.
   */
  function buildBoostRow() {
    const list = physics.player.parts.blocks.filter(
      (p) => (p.slot === 'booster' || p.slot === 'thruster') && !p.dead && !p.detached
    );
    if (list.length === 0) return;

    const row = document.createElement('div');
    row.className = 'wrow boost';
    row.innerHTML = '<span class="n">推进</span><div class="bar"><i></i></div><b class="a">0%</b>';
    weaponList.appendChild(row);
    boostRow = { row, bar: row.querySelector('i'), ammo: row.querySelector('.a'), list };
  }

  /* 开关按钮的文字与颜色跟着状态走 */
  function paintSlot(slot, btn, row) {
    const on = slot.enabled !== false;
    btn.textContent = on ? '开' : '关';
    btn.classList.toggle('on', on);
    if (row) row.classList.toggle('off', !on);
  }

  function updateWeaponPanel() {
    /*
     * 曲率态里炮闩是锁死的, 面板必须说出来.
     * 什么都不显示的话, 玩家按了引擎键没有反应, 只会以为 游戏卡了 或 弹夹坏了.
     */
    const locked = !!(physics.player.curve && physics.player.curve.active);

    /*
     * 未配对的动力组物品.
     *
     * 每帧数一遍: 一次过滤三十来块, 比维护缓存便宜, 也不会与 打掉一块 脱节.
     * 显示出来是因为 枪不响 是玩家最难自查的问题 —— 他只会看到 按了键但什么都没发生.
     */
    if (powWarn) {
      const n = physics.player.parts.blocks.filter(
        (p) => isPowerKind(p.slot) && (p.engine === undefined || p.engine < 0) && !p.dead && !p.detached
      ).length;

      /*
       * 没挂引擎的履带条.
       *
       * 一条履带只算一处: 八节没挂写着 8 件未配对, 玩家会以为要挂八台引擎.
       * beltEngine 为 null 的是手写预设车, 它们没有这条规则, 不参与计数.
       */
      const looseBelts = new Set();
      for (const w of physics.player.parts.wheels) {
        if (!w.track || w.dead) continue;
        if (w.beltEngine === null || w.beltEngine === undefined) continue;
        if (w.beltEngine >= 0) continue;
        looseBelts.add(w.trackGroup);
      }
      const beltN = looseBelts.size;

      powWarn.classList.toggle('on', n > 0 || beltN > 0);
      if (n > 0 && beltN > 0) {
        powWarnText.textContent = `${n} 个动力组物品未配对 · ${beltN} 条履带未挂引擎`;
      } else if (n > 0) {
        powWarnText.textContent = `${n} 个动力组物品未配对 · 装上也不会响`;
      } else if (beltN > 0) {
        powWarnText.textContent = `${beltN} 条履带未挂引擎 · 不会出力`;
      }
    }

    for (const r of weaponRows) {
      const def = WEAPONS[r.slot.weapon];
      const block = physics.player.parts.blocks[r.slot.block];
      const broken = !block || block.dead || block.detached;

      r.ammo.textContent = ammoText(r.slot.ammo);
      r.row.classList.toggle('dead', broken);
      r.row.classList.toggle('empty', !broken && Math.ceil(r.slot.ammo) <= 0);
      r.row.classList.toggle('locked', locked && !broken);

      /* 换弹时进度条改成暖色, 于是 打空了正在装填 与 冷却中 一眼可分;
       * 会过热的武器则把进度条当成 热量余量: 越短越接近锁死 */
      let k = 1;
      let barColor = '#2f74bd';
      if (r.slot.overheated) {
        k = 0;
        barColor = '#b03a2b';
      } else if (def.heat) {
        k = 1 - (r.slot.heat || 0);
        barColor = (r.slot.heat || 0) > 0.7 ? '#c08a2e' : '#2f74bd';
      } else if (r.slot.reload > 0) {
        k = 1 - r.slot.reload / def.reload;
        barColor = '#c08a2e';
      } else if (def.cooldown > 0) {
        k = 1 - r.slot.cool / def.cooldown;
      }
      r.row.classList.toggle('over', !!r.slot.overheated);
      r.bar.style.width = `${Math.max(0, Math.min(1, k)) * 100}%`;
      r.bar.style.background = barColor;
    }

    if (boostRow) {
      let heat = 0;
      let over = false;
      for (const p of boostRow.list) {
        if (p.dead || p.detached) continue;
        heat = Math.max(heat, p.heat || 0);
        if (p.overheated) over = true;
      }
      boostRow.ammo.textContent = over ? '过热' : `${Math.round((1 - heat) * 100)}%`;
      boostRow.bar.style.width = `${Math.max(0, (1 - heat) * 100)}%`;
      boostRow.bar.style.background = over ? '#b03a2b' : heat > 0.7 ? '#c08a2e' : '#d2691e';
      boostRow.row.classList.toggle('empty', over);
    }
  }

  /* ---------- 车体状态图 ---------- */

  /*
   * 右上角的俯视示意图.
   *
   * 不是一张画好的贴图, 而是按 spec.blocks 的真实尺寸现画的矩形 ——
   * 于是 拼装车 长什么样, 图就长什么样: 车头朝上, 少一块就空一格,
   * 打残的格子会从绿变黄再变红. 这比一条 车体 78% 的进度条更能说明
   * 到底哪一侧被打烂了.
   */
  let statusRects = [];

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MAP_W = 208;
  const MAP_H = 124;
  const MAP_PAD = 7;

  function buildStatusMap() {
    statusMap.innerHTML = '';
    statusRects = [];

    const spec = physics.player.spec;
    const parts = physics.player.parts.blocks;
    if (!spec || spec.blocks.length === 0) return;

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const b of spec.blocks) {
      minX = Math.min(minX, b.x - b.w / 2);
      maxX = Math.max(maxX, b.x + b.w / 2);
      minZ = Math.min(minZ, b.z - b.d / 2);
      maxZ = Math.max(maxZ, b.z + b.d / 2);
    }

    const spanX = Math.max(0.5, maxX - minX);
    const spanZ = Math.max(0.5, maxZ - minZ);
    const s = Math.min((MAP_W - MAP_PAD * 2) / spanX, (MAP_H - MAP_PAD * 2) / spanZ);
    const ox = (MAP_W - spanX * s) / 2;
    const oy = (MAP_H - spanZ * s) / 2;

    spec.blocks.forEach((b, i) => {
      const el = document.createElementNS(SVG_NS, 'rect');
      el.setAttribute('x', ((b.x - b.w / 2 - minX) * s + ox).toFixed(2));
      /* 车头朝上: z 越大越靠上, 于是用 maxZ 减 */
      el.setAttribute('y', ((maxZ - (b.z + b.d / 2)) * s + oy).toFixed(2));
      el.setAttribute('width', Math.max(1.4, b.w * s).toFixed(2));
      el.setAttribute('height', Math.max(1.4, b.d * s).toFixed(2));
      el.setAttribute('rx', '1');
      statusMap.appendChild(el);
      statusRects.push({ el, part: parts[i] });
    });
  }

  function updateStatusMap() {
    const car = physics.player;

    for (const r of statusRects) {
      const p = r.part;
      if (!p) continue;
      if (p.dead || p.detached) {
        /* 打掉的那一格留一个浅灰的空位, 于是 缺口 是看得见的 */
        r.el.setAttribute('fill', '#c2c8ce');
        r.el.setAttribute('opacity', '0.5');
        continue;
      }
      const k = p.maxHp > 0 ? p.hp / p.maxHp : 0;
      r.el.setAttribute('opacity', '1');
      r.el.setAttribute('fill', k > 0.66 ? '#3d7a52' : k > 0.33 ? '#c08a2e' : '#b03a2b');
    }

    const hull = structureRatio(car);
    statusPct.textContent = `${Math.round(Math.max(0, hull) * 100)}%`;
    statusPct.style.color = hull > 0.6 ? '#2f6b46' : hull > 0.3 ? '#a5721f' : '#a03227';
    statusMob.textContent = `${Math.round(mobility(car) * 100)}%`;

    const w = weaponsOf(car);
    const bits = [];
    const LABEL = {
      ap: '穿', bomb: '炸', mg: '机', fire: '火', air: '气',
      emp: '电', aa: '高', laser: '激', smoke: '烟', shield: '盾',
    };
    for (const k of Object.keys(LABEL)) {
      if (w[k]) bits.push(`${LABEL[k]}${w[k]}`);
    }
    statusArm.textContent = bits.length ? bits.join('') : '无';

    const wh = wheelState(car);
    statusWheel.textContent = `${wh.alive}/${wh.total}`;

    /*
     * 自己的血.
     *
     * 胜负判据是人, 可玩家最常盯的是车体条 —— 车还完整但人已经中了两枪,
     * 界面却不提示, 于是 我快输了 这件事要等结算页才知道.
     */
    const me = riderRatio(car.rider);
    statusCrew.textContent = `${Math.round(me * 100)}%`;
    statusCrew.style.color = me > 0.5 ? '' : me > 0.25 ? '#a5721f' : '#a03227';
  }

  /*
   * 右上角名册.
   *
   * 一行一个车手: 队色点 + 名字 + 一个读数字, 下面两条细条.
   * 上面那条是驾驶员 (红), 下面是车体 (绿) —— 与左侧 车体 / 我 那两栏同色,
   * 于是 眼睛不用重新学一套配色.
   *
   * 读数字按模式换:
   * - 歼灭战 / 末日危机显示分数 (这才是判胜依据);
   * - 死斗显示驾驶员剩余百分比;
   * - 正在等复活时显示倒计时.
   */
  function buildRoster() {
    if (!rosterRows) return;
    rosterRows.innerHTML = '';
    rosterMap.clear();
    if (!physics) return;
    const m = physics.match;
    physics.cars.forEach((car, i) => {
      const row = document.createElement('div');
      row.className = 'rrow';

      const dot = document.createElement('i');
      dot.className = 'dot';
      const team = m ? teamOf(m.teams[i]) : null;
      dot.style.background = team ? team.css : car.bot ? '#7d8a94' : '#3c4a56';

      const nm = document.createElement('span');
      nm.className = 'nm';
      /*
       * 名字里可能带着称号 (「初出茅庐」旅人 36).
       * 拆成两段是为了让称号单独上金色: 组队时整行名字会被染成队色,
       * 称号跟着变红就与 红队的名字 混成一件事了.
       */
      const rawName = car.name || `座位 ${i + 1}`;
      const tm = /^「([^」]*)」(.*)$/.exec(rawName);
      if (tm) {
        const ttl = document.createElement('span');
        ttl.className = 'ttl';
        ttl.textContent = `「${tm[1]}」`;
        nm.append(ttl, document.createTextNode(tm[2]));
      } else {
        nm.textContent = rawName;
      }
      /*
       * 组队时名字本身也换成队色.
       *
       * 只给一个队色点的话, 四个人同屏时玩家要一行一行去对 哪个点对着哪个名字,
       * 而真正决定 打不打 的是名字 —— 名字自己带上颜色, 这一眼就省掉了.
       */
      if (m && m.team && team) nm.style.color = team.css;

      const sc = document.createElement('b');
      sc.className = 'sc';

      const bar = document.createElement('div');
      bar.className = 'rbars';
      /* 两条细条只有 3px 高, 不给字谁也不知道哪条是人哪条是车 */
      const crewLab = document.createElement('span');
      crewLab.className = 'rl';
      crewLab.textContent = '人';
      const crew = document.createElement('div');
      crew.className = 'rb crew';
      const crewFill = document.createElement('i');
      crew.appendChild(crewFill);
      const hullLab = document.createElement('span');
      hullLab.className = 'rl';
      hullLab.textContent = '车';
      const hull = document.createElement('div');
      hull.className = 'rb hull';
      const hullFill = document.createElement('i');
      hull.appendChild(hullFill);
      bar.append(crewLab, crew, hullLab, hull);

      row.append(dot, nm, sc, bar);
      rosterRows.appendChild(row);
      rosterMap.set(i, { row, crewFill, hullFill, sc });
    });

    /*
     * 车体状态图排在名册下面, 而名册的高度随人数变 (2 人有 2 行, 4 人有 4 行).
     * 固定 top 在四人局里会被名册压住: 第四行正好躲进 车体 面板的后头.
     * 于是这里按量出来的高度把它推开, 每局建名册时算一次就够.
     */
    const rosterBox = document.getElementById('roster');
    const statusBox = document.getElementById('status');
    if (rosterBox) rosterBox.classList.toggle('dense', physics.cars.length > 4);
    if (rosterBox && statusBox) {
      const bottom = rosterBox.getBoundingClientRect().bottom;
      statusBox.style.top = `${Math.round(bottom + 12)}px`;
    }
  }

  function updateRoster() {
    if (!physics || !rosterMap.size) return;
    const m = physics.match;
    const mySeat = physics.player ? physics.player.seatIndex | 0 : 0;

    /* 模式分数每帧同步进规则机: 名册 / 结算 / 排行都只认 m.scores 这一本账 */
    if (physics.modeState && m) {
      const st = physics.modeState;
      for (let i = 0; i < st.scores.length; i++) m.scores[i] = st.scores[i];
    }

    if (rosterClock) {
      if (m && m.timeLimit > 0) {
        rosterClock.textContent = timeLabel(Math.max(0, m.timeLimit - m.clock));
      } else {
        rosterClock.textContent = timeLabel(physics.clock || 0);
      }
    }

    physics.cars.forEach((car, i) => {
      const r = rosterMap.get(i);
      if (!r || !car) return;
      const alive = !!(car.rider && car.rider.alive);
      const crew = car.rider ? riderRatio(car.rider) : 0;
      const hull = structureRatio(car);

      r.crewFill.style.width = `${Math.max(0, Math.min(1, crew)) * 100}%`;
      r.crewFill.style.background = crew > 0.5 ? '#8a4b45' : crew > 0.25 ? '#b4763a' : '#b03a2b';
      r.hullFill.style.width = `${Math.max(0, Math.min(1, hull)) * 100}%`;
      r.hullFill.style.background = hull > 0.6 ? '#4d8a63' : hull > 0.3 ? '#c08a2e' : '#b03a2b';

      r.row.classList.toggle('dead', !alive);
      r.row.classList.toggle('mine', i === mySeat);

      if (!alive && m && m.respawnAt[i] > 0) {
        r.sc.textContent = `${Math.max(0, Math.ceil(m.respawnAt[i] - m.clock))}s`;
      } else if (m && (m.mode === 'annihilation' || m.mode === 'horde' || physics.modeState)) {
        r.sc.textContent = String(Math.round(m.scores[i] || 0));
      } else {
        r.sc.textContent = `${Math.round(Math.max(0, crew) * 100)}%`;
      }
    });

    if (rosterFoot) {
      if (!m) {
        rosterFoot.textContent = '';
      } else {
        const mode = getMode(m.mode);
        /* 有模式读数就顶掉模式名: 名册页脚只有一行, 倒计时比 炸弹车 三个字有用 */
        const mh = physics.modeState ? modeHud(physics.modeState, physics) : null;
        const bits = [mh && mh.text ? mh.text : mode.name];
        if (mh && mh.sub) bits.push(mh.sub);
        if (m.mode === 'horde' && physics.horde) bits.push(`丧尸 ${physics.horde.list.length}`);
        if (m.mode === 'annihilation') bits.push(`击杀 ${m.kills[mySeat] || 0}`);
        if (m.team) bits.push('组队');
        if (m.bombard) bits.push('轰炸');
        rosterFoot.textContent = bits.join(' · ');
      }
    }
  }

  function updateHud() {
    const v = physics.player.chassis.linvel();
    hudSpeed.textContent = Math.round(Math.hypot(v.x, v.z) * 3.6);

    /* 复位前摇 / 后摇: 两段都显示倒计时, 否则按 R 之后像键没反应 */
    const upPhase = physics.player.uprightPhase;
    if (flipHud) {
      flipHud.classList.toggle('on', !!upPhase);
      flipHud.classList.toggle('recover', upPhase === 'recover');
      if (upPhase) {
        const total = upPhase === 'windup' ? CONFIG.reset.windup : CONFIG.reset.recover;
        const left = Math.max(0, physics.player.uprightTimer || 0);
        flipLabel.textContent = upPhase === 'windup' ? '复位准备 · 车还躺着' : '复位后摇 · 操控锁定';
        flipTime.textContent = `${left.toFixed(1)}s`;
        flipFill.style.width = `${Math.min(100, (1 - left / total) * 100).toFixed(1)}%`;
      }
    }

    /* 油量: 上限随油箱存活数变化, 所以每帧都按当前上限算比例 */
    const f = physics.player.fuel;
    if (f) {
      const ratio = f.cap > 0 ? f.value / f.cap : 0;
      fuelBar.style.width = `${(ratio * 100).toFixed(1)}%`;
      fuelBar.style.background = ratio < 0.15 ? '#b03a2b' : '#c08a2e';
      fuelText.textContent = `${Math.round(f.value)}`;

      if (!fuelWarned && f.value <= CONFIG.powertrain.emptyThreshold) {
        fuelWarned = true;
        /* 现在没有自动回油了, 提示必须指向真正的补给来源, 否则玩家只会空等 */
        showToast('油量耗尽 · 找地图上的油桶, 或靠制油机慢慢恢复', 4.5);
      } else if (fuelWarned && f.value > f.cap * 0.2) {
        fuelWarned = false;
      }
    }

    const hull = structureRatio(physics.player);
    hullBar.style.width = `${Math.max(0, hull * 100).toFixed(0)}%`;
    hullText.textContent = `${Math.round(hull * 100)}%`;

    /*
     * 曲率槽.
     *
     * 满槽时整条变亮并闪一下 —— 这是 现在可以启动 的唯一提示,
     * 而 槽在涨 这件事本身就在告诉玩家 开快 是充能的方式.
     * 曲率态里改成倒计时读数: 那时候玩家关心的是 还剩多久, 不是 攒了多少.
     */
    const curve = physics.player.curve;
    if (curve && curveBar) {
      curveBar.style.width = `${(curve.charge * 100).toFixed(1)}%`;
      const ready = curve.charge >= CONFIG.curve.minToStart;
      curveBar.style.background = curve.active ? '#6b47d8' : ready ? '#8b6bff' : '#5b5a70';
      curveWrap.classList.toggle('ready', ready && !curve.active);
      curveWrap.classList.toggle('on', curve.active);
      curveText.textContent = curve.active
        ? `${curve.charge.toFixed(1)}s`
        : ready
          ? 'Q'
          : `${Math.round(curve.charge * 100)}%`;
    }

    /*
     * 名册.
     *
     * 原来这里读 physics.enemy 一台车. 现在场上最多四个人, 只盯 最近的那台
     * 会让玩家以为另外两台的死活与自己无关 —— 而胜负是所有座位一起算的.
     */
    updateRoster();

    updateWeaponPanel();
    weaponPanel.classList.toggle('empty', totalAmmo(physics.player) <= 0);
    updateStatusMap();

    /* 轮子全掉了就不可能再动, 直接给一句人话而不是让玩家以为自己不会开 */
    if (!disabledShown && mobility(physics.player) <= 0) {
      disabledShown = true;
      showToast('动力全失 · 在暂停菜单里再来一局', 6);
    }
  }

  function showToast(text, seconds) {
    toast.textContent = text;
    toast.classList.add('on');
    toastLeft = seconds;
  }

  /* ---------- 调试入口 ---------- */

  /*
   * 调试参数.
   *
   * 同时认 ? 与 #: 单文件产物是用 file:// 直接打开的,
   * 而 file:// 会把 ?auto 当成文件名的一部分, 于是找不到文件.
   * 用 #auto 就绕开了这个问题, 发布版也能照常挂调试开关.
   */
  const PARAM_STR = location.search.replace(/^\?/, '') || location.hash.replace(/^#/, '');
  const params = new URLSearchParams(PARAM_STR);
  /* 指定对手人格与难度, 用来反复验证某一种打法 */
  const forcedPersonality = PERSONALITIES[params.get('ai')] ? params.get('ai') : null;
  const forcedDiff = DIFFICULTY[params.get('diff')] ? params.get('diff') : null;
  const autoDrive = params.has('auto');
  const warp = parseInt(params.get('warp') || '0', 10);
  const lookDeg = parseFloat(params.get('look') || '0');
  const startDrive = params.has('drive');
  /* 调试用: 一直按住开火, 便于无头截图验证弹道与炮口特效 */
  const autoFire = params.has('shoot');
  const showStats = params.has('stats');
  /*
   * 反复播放地面爆炸, 用于确认命中特效与弹坑贴花.
   * fxf 是两次之间的间隔秒数: 给 0 就每帧都炸一次,
   * 这样无头截图无论停在哪一帧都必然能拍到火花与烟尘还在飞的瞬间.
   */
  const fxDemo = params.has('fx');
  const fxEvery = parseFloat(params.get('fxf') ?? '0.9');
  let fxTimer = 0;
  const forcedRes = parseFloat(params.get('res') || '0');
  /* 调试用: 相机距离倍率, 给 0.45 就贴到车边上看建模 */
  const camScale = parseFloat(params.get('cam') || '0');

  if (forcedRes > 0) {
    pixelRatio = forcedRes;
    renderer.setPixelRatio(pixelRatio);
  }

  const forcedLook = lookDeg ? { x: 0, y: 0, active: true } : null;

  /* ---------- 全局尺寸 ---------- */

  function resize() {
    const w = view.clientWidth || innerWidth;
    const h = view.clientHeight || innerHeight;
    renderer.setSize(w, h, false);
    builder.resize(w, h);
    if (gameScene) gameScene.resize();
  }
  resize();
  addEventListener('resize', resize);

  addEventListener('keydown', (e) => {
    if (e.code === 'KeyB' && mode === 'drive' && !netBattle) backToBuild();
    /*
     * Esc: 对局中开临时菜单, 菜单里再按一次就是继续.
     * 已经分出胜负时不弹菜单 —— 那时该看的是结算页, 不是暂停页.
     *
     * 联机走另一条路: 四个人在同一局里, 一个人按 Esc 不该把别人冻住.
     * 于是那张卡片只是 对局菜单 (继续 / 回房间), 物理照跑.
     */
    if (e.code === 'Escape' && mode === 'drive' && physics && !physics.outcome) {
      if (netBattle) toggleNetMenu();
      else togglePause();
    }
    if (e.code === 'KeyM') {
      const muted = audio.toggleMute();
      if (mode === 'drive') showToast(muted ? '已静音' : '声音已开', 1.6);
    }
    /*
     * R: 原地复位, 带两秒前摇与两秒后摇.
     *
     * 车翻过去之后要等两秒才扶正, 扶正后再锁两秒方向 / 油门 / 开火.
     * 气炮这类靠 把车打翻 吃饭的武器, 因此有四秒补刀窗口; 秒扶正等于
     * 把翻车的代价抹成零. 位置留在原地, 油 / 弹 / 血量 / 零件损伤不动.
     *
     * 联机时客机的车由房主推进, 自己改本地位姿会被下一份快照打回去:
     * 于是只发一条复位请求, 由房主在权威车上执行同一套前摇 / 后摇.
     */
    if (e.code === 'KeyR' && !e.repeat && mode === 'drive' && physics && !paused && !physics.outcome) {
      if (netBattle && !netBattle.isHost) {
        netBattle.requestReset();
        showToast('已请求复位 · 前摇 2 秒 + 后摇 2 秒', 2.2);
      } else if (requestUpright(physics.player, physics)) {
        showToast('复位准备 · 2 秒后扶正, 再锁操控 2 秒', 2.2);
      } else if (physics.player.uprightPhase) {
        showToast('复位已经在前摇 / 后摇里', 1.4);
      } else if (physics.player.wrecked || physics.player.blown) {
        showToast('车已报废 · 不能复位', 1.6);
      } else {
        /* 车没翻时按 R 不能悄悄没反应: 玩家只会以为按键坏了 */
        showToast('车没翻 · 不用复位', 1.4);
      }
    }
  });

  /* ---------- 临时菜单 ---------- */

  function togglePause(on) {
    const next = on === undefined ? !paused : !!on;
    if (next === paused) return;
    paused = next;
    paintMenuText(false);
    pauseEl.classList.toggle('on', paused);
    /* 打开时把按键状态清掉: 否则菜单里松开的 W 会一直算作 还踩着油门 */
    if (paused) input.forgetKeys();
  }

  function pauseToHome() {
    togglePause(false);
    backToHome();
  }

  function pauseAgain() {
    togglePause(false);
    startBattle();
  }

  /* ---------- 联机菜单 (不暂停) ---------- */

  /*
   * 菜单标题要跟着模式换.
   *
   * 联机时那张卡片不是暂停: 写 暂停 会让玩家以为对局停了, 而别人还在打他.
   * 文案由这里统一刷, 不给 CSS 写两份标题.
   */
  function paintMenuText(net) {
    const h = pauseEl.querySelector('h2');
    const note = pauseEl.querySelector('.note');
    if (h) h.textContent = net ? '对 局' : '暂 停';
    if (note) note.textContent = net ? '对局仍在继续 · 按 Esc 收起' : '对局已冻结 · 按 Esc 继续';
  }

  function toggleNetMenu(on) {
    const next = on === undefined ? !netMenuOpen : !!on;
    if (next === netMenuOpen) return;
    netMenuOpen = next;
    pauseEl.classList.add('net');
    paintMenuText(true);
    pauseEl.classList.toggle('on', netMenuOpen);
    /* 收起按键: 打开菜单时松开的 W 不该被当成还踩着油门 */
    if (netMenuOpen) input.forgetKeys();
    if (!netMenuOpen) paused = false;
  }

  function closeNetMenu() {
    netMenuOpen = false;
    pauseEl.classList.remove('net');
    paintMenuText(false);
    if (!paused) pauseEl.classList.remove('on');
  }

  btnPauseResume.addEventListener('click', () => {
    if (netMenuOpen) toggleNetMenu(false);
    else togglePause(false);
  });
  btnPauseHome.addEventListener('click', pauseToHome);
  btnPauseAgain.addEventListener('click', pauseAgain);
  if (btnPauseRoom) {
    btnPauseRoom.addEventListener('click', () => {
      toggleNetMenu(false);
      backToRoom();
    });
  }

  /* ---------- 主循环 ---------- */

  const DT = CONFIG.fixedDt;
  const R = CONFIG.render;
  let acc = 0;
  let last = performance.now();
  let hudTimer = 0;
  let frameAvg = 1000 / 60;
  let slowRun = 0;
  let fastRun = 0;

  /*
   * 自适应分辨率. 掉帧时先降像素比, 这是唯一不需要改画面内容就能立刻见效的旋钮.
   * 回升要慢得多, 否则会在两档之间来回跳, 观感比稳定低一档更差.
   */
  function adaptQuality(ms) {
    frameAvg = frameAvg * 0.9 + ms * 0.1;

    if (frameAvg > R.slowMs && pixelRatio > R.minPixelRatio) {
      if (++slowRun > R.slowFrames) {
        pixelRatio = Math.max(R.minPixelRatio, pixelRatio - 0.25);
        renderer.setPixelRatio(pixelRatio);
        resize();
        slowRun = 0;
      }
    } else {
      slowRun = 0;
    }

    if (frameAvg < R.fastMs && pixelRatio < R.maxPixelRatio) {
      if (++fastRun > R.fastFrames) {
        pixelRatio = Math.min(R.maxPixelRatio, pixelRatio + 0.25);
        renderer.setPixelRatio(pixelRatio);
        resize();
        fastRun = 0;
      }
    } else {
      fastRun = 0;
    }
  }

  function frame(now) {
    requestAnimationFrame(frame);

    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;

    /*
     * 背景音乐的调度.
     *
     * 必须放在模式分支之外: 它在主页、车库、战场都要响.
     * tickMusic 只往 WebAudio 的时间轴上排队, 不做任何重活,
     * 于是这里每帧叫一次没有代价, 而未起播时它自己立刻返回。
     */
    audio.tickMusic();

    if (mode === 'build' || mode === 'home') {
      /*
       * 主页也走建造器的场景与渲染: 背景就是那台车与那个人.
       * 差别只在 主页不收鼠标与键盘 —— 那些输入要留给 DOM 菜单,
       * 否则点菜单的同时建造器还在试着放置零件.
       */
      builder.render();
      /* 建造时不推进物理, 避免切回来时车已经跑了半张地图 */
      acc = 0;
      /* 顺手清掉累积的鼠标位移, 否则切回驾驶视角会突然甩一下 */
      input.look();
    } else {
      /*
       * 临时菜单打开时不推进物理.
       *
       * 只停物理不停渲染: 画面还要继续画 (背景的云与光幕都在动),
       * 否则菜单背后会是一张死掉的截图.
       */
      /*
       * 暂停只在单机成立.
       * 联机菜单 (netMenuOpen) 不冻物理 —— 四个人在同一局里, 一个人点开菜单
       * 不该让另外三个人的画面停住.
       */
      if (paused && !netMenuOpen) {
        acc = 0;
        input.look();
        gameScene.render();
        return;
      }

      if (netBattle && !netBattle.isHost) {
        /*
         * 客机: 不推进物理.
         * 自己的按键发给房主, 车的位置/损坏/弹道由房主的快照决定,
         * 中间帧只做插值 (见 NetBattle.tick).
         */
        netBattle.sendLocalInput(input.state(), dt);
        netBattle.tick(dt);
        /* 客机的物理不动, 但 最近对手 仍然要随快照重算, 否则 HUD 指向开局那台 */
        updateTargets();
        /*
         * 房主发来的一次性事件已经还原成同款队列, 这里照单机的顺序消费.
         * 不消费就会一直堆在数组里, 而且 爆炸 / 断裂 / 喷焰 全都不会出现.
         */
        drainPickups();
        drainTears();
        drainBoosts();
        drainCurve();
        drainBlows();
        drainRepairs();
        drainHits();
        drainModeEvents();
      } else {
        acc += dt;
        let steps = 0;
        while (acc >= DT && steps < 5) {
          stepOnce();
          acc -= DT;
          steps++;
        }
        if (steps === 5) acc = 0;
        drainHits();
        drainModeEvents();
        /* 房主: 到点就把这一帧的战场发给客机 */
        if (netBattle) netBattle.tick(dt);
      }

      /*
       * 玩法模式的收局.
       *
       * 模式自己回答 该不该结束 (先到目标分 / 最后一个活着 / 超时).
       * 结果写进 match.result, 于是结算页 / 名册 / 排行榜都走原来那条链路,
       * 新模式不需要另开一套显示. 分数也要先灌进 match.scores:
       * 结算页读的是 m.scores, 不是模式私有的那张表.
       *
       * 客机不跑这一块: 它的模式状态是房主镜像, 收局时刻以快照里的 r 为准,
       * 自己判一次会和房主的判定抢着写 match.result.
       */
      if (!outcomeShown && physics.modeState && physics.match && !physics.match.result &&
          (!netBattle || netBattle.isHost)) {
        const st = physics.modeState;
        for (let i = 0; i < st.scores.length; i++) physics.match.scores[i] = st.scores[i];
        const ov = modeOver(st, physics);
        if (ov) {
          const rows = modeRows(st, physics);
          physics.match.result = {
            mode: st.id,
            winnerSeat: ov.winnerSeat,
            bestSeat: rows.length ? rows[0].seat : null,
            draw: ov.winnerSeat === null,
            reason: ov.reason,
            rows,
            clock: physics.clock || 0,
          };
          physics.match.over = true;
        }
      }

      /*
       * 胜负结算.
       *
       * physics.outcome 一旦成立就不再变 (物理层锁住了), 这里只负责 播一次.
       * 结算不停物理: 车还在地上滑, 碎片还在飞, 画面继续动 —— 比定格更像
       * 一场刚结束的仗. 玩家点按钮或按 Esc 才真的收场.
       * 客机没有 physics.outcome, 由快照里的 ph 触发 (见 netBattle.onOver).
       */
      if (physics.outcome && !outcomeShown) {
        playOutcome(physics.outcome);
      } else if (physics.match && physics.match.result && !outcomeShown) {
        /*
         * 歼灭战 / 末日危机 的收局由规则机给: 它带着 分数 / 排行 / 全场最佳座位.
         * 这一条与上面不冲突: 死斗的规则机没有 result (timeLimit 为 0 时不清盘).
         */
        const res = physics.match.result;
        const winner = res.winnerSeat !== null ? physics.cars[res.winnerSeat] : null;
        playOutcome({
          mode: res.mode,
          winner,
          draw: !!res.draw,
          clock: res.clock || physics.clock || 0,
          bestSeat: res.bestSeat,
        });
      }

      /* 运镜走完再弹结算. 计时在物理帧之外推进, 于是慢机器上也不会等太久 */
      if (cinemaUntil > 0 && performance.now() >= cinemaUntil) {
        cinemaUntil = 0;
        document.body.classList.remove('cinema');
        showOutcome(pendingOutcome || { winner: null, draw: true, clock: physics.clock || 0 });
      }

      /* 引擎声: 车速决定音高, 油门决定音量, 机动性决定还剩多少力气 */
      if (physics) {
        const lv = physics.player.chassis.linvel();
        const speed = Math.hypot(lv.x, lv.z);
        const th = autoDrive ? AUTO.throttle : input.state().throttle;
        audio.setEngine(speed, th, mobility(physics.player));
      }

      /* 客机的弹道是伪的: 只用于画尾迹, 不参与判定 (见 NetBattle) */
      gameScene.syncProjectiles(netBattle ? netBattle.projectiles() : physics.projectiles, dt);
      gameScene.sync(physics, dt, forcedLook || input.look());

      if (fxDemo) {
        if (fxEvery > 0) {
          fxTimer -= dt;
          if (fxTimer <= 0) {
            fxTimer = fxEvery;
            gameScene.debugImpact(9);
          }
        } else {
          gameScene.debugImpact(9);
        }
      }

      gameScene.render();

      if (impactLevel > 0) {
        impactLevel = Math.max(0, impactLevel - dt * 2.6);
        impactLayer.style.opacity = (impactLevel * 0.42).toFixed(3);
      }

      if (hitFlash > 0) {
        hitFlash = Math.max(0, hitFlash - dt);
        hitmark.style.opacity = hitFlash > 0 ? '1' : '0';
      }

      /*
       * 击杀那一层红闪压在受伤闪之下走得更慢: 击毁 发生时要让整块屏幕
       * 白一下再褪, 它不是 又挨了一枪, 而是一局到此结束.
       */
      if (killFlash > 0) {
        killFlash = Math.max(0, killFlash - dt * 1.7);
        impactLayer.style.opacity = (killFlash * 0.6).toFixed(3);
      }

      if (toastLeft > 0) {
        toastLeft -= dt;
        if (toastLeft <= 0) toast.classList.remove('on');
      }
    }

    hudTimer += dt;
    if (hudTimer > 0.06 && mode === 'drive') {
      hudTimer = 0;
      updateHud();
    }

    adaptQuality(dt * 1000);

    if (showStats) {
      /* 帧时读数挂在右下角作者信息的位置, 只在带 stats 参数时占用 */
      credit.textContent = `${frameAvg.toFixed(1)} ms · 像素比 ${pixelRatio.toFixed(2)} · 弹丸 ${
        physics ? physics.projectiles.length : 0
      }`;
    }
  }

  /*
   * 进入页面默认停在主页.
   * 带明确的调试参数 (drive/auto/warp/look/selftest/skiphome) 时跳过主页直接进车库或战场,
   * 否则无头截图每次都得先点一遍菜单.
   *
   * dbg 不算 跳过主页 的参数: 它只是打开错误上报与内部暴露,
   * 而 主页 本身也是需要被调试的界面 —— 把 dbg 和 skiphome 绑在一起,
   * 就永远没法在主页视角下读内部状态.
   */
  const skipHome =
    startDrive || autoDrive || warp > 0 || forcedLook !== null ||
    params.has('selftest') || params.has('skiphome');

  if (skipHome) {
    mode = 'build';
    home.hide();
    document.body.classList.add('building');
  } else {
    mode = 'home';
    document.body.classList.remove('building');
    document.body.classList.add('home');
    builder.setEnabled(false);
    input.setBuildMode(false);
    /* 主页封面机位: 车头三分之四前视, 人站在车侧 */
    builder.setView('home', { animate: false });
  }

  if (startDrive || autoDrive || warp > 0 || lookDeg) {
    /* 调试直进战场时不显示主页, 也不显示车库的建造 UI */
    document.body.classList.remove('building');
    document.body.classList.remove('home');
    home.hide();
    startBattle();
    if (lookDeg) {
      /* 固定视角时不回正, 用于验证环视方向 */
      gameScene.lookYaw = (lookDeg * Math.PI) / 180;
    }
    for (let i = 0; i < warp; i++) stepOnce();

    /*
     * 调试用: 找一块 打掉它就会把车身断成两截 的方块把它拆了,
     * 用于无头截图验证 结构断裂 这条链路真的会掉东西下来.
     */
    if (params.has('cut')) {
      const blocks = physics.player.parts.blocks;
      for (const cand of blocks) {
        if (cand.dead || cand.detached || !cand.cell) continue;
        cand.dead = true;
        const { chunks } = splitComponents(blocks, physics.player.coreIndex);
        cand.dead = false;
        if (chunks.length === 0) continue;
        breakPart(physics, physics.player, cand);
        break;
      }
      for (let i = 0; i < 40; i++) stepOnce();
    }

    drainHits();
    updateHud();
  }

  /*
   * 自检入口: 无人值守时验证 放置 删除 重建 校验 这条链路是否通.
   * 结果写进左下角提示, 无头截图可以直接读.
   *
   * 后半段用真实鼠标事件再走一遍, 因为 直接调方法 只能证明数据层通,
   * 证明不了 指针有没有被建造器接住.
   */
  if (params.has('selftest')) {
    const before = builder.bp.size;
    builder.setActivePart('hull');
    const placed = builder.placeAt(0, 4, 0);
    const afterPlace = builder.bp.size;
    const removed = builder.removeAt(0, 4, 0);
    const afterRemove = builder.bp.size;
    const blocked = builder.placeAt(0, 0, 0);

    /*
     * 射线用的是相机与网格的世界矩阵, 而世界矩阵只在渲染时才更新.
     * 自检跑在第一帧之前, 必须手动推一次, 否则射线永远打空.
     */
    builder.scene.updateMatrixWorld(true);
    builder.camera.updateMatrixWorld(true);

    /*
     * 鼠标链路: 在车身下方的空地试几个点位, 命中第一个能放置的就地验证
     * 左键放置 与 右键单击删除. 只扫一次能放置的点, 避免在车上放置后
     * 右键又指向空格导致误判.
     */
    const rect = view.getBoundingClientRect();
    const spots = [
      [0.5, 0.7],
      [0.5, 0.64],
      [0.62, 0.72],
      [0.38, 0.72],
    ];
    let placedByMouse = 0;
    let removedByMouse = 0;

    for (const [fx, fy] of spots) {
      const at = {
        clientX: rect.left + rect.width * fx,
        clientY: rect.top + rect.height * fy,
        bubbles: true,
      };
      const sizeBefore = builder.bp.size;
      view.dispatchEvent(new MouseEvent('mousemove', at));
      view.dispatchEvent(new MouseEvent('mousedown', { ...at, button: 0 }));
      view.dispatchEvent(new MouseEvent('mouseup', { ...at, button: 0 }));
      if (builder.bp.size <= sizeBefore) continue;

      placedByMouse = builder.bp.size - sizeBefore;
      const sizeAfterPlace = builder.bp.size;
      /* 右键删除要靠 mousedown 建立一个 未拖动 的点击状态, 所以这里必须成对发 */
      view.dispatchEvent(new MouseEvent('mousemove', at));
      view.dispatchEvent(new MouseEvent('mousedown', { ...at, button: 2 }));
      view.dispatchEvent(new MouseEvent('mouseup', { ...at, button: 2 }));
      removedByMouse = sizeAfterPlace - builder.bp.size;
      break;
    }

    buildTip.textContent =
      `自检 放置${placed ? 1 : 0}/${afterPlace - before} 删除${removed ? 1 : 0}/${afterPlace - afterRemove} ` +
      `占用拦截${blocked ? '失败' : '成功'} 网格${builder.meshes.size} ` +
      `鼠标放置${placedByMouse} 鼠标删除${removedByMouse}`;
  }

  overlay.classList.add('hidden');
  setTimeout(() => hudHint.classList.add('fade'), 6000);

  requestAnimationFrame(frame);
} catch (err) {
  console.error(err);
  overlay.classList.remove('hidden');
  overlay.innerHTML = `<div class="err"><b>启动失败</b><pre>${String(
    err && err.message ? err.message : err
  )}</pre></div>`;
}
