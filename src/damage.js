/* @file src/damage.js | 分块血量, 伤害类型与倍率 | 见 .agents/MAP.md */
/*
 * 损伤模型.
 *
 * 受伤单位是零件, 不是整辆车. 每块方块与每个车轮各自持有血量,
 * 所以 打穿装甲 与 打掉一个轮子 是两件不同的事, 代价也不同.
 *
 * 本模块是纯数据, 不引用物理引擎也不引用渲染库, 可以在 Node 里直接测.
 */
import { CONFIG } from './config.js';

/*
 * 零件血量. 数值口径是 打得动要几发:
 * 装甲 168 至少要三发穿甲弹, 车轮 44 只要两发爆破弹.
 * 火炮 46 很脆, 但它通常装在最外面, 这是玩家自己的取舍.
 * 预设车的方块按 slot 命名 (body, cabin, trim, box), 与拼装件的种类并列.
 */
export const PART_HP = {
  frame: 58,
  /* 木支架很轻, 但也就是这个代价: 一发穿甲弹就能把它整块打掉 */
  woodFrame: 24,
  /*
   * 三档装甲: 血量与密度一起走, 于是 换重甲 是 拿速度换生存, 不是升级.
   * 中装甲仍是 168, 与旧版同一口径 —— 老存档里的 hull 还是 中装甲.
   */
  hullLight: 96,
  hull: 168,
  hullHeavy: 300,
  engine: 92,
  tank: 52,
  weight: 210,
  gun: 46,
  mortar: 50,
  mg: 34,
  flamer: 40,
  /* 气炮是一个 只装气 的罐子, 电磁炮与激光炮都是 精密线圈, 都怕打 */
  air: 38,
  emp: 50,
  aa: 48,
  laser: 42,
  smoke: 42,
  /* 护盾本身是一圈发射器: 打掉它, 罩子就没了 */
  shield: 58,
  /* 维修器: 一台泵与一箱工具, 不算装甲 */
  repair: 56,
  /* 铁刺本身是一整块铸件, 打得烂但不容易一枪穿透 */
  spike: 88,
  /*
   * 座椅: 一把焊在车架上的椅子, 不是装甲.
   * 它比铁支架还脆 —— 打掉它就等于拆掉了整车的方向源,
   * 这是值得用几发炮弹去换的目标, 所以不能给得太硬.
   */
  seat: 54,
  /*
   * 履带轮: 单块比普通轮子硬一点, 真正的耐久来自 组大小 ——
   * 相邻成组之后每块血量会按组大小放大, 见 parts.js 的 trackCount.
   */
  track: 60,
  /* 防弹窗: 很薄. 它的价值是倍率低, 不是血量高 */
  glass: 30,
  /* 旗面是一块布: 一发就撕, 但也没人会去打它 */
  flag: 20,
  /*
   * 推土铲: 一整块厚铸件. 它比铁刺耐打得多, 因为它本来就是拿来挨的 ——
   * 铲子要先吃下第一下撞击, 才有机会把对方掀起来.
   */
  plow: 132,
  /*
   * 炸药桶: 极薄. 打它不是为了打坏它, 是为了引爆它 ——
   * 血量给高就变成一块装甲, 一点就炸才是它该有的样子.
   */
  explosive: 30,
  /* 助推器: 一节焊死的钢管, 打漏了就没得用 */
  booster: 38,
  /*
   * 补给组件: 都算 半结构件. 它们很重 (见零件表), 但血量只到装甲的一半 ——
   * 一个装满东西的箱子不是装甲板, 它是 装着东西的箱子.
   */
  ammoBox: 44,
  oilMaker: 62,
  ammoMaker: 56,
  wheel: 44,
  /* 木桶: 两发爆破弹或五六发穿甲弹就能拆掉, 它是个掩体而不是墙 */
  barrel: 41,
  /*
   * 水泥墩的基准血量. 实际值由 arenas.js 按体积给 (大墙更耐打),
   * 这里只是兜底: 忘了按体积给的时候也不会变成一发就碎.
   */
  barrier: 220,
  body: 132,
  cabin: 104,
  trim: 54,
  box: 62,
};

