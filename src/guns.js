/* @file src/guns.js | 武器弹药参数与炮位映射 | 见 .agents/MAP.md */
/*
 * 武器数据层.
 *
 * 这一层只放 数据 与 纯函数, 不碰物理也不碰渲染, 于是三处都能引它而不成环:
 * parts.js 用它把零件编译成炮位, vehicle-spec.js 用它展开预设车,
 * weapons.js 用它推进弹道.
 *
 * 核心约定: 弹药不是切出来的, 是装出来的.
 * 装一门 火炮 就打穿甲弹, 装一门 激光炮 就有一根光柱, 装一面 电子护盾
 * 就有一池能量. 于是 打什么 这件事在车库里就决定完了, 驾驶时不需要切换键.
 *
 * 三类行为, 一张表说清:
 * - 单发 (auto: false): 每按一次打一发, 有上膛时间与弹量, 打完就没了;
 * - 连发 (auto: true, continuous 为空): 按住就连, 走冷却与弹夹;
 * - 持续 (continuous: true): 按住就一直在工作 (激光 / 烟雾 / 护盾),
 *   扣的是 每秒能量, 管它的是 热量 —— 它没有 一发 这个概念.
 */

/*
 * 零件种类 到 武器种类 的映射.
 * 有映射的零件会被编译成炮位, 没有的就是结构件.
 */
export const WEAPON_FOR_SLOT = {
  gun: 'ap',
  mortar: 'bomb',
  mg: 'mg',
  flamer: 'fire',
  air: 'air',
  emp: 'emp',
  aa: 'aa',
  laser: 'laser',
  smoke: 'smoke',
  shield: 'shield',
};

/*
 * 单发与连发的武器.
 *
 * range   有效射程, 米. 弹丸的生命期由 range 除 speed 算出来, 于是 射程 是
 *         一个能直接读的数, 而不是 生命期 这种间接量
 * cooldown 两发之间的间隔, 也就是这门炮的上膛时间
 * ammoPer  每装一门炮配多少发
 * mag      弹夹容量. 只有机枪有, 其余是单发上膛, 弹夹视为无限
 * recoil   开火时施加在炮位上的后坐冲量, 牛秒
 * knock    命中时给对方的冲量, 牛秒
 * knockLift 竖直方向额外抬升比例. 气炮靠它把轻车吹翻
 * elevBase 出厂仰角 (高射炮 45 度), elevLimit 这一门自己能上下调多少
 * heat     过热参数. 没有这一项 = 不过热
 */
