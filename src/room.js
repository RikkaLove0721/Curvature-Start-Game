/* @file src/room.js | 房间卡界面 (单机 / 联机共用) | 见 .agents/MAP.md */
/*
 * 房间卡.
 *
 * 单人对决与联机房间共用同一套准备界面, 之后所有对局都从这里展开:
 * - 最上面三栏设置: 模式 / 地图 / 游戏规则 (造物强度);
 * - 中间一排角色卡: 每个玩家一张, 卡上是他的角色与他默认的那台车;
 * - 底部是房号 (联机) 与 退出房间 / 开始对决.
 *
 * 视觉分工是刻意的: 左边是 你在选什么, 右边那一长条是 选项.
 * 选项全部落在一个凹下去的长槽里 (inset 阴影), 于是 设置 与 内容
 * 在同一个平面上分出了两层, 不用加边框也不会看混.
 *
 * 这一层只碰 DOM 与数据, 不碰 three 与物理: 车怎么开由 main 决定,
 * 这里只交出一份 谁坐哪台车 的名单.
 */

import { ARENAS, DEFAULT_ARENA_ID } from './arenas.js';
import { MODES, MODE_CATS, HP_TIERS, getHpTier, MAX_SEATS, MAX_BOTS, botName, TEAMS, TIME_LIMITS, getTimeLimit, timeLabel, teamOf, autoTeam, RULE_FLAGS, getMode } from './rules.js';
import { COST_TIERS, getCostTier, costLimitOf, costOf, overCostSeats } from './cost.js';
import { planTopDown, drawTopDown, cssColor } from './thumb.js';
import { paintPilotPortrait } from './portrait.js';
import { CLOTHING, resolveLook } from './clothing.js';
import { packBlueprint, unpackBlueprint } from './presets.js';
import { enemyBlueprint, REFERENCE_CARS, randomReferenceKey, referenceOf } from './enemy-cars.js';
import { DIFFICULTY, DIFFICULTY_KEYS } from './config.js';
import { audio } from './audio.js';

/*
 * 人机的车漆.
 *
 * 人机车型从 12 台参考车图鉴里按档位随机抽 (轻量 / 标准 / 重装), 随机配装改的是
 * 车型 + 车漆 + 驾驶员衣着 + 名字. 车型换了, 火力与重量也跟着换 ——
 * 这是有意的: 速战与硬仗要靠赛前那一眼看出来, 而不是开局才发现对面换了一台车.
 */
export const PALETTES = [
  { name: '赤红', body: 0xc2544a, hull: 0xb9a49c, trim: 0x7d5c54 },
  { name: '钢蓝', body: 0x4a7fae, hull: 0xa9bcc9, trim: 0x51606c },
  { name: '苔绿', body: 0x5f7f4e, hull: 0xaab79a, trim: 0x536049 },
  { name: '砂岩', body: 0xb08a4e, hull: 0xc9b590, trim: 0x7a6a4c },
  { name: '紫铜', body: 0x7c5678, hull: 0xb9a7b6, trim: 0x5c4658 },
];

/* 侧重 → 默认车漆. 攻击赤红, 均衡钢蓝, 防守苔绿, 一眼分得开 */
const FOCUS_PALETTE = { attack: 0, balance: 1, defense: 2 };