export const BASE_HP = 70;

/*
 * 取一种零件的血量.
 *
 * 乘上 CONFIG.combat.partHpScale: 这是全局的 造物强度 旋钮.
 * 放在这里而不是每个 makePart 调用点, 是为了让 改一局有多长 只改一个数.
 */
export function hpOf(slot) {
  const v = PART_HP[slot];
  const base = v === undefined ? BASE_HP : v;
  return base * (CONFIG.combat.partHpScale ?? 1);
}

/*
 * 伤害类型. 三种弹药的差异不在数值高低, 而在 打得动什么.
 * vs 是倍率表, 未列出的零件按 1 算.
 * 穿甲弹克装甲与引擎, 打轮胎很吃亏;
 * 爆破弹靠溅射拆结构, 打装甲几乎无效;
 * 机枪弹对什么都是刮痧, 只有打木支架和轮胎能疼一下 ——
 * 它的价值是数量与压制, 不是单发结算.
 * 火炮两边都克: 那是一门装着弹药的细管子, 挨一下就废.
 */
export const DAMAGE_TYPES = {
  ap: {
    name: '穿甲弹',
    color: 0xbfe2ff,
    vs: {
      hull: 1.4, body: 1.25, engine: 1.35, cabin: 1.2, weight: 0.85,
      wheel: 0.6, trim: 1.15, gun: 1.3, mortar: 1.25, mg: 1.25,
      barrel: 0.55, woodFrame: 1.3, spike: 0.8,
      /* 防弹窗就是用来挡穿甲的; 履带链节厚, 穿甲弹打上去很吃亏 */
      glass: 0.45, track: 0.5, flag: 3.0,
      /*
       * 铲子是厚铸件, 穿甲弹吃得动但很吃亏;
       * 炸药桶恰恰相反: 一颗穿甲弹就能把它点着, 所以打爆它的正确手段
       * 不是慢慢磨, 而是随便来一发 —— 这是 风险零件 的定价方式.
       */
      plow: 0.8, explosive: 1.3, booster: 1.2,
      /* 补给件: 穿甲弹打箱子与打铁皮没区别, 弹药箱里的东西也不怕被穿个洞 */
      ammoBox: 1.0, oilMaker: 0.85, ammoMaker: 0.85,
      /* 三档装甲: 穿甲弹吃轻甲更狠, 吃重甲反而略吃亏 (角度与厚度) */
      hullLight: 1.5, hullHeavy: 1.3,
      /* 新武器: 都是精密件, 一发穿甲就能废掉一门 */
      air: 1.25, emp: 1.3, aa: 1.25, laser: 1.35, smoke: 1.1, shield: 1.2, repair: 1.1,
      thruster: 1.2,
    },
  },
  he: {
    name: '爆破弹',
    color: 0xffa24a,
    vs: {
      wheel: 1.7, frame: 1.35, trim: 1.3, hull: 0.62, weight: 0.8,
      body: 0.88, cabin: 0.85, gun: 1.5, mortar: 1.45, mg: 1.4,
      barrel: 1.9, woodFrame: 1.7, spike: 1.15,
      glass: 0.55, track: 0.55, flag: 3.0,
      plow: 1.1, explosive: 1.8, booster: 1.4,
      /* 爆破弹拆箱子最在行: 一箱子零件被震一下就是一地碎片 */
      ammoBox: 1.55, oilMaker: 1.2, ammoMaker: 1.2,
      /* 爆破弹打装甲一律吃亏, 重甲最明显: 厚度吃掉了大半冲击 */
      hullLight: 0.7, hullHeavy: 0.55,
      air: 1.2, emp: 1.3, aa: 1.2, laser: 1.3, smoke: 1.3, shield: 1.2, repair: 1.2,
      thruster: 1.4,
    },
  },
  mg: {
    name: '机枪弹',
    color: 0xffe0a0,
    vs: {
      wheel: 1.3, frame: 1.15, trim: 1.1, hull: 0.35, weight: 0.5,
      body: 0.4, cabin: 0.5, engine: 0.7, tank: 1.0, gun: 1.1,
      mortar: 1.1, mg: 1.2, barrel: 0.5, woodFrame: 1.5, spike: 0.6,
      glass: 0.7, track: 0.5, flag: 2.0,
      plow: 0.55, explosive: 0.7, booster: 0.9,
      /* 机枪打补给件基本是白打: 子弹穿过去, 桶里不会因此少一滴油 */
      ammoBox: 0.5, oilMaker: 0.45, ammoMaker: 0.45,
      hullLight: 0.4, hullHeavy: 0.3,
      air: 1.1, emp: 1.15, aa: 1.1, laser: 1.2, smoke: 0.8, shield: 1.1, repair: 1.0,
      thruster: 0.9,
    },
  },

  /*
   * 火焰.
   *
   * 它不靠单发打穿, 靠 每秒十几发 堆出来. 于是倍率表要做成 专打脆东西:
   * 木架与旗帜一碰就着, 装甲与防弹窗几乎免疫 —— 否则 贴脸喷 会变成
   * 比穿甲弹更快的拆车手段, 那就没人用炮了.
   */
  fire: {
    name: '火焰',
    color: 0xff8a3c,
    vs: {
      woodFrame: 1.9, flag: 2.5, frame: 1.1, trim: 1.0, seat: 1.2,
      wheel: 0.9, track: 0.7, hull: 0.45, glass: 0.8, weight: 0.4,
      gun: 0.9, mortar: 0.9, mg: 0.9, flamer: 0.6, barrel: 1.4, spike: 0.7,
      /* 火点炸药是最省事的引爆方式, 于是喷火贴脸也能把对面车尾点炸 */
      plow: 0.6, explosive: 1.7, booster: 1.3,
      /* 火焰对补给件: 一箱弹药与一桶油, 点着就完 */
      ammoBox: 1.45, oilMaker: 1.8, ammoMaker: 1.2,
      /* 火对装甲一样无效, 三档都按 0.45 上下: 厚度不该改变 烤不化 这件事 */
      hullLight: 0.5, hullHeavy: 0.4,
      /* 火焰对烟雾器与护盾发射器是量身定做的克星 */
      air: 1.1, emp: 1.2, aa: 1.0, laser: 1.2, smoke: 1.6, shield: 1.3, repair: 1.2,
      thruster: 1.3,
    },
  },

  /*
   * 气炮.
   *
   * 纯动能, 没有弹头, 于是倍率表几乎是空的: 装甲厚一点就少吃一点,
   * 其余一律按 1 算. 它的价值不在这一栏, 在击退 (见 guns.air.knock).
   */
  air: {
    name: '气炮',
    color: 0xeaf6ff,
    vs: { hullLight: 1.1, hull: 0.9, hullHeavy: 0.75 },
  },

  /*
   * 电磁脉冲.
   *
   * 它真正的作用写在 weapons 的 emp 结算里 (引擎熄火两秒),
   * 这里只给一个很低的伤害与一个 蓝紫 的颜色, 于是 表现层能一眼认出
   * 这一下是 电 而不是 铁.
   */
  emp: {
    name: '电磁脉冲',
    color: 0x9b6bff,
    vs: { hullLight: 1.0, hull: 0.85, hullHeavy: 0.7, engine: 1.2, shield: 1.4 },
  },

  /*
   * 激光.
   *
   * 穿透性, 于是对 薄板 与 精密件 都疼, 对厚装甲反而吃亏 ——
   * 光束会被一层层吃掉, 而重甲正好是很多层.
   */
  laser: {
    name: '激光',
    color: 0xffffff,
    vs: { hullLight: 1.2, hull: 1.0, hullHeavy: 0.72, glass: 1.4, engine: 1.1, track: 0.9 },
  },

  /*
   * 护盾.
   *
   * 它不是伤害: 打在护罩上的弹一点血都不扣. 这一条存在的唯一理由是
   * 表现层需要一个颜色 —— 命中护罩要有蓝色的电火花, 而不是打铁的火星.
   */
  shield: {
    name: '护盾',
    color: 0x63b9ff,
    vs: {},
  },
  shieldBreak: {
    name: '护盾破裂',
    color: 0xa8dcff,
    vs: {},
  },

  /*
   * 曲率张力.
   *
   * 它不是弹药, 是 空间曲率把车架拧变形 的伤害. 四种弹药的倍率表在这里
   * 全部失效 (vs 为空, 一切按 1 算): 被空间拧裂和在战场上被炮弹打穿
   * 是两件不同的事, 不该有 哪种弹更容易拧裂 这种说法.
   *
   * 给一个自己的名字与颜色还有另两个用处: 打击反馈的事件流要有类型,
   * 而结算账本里的 承受伤害 也就能把这部分分开数.
   */
  strain: {
    name: '曲率张力',
    color: 0xa98cff,
    vs: {},
  },

  /*
   * 撞击.
   *
   * 它不是弹药: 一台车撞上来, 伤人靠的是加速度, 与 打进来的是什么弹 无关.
   * 倍率表留空 (一切按 1 算), 因为这里只伤人, 而人不是零件, 走的是
   * rider.damageRider 那条通道. 这个类型存在的意义只有一个: 表现层
   * 要能从事件里读出 这一下是撞的, 于是换成 铁皮被挤扁 的声音与颜色,
   * 而不是 被炮弹打中 的金属火星.
   */
  crash: {
    name: '撞击',
    color: 0xd08a6a,
    vs: {},
  },
};