export const WEAPONS = {
  ap: {
    key: 'ap',
    name: '穿甲弹',
    short: '穿甲',
    slot: 'gun',
    type: 'ap',
    damage: 34,
    speed: 92,
    gravity: 5.5,
    range: 110,
    cooldown: 0.85,
    ammoPer: 18,
    mag: 0,
    reload: 0,
    recoil: 320,
    knock: 300,
    shake: 0.55,
    spread: 0.004,
    tracer: 0xbfe4ff,
    fxSize: 0.9,
    fxLife: 0.2,
    auto: false,
  },
  bomb: {
    key: 'bomb',
    name: '炸弹炮',
    short: '炸弹',
    slot: 'mortar',
    type: 'he',
    damage: 24,
    speed: 58,
    gravity: 9.5,
    range: 52,
    cooldown: 2.4,
    ammoPer: 4,
    mag: 0,
    reload: 0,
    recoil: 980,
    knock: 980,
    shake: 1.0,
    spread: 0.008,
    tracer: 0xffb04a,
    fxSize: 2.6,
    fxLife: 0.42,
    splash: 22,
    splashRadius: 2.6,
    splashFalloff: 0.55,
    auto: false,
  },
  mg: {
    key: 'mg',
    name: '机枪弹',
    short: '机枪',
    slot: 'mg',
    type: 'mg',
    damage: 6,
    speed: 78,
    gravity: 6,
    range: 60,
    cooldown: 0.085,
    ammoPer: 160,
    mag: 40,
    reload: 1.6,
    recoil: 18,
    knock: 26,
    shake: 0.1,
    spread: 0.03,
    tracer: 0xffe6a8,
    fxSize: 0.34,
    fxLife: 0.12,
    auto: true,
  },

  /*
   * 火枪.
   *
   * 射程只有九米, 单发伤害低到几乎无感, 但每 0.07 秒就喷一发.
   * 它的用法是 贴上去按住, 而不是像机枪那样在中距离压枪.
   * 弹药效果是 一团散开的烟: 弹丸本身走得很短, 视觉上主要靠雾读距离.
   * 弹丸与尾迹都是红的 (0xff3b12): 火枪喷的是火, 弹道一眼就该读成火.
   */
  fire: {
    key: 'fire',
    name: '火焰',
    short: '火',
    slot: 'flamer',
    type: 'fire',
    damage: 5,
    speed: 34,
    gravity: 1.4,
    range: 9,
    cooldown: 0.07,
    ammoPer: 220,
    mag: 0,
    reload: 0,
    recoil: 5,
    knock: 8,
    shake: 0.05,
    spread: 0.15,
    tracer: 0xff3b12,
    fxSize: 0.9,
    fxLife: 0.1,
    /* 弹丸尾迹改成 散开的烟, 见 scene.syncProjectiles */
    trail: 'smoke',
    /* 尾迹的颜色: 与 tracer 同一条红, 于是 弹体和身后的烟是一个整体 */
    trailColor: 0xd8321a,
    auto: true,
  },

  /*
   * 气炮.
   *
   * 射程十四米, 单发伤害个位数, 但击退是全场最大的:
   * 击退冲量 6000 牛秒打在一吨车上约等于 6 m/s, 打在三百公斤的轻车上
   * 是 二十米每秒 —— 于是 轻车 会被直接吹翻, 重车 也会被顶退好几步.
   * 这就是它想说的话: 它不是伤害武器, 是 位置武器.
   *
   * 射程从九米放宽到十四米, 是为了让它能在 别人贴脸之前 先推一次;
   * 冲击力一起加上去, 否则 放宽射程 只是让它更早打空弹夹.
   */
  air: {
    key: 'air',
    name: '气炮',
    short: '气炮',
    slot: 'air',
    type: 'air',
    damage: 4,
    speed: 46,
    gravity: 2.0,
    range: 14,
    cooldown: 1.0,
    ammoPer: 24,
    mag: 0,
    reload: 0,
    recoil: 110,
    knock: 6000,
    /* 竖直分量占水平冲量的比例: 只给水平冲量的话, 轻车只会被推着滑 */
    knockLift: 0.62,
    shake: 0.3,
    spread: 0.02,
    tracer: 0xeaf6ff,
    fxSize: 1.4,
    fxLife: 0.3,
    /* 白色喷射: 弹丸与命中都走 白雾 而不是火星 */
    jet: true,
    auto: false,
  },

  /*
   * 电磁炮.
   *
   * 一发一颗蓝紫色的球, 直伤很低, 但命中之后对方全部引擎熄火两秒:
   * 这两秒里它开不了炮, 也没有驱动力, 只能顺着惯性滑.
   * 于是它是一门 拆节奏 的炮 —— 打完这一发, 接下来两秒是队友的.
   */
  emp: {
    key: 'emp',
    name: '电磁炮',
    short: '电磁',
    slot: 'emp',
    type: 'emp',
    damage: 9,
    speed: 72,
    gravity: 1.6,
    range: 62,
    cooldown: 2.7,
    ammoPer: 8,
    mag: 0,
    reload: 0,
    recoil: 240,
    knock: 150,
    shake: 0.34,
    spread: 0.006,
    tracer: 0x9b6bff,
    fxSize: 1.2,
    fxLife: 0.34,
    /* 球状弹丸: 表现层用球而不是拉伸的曳光 */
    orb: true,
    /* 命中后熄火多久, 见 weapons */
    empSeconds: 2.0,
    auto: false,
  },

  /*
   * 高射炮.
   *
   * 出厂就是 45 度朝上, 可以在 30 到 60 度之间调. 炮弹走的是抛物线,
   * 于是它能 隔着掩体砸到对面车顶, 也能 平着打 近距离的目标.
   * 它是全场唯一还留着 驾驶时调仰角 的炮 (见 elevAdjust), 因为它靠仰角
   * 决定落点远近, 而不是靠瞄得多准.
   *
   * 射程压到 58 米 (水平大约 40 米), 换来 4.6 米的落地爆炸半径:
   * 它不再是 一门能打远处的炮, 而是 一门必须算落点的炮 ——
   * 砸在车边就等于砸在车上.
   */
  aa: {
    key: 'aa',
    name: '高射炮',
    short: '高射',
    slot: 'aa',
    type: 'he',
    damage: 26,
    speed: 76,
    gravity: 6.4,
    range: 58,
    cooldown: 2.2,
    ammoPer: 6,
    mag: 0,
    reload: 0,
    recoil: 620,
    knock: 760,
    shake: 0.8,
    spread: 0.006,
    tracer: 0xffc46a,
    fxSize: 1.8,
    fxLife: 0.34,
    splash: 16,
    splashRadius: 4.6,
    splashFalloff: 0.6,
    /* 仰角: 出厂 45 度, 自己再上下 15 度 */
    elevBase: Math.PI / 4,
    elevLimit: Math.PI / 12,
    /* 全场唯一保留 驾驶时调仰角 的武器, HUD 按这一项决定要不要给滑块 */
    elevAdjust: true,
    auto: false,
  },

  /*
   * 激光炮.
   *
   * 按住就在前方 26 米内画一根白柱, 光柱穿过的所有零件一起掉血.
   * 它没有 弹 这个概念: 扣的是每秒能量, 管它的是热量.
   * 过热的恢复明显慢于别的武器, 于是 一次长照 之后要歇一会儿.
   */
  laser: {
    key: 'laser',
    name: '激光炮',
    short: '激光',
    slot: 'laser',
    type: 'laser',
    damage: 10,
    range: 26,
    cooldown: 0,
    ammoPer: 96,
    /* 每秒扣多少能量. 满能量约八秒 */
    ammoPerSecond: 11,
    /* 每多少秒结算一次伤害. 光柱是连续的, 伤害按 tick 摊开 */
    tick: 0.1,
    /* 光柱半径: 落在它里面的零件都会被穿透 */
    penRadius: 0.26,
    recoil: 0,
    knock: 0,
    shake: 0.1,
    /*
     * 光柱几乎不压: 炮口的 2% 下压是给弹丸用的, 光没这个问题 ——
     * 26 米按 2% 会掉 0.5 米, 于是它在 13 米处就钻进地里了.
     */
    aimDrop: 0.002,
    tracer: 0xffffff,
    heat: { rate: 0.72, cool: 0.4, overCool: 0.22 },
    auto: true,
    continuous: true,
  },

  /*
   * 烟雾器.
   *
   * 归在武器类, 因为它与炮共用 动力组 / 弹药 / 过热 这一整套.
   * 按住就在原地铺白雾, 一片雾能挡三十秒视野.
   * 它不伤人, 但它决定 这一段时间里 谁看得见谁.
   */
  smoke: {
    key: 'smoke',
    name: '烟雾',
    short: '烟雾',
    slot: 'smoke',
    type: 'smoke',
    damage: 0,
    range: 8,
    cooldown: 0,
    ammoPer: 70,
    ammoPerSecond: 5,
    recoil: 0,
    knock: 0,
    shake: 0,
    tracer: 0xe8eef2,
    heat: { rate: 0.46, cool: 0.3, overCool: 0.2 },
    auto: true,
    continuous: true,
  },

  /*
   * 电子护盾.
   *
   * 按住撑起一个按车身大小生成的蓝罩, 罩子挡下所有飞进来的弹,
   * 连自己刚打出去的弹也会被拦在外面 —— 于是 开盾 = 这一段时间不能开火.
   *
   * 能量就是它的弹药, 制弹机可以给它补; 热量恢复比别的武器慢得多,
   * 于是 盾 是一段 换口气 的时间, 不是 常驻防御.
   * 冷却从 0.15 / 0.10 压到 0.07 / 0.05: 撑满一次之后要等更久才回得动,
   * 那条 冷却条 现在是真的在说话.
   */
  shield: {
    key: 'shield',
    name: '护盾',
    short: '护盾',
    slot: 'shield',
    type: 'shield',
    damage: 0,
    cooldown: 0,
    ammoPer: 620,
    /* 撑起来每秒扣的能量 */
    ammoPerSecond: 20,
    recoil: 0,
    knock: 0,
    shake: 0,
    tracer: 0x63b9ff,
    heat: { rate: 0.4, cool: 0.07, overCool: 0.05 },
    auto: true,
    continuous: true,
  },
};

