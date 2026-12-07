/* @file src/rules.js | 对局规则数据 (模式 / 时长 / 队伍 / 规则开关 / 造物强度) | 见 .agents/MAP.md */
/*
 * 对局规则的纯数据.
 *
 * 房间卡界面的三栏设置 (模式 / 地图 / 游戏规则) 里, 模式与规则在这一层,
 * 地图仍在 arenas.js. 这里不引 three 与 rapier, 于是可以在 node 里直接断言
 * "模式表非空" "强度档位单调递增" 这类规则.
 *
 * 判胜口径分两种:
 * - dm 死斗: 活到最后, 由 physics.outcome 判 (一个人都不剩就平局);
 * - annihilation 歼灭战 与 horde 末日危机: 有对局时长, 由 match.js 判.
 * 模式里写 timed 与 respawn 两个布尔, 房间卡与主循环都只看这两个字段,
 * 于是加第四个模式时只在这里加一行.
 */

/*
 * 模式分两档: 娱乐 / 竞技.
 *
 * 竞技档是 输赢就是输赢 的那一批 (死斗 / 歼灭战 / 站点争夺 / 追猎 /
 * 一二三木头人 / 护送情报箱), 枪械伤害整体压到三到四成 ——
 * 一梭子能把人打下车的话, 这些模式的规则 (占点 / 冲线 / 推箱) 都轮不到玩家执行.
 * 娱乐档是 规则本身就是乐子 的那一批 (炸弹车 / 钢铁碰碰 / 曲率核心 /
 * 缩圈 / 末日危机), 各自按需要单独定枪械伤害, 多数也压得更低.
 *
 * 字段:
 *   cat    'casual' | 'competitive', 只影响房间卡分组与文档
 *   gun    这一局的枪械伤害倍率 (乘在零件与人的直击 / 溅射上)
 *   team   选到它时组队默认打开 (站点 / 情报箱 没有阵营就只剩拼速度)
 */