export function multiplierOf(type, slot) {
  const t = DAMAGE_TYPES[type];
  if (!t) return 1;
  const m = t.vs[slot];
  return m === undefined ? 1 : m;
}

/*
 * 生成一个零件. kind 区分方块与车轮, 因为两者在物理层的失效方式不同:
 * 方块是关掉碰撞体并重算连通性, 车轮是从车辆控制器上摘下来.
 */
export function makePart(kind, slot, index, hpScale = 1) {
  const hp = hpOf(slot) * hpScale;
  return {
    kind,
    slot,
    index,
    hp,
    maxHp: hp,
    dead: false,
    /*
     * 断裂办完了没有.
     *
     * 与 dead 分开: dead 由 applyDamage 在血量归零时置位, 说的是 这零件废了;
     * broken 由 breakPart 置位, 说的是 关碰撞体 / 重算结构 / 拆碎块 这套动作跑过了.
     * 两者复用同一个字段会让 breakPart 在 applyDamage 之后自我拦截,
     * 于是零件看起来废了却根本没断.
     */
    broken: false,
    /* 被整块拆走(结构断裂)的方块, 仍然活着但已经不在这辆车上了 */
    detached: false,
    /*
     * 车轮是否已从动力链上摘下来.
     *
     * 第三个状态, 和 dead / broken 又不能复用:
     * 打爆轮胎的主路径是 applyDamage 先置 dead, 再 breakPart → retireWheel;
     * 而 retireWheel 要做的全是物理动作 (断油 / 降抓地 / 塌悬挂).
     * 它如果按 dead 守卫就地返回, 轮子只是 标记废了 而物理上仍然完好 ——
     * 玩家看到轮胎炸了, 车还四轮着地照常跑. 这正是 打爆轮胎还能移动 的根因.
     */
    retired: false,
    /*
     * 一次性零件用完了没有 (目前只有火箭助推).
     *
     * 与 dead 分开: 助推喷完仍然是车上完好的一块钢管, 只是里面没有药了.
     * 用 dead 表示会顺手把它算进 掉件数, 还会让渲染层给它上受损色 ——
     * 玩家看到的是 助推器被我打坏了, 而事实是 我自己把它用掉了.
     */
    spent: false,
  };
}