export const WEAPON_ORDER = ['ap', 'bomb', 'mg', 'fire', 'air', 'emp', 'aa', 'laser', 'smoke', 'shield'];

/* 弹丸生命期由 射程 与 初速 反推, 于是 射程 是唯一的射程事实 */
export function lifeOf(def) {
  return def.speed > 0 ? def.range / def.speed : 1;
}

/*
 * 从方块表里挑出炮位.
 * 返回的 block 是 方块在 spec.blocks 里的下标, 打掉那一块这门炮就哑了.
 * engine 是这台炮挂在 第几号引擎键 上: -1 表示没接线, 这门炮永远不会响.
 */
export function gunsFromBlocks(blocks) {
  const out = [];
  for (let i = 0; i < blocks.length; i++) {
    const weapon = WEAPON_FOR_SLOT[blocks[i].slot];
    if (weapon) {
      out.push({
        weapon,
        block: i,
        rot: blocks[i].rot || 0,
        engine: blocks[i].engine === undefined ? 0 : blocks[i].engine,
      });
    }
  }
  return out;
}

/* 空的按弹种计数表. 键取自 WEAPON_ORDER, 于是新增武器不会漏成 NaN */
export function emptyWeaponCount() {
  const out = {};
  for (const k of WEAPON_ORDER) out[k] = 0;
  return out;
}

