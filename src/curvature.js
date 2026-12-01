/* @file src/curvature.js | 曲率状态机与速度弯曲 | 见 .agents/MAP.md */
/*
 * 曲率启动.
 *
 * 游戏的标题终于落在了一个真实机制上: 引擎做的功不是在推车, 而是在把车周围
 * 那一小块空间拧弯. 拧到一定程度就能 启动曲率 —— 车顺着弯曲的测地线走,
 * 转弯不再受轮胎抓地的限制, 掠过的炮弹也会被这道曲率扭开.
 *
 * 三条设计约束, 全部来自 PLAN 的 M7 验收:
 * 1. 它是可选的, 不是必选的数值加成. 曲率态里炮闩锁死, 车体持续被空间张力
 *    撕裂, 油量成倍地烧, 结束时引擎还要过载一段时间. 于是它换来的是
 *    机动与免伤, 代价是输出与结构 —— 两个方向互斥, 不存在 开了就变强.
 * 2. 它有明确的视觉语言: 车身外一层扭曲壳, 拖出的紫色光带, 镜头拉开的视野,
 *    以及 HUD 上那一条 只有它 才会亮的槽.
 * 3. 它的手感必须能被物理转述: 弯的是 速度方向, 不是 输入. 玩家看到的是
 *    车头甩过去、车身顺着弧线滑过去, 而不是 按一下 A 就原地转.
 *
 * 本模块是纯数据与纯函数, 不引用物理引擎, 也不引用渲染库:
 * 充能 / 启动 / 耗尽 / 过载 这四个状态迁移, 以及 速度弯曲 的三角函数,
 * 都能在 node 里直接断言. 真正把速度写回刚体的那一行在 physics.js.
 */
import { CONFIG } from './config.js';

/* 一辆车一份曲率状态. 两台车各算各的, 于是敌方将来也能用同一套 */
export function createCurve() {
  return {
    /* 0 到 1 的充能. 满槽能换 3 秒多的曲率态 */
    charge: 0,
    active: false,
    /* 曲率态结束之后的引擎过载剩余秒数 */
    overload: 0,
    /* 这一轮已经持续多久 (表现层用来做渐变) */
    held: 0,
    /* 自伤结算的累计时间 */
    strain: 0,
    /* 本局一共曲率了多久, 结算页可以报一行 */
    total: 0,
  };
}

/*
 * 充能.
 *
 * 只按 速度 充, 不按 时间 充: 停着不动的车不该攒满一发免死金牌.
 * 平方衰减让 慢速蹭 变得很不划算, 于是 充能本身 就在鼓励把车开快 ——
 * 而开快意味着更容易挨炮, 这条风险从充能阶段就开始了.
 */
export function chargeCurve(curve, speed, maxSpeed, powered, dt) {
  if (!powered) return curve.charge;
  const C = CONFIG.curve;
  const k = Math.min(1, Math.max(0, speed / (maxSpeed || 24)));
  curve.charge = Math.min(1, curve.charge + C.chargePerSpeed * k * k * dt);
  return curve.charge;
}

/* 能不能启动. 与 按没按 分开, 于是 AI 与 HUD 都能问同一句话 */
export function canStartCurve(curve) {
  return !!curve && !curve.active && curve.charge >= CONFIG.curve.minToStart;
}

export function startCurve(curve) {
  if (!canStartCurve(curve)) return false;
  curve.active = true;
  curve.held = 0;
  curve.strain = 0;
  return true;
}

export function stopCurve(curve) {
  if (!curve.active) return false;
  curve.active = false;
  curve.held = 0;
  /* 关掉之后引擎要缓一会儿: 曲率线圈不能瞬间回到常态 */
  curve.overload = CONFIG.curve.overloadSeconds;
  return true;
}

/*
 * 每步推进.
 *
 * 返回 { started, ended } 两个一次性事件, 供物理层推给表现层做音效与震屏.
 * 状态机只有四条边: 充能→(按)启动 / 曲率→(耗尽)结束 / 曲率→(松手)结束 /
 * 过载→自然衰减. 没有别的入口, 于是 曲率态 不会因为某个分支忘了清而卡住.
 */
export function stepCurve(curve, dt, ctx) {
  const C = CONFIG.curve;
  const out = { started: false, ended: false };
  if (!curve) return out;

  if (curve.overload > 0) curve.overload = Math.max(0, curve.overload - dt);

  if (curve.active) {
    curve.held += dt;
    curve.total += dt;
    curve.charge = Math.max(0, curve.charge - C.drainPerSecond * dt);
    /*
     * 松手即停, 耗尽也停. 提前松手不退充能 —— 退的话最优解会变成
     * 点一下开一下, 把充能当无冷却的短冲刺用.
     */
    if (curve.charge <= 0 || !ctx.hold) {
      stopCurve(curve);
      out.ended = true;
    }
  } else {
    chargeCurve(curve, ctx.speed, ctx.maxSpeed, ctx.powered, dt);
    if (ctx.hold && canStartCurve(curve)) {
      startCurve(curve);
      out.started = true;
    }
  }

  return out;
}

/*
 * 曲率态下的速度弯曲.
 *
 * 这是整个机制的手感核心: 不改输入, 不改驱动力, 只把 当前水平速度 绕竖直轴
 * 转一个角度. 物理上等价于 空间本身在车底下转, 于是轮胎抓地再也管不着它 ——
 * 高速时普通转向被压到几度, 而这里给的是与速度无关的角速度.
 *
 * 角度上限按 每步 给, 不按 每秒累积: 帧长一旦变化, 累积式会把转角变成
 * 与帧率相关的东西, 低帧率机器上会甩得离谱.
 */
export function bendVelocity(vx, vz, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: vx * c + vz * s, z: -vx * s + vz * c };
}

/* 这一帧该转多少弧度. steer 为 -1..1, 与 A/D 同一套符号 */
export function bendAngle(steer, dt) {
  const C = CONFIG.curve;
  return (steer || 0) * C.bendRate * dt;
}

/*
 * 本步要结算的结构自伤.
 *
 * 用累加器而不是每帧直接扣: 每帧扣 0.15 点血对 78 点血的支架来说毫无手感,
 * 而 每 0.25 秒扣 2.25 点 会让状态图上的颜色一格一格地变 ——
 * 玩家看得见 车体在被啃.
 */
export function takeStrain(curve, dt) {
  const C = CONFIG.curve;
  if (!curve || !curve.active) return 0;
  curve.strain += dt;
  if (curve.strain < C.strainInterval) return 0;
  curve.strain -= C.strainInterval;
  return C.strainPerSecond * C.strainInterval;
}