export const MODES = [
  {
    id: 'dm',
    name: '死斗',
    desc: '所有人在同一张地图上互相打, 驾驶员被打倒就出局, 活到最后的一个人赢.',
    timed: false,
    respawn: 0,
    cat: 'competitive',
    gun: 0.4,
  },
  {
    id: 'annihilation',
    name: '歼灭战',
    desc: '倒下 3 秒后随机位置满状态复活. 造成伤害与击杀都计分, 时间到分高者胜.',
    timed: true,
    /* 秒. 大于 0 就是 这个模式会复活 */
    respawn: 3,
    cat: 'competitive',
    gun: 0.4,
  },
  {
    id: 'horde',
    name: '末日危机',
    desc: '车手之间免伤, 场上不断刷新丧尸. 打丧尸得分并补油补弹, 丧尸会爬上车撕咬. 最后幸存者获胜.',
    timed: true,
    respawn: 0,
    cat: 'casual',
    gun: 1,
  },
  /*
   * ---- 玩法模式批次 ----
   *
   * 下面四个与上面三个不是同一类东西: 上面三个只差 计时 与 复活 两个比特,
   * 它们的规则写在 match.js 里就够了. 这四个各自有计时器 / 世界物 / 得分口径,
   * 于是实现搬到 modes.js 那一层, 这里只留 给房间卡看的描述 与 两个通用比特.
   *
   * net: true 表示 这个模式的私有状态 (圈收到多大 / 核心落在哪 / 炸弹在谁身上)
   * 必须随快照整份下发. 客机只还原不推进, 于是房间卡不再拒绝对它开局 ——
   * 两端产物必须是同一版: 老房主的快照里没有这一段, 客机会提示 房主版本不支持.
   */
  {
    id: 'bomb',
    name: '炸弹车',
    desc: '随机一台车被贴上过载核心, 三十秒后爆炸. 撞别人可以把核心甩过去, 但刚接手的三秒传不出去: 先被压到四分之一速度, 之后换来一路加速. 最后活着的人获胜.',
    timed: true,
    respawn: 0,
    net: true,
    cat: 'casual',
    gun: 0.25,
  },
  {
    id: 'bump',
    name: '钢铁碰碰',
    desc: '把撞击当得分: 一次够狠的碰撞记一分, 把人撞倒记五分, 先到十五分获胜. 安全圈会一路收到十几米, 圈外持续掉血. 慢慢蹭不给分, 全速对撞才给.',
    timed: true,
    respawn: 3,
    net: true,
    cat: 'casual',
    gun: 0.25,
  },
  {
    id: 'core',
    name: '曲率核心',
    desc: '场地正中周期性落下一枚核心. 开车停进圈里连停三秒把它充能: 推力翻倍, 持续回血, 三十秒. 停着的三秒是活靶, 得有人护着.',
    timed: true,
    respawn: 3,
    net: true,
    cat: 'casual',
    gun: 1,
  },
  {
    id: 'ring',
    name: '缩圈',
    desc: '安全圈从整张图一路收到二十米. 圈外持续掉血掉油, 还挨持续轰炸; 圈内缓慢回血. 站在圈里还会计位置分. 最后活着的人获胜.',
    timed: true,
    respawn: 0,
    net: true,
    cat: 'casual',
    gun: 1,
  },
  /*
   * ---- 第二档 ----
   *
   * 这四个也走 modes.js 那一层, 与上面四个同一套钩子. 差别在 世界物:
   * 站点 是三个圈, 情报箱 是一只可以被撞着走的箱子, 木头人 是一条直道.
   * 木头的场地是独立的 (一条直道, 别的图都跑不了), 于是模式自带 arena,
   * 房间卡选它时地图那一栏会自动锁到这张图.
   */
  {
    id: 'point',
    name: '站点争夺',
    desc: '场上三个站点, 停车连停三秒占下来, 之后每秒计分. 站进去对面的人会把充能压回去. 时间到分高者胜.',
    timed: true,
    respawn: 3,
    net: true,
    cat: 'competitive',
    gun: 0.4,
    /* 进这个模式就默认组队: 没有阵营的话三个点只剩 谁先到 一件事 */
    team: true,
  },
  {
    id: 'hunt',
    name: '追猎',
    desc: '一台车被标成猎人, 它的伤害 / 速度 / 防御都大幅提升, 每打倒一个人记一笔分. 其余人只能躲, 活着也有分. 打倒猎人的人当场接管这个身份.',
    timed: true,
    respawn: 3,
    net: true,
    cat: 'competitive',
    gun: 0.35,
  },
  {
    id: 'redlight',
    name: '一二三木头人',
    desc: '一条直道, 木头人喊完 一二三 就转身: 红灯还在动的人, 先挨枪再被车辆轰炸. 没有灯序提示, 只能看别人动没动、有没有被炸. 被打倒三秒后回到起跑线.',
    timed: true,
    /* 挨枪会真的打倒人: 不复活的话 第一个开炮的人就把比赛变成观战 */
    respawn: 3,
    net: true,
    cat: 'casual',
    gun: 0.4,
    /* 这条直道是这一局的一部分: 换图就不是这个模式了 */
    arena: 'redlight',
  },
  {
    id: 'intel',
    name: '护送情报箱',
    desc: '场中一只情报箱, 谁都能撞. 把它顶进任意一方的基地, 顶进去的那一方获胜. 没有读条, 只有车头.',
    timed: true,
    respawn: 3,
    net: true,
    cat: 'competitive',
    gun: 0.4,
    /* 两方两个基地: 默认组队, 不然箱子只是被同一个人来回顶 */
    team: true,
    /* 开阔平地: 箱子不能被掩体卡成死局, 人机也要有一条直路可推 */
    arena: 'intel',
  },
];

/* 房间卡上的分组顺序: 娱乐在前, 竞技在后 */
export const MODE_CATS = [
  { id: 'casual', name: '娱乐' },
  { id: 'competitive', name: '竞技' },
];

export function getMode(id) {
  return MODES.find((m) => m.id === id) || MODES[0];
}

/* 对局时长档位. 秒. 默认 120 秒: 一局刚好从 试探 打到 收尾 */
export const TIME_LIMITS = [60, 120, 180, 240];