/*
 * 施加伤害. 返回本次实际伤害与被摧毁标记.
 * 已经摧毁的零件不再吃伤害, 否则溅射会把同一块反复算进去.
 *
 * 履带是唯一一个 伤害不落在这一块身上 的零件: 同一组的每一节都指向
 * 同一个血量池 (physics.createCar 里建), 于是 打哪一节扣的都是整条的血.
 * 池空时整条同时判死, 但只有 被命中的这一节 由调用方接着 breakPart ——
 * 其余几节由 stepPhysics 末尾统一补跑, 见那里的说明.
 */
export function applyDamage(part, type, amount) {
  if (!part || part.dead || part.detached) return { damage: 0, destroyed: false };
  const dmg = amount * multiplierOf(type, part.slot);

  const pool = part.pool;
  if (pool) {
    pool.hp = Math.max(0, pool.hp - dmg);
    for (const m of pool.members) m.hp = pool.hp;
    if (pool.hp <= 0) {
      for (const m of pool.members) m.dead = true;
      return { damage: dmg, destroyed: true };
    }
    return { damage: dmg, destroyed: false };
  }

  part.hp = Math.max(0, part.hp - dmg);
  if (part.hp <= 0) {
    part.dead = true;
    return { damage: dmg, destroyed: true };
  }
  return { damage: dmg, destroyed: false };
}

