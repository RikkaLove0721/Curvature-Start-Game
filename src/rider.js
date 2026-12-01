/* @file src/rider.js | 驾驶员血量与落座点 | 见 .agents/MAP.md */
/*
 * 驾驶员的生存状态.
 *
 * 胜负不再看车被打剩几块, 而是看 人还在不在. 车可以被打成残骸,
 * 只要人还活着就有翻盘的可能; 反过来, 一发穿甲弹穿过车架把人打倒,
 * 车就算完好也算输. 这是这一版最核心的规则改动.
 *
 * 为什么单独一个模块而不是塞进 damage.js:
 * damage.js 管的是 零件, 每一块方块与每一个车轮都是一个零件, 有血量有存活.
 * 人不是零件 —— 他不占格, 不能被六邻接拆走, 也不该跟着结构断裂一起掉.
 * 硬塞进去会让 splitComponents 之类的逻辑莫名其妙地把人当成碎块。
 */

/* 人的基础血量. 这个数决定一局能挨几发: 穿甲 34 伤, 大约三发 */
export const RIDER_HP = 100;

/*
 * 伤害落到人身上的倍率.
 *
 * 人比车脆得多, 但也不能一枪毙命 —— 那样对射会变成 谁先开炮谁赢,
 * 而这一版的乐趣是 边开车边躲. 0.85 让穿甲弹大约三发打倒一个人,
 * 爆破弹的溅射需要正中才会有明显效果.
 */
export const RIDER_DAMAGE_SCALE = 0.85;

/*
 * 创建一个驾驶员.
 *
 * 座位位置与朝向来自 spec.seat, 于是一个人总是坐在那把椅子上.
 * alive 是唯一需要每帧读的字段, 其余都是给表现层用的快照.
 */
export function createRider(spec) {
  const seat = (spec && spec.seat) || { x: 0, y: 0.5, z: 0, rot: 0 };
  /*
   * 难度档可以给人加血 (大师档), 于是 maxHp 不是常量而是算出来的.
   * HUD 读的是 hp / maxHp 的比例, 加成之后血条仍然是满的 ——
   * 玩家看到的是 这个人比平常多挨两枪, 而不是 一开局血条就只有八成.
   */
  const hpScale = (spec && spec.riderHpScale) || 1;
  const hp = RIDER_HP * hpScale;
  return {
    hp,
    maxHp: hp,
    alive: true,
    /* 座位在车身本地坐标里的位置与朝向, 人挂在这儿 */
    seat: { x: seat.x, y: seat.y, z: seat.z, rot: seat.rot || 0 },
    /* 被打中时的受击方向, 表现层用来让人往那一侧晃一下 */
    lastHit: null,
    /* 死亡瞬间记一次, 表现层据此播倒下动画, 只播一次 */
    diedAt: -1,
  };
}

/*
 * 给人扣血. 返回实际伤害与是否 本次致死.
 *
 * 已经死了的人不再吃伤害, 否则同一帧里的多发溅射会把 死亡 事件重复投递,
 * 表现层会重复播倒下动画.
 */
export function damageRider(rider, type, amount, clock = 0) {
  if (!rider || !rider.alive) return { damage: 0, killed: false };
  const dmg = amount * RIDER_DAMAGE_SCALE;
  rider.hp = Math.max(0, rider.hp - dmg);
  if (rider.hp <= 0) {
    rider.alive = false;
    rider.diedAt = clock;
    return { damage: dmg, killed: true };
  }
  return { damage: dmg, killed: false };
}

export function riderRatio(rider) {
  if (!rider || !rider.maxHp) return 0;
  return Math.max(0, rider.hp / rider.maxHp);
}

/*
 * 人受击的体积.
 *
 * 两个球, 不是一个: 躯干一个, 头一个.
 *
 * 之前只有头顶那个 0.30 的球 (球心在座位格中心 +0.30). 人坐在那儿时,
 * 可见的身体是 脚在 -0.45、头顶在 +0.45, 躯干中心其实在 座位格中心 附近 ——
 * 于是 瞄准 敌人的胸口 打过去, 射线从球下方 十几厘米 掠过,
 * 人一点血都不掉. 玩家的结论只会是 机枪打不动人.
 *
 * 现在躯干球盖住 -0.23 ~ +0.33, 头球盖住头, 两个球一起正好是 看得见的那个人.
 * 车架仍然挡人 (方块有碰撞体, 射线先撞上装甲就停), 只是 人自己的轮廓 不再漏.
 */
export const RIDER_HIT_RADIUS = 0.28;

/* 头部判定球: 相对躯干球的球心偏移与半径 */
export const RIDER_HEAD_OFFSET = 0.26;
export const RIDER_HEAD_RADIUS = 0.17;

/*
 * 躯干球心: 座位格中心稍微抬一点.
 *
 * 人的原点在脚底, 坐姿下落座点是 座垫 - 0.35 = 座位格中心 - 0.45,
 * 于是 躯干 (腰到颈) 正好压在座位格中心上方一点点. 抬 0.05 是为了
 * 让球在座垫上沿露出来, 不至于被自己那把椅子整个吃掉.
 */
export function riderLocalPos(rider) {
  const s = rider.seat;
  return { x: s.x, y: s.y + 0.05, z: s.z };
}