/* 把车漆刷到已经编译好的车上. 只改颜色, 不动任何数值 */
export function paintSpec(spec, pal) {
  if (!spec || !pal) return spec;
  const map = { frame: pal.body, hull: pal.hull, trim: pal.trim };
  return {
    ...spec,
    blocks: spec.blocks.map((b) => (map[b.slot] ? { ...b, color: map[b.slot] } : b)),
    colors: { ...(spec.colors || {}), body: pal.body, cabin: pal.trim, trim: pal.trim },
  };
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

export function randomLook() {
  return {
    head: pick(CLOTHING.head).id,
    upper: pick(CLOTHING.upper).id,
    lower: pick(CLOTHING.lower).id,
    deco: pick(CLOTHING.deco).id,
  };
}

export function botBlueprint(key = 'hunter') {
  return packBlueprint(enemyBlueprint(key));
}

/* 给一台人机换一台参考车: 车漆跟着侧重走, 衣着随机 */
export function rigBot(bot, key = null) {
  const k = key || randomReferenceKey();
  const ref = referenceOf(k);
  bot.carKey = ref.key;
  bot.carName = ref.name;
  bot.focus = ref.focus;
  bot.palette = FOCUS_PALETTE[ref.focus] ?? bot.palette ?? 0;
  bot.bp = botBlueprint(ref.key);
  return bot;
}

/* 一个新人机: 随机参考车 + 对应车漆 + 随机衣着 */
export function makeBot(index) {
  const bot = {
    name: botName(index),
    level: 'normal',
    look: randomLook(),
    palette: 0,
    bp: null,
    carKey: null,
  };
  return rigBot(bot);
}

/* ---------------- 角色卡上的画 ---------------- */

/*
 * 卡面.
 *
 * 上方是俯视的车 (与预设列表同一套投影, 于是 卡上的车 与 车库里那台
 * 在形状上完全一致), 下方站着自己的角色. 不截图 3D 画面:
 * 那要多一个离屏渲染器, 而且每改一次皮肤都要重新截一次.
 */
function paintCard(canvas, look, bp) {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = canvas.clientWidth || 190;
  const h = canvas.clientHeight || 128;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, 'rgba(232,240,246,.96)');
  g.addColorStop(1, 'rgba(206,220,232,.96)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  /* 地面上的淡影子: 一块椭圆, 让车与人都站得住 */
  ctx.fillStyle = 'rgba(24,34,44,.07)';
  ctx.beginPath();
  ctx.ellipse(w * 0.67, h * 0.86, w * 0.24, h * 0.08, 0, 0, Math.PI * 2);
  ctx.fill();

  if (bp) {
    /* 蓝图有两种形态: 内存里的 Map, 以及随消息传的紧凑存档 */
    const plan = planTopDown(bp.values ? bp : unpackBlueprint(bp));
    const size = Math.min(h * 0.84, w * 0.46);
    ctx.save();
    ctx.translate(w * 0.67 - size / 2, h * 0.48 - size / 2);
    drawTopDown(ctx, plan, size, size);
    ctx.restore();
  }

  /*
   * 人物正面像: 用角色模型离屏渲染, 于是脸 (眼睛/鼻梁) 与四肢都在.
   * 渲染器起不来时退回旧的 2D 色块, 卡面上不会空一块.
   */
  if (!paintPilotPortrait(ctx, w * 0.02, h * 0.05, w * 0.42, h * 0.90, look)) {
    drawPilot(ctx, w * 0.16, h * 0.16, w * 0.24, h * 0.76, look);
  }
}

/*
 * 角色正面小像.
 *
 * 与皮肤页的单品小图同一套比例: 头 + 躯干 + 两腿. 这里画全身,
 * 因为卡上要的是 这个人, 而不是某一件衣服长什么样.
 */
function drawPilot(ctx, x, y, w, h, look) {
  const r = resolveLook(look || {});
  const skin = cssColor(r.head.color);
  const upper = cssColor(r.upper.color);
  const lower = cssColor(r.lower.color);

  const cx = x + w / 2;
  const torsoY = y + h * 0.3;
  const torsoH = h * 0.36;
  const torsoW = w * 0.62;

  /* 腿 */
  ctx.fillStyle = lower;
  ctx.fillRect(cx - torsoW * 0.46, torsoY + torsoH, torsoW * 0.38, h * 0.36);
  ctx.fillRect(cx + torsoW * 0.08, torsoY + torsoH, torsoW * 0.38, h * 0.36);
  /* 鞋 */
  ctx.fillStyle = 'rgba(30,38,46,.75)';
  ctx.fillRect(cx - torsoW * 0.5, y + h * 0.94, torsoW * 0.44, h * 0.05);
  ctx.fillRect(cx + torsoW * 0.06, y + h * 0.94, torsoW * 0.44, h * 0.05);

  /* 手臂 */
  ctx.fillStyle = upper;
  ctx.fillRect(cx - torsoW * 0.72, torsoY + h * 0.02, torsoW * 0.26, torsoH * 0.86);
  ctx.fillRect(cx + torsoW * 0.46, torsoY + h * 0.02, torsoW * 0.26, torsoH * 0.86);
  /* 躯干 */
  ctx.fillStyle = upper;
  ctx.fillRect(cx - torsoW / 2, torsoY, torsoW, torsoH);

  /* 头 */
  const headW = w * 0.42;
  const headH = h * 0.17;
  ctx.fillStyle = skin;
  ctx.fillRect(cx - headW / 2, torsoY - headH, headW, headH);
  /* 头发: 一条压在头顶的深色条 */
  ctx.fillStyle = 'rgba(38,34,32,.82)';
  ctx.fillRect(cx - headW / 2, torsoY - headH, headW, headH * 0.34);

  if (r.deco === 'cap') {
    ctx.fillStyle = '#e0b53a';
    ctx.fillRect(cx - headW * 0.56, torsoY - headH * 0.98, headW * 1.12, headH * 0.3);
    ctx.fillRect(cx - headW * 0.34, torsoY - headH * 0.74, headW * 0.9, headH * 0.12);
  }
}

/* ---------------- 房间控制器 ---------------- */

export function createRoom(opts) {
  const {
    net,
    getMe,          /* () => { name, look, bp, car } 本地玩家当前的 名字 / 换装 / 车 */
    getCarBp,       /* 兜底: 档案里没带蓝图时, 读车库里的出战车辆 */
    onStart,        /* (config) => void 开始一局 */
    onExit,         /* (kind) => void 退出房间 (联机时由 main 负责离房) */
    onGarage,
    onSkin,
    onChange,
  } = opts;

  const el = {
    page: document.getElementById('roomPage'),
    kind: document.getElementById('roomKind'),
    modes: document.getElementById('roomModes'),
    maps: document.getElementById('roomMaps'),
    rules: document.getElementById('roomRules'),
    cards: document.getElementById('roomCards'),
    code: document.getElementById('roomCode'),
    start: document.getElementById('roomStart'),
    exit: document.getElementById('roomExit'),
    home: document.getElementById('roomHome'),
    lobby: document.getElementById('netPage'),
    lobbyStatus: document.getElementById('netStatus'),
    lobbyCode: document.getElementById('netCode'),
    lobbyBody: document.getElementById('netBody'),
    lobbyAddr: document.getElementById('netAddr'),
    tierModal: document.getElementById('tierModal'),
    tierList: document.getElementById('tierList'),
    costModal: document.getElementById('costModal'),
    costTierList: document.getElementById('costTierList'),
    timeModal: document.getElementById('timeModal'),
    timeList: document.getElementById('timeList'),
  };

  const state = {
    kind: 'solo',
    mode: MODES[0].id,
    arena: DEFAULT_ARENA_ID,
    hp: 'standard',
    /* 造价档次: 本场能进多贵的车. 与 造物强度 是两件事, 别混 */
    costTier: 'standard',
    /* 对局时长 (秒). 只有限时模式才显示这个选项, 死斗里它不参与 */
    timeLimit: 120,
    /* 两条游戏规则开关: 组队 / 轰炸区 */
    team: false,
    bombard: false,
    /*
     * 每个座位的队伍.
     *
     * 用 座位号 -> 队伍 id 的表, 而不是把 team 塞进玩家档案:
     * 玩家档案是对方发过来的 (名字 / 换装 / 车), 队伍是房主在这张椅子上选的,
     * 两者混在一起会让 别人改一次皮肤 就把队伍冲掉.
     */
    teamSeats: {},
    bots: [],
    players: [],
    isHost: true,
    mySeat: 0,
    readonly: false,
  };

  let open = false;

  const me = () => getMe() || { name: '玩家', look: {}, bp: null, car: '出战车' };

  function myBlueprint() {
    const m = me();
    return m.bp || (getCarBp ? getCarBp() : null);
  }

  /*
   * 席位 = 玩家 + 人机.
   * 单人房间里玩家自己不在 players 里 (那是联机名单), 于是要单独 +1 ——
   * 不补这一笔, 人机能加到第五个, 卡排到屏幕外面去.
   */
  function seatCount() {
    return (state.kind === 'solo' ? 1 : state.players.length) + state.bots.length;
  }

  function editable() {
    return !state.readonly && (state.kind === 'solo' || state.isHost);
  }

  /* 玩家数 (不含人机). 人机的座位号接在玩家后面, 队伍与座位号一一对应 */
  function basePlayers() {
    return state.kind === 'solo' ? 1 : Math.max(1, state.players.length);
  }

  function teamForSeat(seat) {
    return state.teamSeats[seat] || autoTeam(seat);
  }

  /* ---------------- 打开 ---------------- */

  function openRoom(kind) {
    state.kind = kind;
    state.readonly = kind === 'net' && !net.isHost;
    state.isHost = kind === 'solo' ? true : net.isHost;
    state.mySeat = kind === 'solo' ? 0 : net.mySeat;
    if (kind === 'solo') {
      state.players = [];
      /* 单人房间默认给两个人机, 玩家一进来就有一局能开 */
      while (state.bots.length < 2) state.bots.push(makeBot(state.bots.length));
    } else {
      state.players = collectPlayers();
      /* 客机重新打开房间时手上可能是旧名单: 向房主要一份最新的 */
      if (!net.isHost && net.inRoom) net.toPeers({ t: 'sync' });
    }
    hideLobby();
    el.page.classList.add('on');
    open = true;
    render();
  }

  function openLobby() {
    el.page.classList.remove('on');
    open = false;
    el.lobby.classList.add('on');
    renderLobby();
  }

  function hideLobby() {
    el.lobby.classList.remove('on');
  }

  function close() {
    el.page.classList.remove('on');
    hideLobby();
    open = false;
  }

  /*
   * 临时收起 / 放回房间页.
   *
   * 卡上的 换车 与 皮肤 打开的是同一套侧栏面板, 而房间页是整幅盖板 ——
   * 不收起它, 侧栏就永远压在下面. 这里只切显示, 不动 state:
   * 玩家从皮肤页回来时, 人机、地图、强度都还在原处.
   */
  function hideView() {
    el.page.classList.remove('on');
  }

  function showView() {
    if (!open) return;
    hideLobby();
    el.page.classList.add('on');
    render();
  }

  function isOpen() {
    return open;
  }

  /* ---------------- 名单 ---------------- */

  /*
   * 联机房间里的玩家名单.
   *
   * 房主: 自己 + 所有挑战者, 挑战者的外观来自 net.roster (由对方发来的 pl).
   * 客机: 用房主下发的那份, 于是四张卡在四个人眼里是同一个顺序.
   */
  function collectPlayers() {
    if (state.kind === 'solo') return [];
    if (!net.isHost && state.players.length) return state.players;
    const mine = me();
    const list = [{
      seat: 0,
      name: mine.name,
      look: mine.look,
      bp: mine.bp,
      car: mine.car,
    }];
    for (const seat of net.seatList()) {
      if (seat === 0) continue;
      const prof = net.roster.get(seat);
      const peer = net.peers.get(seat);
      list.push({
        seat,
        name: (prof && prof.name) || (peer && peer.name) || `玩家 ${seat + 1}`,
        look: (prof && prof.look) || {},
        bp: (prof && prof.bp) || null,
        car: (prof && prof.car) || '',
        ready: !!(prof && prof.bp),
      });
    }
    return list;
  }

  /* 本地玩家的档案: 发给房主, 于是别人卡上画的是你的车你的衣服 */
  function myProfile() {
    const m = me();
    return {
      t: 'pl',
      seat: net.mySeat,
      name: m.name,
      look: m.look,
      car: m.car,
      bp: m.bp,
    };
  }

  function sendProfile() {
    if (state.kind !== 'net' || !net.inRoom) return;
    net.toPeers(myProfile());
  }

  /* ---------------- 渲染 ---------------- */

  function chip(text, sel, attrs) {
    const b = document.createElement('button');
    b.className = 'chip' + (sel ? ' sel' : '');
    b.textContent = text;
    for (const [k, v] of Object.entries(attrs || {})) b.dataset[k] = v;
    return b;
  }

  function render() {
    if (!el.page) return;
    el.kind.textContent = state.kind === 'net'
      ? (state.isHost ? `联机房间 · ${state.mySeat === 0 ? '房主' : '玩家'}` : '联机房间 · 等待房主')
      : '单人对决';

    /* 模式: 按 娱乐 / 竞技 分组, 组名是一条不可点的窄标签 */
    el.modes.innerHTML = '';
    for (const cat of MODE_CATS) {
      const list = MODES.filter((m) => (m.cat || 'casual') === cat.id);
      if (!list.length) continue;
      const tag = document.createElement('span');
      tag.className = 'mode-cat';
      tag.textContent = cat.name;
      el.modes.appendChild(tag);
      for (const m of list) {
        const b = chip(m.name, state.mode === m.id, { mode: m.id });
        /*
         * 玩法模式联机可用, 但两端必须同版.
         * net: true 的模式把 圈 / 核心 / 炸弹 这些私有状态随快照下发, 老房主没有
         * 这一段 —— 不在房间卡里拦截, 而是让客机在开局后提示 房主版本不支持.
         * 理由: 拦在这里等于房主永远不能选, 而 大部分时候两端是同一次出包.
         */
        b.title = m.net && state.kind === 'net'
          ? `${m.desc}\n（联机可用 · 需要两端同一版本）`
          : m.desc;
        b.disabled = !editable();
        b.onclick = () => {
          state.mode = m.id;
          /* 模式自带的场地: 选模式即换图, 地图那一栏随后会被锁住 */
          if (m.arena) state.arena = m.arena;
          /* 站点 / 情报箱 默认组队: 选了就替玩家把开关打开, 他仍可以自己关掉 */
          if (m.team) state.team = true;
          audio.ui();
          changed();
        };
        el.modes.appendChild(b);
      }
    }

    /* 地图 */
    el.maps.innerHTML = '';
    const lockArena = getMode(state.mode).arena || '';
    if (lockArena) state.arena = lockArena;
    for (const a of ARENAS) {
      const locked = !!lockArena && a.id !== lockArena;
      const b = chip(a.name, state.arena === a.id, { arena: a.id });
      b.title = locked
        ? `${getMode(state.mode).name} 只在这张图上进行，换图请先换模式`
        : `${a.tag}\n${a.hint}`;
      b.disabled = !editable() || locked;
      b.onclick = () => {
        state.arena = a.id;
        audio.ui();
        changed();
      };
      el.maps.appendChild(b);
    }

    /* 游戏规则: 第一格是造物强度, 点开是三档弹窗 */
    el.rules.innerHTML = '';
    const tier = getHpTier(state.hp);
    const tb = chip(`造物强度 · ${tier.name}`, false, {});
    tb.title = '点一下选择强度';
    tb.disabled = !editable();
    tb.onclick = () => {
      audio.ui();
      renderTierModal();
      el.tierModal.classList.add('on');
    };
    el.rules.appendChild(tb);

    /*
     * 造价档次.
     *
     * 与 造物强度 并排放在 游戏规则 一栏: 两者都是 这一局怎么打 的开关.
     * 强度改的是 零件多耐打, 造价改的是 谁的车能进来 —— 一个管节奏, 一个管门槛.
     */
    const ct = getCostTier(state.costTier);
    const cb = chip(`造价 · ${ct.name} ≤${ct.max}`, false, {});
    cb.title = `${ct.hint}\n高于 ${ct.max} 元的车进不了这一场`;
    cb.disabled = !editable();
    cb.onclick = () => {
      audio.ui();
      renderCostModal();
      el.costModal.classList.add('on');
    };
    el.rules.appendChild(cb);

    /*
     * 对局时长.
     *
     * 只在限时模式里出现: 死斗没有计时, 摆一个点了不生效的选项只会让人以为
     * 死斗也有时限. 四个档位是 60 / 120 / 180 / 240 秒.
     */
    if (getMode(state.mode).timed) {
      const t = chip(`时长 · ${timeLabel(getTimeLimit(state.timeLimit))}`, false, {});
      t.title = '点一下选择这一局打多久';
      t.disabled = !editable();
      t.onclick = () => {
        audio.ui();
        renderTimeModal();
        el.timeModal.classList.add('on');
      };
      el.rules.appendChild(t);
    }

    /*
     * 两条附加规则.
     *
     * 组队 与 轰炸区 都不是模式, 是 这一局怎么打 的附加条款, 于是与 强度 /
     * 造价 并排放在同一栏; 开关本身就是按钮, 按下去亮起来, 不弹窗.
     */
    for (const flag of RULE_FLAGS) {
      const on = !!state[flag.id];
      const b = chip(`${flag.name} · ${on ? flag.on : flag.off}`, on, {});
      b.title = flag.hint;
      b.disabled = !editable();
      b.onclick = () => {
        state[flag.id] = !state[flag.id];
        audio.ui();
        changed();
      };
      el.rules.appendChild(b);
    }

    renderCards();
    renderFoot();
  }

  function renderTimeModal() {
    el.timeList.innerHTML = '';
    for (const sec of TIME_LIMITS) {
      const row = document.createElement('button');
      row.className = 'tier-row' + (getTimeLimit(state.timeLimit) === sec ? ' sel' : '');
      row.innerHTML = `<b>${timeLabel(sec)}</b><span>${sec} 秒</span>`;
      row.onclick = () => {
        state.timeLimit = sec;
        el.timeModal.classList.remove('on');
        audio.ui();
        changed();
      };
      el.timeList.appendChild(row);
    }
  }

  function renderTierModal() {
    el.tierList.innerHTML = '';
    for (const [id, t] of Object.entries(HP_TIERS)) {
      const row = document.createElement('button');
      row.className = 'tier-row' + (state.hp === id ? ' sel' : '');
      row.innerHTML = `<b>${t.name}</b><span>${t.hint}</span>`;
      row.onclick = () => {
        state.hp = id;
        el.tierModal.classList.remove('on');
        audio.ui();
        changed();
      };
      el.tierList.appendChild(row);
    }
  }

  function renderCostModal() {
    el.costTierList.innerHTML = '';
    for (const t of COST_TIERS) {
      const row = document.createElement('button');
      row.className = 'tier-row' + (state.costTier === t.id ? ' sel' : '');
      row.innerHTML =
        `<div class="row-top"><b>${t.name}</b><span class="lim">≤ ${t.max} 元</span></div>` +
        `<span>${t.hint}</span>`;
      row.onclick = () => {
        state.costTier = t.id;
        el.costModal.classList.remove('on');
        audio.ui();
        changed();
      };
      el.costTierList.appendChild(row);
    }
  }

  /*
   * 一台车的造价. 房间里的 bp 有两种形态 (内存 Map / 随消息传的紧凑存档),
   * 这一层统一收口, 免得每个调用点都写一遍三元.
   */
  function costOfAny(bp) {
    if (!bp) return { total: 0, tier: 'light', tierName: '轻量' };
    const map = bp.values ? bp : unpackBlueprint(bp);
    return costOf(map);
  }

  function cardFor(who, opts) {
    const card = document.createElement('div');
    card.className = 'pcard' + (opts.mine ? ' mine' : '');

    const cv = document.createElement('canvas');
    cv.className = 'pv';
    card.appendChild(cv);

    const head = document.createElement('div');
    head.className = 'pn';
    const badge = document.createElement('span');
    badge.className = 'cb ' + opts.kind;
    badge.textContent = opts.kind === 'me' ? '你' : opts.kind === 'bot' ? '人机' : '玩家';
    head.appendChild(badge);
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = opts.name;
    head.appendChild(nm);
    card.appendChild(head);

    const sub = document.createElement('div');
    sub.className = 'psub';
    sub.textContent = opts.sub || '';
    card.appendChild(sub);

    /*
     * 队伍选择.
     *
     * 只在 组队 打开时出现. 四个字母色块而不是下拉框: 卡只有一张手掌宽,
     * 下拉框一点就盖住车, 而 红黄蓝绿 四个字本身就是最短的答案.
     * 同一队的人在这里是同一块颜色, 于是 开局前就能看见 谁跟谁一伙.
     */
    if (opts.teamRow) {
      const row = document.createElement('div');
      row.className = 'pteam';
      for (const t of TEAMS) {
        const b = document.createElement('button');
        b.className = 'tchip' + (opts.teamRow.cur === t.id ? ' sel' : '');
        b.style.setProperty('--c', t.css);
        b.textContent = t.name[0];
        b.title = t.name;
        b.disabled = !opts.teamRow.canPick;
        b.onclick = (e) => {
          e.stopPropagation();
          audio.ui();
          if (opts.teamRow.onPick) opts.teamRow.onPick(t.id);
        };
        row.appendChild(b);
      }
      card.appendChild(row);
    }

    /*
     * 超造价.
     * 直接把 差多少 写出来, 而不是只标红 —— 玩家看到红框第一反应是 为什么,
     * 一行字告诉他 减掉 32 元 才算完.
     */
    if (opts.over) {
      card.classList.add('overcost');
      const warn = document.createElement('div');
      warn.className = 'pover';
      warn.textContent = `超${opts.over.tierName}场 ${opts.over.over} 元`;
      card.appendChild(warn);
    }

    const acts = document.createElement('div');
    acts.className = 'pacts';
    for (const b of opts.actions || []) {
      const btn = document.createElement('button');
      btn.className = 'mini';
      btn.textContent = b.label;
      btn.onclick = (e) => {
        e.stopPropagation();
        audio.ui();
        b.fn();
      };
      acts.appendChild(btn);
    }
    if (acts.children.length) card.appendChild(acts);

    /* 画布要先进 DOM 才有 clientWidth, 于是画图放到下一帧 */
    requestAnimationFrame(() => paintCard(cv, opts.look, opts.bp));
    return card;
  }

  function renderCards() {
    el.cards.innerHTML = '';
    if (state.kind === 'net' && state.players.length === 0) {
      const wait = document.createElement('div');
      wait.className = 'pcard add';
      wait.innerHTML = '<b>正在读取房间…</b>';
      el.cards.appendChild(wait);
    }
    const players = state.kind === 'solo' ? [{
      seat: 0,
      name: me().name,
      look: me().look,
      bp: myBlueprint(),
      car: me().car,
      mine: true,
    }] : state.players.map((p) => ({ ...p, mine: p.seat === (state.mySeat | 0) }));

    const limit = costLimitOf(state.costTier);
    const tierName = getCostTier(state.costTier).name;

    for (const p of players) {
      const mine = !!p.mine;
      const bp = p.bp || myBlueprint();
      const c = bp ? costOfAny(bp) : null;
      const over = c && c.total > limit
        ? { total: c.total, over: c.total - limit, tierName }
        : null;
      const label = p.car || (p.bp ? '' : '等待资料…');
      const seat = p.seat | 0;
      const tname = state.team ? (teamOf(teamForSeat(seat)) || {}).name || '' : '';
      el.cards.appendChild(cardFor(p, {
        kind: mine ? 'me' : 'player',
        mine,
        name: p.name || '玩家',
        look: p.look,
        bp,
        sub: c
          ? `${tname ? tname + ' · ' : ''}${label ? label + ' · ' : ''}${c.total} 元`
          : label,
        over,
        teamRow: state.team
          ? {
            cur: teamForSeat(seat),
            canPick: editable(),
            onPick: (id) => {
              state.teamSeats[seat] = id;
              changed();
            },
          }
          : null,
        actions: mine
          ? [
            { label: '换车', fn: () => onGarage && onGarage() },
            { label: '皮肤', fn: () => onSkin && onSkin() },
          ]
          : [],
      }));
    }

    state.bots.forEach((b, i) => {
      const bc = b.bp ? costOfAny(b.bp) : null;
      const ref = b.carKey ? referenceOf(b.carKey) : null;
      const lv = DIFFICULTY[b.level] || DIFFICULTY.normal;
      const seat = basePlayers() + i;
      const tname = state.team ? (teamOf(teamForSeat(seat)) || {}).name || '' : '';
      el.cards.appendChild(cardFor(b, {
        kind: 'bot',
        name: b.name,
        look: b.look,
        bp: b.bp,
        sub: `${ref ? ref.name : '人机'} · ${lv.name}${tname ? ` · ${tname}` : ''}${bc ? ` · ${bc.total} 元` : ''}`,
        teamRow: state.team
          ? {
            cur: teamForSeat(seat),
            canPick: editable(),
            onPick: (id) => {
              state.teamSeats[seat] = id;
              changed();
            },
          }
          : null,
        actions: editable()
          ? [
            {
              /*
               * 难度按钮按 木桩 → 普通 → 大师 轮换.
               * 一台木桩就是一张靶车, 一台大师是这一档里的满配 ——
               * 玩家要试一支新炮, 往往只需要场上有一台两种都有的对手.
               */
              label: `难度: ${lv.name}`,
              fn: () => {
                const at = DIFFICULTY_KEYS.indexOf(b.level);
                b.level = DIFFICULTY_KEYS[(at + 1) % DIFFICULTY_KEYS.length];
                changed();
              },
            },
            {
              label: '随机配装',
              fn: () => {
                rigBot(b, randomReferenceKey());
                b.look = randomLook();
                changed();
              },
            },
            {
              label: '删除',
              fn: () => {
                state.bots.splice(i, 1);
                changed();
              },
            },
          ]
          : [],
      }));
    });

    if (editable() && state.bots.length < MAX_BOTS && seatCount() < MAX_SEATS) {
      const add = document.createElement('div');
      add.className = 'pcard add';
      add.innerHTML = '<span>+</span><b>添加人机</b>';
      add.onclick = () => {
        audio.ui();
        state.bots.push(makeBot(state.bots.length));
        changed();
      };
      el.cards.appendChild(add);
    }
  }

  function renderFoot() {
    el.code.innerHTML = '';
    if (state.kind === 'net') {
      const urls = net.lanUrls.length ? net.lanUrls : [location.origin];
      const box = document.createElement('div');
      box.className = 'codebox';
      const roomNo = net.room || '----';
      box.innerHTML =
        `<div class="roomno">房号 <b>${roomNo}</b>` +
        `<span>${state.players.length} 名玩家${state.bots.length ? ` + ${state.bots.length} 个人机` : ''}</span></div>` +
        `<div class="addr">${urls.map((u) => `<span>${u}</span>`).join('')}</div>`;
      const copy = document.createElement('button');
      copy.className = 'mini';
      copy.textContent = '复制网址和房号';
      copy.onclick = () => copyText(`${urls[0]}　房号 ${roomNo}`);
      box.appendChild(copy);
      el.code.appendChild(box);
    } else {
      const box = document.createElement('div');
      box.className = 'codebox';
      box.innerHTML = `<div class="roomno">单人对决<span>${state.bots.length} 台人机</span></div>`;
      el.code.appendChild(box);
    }

    const canStart = state.kind === 'solo' || (state.kind === 'net' && net.isHost);
    el.start.style.display = canStart ? '' : 'none';
    el.start.disabled = seatCount() < 2 || (state.kind === 'net' && state.players.some((p) => !p.bp));
    el.start.textContent = state.kind === 'net' && net.isHost ? '开始对决' : '开始对决';

    let wait = document.getElementById('roomWait');
    if (!canStart) {
      if (!wait) {
        wait = document.createElement('div');
        wait.id = 'roomWait';
        wait.className = 'roomwait';
        el.start.parentNode.insertBefore(wait, el.start);
      }
      wait.textContent = '等待房主开始…';
      wait.style.display = '';
    } else if (wait) {
      wait.style.display = 'none';
    }
  }

  /* 任何设置变化: 重画, 并让房主把房间状态推给客机 */
  function changed() {
    state.players = state.kind === 'net' ? collectPlayers() : [];
    render();
    if (state.kind === 'net' && net.isHost && net.inRoom) {
      net.toPeers({ t: 'room', ...roomMessage() });
    }
    if (onChange) onChange();
  }

  function roomMessage() {
    return {
      mode: state.mode,
      arena: state.arena,
      hp: state.hp,
      costTier: state.costTier,
      timeLimit: state.timeLimit,
      team: state.team,
      bombard: state.bombard,
      teamSeats: state.teamSeats,
      bots: state.bots,
      players: collectPlayers(),
    };
  }

  function hostPush() {
    if (state.kind !== 'net' || !net.isHost || !net.inRoom) return;
    state.players = collectPlayers();
    render();
    net.toPeers({ t: 'room', ...roomMessage() });
  }

  /* 客机: 收到房主的房间状态 */
  function applyRemote(d) {
    if (!d) return;
    state.kind = 'net';
    state.readonly = true;
    state.isHost = false;
    state.mode = d.mode || state.mode;
    state.arena = getMode(state.mode).arena || d.arena || state.arena;
    state.hp = d.hp || state.hp;
    state.costTier = d.costTier || state.costTier;
    state.timeLimit = getTimeLimit(d.timeLimit === undefined ? state.timeLimit : d.timeLimit);
    state.team = !!d.team;
    state.bombard = !!d.bombard;
    state.teamSeats = d.teamSeats || {};
    state.bots = d.bots || [];
    state.players = d.players || [];
    /*
     * 客机在大厅里等着点时, 房主推来的房间状态只用来更新数据, 不抢画面 ——
     * 玩家刚输完房号, 眼前应该是「联机房间」那个按钮, 而不是被直接丢进选车页.
     */
    const inLobby = el.lobby && el.lobby.classList.contains('on');
    if (!open && !inLobby) {
      hideLobby();
      el.page.classList.add('on');
      open = true;
    }
    render();
  }

  /* ---------------- 开局名单 ---------------- */

  /*
   * 交给 main 的开局配置.
   *
   * seats 的顺序就是座位顺序: 0 号永远是房主 / 单机玩家, 人机排在玩家之后.
   * 联机时房主把同一份 seats 随 go 发出去, 于是两边出生点与人机位置一致.
   */
  function buildConfig() {
    const players = state.kind === 'solo'
      ? [{
        seat: 0,
        name: me().name,
        look: me().look,
        bp: myBlueprint(),
        car: me().car,
      }]
      : collectPlayers().map((p) => ({
        ...p,
        /* 还没收到档案的玩家用 他自己的默认车 兜底, 免得开出空车 */
        bp: p.bp || (p.seat === net.mySeat ? myBlueprint() : botBlueprint()),
      }));

    const seats = players.map((p, i) => ({
      seat: p.seat,
      name: p.name || '玩家',
      look: p.look || {},
      bp: p.bp,
      bot: false,
      /* 队伍按座位号取, 于是 玩家换皮肤 / 换车 都不会把队伍冲掉 */
      team: state.team ? teamForSeat(p.seat | 0) : '',
    }));

    state.bots.forEach((b, i) => {
      const seat = seats.length;
      seats.push({
        seat,
        name: b.name,
        look: b.look,
        bp: b.bp,
        bot: true,
        level: b.level,
        palette: b.palette,
        /* 车型随名单一起走: 客机与房主看到的必须是同一台车 */
        enemyKey: b.carKey,
        team: state.team ? teamForSeat(seat) : '',
      });
    });

    return {
      mode: state.mode,
      arena: getMode(state.mode).arena || state.arena,
      hp: state.hp,
      /* 三条新规则随名单一起下发 */
      timeLimit: getTimeLimit(state.timeLimit),
      team: state.team,
      bombard: state.bombard,
      seats,
      isHost: state.kind === 'solo' ? true : net.isHost,
      mySeat: state.kind === 'solo' ? 0 : net.mySeat,
      netKind: state.kind,
    };
  }

  /* ---------------- 大厅 ---------------- */

  /* 桌面版: 由 Electron 主进程把服务器与窗口一起拉起来, 网页版没有这层 */
  function isDesktop() {
    return !!(window.curvatureDesktop && window.curvatureDesktop.isDesktop);
  }

  function renderLobby() {
    if (!el.lobby) return;
    const enter = document.getElementById('netEnter');
    const hint = document.getElementById('netEnterHint');
    const create = document.getElementById('netCreate');
    const join = document.getElementById('netJoin');
    const inRoom = net.inRoom;

    if (!net.supported) {
      /* 单文件网页版: 没有 http 源就没有 ws, 房间服务器必须先手动起 */
      el.lobbyStatus.textContent = isDesktop()
        ? '内置联机服务器没有准备好，重启游戏即可。'
        : '联机要用局域网地址打开游戏：先双击「局域网联机.bat」，再用它打印出来的网址进入游戏。';
      el.lobbyStatus.className = 'netstatus bad';
      el.lobbyBody.style.display = '';
      if (create) create.disabled = true;
      if (join) join.disabled = true;
      if (enter) enter.disabled = true;
      if (hint) hint.textContent = '当前是单文件网页版，开不了房';
      el.lobbyAddr.innerHTML = '';
      return;
    }

    el.lobbyBody.style.display = '';
    if (create) create.disabled = false;
    if (join) join.disabled = false;
    el.lobbyStatus.className = 'netstatus' + (net.ok ? ' ok' : '');
    if (!net.ok) {
      el.lobbyStatus.textContent = '正在连接房间服务器…（一直停在这里说明本地服务被防火墙或占用挡了）';
    } else if (inRoom) {
      el.lobbyStatus.textContent = `已进入房间 ${net.room}${net.isHost ? '（你是房主）' : ''} · 点下面的「联机房间」去选车与开局`;
    } else {
      el.lobbyStatus.textContent = '房间服务器已连接 · 创建一间房，或输入朋友的房号加入';
    }

    renderRoomInfo();
    if (enter) {
      enter.disabled = !inRoom;
      enter.classList.toggle('ready', inRoom);
    }
    if (hint) {
      hint.textContent = inRoom
        ? '房间里可以换车、换皮肤、加人机，房主点「开始对决」'
        : '创建或加入房间后, 才能进入联机房间';
    }
  }

  /* 房间卡: 房号 + 朋友该打开的网址, 两条都是一键复制 */
  function renderRoomInfo() {
    el.lobbyAddr.innerHTML = '';
    if (!net.inRoom) return;
    const urls = net.lanUrls.length ? net.lanUrls : [location.origin];
    const roomNo = net.room || '----';
    const box = document.createElement('div');
    box.className = 'mp-room';
    box.innerHTML =
      `<div class="top"><div class="no">房号<b>${roomNo}</b></div>` +
      `<div class="where">${net.isHost ? '你是房主 · 别人用下面的网址进来' : '已加入房间'}</div></div>` +
      '<div class="addr-title">朋友打开这个地址</div>' +
      urls.map((u) => `<div class="addr-row"><span>${u}</span><button class="mini" data-copy="${u}">复制</button></div>`).join('') +
      '<div class="addr-hint">同一个路由器下一般是 192.168.x.x 那一行；本机自测用 127.0.0.1。</div>';

    const all = document.createElement('button');
    all.className = 'mini';
    all.style.marginTop = '10px';
    all.textContent = '复制网址和房号';
    all.onclick = () => copyText(`${urls[0]}　房号 ${roomNo}`);
    box.appendChild(all);

    box.querySelectorAll('[data-copy]').forEach((b) => {
      b.onclick = () => copyText(b.dataset.copy);
    });
    el.lobbyAddr.appendChild(box);
  }

  function bindLobby() {
    const create = document.getElementById('netCreate');
    if (create) {
      create.onclick = () => {
        audio.ui();
        net.connect();
        net.create(me().name);
      };
    }
    const join = document.getElementById('netJoin');
    if (join) {
      join.onclick = () => {
        const code = (el.lobbyCode.value || '').replace(/[^0-9]/g, '').slice(0, 4);
        if (code.length !== 4) {
          setLobbyStatus('房号是四位数字', true);
          return;
        }
        audio.ui();
        net.connect();
        net.join(code, me().name);
      };
    }
    const enter = document.getElementById('netEnter');
    if (enter) {
      enter.onclick = () => {
        if (!net.inRoom) {
          setLobbyStatus('先创建房间, 或输入房号加入', true);
          return;
        }
        audio.ui();
        enterRoomView();
      };
    }
    const back = document.getElementById('netBack');
    if (back) back.onclick = () => { audio.ui(); hideLobby(); if (onExit) onExit('lobby'); };
  }

  /*
   * 建房 / 入房之后同步房间状态, 但不切画面:
   * main 在大厅里收到 created / joined 时调用, 这样房主能立刻把设置推给先到的人,
   * 而玩家眼前还停在 房号 + 网址 那一页.
   */
  function attachNet() {
    state.kind = 'net';
    state.readonly = !net.isHost;
    state.isHost = !!net.isHost;
    state.mySeat = net.mySeat;
    state.players = collectPlayers();
    render();
    if (net.isHost) net.toPeers({ t: 'room', ...roomMessage() });
  }

  /* 从大厅进房间: 不改房间状态, 只是把那一页亮出来 */
  function enterRoomView() {
    if (!net.inRoom) return;
    state.kind = 'net';
    state.readonly = !net.isHost;
    state.isHost = !!net.isHost;
    state.mySeat = net.mySeat;
    state.players = collectPlayers();
    hideLobby();
    el.page.classList.add('on');
    open = true;
    render();
    if (net.isHost) {
      net.toPeers({ t: 'room', ...roomMessage() });
    } else {
      net.toPeers({ t: 'sync' });
    }
  }

  function setLobbyStatus(text, bad) {
    if (!el.lobbyStatus) return;
    el.lobbyStatus.textContent = text;
    el.lobbyStatus.className = 'netstatus' + (bad ? ' bad' : ' ok');
  }

  /* ---------------- 复制 ---------------- */

  function copyText(text) {
    const ok = () => toast('已复制：' + text);
    const fallback = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.top = '-1000px';
        document.body.appendChild(ta);
        ta.select();
        const done = document.execCommand('copy');
        document.body.removeChild(ta);
        if (done) ok();
      } catch (err) {
        toast(text);
      }
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(ok, fallback);
        return;
      }
    } catch (err) {
      /* 落到兜底 */
    }
    fallback();
  }

  function toast(text) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = text;
    t.classList.add('on');
    setTimeout(() => t.classList.remove('on'), 1800);
  }

  /* ---------------- 绑定 ---------------- */

  if (el.start) {
    el.start.onclick = () => {
      audio.ui();
      if (seatCount() < 2) {
        toast('至少要有两个人（或人机）才能开局');
        return;
      }
      const cfg = buildConfig();

      /*
       * 造价门槛.
       *
       * 放在 开始 这一下, 而不是 造车 的时候: 车是玩家的私产, 减不减重由他决定;
       * 但一场用哪个档次, 是房主为所有人定的 —— 门槛只在 进场 那一刻查.
       * 人机不查, 它们的车是固定的, 拿造价挡人机只是让房间开不起来.
       */
      const overList = overCostSeats(
        cfg.seats.map((st) => ({ seat: st.seat, name: st.name, bot: st.bot, total: costOfAny(st.bp).total })),
        state.costTier
      );
      if (overList.length) {
        const o = overList[0];
        const t = getCostTier(state.costTier);
        toast(`${o.name} 的车 ${o.total} 元, 超出${t.name}场 ${o.over} 元`);
        return;
      }

      if (state.kind === 'net' && net.isHost) {
        net.toPeers({ t: 'go', ...cfg });
      }
      if (onStart) onStart(cfg);
    };
  }

  const costModalClose = document.getElementById('costModalClose');
  if (costModalClose) {
    costModalClose.onclick = () => el.costModal.classList.remove('on');
  }

  const timeModalClose = document.getElementById('timeModalClose');
  if (timeModalClose) {
    timeModalClose.onclick = () => el.timeModal.classList.remove('on');
  }
  if (el.timeModal) {
    el.timeModal.addEventListener('click', (e) => {
      if (e.target === el.timeModal) el.timeModal.classList.remove('on');
    });
  }

  if (el.exit) {
    el.exit.onclick = () => {
      audio.ui();
      const kind = state.kind;
      close();
      if (onExit) onExit(kind);
    };
  }

  /*
   * 回主页: 只收起房间页, 不退房.
   * 联机时房号与座位都留着, 主页左上角的按钮再点一次就回来;
   * 单人时与 退出房间 等价, 但文案上不必让人以为 房间 是个持久的东西.
   */
  if (el.home) {
    el.home.onclick = () => {
      audio.ui();
      close();
      if (onExit) onExit('home');
    };
  }

  const closeTier = document.getElementById('tierClose');
  if (closeTier) closeTier.onclick = () => el.tierModal.classList.remove('on');
  if (el.tierModal) {
    el.tierModal.addEventListener('click', (e) => {
      if (e.target === el.tierModal) el.tierModal.classList.remove('on');
    });
  }

  bindLobby();

  /*
   * 长槽拖拽: 模式 / 地图 / 规则 三行在窄屏上装不下.
   * 滚轮横翻有不小的学习成本, 鼠标按住往左右拖才是本能动作;
   * 拖动超过 4px 就吞掉随后的 click, 否则一次拖动会顺手选中手指下的选项.
   * 不在这里 setPointerCapture: 捕获会把 pointerup 改派到槽上, 于是 click
   * 落在槽而不是按钮, 单击选项就失效了. 移动与抬起挂到 window, 松手再摘.
   */
  function enableSlotDrag(slot) {
    if (!slot) return;
    let drag = null;
    const onMove = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) > 4) drag.moved = true;
      if (drag.moved) slot.scrollLeft = drag.left - dx;
    };
    const onUp = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const moved = drag.moved;
      drag = null;
      slot.classList.remove('dragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (!moved) return;
      const stop = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
      slot.addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => slot.removeEventListener('click', stop, true), 80);
    };
    slot.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (slot.scrollWidth <= slot.clientWidth) return;
      drag = { id: e.pointerId, x: e.clientX, left: slot.scrollLeft, moved: false };
      slot.classList.add('dragging');
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
    slot.addEventListener('dragstart', (e) => e.preventDefault());
  }

  /* 鼠标滚轮横向翻页: 选项多到装不下时, 长槽可以左右滑 */
  for (const slot of [el.modes, el.maps, el.rules]) {
    if (!slot) continue;
    enableSlotDrag(slot);
    slot.addEventListener('wheel', (e) => {
      if (slot.scrollWidth <= slot.clientWidth) return;
      e.preventDefault();
      slot.scrollLeft += e.deltaY + e.deltaX;
    }, { passive: false });
  }

  return {
    openRoom,
    openLobby,
    enterRoomView,
    attachNet,
    /* 当前这一场选的造价档次: 车库要用它显示 本场 ≤X */
    getCostTier: () => state.costTier,
    close,
    hideView,
    showView,
    isOpen,
    render,
    renderLobby,
    setLobbyStatus,
    hostPush,
    applyRemote,
    sendProfile,
    myProfile,
    buildConfig,
    roomMessage,
    get kind() { return state.kind; },
    get state() { return state; },
  };
}