export const DEFAULT_TIME_LIMIT = 120;

export function getTimeLimit(seconds) {
  const n = Math.round(Number(seconds) || 0);
  return TIME_LIMITS.includes(n) ? n : DEFAULT_TIME_LIMIT;
}

/* 时长读数: 60 → 1:00, 240 → 4:00 */
export function timeLabel(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/*
 * 组队规则的四个队伍.
 *
 * 颜色只用于界面与头顶名牌: 同队之间不结算任何伤害, 这一条由 physics
 * 与 weapons 在伤害入口统一拦, 而不是让每个伤害函数自己判断.
 * id 用英文短词, 因为要进存档与联机消息; name 才是显示的那两个字.
 */
export const TEAMS = [
  { id: 'red', name: '红队', color: 0xc2544a, css: '#c2544a' },
  { id: 'yellow', name: '黄队', color: 0xc9a04a, css: '#c9a04a' },
  { id: 'blue', name: '蓝队', color: 0x4a7fae, css: '#4a7fae' },
  { id: 'green', name: '绿队', color: 0x5f8a4e, css: '#5f8a4e' },
];

export function teamOf(id) {
  return TEAMS.find((t) => t.id === id) || null;
}

/* 队伍下标, 用于按序号轮换默认分队 (0..3); 未知返回 -1 */
export function teamIndex(id) {
  return TEAMS.findIndex((t) => t.id === id);
}

export function teamName(id) {
  const t = teamOf(id);
  return t ? t.name : '';
}

/*
 * 开局默认分队: 按座位顺序 红 黄 蓝 绿 轮一圈.
 * 两个人同队时会一人一队, 四个人的时候刚好四队各一,
 * 于是 组队 打开之后第一眼看到的是一张能直接开打的名单.
 */
export function autoTeam(seat) {
  return TEAMS[(seat | 0) % TEAMS.length].id;
}

/*
 * 游戏规则开关.
 *
 * 这两个都不是模式, 是 这一局怎么打 的附加条款, 与模式正交:
 * 组队决定 谁能打谁, 轰炸区决定 场上多一个第三方威胁.
 * 房间卡把它们与 造物强度 / 造价 并排放在 游戏规则 一栏.
 */
export const RULE_FLAGS = [
  {
    id: 'team',
    name: '组队',
    on: '组队',
    off: '自由混战',
    hint: '四支队伍, 同队互相打不到. 打开后角色卡上多一个队伍选项.',
  },
  {
    id: 'bombard',
    name: '轰炸区',
    on: '轰炸区',
    off: '无轰炸',
    hint: '每隔几秒随机位置落下一枚大范围导弹, 重创并掀飞附近的车.',
  },
];

/*
 * 造物强度.
 *
 * 三档而不是滑块: 它改的是整局的节奏, 不是一次微调.
 * 数值最终乘在零件血量上 (CONFIG.combat.partHpScale), 于是 更硬 =
 * 同样的炮要多打两发 = 对局更长.
 *
 * 这里的 key 与存档里的字符串一一对应; 名字与说明原文照搬到房间卡上.
 */
export const HP_TIERS = {
  light: { name: '轻装', scale: 1.35, hint: '零件脆, 一炮能掀掉半张车头' },
  standard: { name: '标准', scale: 1.8, hint: '默认档, 打起来有来有回' },
  heavy: { name: '重装', scale: 2.7, hint: '装甲怪兽, 一局能拖很久' },
};

export function getHpTier(id) {
  return HP_TIERS[id] || HP_TIERS.standard;
}

/* 一局最多几个人 (玩家与人机合计). 一个人带五台人机正好是六个座位 */
export const MAX_SEATS = 6;

/* 房间里人机的上限. 单机时 自己 + 五台人机 = 六座; 联机时人机占用剩下的座位 */
export const MAX_BOTS = 5;

/*
 * 座位名: 房间卡与头顶名称都用它.
 *
 * 自己那张卡显示玩家自己起的名字, 人机按序号排, 于是四个人同屏时
 * 谁是谁不需要再看一遍卡片.
 */
export function botName(index) {
  return `人机 ${index + 1}`;
}