/*
 * 结构完整度: 存活方块的血量总和除以初始总和, 用于状态条.
 * 被拆走的那一截仍然占分母, 但分子为 0, 于是 掉一截 和 打爆一截 读数是同一个意思.
 */
export function structureRatio(car) {
  if (!car || !car.parts) return 1;
  let hp = 0;
  let max = 0;
  for (const p of car.parts.blocks) {
    max += p.maxHp;
    if (!p.dead && !p.detached) hp += p.hp;
  }
  return max > 0 ? hp / max : 0;
}

/*
 * 车体完整度护盾.
 *
 * 一辆完整的车, 轮胎藏在轮拱里, 人缩在驾驶舱里; 车架被打烂之后,
 * 这两样东西直接露在外面. 于是 轮胎 与 人 的入伤按完整度打折.
 *
 * 为什么要做成 倍率 而不是 额外血量:
 * 血量是在造车时算死的 (见 hpOf 与 createCar), 而完整度每一步都在变.
 * 折算在 入伤 这一侧, 于是 先拆车 的收益是 立刻 体现在下一次命中上的,
 * 不需要给每个零件再加一套 动态血量.
 *
 * 返回 1 表示没有保护. 完整度取 存活方块的血量占比, 与 HUD 上那条 车体 同一个数.
 */
export function protectFactor(car, kind) {
  const max = (CONFIG.combat.protect && CONFIG.combat.protect[kind]) || 0;
  if (max <= 0) return 1;
  if (!car || !car.parts) return 1;
  const r = Math.max(0, Math.min(1, structureRatio(car)));
  return 1 - max * r;
}

/* 轮胎与人的入伤倍率, 供命中结算直接取用 */
export function wheelProtect(car) {
  return protectFactor(car, 'wheel');
}

export function riderProtect(car) {
  return protectFactor(car, 'rider');
}

export function wheelState(car) {
  const total = car && car.parts ? car.parts.wheels.length : 0;
  let alive = 0;
  if (car && car.parts) {
    for (const w of car.parts.wheels) if (!w.dead) alive++;
  }
  return { alive, total };
}

/*
 * 机动性: 还活着的驱动轮占驱动轮总数的比例.
 * 用比例而不是绝对轮数, 三蹦子和八轮车才有同一套失能判定.
 */
export function mobility(car) {
  if (!car || !car.parts) return 1;
  const wheels = car.parts.wheels;
  if (wheels.length === 0) return 0;
  const drive = car.spec.wheels;
  let total = 0;
  let alive = 0;
  for (const w of wheels) {
    if (!drive[w.index] || !drive[w.index].drive) continue;
    total++;
    if (!w.dead) alive++;
  }
  return total > 0 ? alive / total : 1;
}