/*
 * 建立武器的运行时状态.
 *
 * 每个炮位各有一条独立的 弹药 / 冷却 / 弹夹 进度, 于是车上装三门不同的炮时
 * 它们各打各的, 而不是共用一条冷却. 这就是 多装一门炮 = 多一条火力通道.
 *
 * ammoScale 用来给敌方预设车减配: 对手的优势是 一直咬着你, 不是 火力更猛.
 *
 * ammoPool 是 弹药箱 折算出来的整车额外弹药, 按炮位数平分.
 */
export function createWeaponState(slots, opts = {}) {
  const scale = opts.ammoScale === undefined ? 1 : opts.ammoScale;
  const pool = Math.max(0, opts.ammoPool || 0);
  const out = [];
  const count = (slots || []).filter((g) => WEAPONS[g.weapon]).length;
  const perGun = count > 0 ? pool / count : 0;

  for (const g of slots || []) {
    const def = WEAPONS[g.weapon];
    if (!def) continue;

    const base = Math.max(1, Math.round(def.ammoPer * scale));
    const bonus = Math.max(0, Math.floor(perGun));
    const ammo = base + bonus;
    const mag = def.mag > 0 ? Math.min(def.mag, ammo) : Infinity;

    out.push({
      weapon: def.key,
      block: g.block,
      rot: g.rot || 0,
      engine: g.engine === undefined ? 0 : g.engine,
      cool: 0,
      ammo,
      maxAmmo: ammo,
      mag,
      inMag: mag,
      reload: 0,
      makers: g.makers || 0,
      /*
       * 玩家在驾驶时能改的两个量.
       *
       * enabled 是这门炮的开关, elev 是上下偏角 (弧度).
       * 高射炮出厂就带 45 度仰角, 其余炮从 0 开始; 上限逐门读 def.elevLimit,
       * 于是 高射炮能上下 15 度, 普通炮只能微微抬一点.
       */
      enabled: true,
      elev: def.elevBase || 0,
      /*
       * 过热. heat 是 0..1 的当前热量, overheated 是 锁死标记.
       * 没有 heat 参数的武器永远不热 (火炮与机枪), 这两个字段就一直是零.
       */
      heat: 0,
      overheated: false,
      /*
       * 持续武器 (激光 / 烟雾) 的运行时数据:
       * beam 是本帧的光柱 (给渲染层画), tickTimer 是伤害结算节拍,
       * emitTimer 是丢烟雾团的节拍.
       */
      beam: null,
      tickTimer: 0,
      emitTimer: 0,
    });
  }

  return { slots: out };
}

/*
 * 补弹速度.
 *
 * k 台制弹机配同一门炮时, 总速率 = rate * k^0.75 —— 指数小于 1,
 * 于是 平均到每台 是递减的.
 */
export function makerRate(k, rate, exponent = 0.75) {
  if (!k || k <= 0) return 0;
  return rate * Math.pow(k, exponent);
}

/*
 * 每步补弹.
 *
 * 只补 弹药上限 到当前值之间的差, 于是 打空的炮会慢慢回来, 满弹的炮不动.
 * 电子护盾的能量也走这条路径: 它就是一池 弹药.
 */
export function regenAmmo(car, dt) {
  const w = car && car.weapon;
  if (!w || dt <= 0) return 0;
  const S = car.support;
  if (!S) return 0;
  let added = 0;
  for (const slot of w.slots) {
    const k = slot.makers || 0;
    if (k <= 0) continue;
    const cap = slot.maxAmmo === undefined ? slot.ammo : slot.maxAmmo;
    if (slot.ammo >= cap) continue;
    const gain = makerRate(k, S.ammoRate, S.ammoPairExponent) * dt;
    const next = Math.min(cap, slot.ammo + gain);
    added += next - slot.ammo;
    slot.ammo = next;
  }
  return added;
}

/* 一门炮还剩多少发 */
export function ammoOf(slot) {
  return Math.max(0, slot ? slot.ammo : 0);
}

/* 整辆车的弹药合计, 给界面与测试用 */
export function totalAmmo(car) {
  const w = car && car.weapon;
  if (!w) return 0;
  let n = 0;
  for (const s of w.slots) n += ammoOf(s);
  return n;
}
