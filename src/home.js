/* @file src/home.js | 主页与各面板 | 见 .agents/MAP.md */
/*
 * 主页与分页面板.
 *
 * 这一层只做 界面与状态, 不碰渲染与物理:
 * - 主页六个入口: 单人游戏 / 多人模式 / 车辆界面 / 人物皮肤 / 游戏帮助 / 个人界面;
 * - 出战车辆 (一台, 随便改都落在它身上) 与预设快照的 载入 / 存为 / 覆盖 / 删除;
 * - 三段皮肤换色 (人物模型在 character.js, 这里只负责色板与生效).
 *
 * 关键设计: 主页是 DOM 覆盖层, 背景透出后面的 3D 场景.
 * 于是 主页不拥有相机, 也不拥有场景 —— 它只告诉外面 现在该用哪个视角.
 * 这样主页与车库共用同一台渲染器, 只有一个循环, 不会出现两套动画抢 canvas。
 */

import {
  loadPresets, savePresets, addPreset, updatePreset, removePreset, getPreset,
  unpackBlueprint, packBlueprint,
  loadDeployed, saveDeployed, deployedFromPreset, sameCells,
  withBuiltinPresets, isBuiltinPreset,
} from './presets.js';
import { validate, analyze, PARTS } from './parts.js';
import { costOf } from './cost.js';
import { REFERENCE_CARS, enemyBlueprint } from './enemy-cars.js';
import { normalizeBindings, isGunKind } from './power.js';
/*
 * 缩略图是纯几何投影, 不走 3D. 这里拿到的是一张已经画好的小 canvas,
 * 直接挂进列表行 —— 所以 home 仍然不需要 three, 只多碰一个 DOM 元素。
 */
import { makeThumbCanvas } from './thumb.js';
import { CLOTHING, DEFAULT_LOOK, resolveLook } from './clothing.js';
/*
 * 个人档案: 成就 / 称号 / 累计战绩.
 *
 * 与名字放在一起是有意的: 名字属于 人, 称号也属于 人, 而车可以有很多台.
 * 存档与判定都在 profile.js (纯数据), 这里只负责画与点击.
 */
import {
  ACHIEVEMENTS, loadProfile, saveProfile, progressOf, equipTitle, currentTitle,
  composeName, recordBattle as recordInto, summary,
} from './profile.js';
/*
 * 音乐开关要真正发声, 于是这里必须拿到音频实例.
 *
 * 这是 home 唯一一条通往渲染之外的重依赖, 但它只碰一个字段与方法调用,
 * 不引用 three 也不建场景 —— 主页仍然是 DOM 层, 只是多了一个 播不播 的权限。
 */
import { audio } from './audio.js';
/* 换装的可选项全部来自 clothing.js: 界面只管画, 不管有哪些衣服 */

/*
 * 换装选择的存取.
 *
 * 存的是四个 单品 id, 而不是颜色数值 —— 于是 存档 与 衣服表 解耦:
 * 以后加一件衣服、改一个色号, 都不需要迁移玩家已经存下来的东西.
 * 老存档里的颜色键会被 resolveLook 判成 查不到, 回退到第一件.
 */
const SKIN_KEY = 'curvature.skin.v1';

/*
 * 名字.
 *
 * 存在本地, 与 车名 / 预设名 分开: 车可以存很多台, 人只有一个.
 * 联机时这行字会出现在头顶名牌与房间卡上, 于是它必须是玩家自己起的,
 * 而不是从浏览器或存档 id 里猜出来的.
 */
const NAME_KEY = 'curvature.name.v1';
const NAME_MAX = 10;

export function loadPlayerName() {
  try {
    const v = localStorage.getItem(NAME_KEY);
    return (v || '').slice(0, NAME_MAX);
  } catch {
    return '';
  }
}

export function savePlayerName(name) {
  try {
    localStorage.setItem(NAME_KEY, String(name || '').slice(0, NAME_MAX));
  } catch {
    /* 存不上只影响下次打开, 本次联机照旧 */
  }
}

/* 没起过名字时给一个人人都能认的默认名 */
export function defaultName() {
  const n = Math.floor(Math.random() * 90) + 10;
  return `旅人 ${n}`;
}

export function loadSkinChoice() {
  try {
    const raw = localStorage.getItem(SKIN_KEY);
    if (!raw) return {};
    const o = JSON.parse(raw);
    return o && typeof o === 'object' ? o : {};
  } catch {
    return {};
  }
}

export function saveSkinChoice(choice) {
  try {
    localStorage.setItem(SKIN_KEY, JSON.stringify(choice));
  } catch {
    /* 存不上不影响本次游玩 */
  }
}

/*
 * 音乐开关的存取.
 *
 * 存的是玩家的意愿而不是当前是否在响: 下次打开游戏, 愿意听的人应该
 * 一进主页就有声, 而不是每局都要重新点一次。
 */
const MUSIC_KEY = 'curvature.music.v1';

function loadMusicWanted() {
  try {
    return localStorage.getItem(MUSIC_KEY) === '1';
  } catch {
    return false;
  }
}

function saveMusicWanted(on) {
  try {
    localStorage.setItem(MUSIC_KEY, on ? '1' : '0');
  } catch {
    /* 存不上不影响本次游玩 */
  }
}

/*
 * 出战车辆.
 *
 * 0.41 之前这里是 默认车辆 + 当前选中 两个概念:
 *   默认  打开游戏时封面摆哪台、没别的选择时开哪台;
 *   选中  这一局开哪台.
 * 两个 id 加起来的实际后果是: 玩家只要想改一个零件, 就得先决定 改的是谁 ——
 * 改预设会破坏预设, 改选中又会在下次启动被默认盖掉. 没有一台车是 可以随便动的.
 *
 * 现在只有一台 出战车辆: 它既是要开出去的那台, 也是改动默认落下的地方.
 * 预设退回 快照 的职责 (载入 / 存为 / 覆盖), 不再承担 当前在开什么.
 * 老的默认 / 选中 只在这里读一次, 把内容搬到出战车辆上, 然后把键删掉.
 */
const LEGACY_DEFAULT_KEY = 'curvature.default.v1';
const LEGACY_SELECTED_KEY = 'curvature.preset.selected.v1';

function legacyId() {
  try {
    return localStorage.getItem(LEGACY_DEFAULT_KEY) || localStorage.getItem(LEGACY_SELECTED_KEY) || null;
  } catch {
    return null;
  }
}

function dropLegacyKeys() {
  try {
    localStorage.removeItem(LEGACY_DEFAULT_KEY);
    localStorage.removeItem(LEGACY_SELECTED_KEY);
  } catch {
    /* 清不掉不影响本次运行 */
  }
}

/*
 * 主页控制器.
 *
 * opts 里全是回调, 主页不直接引用 main 的内部状态 —— 于是这一层可以在
 * 没有渲染器的环境里被读 (验收脚本就是这么用的).
 */
export function createHome(opts) {
  const {
    onPlay,          /* 出战: 带着选中的预设进战场 */
    onMulti,         /* 多人模式: 建房 / 加入 / 进房间 */
    onGarage,        /* 进入车辆界面 (收起主页, 露出建造器) */
    onApplySkin,     /* 皮肤改了, 把三段色应用到人物 */
    onPageOpen,      /* 打开了某个分页, 用来把背景相机运到对应特写 */
    onPageClose,     /* 分页关掉了, 背景相机该回到封面机位 */
    builder,         /* 只为读当前拼装 (保存预设用) */
    version = '0.0.0',
    author = '',
  } = opts;

  const el = {
    home: document.getElementById('home'),
    homeVer: document.getElementById('homeVer'),
    homeTag: document.getElementById('homeTag'),
    creditVer: document.getElementById('homeCreditVer'),
    creditName: document.getElementById('homeCreditName'),
    music: document.getElementById('btnHomeMusic'),

    presetName: document.getElementById('presetName'),
    aiCopyName: document.getElementById('aiCopyName'),
    presetBar: document.getElementById('presetBar'),
    aiBar: document.getElementById('aiBar'),
    tabMyCars: document.getElementById('tabMyCars'),
    tabAiCars: document.getElementById('tabAiCars'),
    savePreset: document.getElementById('btnSavePreset'),
    presetList: document.getElementById('presetList'),
    presetNote: document.getElementById('presetNote'),
    deployNote: document.getElementById('deployNote'),
    homeDeploy: document.getElementById('homeDeploy'),

    skinReset: document.getElementById('btnSkinReset'),
    pilotName: document.getElementById('pilotName'),
    saveName: document.getElementById('btnSaveName'),
    nameNote: document.getElementById('nameNote'),
    titleGrid: document.getElementById('titleGrid'),
    titleNote: document.getElementById('titleNote'),
    statGrid: document.getElementById('statGrid'),
    achGrid: document.getElementById('achGrid'),
  };

  let presets = withBuiltinPresets(loadPresets());

  /*
   * 出战车辆: 就是玩家这一局开出去的那台, 也是他在车库里随便改的那台.
   *
   * 没有存档时是 null —— 由 main 摆上起始车, 再调 adoptDeployed 落下第一份.
   * 不在这里自己造一台: 起始蓝图属于 parts.js, home 不该知道它长什么样.
   */
  let deployed = loadDeployed();
  /* 老的 默认 / 选中 搬一次, 搬完删键, 免得下次又搬一遍 */
  if (!deployed) {
    const id = legacyId();
    const p = id ? getPreset(presets, id) : null;
    if (p) {
      deployed = deployedFromPreset(p);
      saveDeployed(deployed);
    }
    dropLegacyKeys();
  }
  /* 车辆界面的页签: 看图鉴时不碰出战车辆, 图鉴车不是玩家存档 */
  let catalogMode = false;  let pages = {};
  let musicOn = loadMusicWanted();
  let playerName = loadPlayerName() || defaultName();
  /* 成就 / 称号 / 累计战绩. 一局打完结账时由 main 调 recordBattle 落盘 */
  let profile = loadProfile();

  /*
   * 换装选择.
   *
   * 结构 = 三段颜色 + 两段款式 + 一个头饰. 旧存档只有三段颜色,
   * 这里逐项补默认值, 于是 老存档打开就是 工装 + 不戴帽子, 与升级前一致.
   */
  /*
   * 换装选择: 每个部位一件单品.
   *
   * 老存档存的是 颜色数字 与 款式字段, 新结构是 单品 id.
   * resolveLook 会把查不到的 id 退回第一件, 于是升级之后玩家看到的是
   * 默认工装而不是一个空人 —— 这是能接受的最差情况.
   *
   * 第四个栏位在 0.36 之前叫 头饰, 存档字段是 hat; 现在叫 装饰, 字段是 deco.
   * 迁移时把两个名字都认下来, 老玩家升级之后帽子还戴在头上.
   */
  function migrateLook(raw) {
    const r = resolveLook(raw || {});
    return { upper: r.upper.id, lower: r.lower.id, head: r.head.id, deco: r.deco.id };
  }
  const skinChoice = migrateLook(loadSkinChoice());

  el.homeVer.textContent = `v${version}`;
  el.creditVer.textContent = `Ver. ${version}`;
  el.creditName.textContent = author;

  /* ---------- 页面开关 ---------- */

  function pageEl(name) {
    if (!pages[name]) pages[name] = document.getElementById(name);
    return pages[name];
  }

  function openPage(name) {
    closePages();
    const p = pageEl(name);
    if (p) p.classList.add('on');
    /*
     * 换装与车库都要看人, 而 #home 那层浅色渐变会把颜色压淡六成.
     * 面板自带不透明底, 不靠渐变撑字色, 于是开这两页时把渐变撤掉,
     * 人物显示为真实颜色; 其余页面 (帮助等) 保持原来的封面色.
     */
    el.home.classList.toggle('clear', name === 'skinPage' || name === 'garagePage');
    if (onPageOpen) onPageOpen(name);
  }

  /*
   * 关掉全部分页.
   *
   * notify 默认开着: 相机跟着页面走 (人皮肤 → 人物特写), 于是关页面时
   * 也得把相机送回去. 只有 setHomeVisible 里会传 false ——
   * 那种场合 main 自己知道该去哪台机位, 再喊一次会打断它正在跑的运镜.
   */
  function closePages(notify = true) {
    let any = false;
    for (const n of ['helpPage', 'garagePage', 'skinPage', 'profilePage']) {
      const p = pageEl(n);
      if (p && p.classList.contains('on')) {
        p.classList.remove('on');
        any = true;
      }
    }
    /* 撤掉面板就要把那层浅色渐变装回去 */
    el.home.classList.remove('clear');
    if (any && notify && onPageClose) onPageClose();
  }

  function setHomeVisible(on) {
    el.home.classList.toggle('gone', !on);
    /*
     * 两个方向都要收掉分页.
     *
     * 只处理 收起 是不够的: 车库 → 预设 → 直接点试驾, 面板会挂在战场上;
     * 回主页同理, 会留下一个盖在封面上的空面板.
     * 这里不通知相机: 机位由 main 的 backToHome / onGarage 自己给。
     */
    closePages(false);
  }

  /* ---------- 预设 ---------- */

  function persist() {
    savePresets(presets);
  }

  /* 出战车辆的 cells, 供列表判断 出战中 / 已改 */
  function deployCells() {
    return deployed ? deployed.cells : null;
  }

  function paintDeploy() {
    if (el.deployNote) {
      const n = deployed ? deployed.name : '起始车';
      const count = deployed && deployed.cells ? deployed.cells.length : 0;
      el.deployNote.textContent = deployed
        ? `出战车辆「${n}」· ${count} 格 · 改动会直接留在这台车上`
        : '还没有出战车辆：进车库拼一台，它就是这一局开出去的那台';
    }
    if (el.homeDeploy) el.homeDeploy.textContent = '出战 · ' + (deployed ? deployed.name : '起始车');
    /* 顶部的名字框显示的是出战车辆的名字, 不是 待保存的新预设名 */
    if (el.presetName && document.activeElement !== el.presetName) {
      el.presetName.value = deployed ? deployed.name : '';
    }
  }

  /*
   * 改车 = 改出战车辆.
   *
   * builder 每动一块方块就会喊一次 onChange, 于是这里不能重建列表:
   * 一行预设要现画一次缩略图, 每放一块方块就重画七行会明显卡手。
   * 这里只落盘 + 刷新顶部那一行字, 列表等下次打开面板 / 切页签时再重建。
   */
  function noteBuild(bp, name) {
    if (!bp) return;
    const cells = packBlueprint(bp).cells;
    if (deployed && sameCells(deployed.cells, cells) && (!name || name === deployed.name)) {
      paintDeploy();
      return;
    }
    deployed = {
      name: name || (deployed ? deployed.name : '出战车'),
      /* 内容变了但没换来源: from 留着, 列表据此显示 已改 */
      from: deployed ? deployed.from : null,
      cells,
      updatedAt: Date.now(),
    };
    saveDeployed(deployed);
    paintDeploy();
  }

  /* 第一次落地 (起始车): 给它一个名字与一份存档 */
  function adoptDeployed(bp, name) {
    noteBuild(bp, name || '起始车');
  }

  /* 把某张预设铺到出战车辆上 */
  function loadAsDeployed(p) {
    if (!p) return false;
    builder.setBlueprint(unpackBlueprint(p));
    /* setBlueprint 会触发 onChange → noteBuild, 那时 from 还是旧的;
       这里显式把来源写成这张预设, 否则列表里点的那一行不会亮 */
    deployed = deployedFromPreset(p);
    saveDeployed(deployed);
    paintDeploy();
    return true;
  }

  /* 用出战车辆盖掉某张预设 */
  function overwritePreset(p) {
    if (!p || !deployed) return false;
    presets = updatePreset(presets, p.id, { bp: unpackBlueprint(deployed) });
    persist();
    deployed = { ...deployed, from: p.id };
    saveDeployed(deployed);
    return true;
  }

  /*
   * 画一行预设.
   *
   * 每行四件事: 缩略图 / 名字 / 规模(mass 与 格数) / 操作.
   * 规模不是装饰 —— 玩家保存了五六台车之后, 只看名字分不清哪台是重装哪台是轻快,
   * 而 格数 + 质量 一眼就能对上记忆. 名字与数字都分不清 两车长得一样 的时候,
   * 才轮到缩略图: 它是 形状 这一层的辨认, 比任何文字都快。
   */
  function presetRow(p, { onPick, ops }) {
    const row = document.createElement('div');
    /* 亮的是 出战车辆来自的那张快照, 不是 上次点过的那行 —— 直接选不会再改变出战车 */
    const source = deployed && deployed.from === p.id;
    row.className = 'preset-row' + (source ? ' sel' : '');
    row.dataset.id = p.id;

    const bp = unpackBlueprint(p);
    const a = analyze(bp);
    const v = validate(bp);

    row.appendChild(makeThumbCanvas(bp, 34));

    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = p.name;

    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = `${a.count} 格 · ${Math.round(a.mass)}kg`;
    if (p.tagline) meta.title = p.tagline;

    row.appendChild(nm);

    /*
     * 基础框架打个标.
     *
     * 它们不能改名也不能删, 玩家需要一眼看出 这台是游戏给的, 不是我自己存的 ——
     * 否则 删除按钮为什么消失了 会变成一个找不到答案的问题.
     */
    if (isBuiltinPreset(p)) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = '基础';
      badge.title = p.hint || '游戏内置的框架, 载入之后随便改';
      row.appendChild(badge);
    }

    /*
     * 同款快照 / 已改 打个标.
     *
     * 这两件事只有一字之差, 但对玩家是天壤之别:
     *   同款快照  现在开着的那台和这张一比格数布局完全一样, 点了不会有变化;
     *   已改      现在开的是从这张改出来的, 这张快照还是当初存下的样子.
     * 少了 已改 这个标, 玩家会以为改完的零件已经存进预设了.
     * 0.42 之后 出战车辆 有了自己置顶的一行, 这里就不再写 出战中 ——
     * 一屏里两个 出战中, 玩家会以为是两台都在出战.
     */
    if (source) {
      const same = sameCells(deployed.cells, p.cells);
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = same ? '同款快照' : '已改';
      badge.title = same
        ? '出战车辆与这张快照一模一样'
        : `出战车辆是从「${p.name}」改出来的，这张预设本身没变`;
      row.appendChild(badge);
    }

    row.appendChild(meta);

    /* 不合格的预设在名字后面标一下: 存的时候合法, 后来改坏了零件的版本也可能不合法 */
    if (!v.ok) {
      const bad = document.createElement('span');
      bad.className = 'meta';
      bad.style.color = '#a03227';
      bad.textContent = '不可用';
      bad.title = v.issues.join('；');
      row.appendChild(bad);
    }

    const opsEl = document.createElement('span');
    opsEl.className = 'ops';
    for (const op of ops) {
      const b = document.createElement('button');
      b.textContent = op.label;
      if (op.del) b.className = 'del';
      /*
       * 会覆盖东西的按钮要两步: 原按钮自己变成 确认, 三秒内再点才生效.
       * 不用浏览器原生 confirm —— 它是同步阻塞的, 弹出来时 3D 循环会停一帧,
       * 而玩家按 Esc 取消之后按钮的 hover 状态还是错的.
       */
      if (op.arm) {
        let timer = 0;
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          if (timer) {
            clearTimeout(timer);
            timer = 0;
            b.textContent = op.label;
            b.classList.remove('arm');
            op.fn(p, row);
            return;
          }
          b.textContent = op.arm;
          b.classList.add('arm');
          timer = setTimeout(() => {
            timer = 0;
            b.textContent = op.label;
            b.classList.remove('arm');
          }, 3000);
        });
        opsEl.appendChild(b);
        continue;
      }
      b.addEventListener('click', (e) => {
        /* 操作按钮不能顺带触发 选中这一行 */
        e.stopPropagation();
        op.fn(p, row);
      });
      opsEl.appendChild(b);
    }
    row.appendChild(opsEl);

    if (onPick) {
      row.addEventListener('click', () => onPick(p));
    }

    return row;
  }

  /*
   * AI 车辆图鉴的一行.
   *
   * 图鉴车不是玩家存档: 它们没有 id, 不能设默认, 也不该顶掉 当前选中.
   * 这里只做两件事 —— 载入车库看/改, 或者按玩家起的名字另存一份.
   * 缩略图与预设行共用同一套投影, 免得图鉴看起来像另一个游戏.
   */
  const FOCUS_NAME = { attack: '进攻', balance: '均衡', defense: '防御' };

  /*
   * 图鉴车出厂时必须接线: 炮 / 推进器挂到引擎上, 否则载入车库第一眼就是
   * 「2 个动力组物品未配对, 装上也不会响」. 编译人机时内部会补这一步,
   * 玩家载入走的是 setBlueprint, 不补就留下一条假警告.
   */
  function aiBlueprint(key) {
    const bp = enemyBlueprint(key);
    normalizeBindings(bp);
    return bp;
  }

  function aiRow(ref) {
    const row = document.createElement('div');
    row.className = 'preset-row';

    const bp = aiBlueprint(ref.key);
    /* compileEnemy 与出战路径都会 normalize, 图鉴也要, 否则制弹机显示未接 */
    normalizeBindings(bp);
    const a = analyze(bp);
    const cost = costOf(bp);

    row.appendChild(makeThumbCanvas(bp, 34));

    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = ref.name;
    row.appendChild(nm);

    const focus = document.createElement('span');
    focus.className = 'badge';
    focus.textContent = FOCUS_NAME[ref.focus] || ref.focus;
    row.appendChild(focus);

    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = `${Math.round(cost.total)} 元 · ${cost.tierName} · ${a.count} 格 · ${Math.round(a.mass)}kg`;
    row.appendChild(meta);

    const guns = [...new Set(
      [...bp.values()].filter((c) => isGunKind(c.kind)).map((c) => PARTS[c.kind].name)
    )];
    const arms = document.createElement('span');
    arms.className = 'meta';
    arms.textContent = guns.length ? guns.join(' / ') : '无武器';
    arms.title = '这台 AI 车装的全部武器';
    row.appendChild(arms);

    const opsEl = document.createElement('span');
    opsEl.className = 'ops';

    const load = document.createElement('button');
    load.textContent = '载入出战';
    load.addEventListener('click', (e) => {
      e.stopPropagation();
      adoptAi(ref);
    });
    opsEl.appendChild(load);

    const copy = document.createElement('button');
    copy.textContent = '存为预设';
    copy.addEventListener('click', (e) => {
      e.stopPropagation();
      const name = (el.aiCopyName.value || '').trim() || ref.name;
      presets = addPreset(presets, name, aiBlueprint(ref.key));
      persist();
      el.presetNote.style.color = '';
      el.presetNote.textContent = `已把「${ref.name}」存成预设「${name}」，在「我的车辆」里可以继续改。`;
    });
    opsEl.appendChild(copy);

    row.appendChild(opsEl);

    row.addEventListener('click', () => adoptAi(ref));

    return row;
  }

  /*
   * 图鉴车 → 出战车辆.
   *
   * 图鉴车不是预设, 于是 from 记 null: 载入之后它就是一台 自己拼的车,
   * 列表里没有任何一行会亮 —— 想让下次还开着它, 就点 存为预设.
   */
  function adoptAi(ref) {
    builder.setBlueprint(aiBlueprint(ref.key));
    noteBuild(builder.bp, ref.name);
    deployed = { ...deployed, from: null, name: ref.name };
    saveDeployed(deployed);
    paintDeploy();
    el.aiCopyName.value = ref.name;
    el.presetNote.style.color = '';
    el.presetNote.textContent = `已把「${ref.name}」载入为出战车辆，可以改完再存成预设。`;
  }

  function refreshCatalog() {
    el.presetList.innerHTML = '';
    const head = document.createElement('p');
    head.className = 'note';
    head.textContent = `共 ${REFERENCE_CARS.length} 台 AI 车，点一行即载入车库，也可以在下面改名后存成自己的车。`;
    el.presetList.appendChild(head);
    for (const ref of REFERENCE_CARS) el.presetList.appendChild(aiRow(ref));
  }

  /*
   * 出战车辆自己的一行, 钉在预设列表最上面.
   *
   * 它是这一局真的开出去的那台, 而下面的每一行都只是快照.
   * 之前它只出现在 列表上方的那条身份条里, 玩家滚到五六条预设中间时
   * 反而找不到 现在开的是哪台 —— 于是给它一行真卡, 缩略图与 格数 都在,
   * 并且用暖色高亮与快照区分开.
   */
  function deployedRow() {
    if (!deployed) return null;
    const row = document.createElement('div');
    row.className = 'preset-row deployed-card';
    row.dataset.deployed = '1';
    row.title = '这一局开出去的车辆，车库里的改动直接落在它身上';

    const bp = unpackBlueprint(deployed);
    row.appendChild(makeThumbCanvas(bp, 34));

    const a = analyze(bp);
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = deployed.name;
    row.appendChild(nm);

    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = '出战中';
    row.appendChild(badge);

    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = `${a.count} 格 · ${Math.round(a.mass)}kg`;
    row.appendChild(meta);

    /* 点一下只报一句, 不重载: 它已经是在开的车了, 这里没有可执行的动作 */
    row.addEventListener('click', () => {
      const from = deployed.from ? presetNameById(deployed.from) : null;
      el.presetNote.style.color = '';
      el.presetNote.textContent = from
        ? `现在出战的就是「${from}」改出来的这台；想把这台存住，就点那一行的「覆盖」。`
        : '现在出战的就是这台自己拼的车；想存成快照，用顶上的「存为预设」。';
    });

    return row;
  }

  function presetNameById(id) {
    const p = presets.find((x) => x.id === id);
    return p ? p.name : null;
  }

  function refreshLists() {
    el.presetBar.hidden = catalogMode;
    el.aiBar.hidden = !catalogMode;
    el.tabMyCars.classList.toggle('on', !catalogMode);
    el.tabAiCars.classList.toggle('on', catalogMode);

    if (catalogMode) {
      refreshCatalog();
      el.presetNote.textContent = '图鉴里的车就是人机会开的那几台，载入即成为出战车辆，存下来才算你的预设。';
      el.presetNote.style.color = '';
      if (el.homeTag) el.homeTag.textContent = '死斗 · 歼灭战 · 末日危机 · 玩法模式';
      return;
    }

    /* 车辆界面: 出战车辆 (钉在最上面) + 快照的 载入 / 覆盖 / 改名 / 删除 */
    el.presetList.innerHTML = '';
    const top = deployedRow();
    if (top) el.presetList.appendChild(top);
    if (presets.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'note';
      empty.textContent = '还没有预设。拼一台车，起个名字，点上面的按钮存下来。';
      el.presetList.appendChild(empty);
    } else {
      for (const p of presets) {
        const same = !!deployed && deployed.from === p.id && sameCells(deployed.cells, p.cells);
        el.presetList.appendChild(
          presetRow(p, {
            /*
             * 点一行 = 载入为出战车辆.
             *
             * 这是列表上唯一一个 高频 的动作, 于是给它整行的点击面积,
             * 不再要求玩家去点一个 载入 按钮.
             */
            onPick: (item) => {
              if (same) {
                el.presetNote.textContent = `「${item.name}」已经是出战车辆了，改完想留住就点这一行的「覆盖」。`;
                el.presetNote.style.color = '';
                return;
              }
              loadAsDeployed(item);
              refreshLists();
              paintDeploy();
              el.presetNote.style.color = '';
              el.presetNote.textContent = `「${item.name}」已载入为出战车辆，改动直接落在这台车上，不会再动预设。`;
            },
            ops: [
              {
                label: same ? '当前车辆' : '载入出战',
                fn: (item) => {
                  if (same) return;
                  loadAsDeployed(item);
                  refreshLists();
                  paintDeploy();
                  el.presetNote.style.color = '';
                  el.presetNote.textContent = `「${item.name}」已载入为出战车辆。`;
                },
              },
              {
                /*
                 * 覆盖: 把出战车辆写进这张快照. 会毁掉玩家存过的东西, 于是要两步.
                 * 基础框架不给这个按钮: 它们每次启动都由代码现算,
                 * 覆盖进去的东西下一次就没了 —— 那是个假按钮.
                 */
                label: '覆盖',
                arm: '确认覆盖',
                ownerOnly: true,
                fn: (item) => {
                  if (!deployed) return;
                  overwritePreset(item);
                  refreshLists();
                  paintDeploy();
                  el.presetNote.style.color = '';
                  el.presetNote.textContent = `已用出战车辆覆盖「${item.name}」。`;
                },
              },
              {
                label: '改名',
                ownerOnly: true,
                fn: (item) => {
                  /* prompt 是这里最合适的输入方式: 只改一个短字符串, 不值得为它造弹窗 */
                  const name = prompt('新的名字', item.name);
                  if (!name) return;
                  presets = updatePreset(presets, item.id, { name: name.slice(0, 16) });
                  persist();
                  refreshLists();
                },
              },
              {
                label: '删除',
                del: true,
                ownerOnly: true,
                fn: (item) => {
                  if (!confirm(`删除预设「${item.name}」？`)) return;
                  presets = removePreset(presets, item.id);
                  /* 删掉的是出战车辆的来源: 车还在, 只是不再标 出战中 */
                  if (deployed && deployed.from === item.id) {
                    deployed = { ...deployed, from: null };
                    saveDeployed(deployed);
                  }
                  persist();
                  refreshLists();
                  paintDeploy();
                },
              },
            ].filter((op) => !op.ownerOnly || !isBuiltinPreset(p)),
          })
        );
      }
    }

    /*
     * 封面版本号后面那一小行: 现在对局从房间卡展开, 这里报 模式与人机数
     * 比报一张场地名更贴近玩家下一步要做的事.
     */
    if (el.homeTag) el.homeTag.textContent = '死斗 · 歼灭战 · 末日危机 · 玩法模式';
    paintDeploy();
  }

  el.tabMyCars.addEventListener('click', () => {
    catalogMode = false;
    refreshLists();
    el.presetNote.style.color = '';
    el.presetNote.textContent = '出战时开的就是上面这台。改完想留住，就在这一行点「覆盖」；想另存一台，用顶上的「存为预设」。';
  });
  el.tabAiCars.addEventListener('click', () => {
    catalogMode = true;
    refreshLists();
  });

  /*
   * 保存 = 给现在的出战车辆拍一张快照.
   *
   * 名字框里写的是 出战车辆 的名字, 于是这里同时做两件事:
   * 改这台车的名字, 再用它另存一条预设. 玩家想 另起一台 就把名字改掉再存,
   * 想 留个副本 就换个名字.
   */
  el.savePreset.addEventListener('click', () => {
    const name = (el.presetName.value || '').trim() || `车 ${presets.length + 1}`;
    const check = validate(builder.bp);
    if (!check.ok) {
      el.presetNote.textContent = `这台上不了战场：${check.issues.join('；')}`;
      el.presetNote.style.color = '#a03227';
      return;
    }
    noteBuild(builder.bp, name.slice(0, 16));
    presets = addPreset(presets, name.slice(0, 16), builder.bp);
    const added = presets[presets.length - 1];
    deployed = { ...deployed, from: added.id };
    saveDeployed(deployed);
    persist();
    refreshLists();
    el.presetNote.style.color = '';
    el.presetNote.textContent = `已存为预设「${name}」。出战车辆还是这台，之后改它不会动这张快照。`;
  });

  /* 顶上的名字框: 改的是出战车辆的名字, 不是 待保存的新预设名 */
  el.presetName.addEventListener('change', () => {
    const name = (el.presetName.value || '').trim();
    if (!name || !deployed) return;
    noteBuild(builder.bp, name.slice(0, 16));
  });

  /* ---------- 皮肤 ---------- */

  function applyChoice() {
    saveSkinChoice(skinChoice);
    if (onApplySkin) onApplySkin({ ...skinChoice });
  }

  /*
   * 画出每个部位的单品卡片.
   *
   * 每一张卡片自带一张 正面小图. 它不是截图, 而是按同一套比例画的:
   * 上装 = 躯干 + 两袖 (+ 西装的 V 领与领带), 下装 = 两腿 + 鞋.
   * 截图要跑一次渲染再裁, 而这里只需要 40x44 的 canvas ——
   * 代价是画得粗糙, 收益是 改一件衣服不用重新出图.
   */
  const PREVIEW = { w: 42, h: 46 };

  function clothPreview(item) {
    const cv = document.createElement('canvas');
    const dpr = Math.min(devicePixelRatio || 1, 2);
    cv.width = PREVIEW.w * dpr;
    cv.height = PREVIEW.h * dpr;
    const ctx = cv.getContext('2d');
    ctx.scale(dpr, dpr);

    const hex = (c) => '#' + (c >>> 0).toString(16).padStart(6, '0');
    const shade = (c, k) => {
      const r = Math.min(255, Math.round(((c >> 16) & 255) * k));
      const g = Math.min(255, Math.round(((c >> 8) & 255) * k));
      const b = Math.min(255, Math.round((c & 255) * k));
      return 'rgb(' + r + ',' + g + ',' + b + ')';
    };

    const W = PREVIEW.w;
    const H = PREVIEW.h;
    ctx.clearRect(0, 0, W, H);

    if (item.part === 'upper') {
      /* 两袖 */
      ctx.fillStyle = shade(item.color, 0.86);
      ctx.fillRect(W * 0.10, H * 0.20, W * 0.16, H * 0.46);
      ctx.fillRect(W * 0.74, H * 0.20, W * 0.16, H * 0.46);
      /* 躯干 */
      ctx.fillStyle = hex(item.color);
      ctx.fillRect(W * 0.26, H * 0.16, W * 0.48, H * 0.56);

      if (item.style === 'suit') {
        /* 衬衫 V 区 */
        ctx.fillStyle = '#dfe3e6';
        ctx.fillRect(W * 0.42, H * 0.16, W * 0.16, H * 0.30);
        /* 翻领: 两个斜三角 */
        ctx.fillStyle = shade(item.color, 1.22);
        ctx.beginPath();
        ctx.moveTo(W * 0.26, H * 0.16);
        ctx.lineTo(W * 0.42, H * 0.16);
        ctx.lineTo(W * 0.34, H * 0.44);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(W * 0.74, H * 0.16);
        ctx.lineTo(W * 0.58, H * 0.16);
        ctx.lineTo(W * 0.66, H * 0.44);
        ctx.closePath();
        ctx.fill();
        /* 领带 */
        ctx.fillStyle = shade(item.color, 0.42);
        ctx.fillRect(W * 0.475, H * 0.26, W * 0.05, H * 0.30);
      } else if (item.style === 'uniform') {
        /*
         * 校服: 白底, 蓝肩线 / 蓝翻领 / 蓝门襟 / 蓝袖口.
         * 小图上看不出颜色细节, 但那道横过肩膀的蓝与两条袖口的蓝
         * 正好把这个 白上衣 与 白西装 分开.
         */
        const blue = '#2f6cb0';
        ctx.fillStyle = blue;
        ctx.fillRect(W * 0.26, H * 0.17, W * 0.48, H * 0.045);
        ctx.fillRect(W * 0.10, H * 0.58, W * 0.16, H * 0.045);
        ctx.fillRect(W * 0.74, H * 0.58, W * 0.16, H * 0.045);
        ctx.fillRect(W * 0.475, H * 0.205, W * 0.05, H * 0.30);
        /* 两片 polo 领 */
        ctx.beginPath();
        ctx.moveTo(W * 0.38, H * 0.20);
        ctx.lineTo(W * 0.47, H * 0.20);
        ctx.lineTo(W * 0.44, H * 0.30);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(W * 0.62, H * 0.20);
        ctx.lineTo(W * 0.53, H * 0.20);
        ctx.lineTo(W * 0.56, H * 0.30);
        ctx.closePath();
        ctx.fill();
      } else if (item.style === 'santa') {
        /* 圣诞装: 白下摆 + 黑腰带 + 金扣 + 白领口 */
        ctx.fillStyle = '#f4f2ee';
        ctx.fillRect(W * 0.25, H * 0.66, W * 0.50, H * 0.07);
        ctx.fillRect(W * 0.38, H * 0.17, W * 0.24, H * 0.05);
        ctx.fillStyle = '#1a1a1c';
        ctx.fillRect(W * 0.26, H * 0.42, W * 0.48, H * 0.06);
        ctx.fillStyle = '#d8b24a';
        ctx.fillRect(W * 0.47, H * 0.42, W * 0.06, H * 0.06);
        /* 毛袖口 */
        ctx.fillStyle = '#f4f2ee';
        ctx.fillRect(W * 0.10, H * 0.58, W * 0.16, H * 0.05);
        ctx.fillRect(W * 0.74, H * 0.58, W * 0.16, H * 0.05);
      } else if (item.style === 'racer') {
        /* 赛车服: 立领 + 前中拉链 + 两侧白条 + 胸标 */
        ctx.fillStyle = '#0b0f16';
        ctx.fillRect(W * 0.38, H * 0.16, W * 0.24, H * 0.04);
        ctx.fillStyle = '#f2f5f8';
        ctx.fillRect(W * 0.480, H * 0.20, W * 0.040, H * 0.48);
        ctx.fillRect(W * 0.30, H * 0.22, W * 0.055, H * 0.46);
        ctx.fillRect(W * 0.645, H * 0.22, W * 0.055, H * 0.46);
        ctx.fillStyle = '#e8641e';
        ctx.fillRect(W * 0.35, H * 0.26, W * 0.05, H * 0.035);
      } else if (item.style === 'fatigue') {
        /* 军装: 立领 + 两个胸袋 + 肩章 */
        ctx.fillStyle = shade(item.color, 0.72);
        ctx.fillRect(W * 0.39, H * 0.16, W * 0.22, H * 0.035);
        ctx.fillRect(W * 0.30, H * 0.34, W * 0.16, H * 0.18);
        ctx.fillRect(W * 0.54, H * 0.34, W * 0.16, H * 0.18);
        ctx.fillStyle = '#8e8a6a';
        ctx.fillRect(W * 0.30, H * 0.34, W * 0.16, H * 0.014);
        ctx.fillRect(W * 0.54, H * 0.34, W * 0.16, H * 0.014);
        ctx.fillStyle = shade(item.color, 0.72);
        ctx.fillRect(W * 0.26, H * 0.16, W * 0.10, H * 0.025);
        ctx.fillRect(W * 0.64, H * 0.16, W * 0.10, H * 0.025);
      } else if (item.style === 'spacesuit') {
        /* 宇航服: 肩背灰加强块 + 胸口面板 + 领环 */
        ctx.fillStyle = '#8e98a2';
        ctx.fillRect(W * 0.26, H * 0.20, W * 0.48, H * 0.09);
        ctx.fillRect(W * 0.38, H * 0.17, W * 0.24, H * 0.05);
        ctx.fillStyle = '#323c47';
        ctx.fillRect(W * 0.41, H * 0.38, W * 0.18, H * 0.20);
        ctx.fillStyle = '#6fe0ff';
        ctx.fillRect(W * 0.435, H * 0.42, W * 0.028, H * 0.028);
        ctx.fillRect(W * 0.485, H * 0.42, W * 0.028, H * 0.028);
        /* 袖上压力环 */
        ctx.fillStyle = '#8e98a2';
        ctx.fillRect(W * 0.10, H * 0.34, W * 0.16, H * 0.03);
        ctx.fillRect(W * 0.74, H * 0.34, W * 0.16, H * 0.03);
      } else {
        /* 工装: 一块浅色胸牌 */
        ctx.fillStyle = shade(item.color, 1.28);
        ctx.fillRect(W * 0.36, H * 0.34, W * 0.28, H * 0.22);
      }
    } else if (item.part === 'lower') {
      const legW = W * 0.20;
      const gap = W * 0.06;
      const x0 = W * 0.5 - legW - gap / 2;

      /* 这一款的鞋色: 白球鞋 / 黑作训靴 / 薄底赛车靴 / 灰加压靴 */
      const SHOE_HEX = {
        uniform: '#f4f6f8', santa: '#1b1d22', racer: '#161d2b',
        fatigue: '#14161a', spacesuit: '#9aa3ac',
      };
      const shoeColor = SHOE_HEX[item.style] || shade(item.color, 0.45);

      ctx.fillStyle = hex(item.color);
      ctx.fillRect(x0, H * 0.10, legW, H * 0.62);
      ctx.fillRect(x0 + legW + gap, H * 0.10, legW, H * 0.62);

      if (item.style === 'uniform') {
        /* 校服裤: 外侧一道白条 */
        ctx.fillStyle = '#f4f6f8';
        ctx.fillRect(x0 - 1.5, H * 0.10, 2.4, H * 0.60);
        ctx.fillRect(x0 + legW + gap + legW - 0.9, H * 0.10, 2.4, H * 0.60);
      } else if (item.style === 'santa') {
        /* 圣诞裤: 靴口一圈白毛 */
        ctx.fillStyle = '#f4f2ee';
        ctx.fillRect(x0 - 1, H * 0.64, legW + 2, H * 0.055);
        ctx.fillRect(x0 + legW + gap - 1, H * 0.64, legW + 2, H * 0.055);
      } else if (item.style === 'racer') {
        /* 赛车裤: 外侧白条 + 膝上深色护块 */
        ctx.fillStyle = '#f2f5f8';
        ctx.fillRect(x0 - 1.5, H * 0.12, 2.2, H * 0.50);
        ctx.fillRect(x0 + legW + gap + legW - 0.7, H * 0.12, 2.2, H * 0.50);
        ctx.fillStyle = '#0b0f16';
        ctx.fillRect(x0 + legW * 0.12, H * 0.40, legW * 0.76, H * 0.10);
        ctx.fillRect(x0 + legW + gap + legW * 0.12, H * 0.40, legW * 0.76, H * 0.10);
      } else if (item.style === 'fatigue') {
        /* 军裤: 大腿侧袋 + 一道浅卡其压边 */
        ctx.fillStyle = shade(item.color, 0.72);
        ctx.fillRect(x0 - 1.5, H * 0.24, 3, H * 0.20);
        ctx.fillRect(x0 + legW + gap + legW - 1.5, H * 0.24, 3, H * 0.20);
        ctx.fillStyle = '#8e8a6a';
        ctx.fillRect(x0 - 1.5, H * 0.24, 3, H * 0.02);
        ctx.fillRect(x0 + legW + gap + legW - 1.5, H * 0.24, 3, H * 0.02);
      } else if (item.style === 'spacesuit') {
        /* 宇航裤: 两道灰绗缝环 */
        ctx.fillStyle = '#8e98a2';
        ctx.fillRect(x0 - 1, H * 0.32, legW + 2, H * 0.03);
        ctx.fillRect(x0 + legW + gap - 1, H * 0.32, legW + 2, H * 0.03);
        ctx.fillRect(x0 - 1, H * 0.50, legW + 2, H * 0.03);
        ctx.fillRect(x0 + legW + gap - 1, H * 0.50, legW + 2, H * 0.03);
      } else if (item.style === 'suit') {
        /* 裤线 */
        ctx.fillStyle = shade(item.color, 1.25);
        ctx.fillRect(x0 + legW * 0.46, H * 0.10, 1, H * 0.62);
        ctx.fillRect(x0 + legW + gap + legW * 0.46, H * 0.10, 1, H * 0.62);
      }

      /* 鞋 */
      ctx.fillStyle = shoeColor;
      ctx.fillRect(x0 - 1, H * 0.72, legW + 2, H * 0.14);
      ctx.fillRect(x0 + legW + gap - 1, H * 0.72, legW + 2, H * 0.14);
    } else if (item.part === 'head') {
      ctx.fillStyle = hex(item.color);
      ctx.fillRect(W * 0.28, H * 0.20, W * 0.44, H * 0.42);
      /* 眼睛 */
      ctx.fillStyle = '#2b3339';
      ctx.fillRect(W * 0.38, H * 0.34, W * 0.06, H * 0.06);
      ctx.fillRect(W * 0.56, H * 0.34, W * 0.06, H * 0.06);
      /* 头发 */
      ctx.fillStyle = shade(item.color, 0.42);
      ctx.fillRect(W * 0.26, H * 0.14, W * 0.48, H * 0.10);
    } else {
      /*
       * 装饰: 小图先画一个 头 当底, 再把这一件挂上去.
       *
       * 没有那个头的话, 一副眼镜或一只口罩在 42x46 的格子里
       * 就是一撮浮在空白上的色块, 玩家读不出 它戴在哪儿.
       */
      if (item.id === 'none') {
        ctx.strokeStyle = 'rgba(24,34,44,.22)';
        ctx.setLineDash([3, 3]);
        ctx.strokeRect(W * 0.20, H * 0.24, W * 0.60, H * 0.44);
        ctx.setLineDash([]);
      } else {
        /* 底: 一颗头 */
        ctx.fillStyle = '#d9c3a5';
        ctx.fillRect(W * 0.30, H * 0.24, W * 0.40, H * 0.42);
        ctx.fillStyle = 'rgba(58,48,42,.85)';
        ctx.fillRect(W * 0.30, H * 0.22, W * 0.40, H * 0.07);

        const id = item.id;
        if (id === 'cap') {
          ctx.fillStyle = hex(item.color);
          ctx.fillRect(W * 0.25, H * 0.20, W * 0.50, H * 0.10);
          ctx.fillStyle = shade(item.color, 0.80);
          ctx.fillRect(W * 0.16, H * 0.30, W * 0.66, H * 0.06);
          ctx.fillStyle = shade(item.color, 0.45);
          ctx.fillRect(W * 0.25, H * 0.28, W * 0.50, H * 0.04);
        } else if (id === 'santaHat') {
          ctx.fillStyle = hex(item.color);
          ctx.fillRect(W * 0.24, H * 0.17, W * 0.52, H * 0.13);
          /* 尖头: 一个歪出去的三角 */
          ctx.beginPath();
          ctx.moveTo(W * 0.60, H * 0.30);
          ctx.lineTo(W * 0.86, H * 0.10);
          ctx.lineTo(W * 0.76, H * 0.30);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = '#f7f5f1';
          ctx.fillRect(W * 0.21, H * 0.28, W * 0.58, H * 0.055);
          ctx.beginPath();
          ctx.arc(W * 0.86, H * 0.10, W * 0.055, 0, Math.PI * 2);
          ctx.fill();
        } else if (id === 'raceHelmet') {
          ctx.fillStyle = hex(item.color);
          ctx.fillRect(W * 0.22, H * 0.18, W * 0.56, H * 0.56);
          /* 镜框: 比面罩大一圈的深色板 */
          ctx.fillStyle = '#1c222b';
          ctx.fillRect(W * 0.24, H * 0.32, W * 0.52, H * 0.18);
          ctx.fillStyle = '#0b0e13';
          ctx.fillRect(W * 0.25, H * 0.34, W * 0.50, H * 0.13);
          ctx.fillStyle = hex(item.color);
          ctx.fillRect(W * 0.25, H * 0.52, W * 0.50, H * 0.05);
          ctx.fillStyle = '#f2f4f8';
          ctx.fillRect(W * 0.47, H * 0.155, W * 0.06, H * 0.03);
        } else if (id === 'spaceHelmet') {
          ctx.fillStyle = hex(item.color);
          ctx.fillRect(W * 0.18, H * 0.14, W * 0.62, H * 0.62);
          /* 面罩开口一圈灰框, 再压深蓝玻璃 */
          ctx.fillStyle = '#7d8791';
          ctx.fillRect(W * 0.22, H * 0.30, W * 0.54, H * 0.26);
          ctx.fillStyle = '#1f6f92';
          ctx.fillRect(W * 0.24, H * 0.32, W * 0.50, H * 0.22);
          ctx.fillStyle = '#7d8791';
          ctx.fillRect(W * 0.23, H * 0.72, W * 0.52, H * 0.05);
          ctx.fillStyle = '#2f6f9e';
          ctx.fillRect(W * 0.47, H * 0.125, W * 0.06, H * 0.025);
        } else if (id === 'clownMask') {
          /* 黑板垫底, 白板压在上面, 于是面具在浅色脸上有一道黑边 */
          ctx.fillStyle = '#17191d';
          ctx.fillRect(W * 0.28, H * 0.22, W * 0.44, H * 0.46);
          ctx.fillStyle = hex(item.color);
          ctx.fillRect(W * 0.30, H * 0.24, W * 0.40, H * 0.42);
          /* 菱形黑眼 */
          ctx.fillStyle = '#17191d';
          for (const sx of [0.38, 0.58]) {
            ctx.beginPath();
            ctx.moveTo(W * sx, H * 0.34);
            ctx.lineTo(W * (sx + 0.05), H * 0.39);
            ctx.lineTo(W * sx, H * 0.44);
            ctx.lineTo(W * (sx - 0.05), H * 0.39);
            ctx.closePath();
            ctx.fill();
          }
          /* 红鼻头 */
          ctx.fillStyle = '#a81d1f';
          ctx.beginPath();
          ctx.arc(W * 0.50, H * 0.48, W * 0.055, 0, Math.PI * 2);
          ctx.fill();
          /* 红嘴角 */
          ctx.fillRect(W * 0.38, H * 0.56, W * 0.10, H * 0.022);
          ctx.fillRect(W * 0.52, H * 0.56, W * 0.10, H * 0.022);
        } else if (id === 'blackMask') {
          ctx.fillStyle = hex(item.color);
          ctx.fillRect(W * 0.32, H * 0.44, W * 0.36, H * 0.20);
          ctx.fillStyle = '#2c3138';
          ctx.fillRect(W * 0.42, H * 0.435, W * 0.16, H * 0.022);
          ctx.fillRect(W * 0.26, H * 0.46, W * 0.06, H * 0.012);
          ctx.fillRect(W * 0.68, H * 0.46, W * 0.06, H * 0.012);
        } else if (id === 'glassGoggles') {
          ctx.fillStyle = '#1f2a33';
          ctx.fillRect(W * 0.21, H * 0.33, W * 0.58, H * 0.15);
          ctx.fillStyle = '#39c6f0';
          ctx.fillRect(W * 0.24, H * 0.35, W * 0.52, H * 0.10);
          ctx.fillStyle = '#1f2a33';
          ctx.fillRect(W * 0.16, H * 0.36, W * 0.06, H * 0.05);
          ctx.fillRect(W * 0.78, H * 0.36, W * 0.06, H * 0.05);
        } else if (id === 'royalGlasses') {
          ctx.fillStyle = hex(item.color);
          for (const cx of [0.38, 0.60]) {
            ctx.fillRect(W * (cx - 0.10), H * 0.36, W * 0.20, H * 0.14);
          }
          ctx.fillStyle = '#171c22';
          for (const cx of [0.38, 0.60]) {
            ctx.fillRect(W * (cx - 0.076), H * 0.375, W * 0.152, H * 0.11);
          }
          ctx.fillStyle = hex(item.color);
          ctx.fillRect(W * 0.50, H * 0.40, W * 0.07, H * 0.03);
          ctx.fillRect(W * 0.47, H * 0.31, W * 0.06, H * 0.05);
        } else if (id === 'cigar') {
          ctx.fillStyle = hex(item.color);
          ctx.fillRect(W * 0.56, H * 0.50, W * 0.28, H * 0.05);
          ctx.fillStyle = '#6e6a62';
          ctx.fillRect(W * 0.84, H * 0.495, W * 0.03, H * 0.06);
          ctx.fillStyle = '#ff5a1e';
          ctx.fillRect(W * 0.87, H * 0.492, W * 0.035, H * 0.065);
        }
      }
    }
    return cv;
  }

  /* 一个部位一条单品列表; 换部位只重建那一栏 */
  function refreshCloth() {
    for (const part of ['head', 'upper', 'lower', 'deco']) {
      const host = document.querySelector('[data-cloth="' + part + '"]');
      if (!host) continue;
      host.innerHTML = '';
      for (const item of CLOTHING[part]) {
        const card = document.createElement('div');
        card.className = 'cloth-card' + (skinChoice[part] === item.id ? ' on' : '');
        card.title = item.name;
        card.appendChild(clothPreview(item));
        const nm = document.createElement('span');
        nm.textContent = item.name;
        card.appendChild(nm);
        card.addEventListener('click', () => {
          skinChoice[part] = item.id;
          refreshCloth();
          applyChoice();
        });
        host.appendChild(card);
      }
    }
  }

  el.skinReset.addEventListener('click', () => {
    Object.assign(skinChoice, DEFAULT_LOOK);
    refreshCloth();
    applyChoice();
  });

  /* ---------- 名字 ---------- */

  /*
   * 名字只有一处输入框, 于是 输入 → 保存 → 重画 是一条直线.
   *
   * 0.46 起这一处从 人物皮肤 搬进 个人界面: 皮肤页只剩 穿什么,
   * 而 叫什么 / 戴什么称号 / 打过多少 属于同一个人, 摆在一页里.
   * 改名之后不重进房间也能生效: 房间卡每次重画都读 getName,
   * 联机时房主会随下一次房间同步把新名字带给其他人.
   */
  function paintName() {
    if (el.pilotName) el.pilotName.value = playerName;
  }

  function commitName() {
    const v = (el.pilotName.value || '').trim();
    if (!v) {
      el.pilotName.value = playerName;
      return;
    }
    playerName = v.slice(0, NAME_MAX);
    savePlayerName(playerName);
    el.pilotName.value = playerName;
    if (el.nameNote) el.nameNote.textContent = `名字已改为「${playerName}」。`;
    paintProfile();
  }

  if (el.saveName) el.saveName.addEventListener('click', commitName);
  if (el.pilotName) {
    el.pilotName.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitName();
      }
    });
  }
  /* 第一次打开没有存过名字: 把随机生成的那个存下来, 免得每次进游戏都换一个人 */
  if (!loadPlayerName()) savePlayerName(playerName);
  paintName();


  /* ---------- 个人界面: 称号 / 成就 / 战绩 ---------- */

  /*
   * 三块内容共用一次重画.
   *
   * 称号与成就是同一张表的两面 (每解锁一条就多一个可佩戴的称号),
   * 于是任何一处变化 —— 打了胜仗解锁了新的 / 点了佩戴 / 改了名字 ——
   * 都整体重画一次. 这一页最多二十来张卡, 重建的代价比维护三份局部状态小得多.
   */
  function paintProfile() {
    if (el.pilotName && document.activeElement !== el.pilotName) el.pilotName.value = playerName;

    if (el.titleGrid) {
      el.titleGrid.innerHTML = '';
      for (const a of ACHIEVEMENTS) {
        const got = !!profile.ach[a.id];
        const on = profile.title === a.id;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'title-chip' + (got ? '' : ' locked') + (on ? ' on' : '');
        chip.dataset.title = a.id;
        chip.textContent = a.name;
        if (!got) chip.title = `${a.desc}（未解锁）`;
        else chip.title = on ? '点一下摘下' : '点一下佩戴';
        chip.addEventListener('click', () => {
          if (!got) {
            if (el.titleNote) el.titleNote.textContent = `「${a.name}」还没解锁：${a.desc}。`;
            return;
          }
          equipTitle(profile, on ? '' : a.id);
          saveProfile(profile);
          paintProfile();
        });
        el.titleGrid.appendChild(chip);
      }
    }

    if (el.titleNote) {
      const t = currentTitle(profile);
      const s = summary(profile);
      el.titleNote.textContent = t
        ? `现在佩戴「${t.name}」，名字显示为 ${composeName(playerName, t.id)}。已解锁 ${s.achDone} / ${s.achTotal} 个称号。`
        : `还没有佩戴称号。已解锁 ${s.achDone} / ${s.achTotal} 个称号，点一个戴上。`;
    }

    if (el.statGrid) {
      const s = summary(profile);
      const cells = [
        ['场次', s.matches],
        ['胜', s.wins],
        ['负', s.losses],
        ['胜率', `${s.rate}%`],
        ['击杀', s.kills],
        ['伤害', s.damage],
      ];
      el.statGrid.innerHTML = '';
      for (const [k, v] of cells) {
        const cell = document.createElement('div');
        cell.className = 'stat-cell';
        const lab = document.createElement('span');
        lab.textContent = k;
        const val = document.createElement('b');
        val.textContent = String(v);
        cell.append(lab, val);
        el.statGrid.appendChild(cell);
      }
    }

    if (el.achGrid) {
      el.achGrid.innerHTML = '';
      for (const a of ACHIEVEMENTS) {
        const pr = progressOf(profile, a);
        const card = document.createElement('div');
        card.className = 'ach-card' + (pr.done ? ' done' : '');
        const nm = document.createElement('div');
        nm.className = 't';
        nm.textContent = a.name;
        const ds = document.createElement('div');
        ds.className = 'd';
        ds.textContent = a.desc;
        const bar = document.createElement('div');
        bar.className = 'ach-bar';
        const fill = document.createElement('i');
        fill.style.width = `${Math.round((pr.cur / pr.goal) * 100)}%`;
        bar.appendChild(fill);
        const pg = document.createElement('span');
        pg.className = 'ach-pg';
        pg.textContent = pr.done ? '已达成' : `${pr.cur} / ${pr.goal}`;
        card.append(nm, ds, bar, pg);
        el.achGrid.appendChild(card);
      }
    }
  }

  /* ---------- 菜单 ---------- */

  for (const btn of el.home.querySelectorAll('.home-menu button')) {
    btn.addEventListener('click', () => {
      const act = btn.dataset.act;
      if (act === 'play') {
        closePages();
        if (onPlay) onPlay();
      } else if (act === 'multi') {
        /* 多人模式: 关掉其它面板, 交给 main 打开 建房 / 加入 那一页 */
        closePages();
        if (onMulti) onMulti();
      } else if (act === 'garage') {
        /* 进车库: 收起主页, 露出建造器. onGarage 由 main 负责切模式 */
        setHomeVisible(false);
        if (onGarage) onGarage();
      } else if (act === 'skin') {
        refreshCloth();
        openPage('skinPage');
      } else if (act === 'profile') {
        paintProfile();
        openPage('profilePage');
      } else if (act === 'help') {
        openPage('helpPage');
      }
    });
  }

  for (const btn of document.querySelectorAll('[data-close]')) {
    btn.addEventListener('click', () => {
      const target = btn.dataset.close;
      const p = pageEl(target);
      if (!p || !p.classList.contains('on')) return;
      p.classList.remove('on');
      /* 面板关了, 背景该从 人物特写 退回封面 */
      if (onPageClose) onPageClose();
    });
  }

  /*
   * 音乐按钮.
   *
   * 三件事必须一起做, 少一件玩家就会发现按钮和耳朵对不上:
   * 1. 真去开关音频 (audio.setMusic), 它自己会处理 上下文还没建好 的情况;
   * 2. 记住这个意愿, 下次打开还是这个样子;
   * 3. 刷新按钮外观 —— 文案与那个小圆点是唯一的状态反馈。
   *
   * 注意顺序: 先改状态再画, 否则 点一下没反应 之后要再点一下才同步。
   */
  function paintMusic() {
    el.music.classList.toggle('on', musicOn);
    el.music.innerHTML = `<span class="dot"></span>音乐 ${musicOn ? '开' : '关'}`;
    el.music.title = musicOn ? '点一下关掉背景音乐' : '点一下打开背景音乐';
  }

  el.music.addEventListener('click', () => {
    musicOn = !musicOn;
    audio.setMusic(musicOn);
    saveMusicWanted(musicOn);
    paintMusic();
  });

  /*
   * 打开游戏时兑现上次的意愿.
   *
   * 这里不能直接调 audio.setMusic: 浏览器的 AudioContext 要等用户手势,
   * 一进页面就播会被静默拦掉. setMusic 会把意愿记下, 等 main 里那次
   * 首交互的 ensure() 建好上下文再自己补播。
   */
  audio.setMusic(musicOn);
  paintMusic();

  refreshLists();
  refreshCloth();
  paintProfile();

  return {
    /* 主页显隐 */
    show: () => setHomeVisible(true),
    hide: () => setHomeVisible(false),
    isHomeVisible: () => !el.home.classList.contains('gone'),
    /* 预设 */
    refreshPresets: () => {
      presets = withBuiltinPresets(loadPresets());
      refreshLists();
    },
    getPresets: () => presets,
    /*
     * 出战车辆.
     *
     * getDeployed   给 main 读 (cells 是紧凑格式, 直接喂 unpackBlueprint);
     * getDeployedName 给房间卡与头顶名牌用 (显示 我现在开着哪台);
     * noteBuild      builder 每改一块就喊一次, 静默落盘;
     * adoptDeployed  第一次落地 (起始车) 用.
     */
    getDeployed: () => (deployed ? { name: deployed.name, cells: deployed.cells, from: deployed.from } : null),
    getDeployedName: () => (deployed ? deployed.name : '起始车'),
    noteBuild: (bp) => noteBuild(bp),
    adoptDeployed: (bp, name) => adoptDeployed(bp, name),
    /*
     * 玩家名字: 房间卡 / 名册 / 车顶名牌都读它.
     *
     * 返回的是 名字 + 称号 拼好的那一串 (「初出茅庐」旅人 36):
     * 称号于是跟着名字走完整条链路, 渲染层不需要认识称号表.
     */
    getName: () => composeName(playerName, profile.title),
    setName: (name) => {
      playerName = String(name || '').slice(0, NAME_MAX) || playerName;
      savePlayerName(playerName);
      paintName();
      paintProfile();
    },
    /*
     * 一局打完记一笔 (由 main 在结算时调).
     *
     * 返回本次新解锁的成就, 让 main 去弹提示 —— 解锁提示属于 战场反馈,
     * 不该由主页这一层弹 (那时玩家还看着结算页).
     */
    recordBattle: (info) => {
      const got = recordInto(profile, info);
      saveProfile(profile);
      paintProfile();
      return got;
    },
    getProfile: () => profile,
    /* 皮肤 */
    getSkin: () => ({ ...skinChoice }),
    setHomeTag: (t) => { el.homeTag.textContent = t; },
    /*
     * 车库模式下打开预设页.
     *
     * 主页收起之后 #home 是 opacity 0 + pointer-events none, 但 .page 是独立的
     * 固定层, 仍然可以显示 —— 于是建造界面点一下 预设 就能调出同一套管理面板,
     * 不需要为车库再写一套列表.
     */
    openGarage: () => {
      refreshLists();
      openPage('garagePage');
    },
    openHelp: () => openPage('helpPage'),
    openSkin: () => {
      refreshCloth();
      paintName();
      openPage('skinPage');
    },
    openProfile: () => {
      paintName();
      paintProfile();
      openPage('profilePage');
    },
  };
}
