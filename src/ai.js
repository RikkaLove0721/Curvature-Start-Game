/* @file src/ai.js | AI 驾驶与开火 | 见 .agents/MAP.md */
import { CONFIG, PERSONALITIES, DIFFICULTY } from './config.js';
import { resetCar, requestUpright } from './physics.js';
import { mobility } from './damage.js';
import { gunMuzzle, elevCapOf } from './weapons.js';
import { WEAPONS, totalAmmo } from './guns.js';

/*
 * AI 驾驶与开火控制器.
 *
 * 只把 自身与目标的相对关系 翻译成 steer / throttle / brake / engines,
 * 不直接改物理状态, 也不碰渲染. 与玩家输入在结构上完全等价,
 * 于是同一套 stepPhysics 既带得动玩家也带得动 AI.
 *
 * 三条设计线, 互相正交:
 * - 人格 (PERSONALITIES) 决定 想站在哪里 与 什么时候开炮
 * - 难度 (DIFFICULTY) 只调 预设车 / 准头 / 反应延迟 三个旋钮
 * - 状态 (翻车, 瘸腿, 卡死, 撞后脱离) 覆盖在上面, 优先级最高
 */
export class AIDriver {
  constructor(self, target, opts = {}) {
    this.self = self;
    this.target = target;

    this.personality = PERSONALITIES[opts.personality] || PERSONALITIES.skirmisher;
    this.difficulty = DIFFICULTY[opts.difficulty] || DIFFICULTY.normal;

    this.escape = 0;
    this.escapeDir = 1;
    this.stallTime = 0;
    this.flipTime = 0;
    this.sampleTimer = 0;
    this.lastPos = null;
    this.backoff = 0;
    /* 绕行相位: 站位在目标周围缓慢摆动, 于是车是真的在绕圈而不是停在固定点 */
    this.arcPhase = 0;
    /* 已经连续对准了多久, 与难度里的反应延迟比较 */
    this.aimHold = 0;
    this.aimErr = 0;
    this.fireGap = 0;
    this.crippled = false;
    /* 站位状态: 0 压上, 1 拉开. 带粘滞, 见 update */
    this.standoff = 0;
    this.input = { steer: 0, throttle: 0, brake: false, spread: 0, engines: new Array(10).fill(false) };
    /*
     * 岛间寻路的状态.
     *
     * routePath 是 这一趟要过的所有桥头, routeIdx 是当前正在追的那个点.
     * 每次 自己所在的岛 或 目标所在的岛 变了就重算, 于是目标换岛时 AI
     * 不会继续往上一座桥走.
     */
    this.routePath = null;
    this.routeIdx = 0;
    this.routeFrom = -1;
    this.routeTo = -1;
    this.routing = false;
    this.waterTime = 0;

    this._muzzle = { x: 0, y: 0, z: 0 };

    /*
     * 车上有没有连发武器.
     * 有机枪时不能再叠 AI 自己的 开火间隔, 否则一门一秒十二发的枪
     * 会被压成两发, 变成一门很贵的慢炮.
     */
    const slots = (self.weapon && self.weapon.slots) || [];
    this.hasAuto = slots.some((s) => WEAPONS[s.weapon] && WEAPONS[s.weapon].auto);

    /*
     * 火力通道与护盾通道分开记.
     *
     * 护盾撑起来时炮闩锁死. 如果护盾与炮挂同一台引擎, 点亮引擎就同时开盾,
     * 于是 AI 永远打不出第一炮. 盾卫预设因此把护盾接到第二台引擎上;
     * 对没分开接线的车 (旧存档 / 玩家自己拼的车), AI 选择 不打盾 也要保住火力.
     */
    this.shieldSlot = slots.find((s) => s.weapon === 'shield') || null;
    this.shieldEngines = new Set(
      slots.filter((s) => s.weapon === 'shield' && s.engine >= 0).map((s) => s.engine)
    );
    this.fireEngines = new Set(
      slots.filter((s) => s.weapon !== 'shield' && s.engine >= 0).map((s) => s.engine)
    );
    this.shieldShared = [...this.shieldEngines].some((e) => this.fireEngines.has(e));
    this.shieldUsable = !!this.shieldSlot && !this.shieldShared && this.shieldEngines.size > 0;
    this.shieldHold = 0;
    this.shieldRest = 0;
    this.shieldUp = false;
    this.hurtTimer = 0;
    /*
     * 有伤害的武器. 护盾 / 烟幕不算, 它们是状态机而不是火力.
     * 这些炮全部打空或被打掉时, AI 不再站着等, 而是用车头撞.
     */
    this.attackSlots = slots.filter((s) => {
      const def = WEAPONS[s.weapon];
      return def && def.key !== 'smoke' && def.key !== 'shield' && (def.damage || 0) > 0;
    });
    this.aimWanted = false;
    this.ramWanted = false;

    /*
     * 这台车最远的那个武器射程.
     *
     * 站位距离要按它收: 火焰 9 米 / 气炮 14 米 的车如果还按人格的 21 米
     * 站位, 打出去的弹在射程外就消失, 一局下来一发都打不中.
     * 取最远的而不是最近的, 是为了不让一台 主炮 + 机枪 的车为了机枪贴脸.
     */
    this.aimRange = slots.reduce((m, s) => {
      const def = WEAPONS[s.weapon];
      if (!def || def.key === 'smoke' || def.key === 'shield') return m;
      return Math.max(m, def.range || 0);
    }, 0);

    /* 轴距决定转弯半径, 由车辆数据算出而不是写死 */
    const zs = self.spec.wheels.map((w) => w.z);
    this.wheelbase = Math.max(...zs) - Math.min(...zs);
  }

  /* 当前姿态, 供界面与验收脚本读取 */
  get stance() {
    if (this.crippled) return 'wounded';
    return this.personality.key;
  }

  update(dt) {
    const A = CONFIG.ai;
    const P = this.personality;
    const body = this.self.chassis;
    const inp = this.input;

    /* AI 不分键位: 要开火就让所有引擎一起点火, 于是多引擎的车也能全力输出 */
    for (let i = 0; i < inp.engines.length; i++) inp.engines[i] = false;
    /* 散布由难度决定, 玩家自己的炮永远是笔直的 */
    inp.spread = this.difficulty.spread * this.personality.spreadScale;

    /*
     * 人倒了就不再操作这台车.
     * 那台车正在爆炸解体, 再往轮子上给力只会让碎片之间互相打架;
     * 车已经没了 这件事由物理层的 blowUpCar 负责, 这里只管收手.
     */
    if (!this.self.rider || !this.self.rider.alive) {
      inp.steer = 0;
      inp.throttle = 0;
      inp.brake = true;
      return inp;
    }

    /*
     * 木桩: 站住不动也不开枪.
     *
     * 放在翻车自救之前: 靶车不会自己挪, 但被炮弹掀起来之后仍可能翻过去.
     * 木桩要的是 一动不动任你打, 所以连自救都不做.
     */
    if (this.difficulty.passive) {
      inp.steer = 0;
      inp.throttle = 0;
      inp.brake = true;
      return inp;
    }

    /* 已经进入复位前摇 / 后摇: 和玩家一样交还操控, 由物理层锁输入 */
    if (this.self.uprightPhase) {
      inp.steer = 0;
      inp.throttle = 0;
      inp.brake = true;
      return inp;
    }

    /*
     * 翻车自救: 和玩家按 R 一样, 原地扶正, 不传送回出生点.
     *
     * 先自己挣扎 A.flipDuration 秒, 再走 requestUpright 的两秒前摇,
     * 扶正后还有两秒后摇. 人机不会凭空多出一条 回到出生点 + 补油 的捷径,
     * 残骸留在原地, 打翻它的那一方有四秒补刀窗口.
     */
    if (upOf(body.rotation()) < A.flipUpY) {
      this.flipTime += dt;
      inp.steer = 0;
      inp.throttle = 0;
      inp.brake = true;
      if (this.flipTime > A.flipDuration && requestUpright(this.self)) {
        this.flipTime = 0;
      }
      return inp;
    }
    this.flipTime = 0;

    const sp = body.translation();
    const tp = this.target.chassis.translation();
    const tv = this.target.chassis.linvel();

    /*
     * 护盾先决定, 开火再决定.
     *
     * 撑盾的那几帧炮闩必须锁死, 于是开火逻辑要收到 holdShield 标志;
     * 否则同一步里引擎点亮, 护盾与火炮会同时被触发, 结果是一炮打不出去
     * 而护盾只闪了一下.
     */
    this.hurtTimer = Math.max(0, this.hurtTimer - dt);
    const holdShield = this._updateShield(dt, sp, tp);

    /*
     * 开火先于移动判定, 且不依赖能否移动.
     * 轮子全掉的车动不了, 但炮还在 —— 趴窝的对手仍然会还击,
     * 这是 失能只是改变行为而不是变成木桩 的具体体现.
     */
    this._updateFire(dt, sp, tp, tv, holdShield);

    const mob = mobility(this.self);
    this.crippled = mob < A.crippleMobility;
    if (mob <= 0) {
      inp.steer = 0;
      inp.throttle = 0;
      inp.brake = true;
      return inp;
    }

    /* 打瘸之后不再贴身, 退到更远的位置边打边退 */
    const baseKeep = this.crippled ? Math.max(P.keep, 13) : P.keep;
    /*
     * 短程武器必须真的贴上去: 站位距离收到 射程 × 0.65.
     *
     * 但 火焰 (9m) 与 气炮 (14m) 的射程小于车的最小转弯半径,
     * 在 6~9 米上摆一个环会让车从目标身上穿过去, 再绕一大圈回来.
     * 这两类炮的答案不是 更小的环, 而是 撞角式的直线压上:
     * 车头始终对着目标, 进入射程就开火. 于是 keep 归零.
     */
    const closeQuarters = this.aimRange > 0 && this.aimRange <= 16;
    let keep = this.crippled
      ? baseKeep
      : closeQuarters
        ? 0
        : baseKeep > 0 && this.aimRange > 0
          ? Math.min(baseKeep, Math.max(3, this.aimRange * A.aim.keepFactor))
          : baseKeep;
    const ramSpeed = this.crippled ? 5 : P.ramSpeed;
    /*
     * 玩法模式的强制目标点.
     *
     * 模式目标可能在对岸, 所以寻路要按它算, 不能按 对手 算:
     * 情报箱在岛心而对手在另一座岛时, 按对手算出来的桥会通向错误方向.
     */
    const forced = this.self && this.self.modeGoto;
    /* 强制目标不是 对手, 不该再按 与对手的期望距离 收油 */
    if (forced && forced.direct) keep = 0;

    /*
     * 什么时候该撞.
     *
     * 三种情况: 护盾正撑着 (炮闩锁死, 站着只是靶子), 有伤害的炮全打空 /
     * 全被打掉 (站着也只能挨打), 人格本来就是撞角.
     * 撞角人格的 keep 已经是 0; 前两种要把站位距离压到 0,
     * 否则 AI 会在二十米外顶着盾原地不动, 看起来像不会进攻.
     */
    this.ramWanted = !this.crippled && (holdShield || !this.canAttack || P.keep <= 0);
    if (this.ramWanted) keep = 0;

    /*
     * 站位.
     *
     * keep 为 0 的人格 (撞角) 直接以目标本身为站位, 行为退化成 撞上去.
     *
     * 其余人格分三段:
     *   远于 1.8 倍期望距离  绕一个斜角接近, 免得一路直线被预判
     *   1.8 倍到 1.15 倍     直线压上, 车头对着目标, 边走边打
     *   1.15 倍以内          站位点直接落在目标身上, 靠限速压住速度
     *
     * 第三段是关键. 之前把站位点摆在环上, 到了环上就没有转向信号了 ——
     * 车停在原地, 车头指向最后一段行驶方向, 而炮是装在车身上的,
     * 于是 射手型人格站在二十米外一枪不开. 站位点落在目标身上之后,
     * 转向永远朝着目标, 炮口自然咬得住, 距离由 太近就倒车 那条规则维持.
     */
    const rel = Math.hypot(sp.x - tp.x, sp.z - tp.z) || 1e-6;
    const ux = (sp.x - tp.x) / rel;
    const uz = (sp.z - tp.z) / rel;

    const farAway = keep > 0 && rel > keep * 1.8;

    let standX = tp.x;
    let standZ = tp.z;
    /*
     * 岛间寻路.
     *
     * 海岛图的两台车常常不在同一座岛上, 这时候 走向目标 等于 走向海里.
     * _navPoint 返回 下一座桥的桥头; 没有它 (同岛 / 无水的图) 就照旧追人.
     */
    const navPoint = this._navPoint(dt, sp, forced || tp);
    this.routing = !!navPoint;
    if (navPoint) {
      standX = navPoint.x;
      standZ = navPoint.z;
    } else if (keep > 0) {
      this.arcPhase += dt * P.arcSpeed;
      if (farAway) {
        const arc = P.flank + Math.sin(this.arcPhase) * P.arcSwing;
        const c = Math.cos(arc);
        const s = Math.sin(arc);
        standX = tp.x + (ux * c - uz * s) * keep;
        standZ = tp.z + (ux * s + uz * c) * keep;
        /* 站位点不能落到水里: 沿 岛心 → 站位点 的方向收回到岸上 */
        const fixed = this._clampToLand(standX, standZ);
        standX = fixed.x;
        standZ = fixed.z;
      }
    }

    /*
     * 有可打的炮时, 站位点直接取目标.
     *
     * 移动层只认 站位点, 不认 目标: 站在圆弧上就是在沿着切线跑,
     * 车头永远差一个角度. 把站位点换成目标之后, 转向信号与炮口方向
     * 是同一个方向; 距离仍由 keep 的比例控速维持, 不会因此一路撞上去.
     */
    if (this.aimWanted && !navPoint) {
      standX = tp.x;
      standZ = tp.z;
    }

    /*
     * 玩法模式的强制目标点, 优先级最高.
     *
     * 炸弹车要追人甩锅 / 曲率核心要开过去停车 / 缩圈要回圈 ——
     * 这三件事都不是 打谁 能推出来的, 只能由模式告诉 AI 该去哪.
     * 已经站在点上时 hold 为真: 把速度收到零, 车头仍咬目标, 于是
     * 抢核心的那三秒里炮还在响.
     */
    this.modeHold = false;
    this.modeSlow = 0;
    if (forced) {
      /* 走桥时先朝桥头, 到了对岸再切回模式目标 */
      if (!navPoint) {
        standX = forced.x;
        standZ = forced.z;
      }
      this.modeHold = !!forced.hold && !navPoint;
      this.modeSlow = navPoint ? 0 : forced.slow || 0;
    }

    const dx = standX - sp.x;
    const dz = standZ - sp.z;
    const dist = Math.hypot(dx, dz);

    const yaw = yawOf(body.rotation());
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    /*
     * 世界向量转到车身本地: 本地正 Z 为车头, 本地正 X 为偏航角增加方向.
     * 相机在车后看向正 Z, 屏幕右对应世界负 X, 所以本地负 X 才是屏幕右.
     * 这里直接取 -X 作为横向分量, 使 angle 的正方向与 steer 的正方向一致.
     */
    const localX = dz * sin - dx * cos;
    const localZ = dx * sin + dz * cos;
    const angle = Math.atan2(localX, localZ);

    let steer = clamp(angle / A.steerRefAngle, -1, 1);

    /*
     * 速度上限不按角度线性映射, 而是反解几何需求:
     * 要从当前位置以半径 R 的弧线经过距离 dist, 偏角 angle 处的目标,
     * 必须满足 R 大于等于 dist / (2 * sin(angle)), 否则就是在绕圈.
     * 由所需半径得到所需前轮转角, 再由转向曲线反推允许的速度.
     * 目标在正后方时 sin 趋零但实际需要掉头, 因此单独按下 dist/2 处理.
     */
    const vel = body.linvel();
    const speed = Math.hypot(vel.x, vel.z);
    const sinA = Math.abs(Math.sin(angle));
    const behind = Math.abs(angle) > Math.PI / 2;
    const rNeeded = behind ? dist / 2 : sinA > 0.02 ? dist / (2 * sinA) : Infinity;

    const S = CONFIG.steering;
    const deltaNeeded = Math.atan(this.wheelbase / rNeeded);
    let vCap;
    if (deltaNeeded <= S.minAngle) {
      vCap = A.cruiseSpeed;
    } else {
      const ratio = clamp((deltaNeeded - S.minAngle) / (S.maxAngle - S.minAngle), 0, 1);
      vCap = S.speedForMinSteer * (1 - Math.pow(ratio, 1 / S.curve));
    }
    vCap = clamp(vCap, A.turnSpeed, A.cruiseSpeed);
    if (dist < P.ramRange) vCap = Math.min(vCap, ramSpeed);
    /*
     * 站位保持用比例控速, 不用 到点就收油.
     *
     * 到点收油的问题是刹车距离: 车速 6 时从松油门到停下要走五六米,
     * 于是每次都冲进环内四五米, 再倒出来, 距离在 3 米与 12 米之间来回荡.
     * 改成按 距离误差 给许可速度之后, 接近过程是一条指数收敛曲线, 不会过冲.
     */
    if (keep > 0) {
      const approach = Math.max(1.2, (rel - keep * 0.9) * 1.6);
      vCap = Math.min(vCap, approach);
    }

    if (this.crippled) vCap = Math.min(vCap, A.turnSpeed * 1.2);
    /* 短程车直线压上时提前收速: 全速撞上去会把车顶翻, 而且来不及开火 */
    if (closeQuarters && rel < 20) vCap = Math.min(vCap, P.ramSpeed);
    /* 顶盾 / 没火力时是主动撞上去, 提前把速度收到冲撞档, 不等到七米才刹 */
    if (this.ramWanted && rel < 16) vCap = Math.min(vCap, ramSpeed);
    /* 在桥上按桥速走: 桥面再宽也换不来横向余量 */
    if (this.routing) vCap = Math.min(vCap, A.bridgeSpeed);
    /*
     * 模式要求停在点上 (抢曲率核心): 进到三米之内直接刹死.
     * 留着一点速度的话, 车会在圈里一直小幅度调整位置, 永远凑不满三秒.
     */
    if (this.modeHold) {
      vCap = Math.min(vCap, dist < 3 ? 0 : dist * 0.45);
    }
    /* 模式给了限速 (例如推情报箱): 慢速贴上去, 别一脚把箱子顶飞 */
    if (this.modeSlow > 0) vCap = Math.min(vCap, this.modeSlow);

    let throttle;
    let brake = false;

    if (speed > vCap + 1.5) {
      throttle = 0;
      brake = true;
    } else if (speed > vCap) {
      throttle = 0;
    } else {
      throttle = clamp((vCap - speed) / 4, 0.25, 1);
    }

    /* 方向已对齐且距离远, 放开了冲 (走桥时不放) */
    if (!this.routing && dist > A.farRange && Math.abs(angle) < 0.35) throttle = 1;

    this._trackStall(dt, sp, throttle);

    /*
     * 比期望距离还近, 且车头本来就大致咬着目标: 直接倒车退出去.
     * 掉头跑会把车尾露给对手, 而且退出去再回来要多绕一大圈,
     * 对着目标倒车是唯一既能拉开距离又不丢射界的动作.
     *
     * 进出用两个不同阈值 (粘滞), 只用一个值会在边界上每帧来回切,
     * 车就变成在原地前后点头.
     */
    if (keep > 0) {
      if (rel < keep * 0.92) this.standoff = 1;
      else if (rel > keep * 1.05) this.standoff = 0;
    }

    /*
     * 倒车能不能真的拉开距离, 取决于车头朝哪.
     * 车头咬着目标时, 倒车就是沿视线后退, 是最好的退出方式;
     * 车头侧对目标时, 倒车只是横着挪, 还可能贴上去.
     * 所以判据不是 车头偏了多少度, 而是 倒车方向在 远离目标 上的投影.
     */
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const reverseAway = -(fx * ux + fz * uz);

    /*
     * 已经贴得比期望距离还近, 但车头没完全对着目标时, 倒车也拉不开.
     * 这时直接刹车: 非撞角人格不应该靠一次惯性滑进对手怀里.
     * 只留一个硬下限, 因为 aimWanted 会把站位点放到目标身上,
     * 比例控速在近距离只能把速度压到 1.2 米每秒, 还是会慢慢蹭进去.
     *
     * 短程炮的 keep 是 0, 没有 期望距离 可退, 于是给它一条绝对下限:
     * 进到 射程的八成 就收油. 气炮 14 米 / 火焰 9 米 在下限外都还打得到,
     * 继续往里顶只会把车骑到对手身上, 再被对方的车头顶翻.
     * 下限不能只按 五米: 八九米每秒的车, 刹车距离就有三四米.
     */
    const closeFloor = keep > 0 ? keep * 0.78 : Math.min(8, this.aimRange * 0.8);
    const closeGuard = !this.ramWanted && rel < closeFloor;

    /*
     * 还没咬住目标时不退.
     *
     * 退避分支会把转向清零 (倒车要直着退), 于是 站位到了 / 距离合适
     * 但车头还差二十度 的车会永远卡在那个角度上: 不转向, 不瞄准, 不开火.
     * 先把车头拧过来, 哪怕多蹭近一两米; 咬住之后再交给正常的退避规则.
     */
    const aimingTurn = this.aimWanted && Math.abs(this.aimErr) > 0.2;

    const retreat =
      !this.routing &&
      !this.ramWanted &&
      !aimingTurn &&
      this.backoff <= 0 &&
      this.escape <= 0 &&
      (closeGuard || (keep > 0 && this.standoff > 0 && reverseAway > 0.35));

    if (this.backoff > 0) {
      /* 刚撞过, 倒退拉开距离. 保持转向角, 下次冲撞的角度就不会重复 */
      this.backoff -= dt;
      throttle = -1;
      brake = false;
    } else if (this.escape > 0) {
      this.escape -= dt;
      throttle = -1;
      steer = this.escapeDir;
      brake = false;
    } else if (this.stallTime > A.stallDuration) {
      /*
       * 卡死: 障碍物顶住或地形挡住. 倒车并反向打方向, 时间到自动结束.
       */
      this.escape = A.escapeDuration;
      this.escapeDir = steer >= 0 ? -1 : 1;
      this.stallTime = 0;
      throttle = -1;
      steer = this.escapeDir;
      brake = false;
    } else if (retreat) {
      /* 退出时不要太猛: 倒车给满会让距离冲过头, 下一轮又得加足马力追回来,
       * 于是车在 十米 与 三十米 之间来回过山车, 一次都稳不住 */
      if (closeGuard && keep <= 0) {
        /*
         * 短程车收油就刹车, 不打反舵. 它本来就没有 期望距离 可退,
         * 倒车只会把车头顶偏, 目标一进到两米内就同时失去距离与角度.
         * 保持朝目标的转向, 把速度压到零, 留在射程内继续打.
         */
        throttle = 0;
        brake = true;
      } else if (closeGuard && reverseAway <= 0.35) {
        throttle = 0;
        brake = true;
      } else {
        throttle = -0.55;
        /*
         * 倒车时打反方向, 车头才会朝目标转.
         * 倒着直退只能把距离拉开, 车头仍停在最后一段行驶方向上;
         * 目标在侧前方时, 退完还是差同一个角度, 下一轮再压上去, 循环往复.
         */
        steer = this.aimWanted ? -steer : 0;
      }
    }

    inp.steer = steer;
    inp.throttle = throttle;
    inp.brake = brake;
    return inp;
  }

  /*
   * 岛间寻路.
   *
   * 只对 带 nav 的车 (海岛图上) 有作用. 其他图的 nav 是 null, 这一段
   * 直接返回 null, AI 的行为与以前一模一样.
   *
   * 三种情况:
   * 1. 自己在水里: 水里的推进几乎为零, 唯一的出路是传回出生点.
   *    这里给一段四秒的等待, 然后自动 resetCar —— 对手掉进海里之后
   *    在海底当靶子不是这局想要的结局;
   * 2. 自己与目标在同一座岛: 不需要桥, 返回 null;
   * 3. 不在同一座岛: 跟着 岛 → 桥头 → 对岸桥头 的点走.
   */
  _navPoint(dt, sp, tp) {
    const nav = this.self.nav;
    if (!nav) return null;

    if (this.self.submerged) {
      this.waterTime += dt;
      this.routePath = null;
      this.routing = true;
      if (this.waterTime > 4) {
        resetCar(this.self);
        this.waterTime = 0;
        return null;
      }
      return nav.nearest(sp.x, sp.z);
    }
    this.waterTime = 0;

    const zoneSelf = nav.zoneAt(sp.x, sp.z);
    const zoneTarget = nav.zoneAt(tp.x, tp.z);
    if (zoneSelf >= 0 && zoneSelf === zoneTarget) {
      this.routePath = null;
      this.routing = false;
      return null;
    }

    if (
      !this.routePath ||
      (zoneSelf >= 0 && (this.routeFrom !== zoneSelf || this.routeTo !== zoneTarget))
    ) {
      if (zoneSelf >= 0 && zoneTarget >= 0) {
        const pts = nav.route(zoneSelf, zoneTarget);
        if (!pts || !pts.length) {
          this.routePath = null;
          return null;
        }
        this.routePath = pts;
        this.routeIdx = 0;
        this.routeFrom = zoneSelf;
        this.routeTo = zoneTarget;
      } else if (zoneSelf < 0 && !this.routePath) {
        /* 水里又没有路线: 朝最近的岛心开 */
        return nav.nearest(sp.x, sp.z);
      }
    }

    if (!this.routePath) return null;
    while (this.routeIdx < this.routePath.length) {
      const p = this.routePath[this.routeIdx];
      if (Math.hypot(p.x - sp.x, p.z - sp.z) < 4.0) this.routeIdx++;
      else break;
    }
    if (this.routeIdx >= this.routePath.length) {
      this.routePath = null;
      return null;
    }
    return this.routePath[this.routeIdx];
  }

  /*
   * 把站位点收回岸上.
   *
   * 绕后站位点是绕着目标画的圆弧, 目标贴着岸线时圆弧会有一部分落在海上.
   * AI 照着开过去就会下饺子一样往水里跳. 这里沿 站位点 → 岛心 的方向
   * 采样, 取第一个回到陆地的点.
   */
  _clampToLand(x, z) {
    const nav = this.self.nav;
    if (!nav) return { x, z };
    if (nav.zoneAt(x, z) >= 0) return { x, z };

    const c = nav.nearest(x, z);
    if (!c) return { x, z };
    const dx = c.x - x;
    const dz = c.z - z;
    for (let k = 1; k <= 10; k++) {
      const t = k / 10;
      const px = x + dx * t;
      const pz = z + dz * t;
      if (nav.zoneAt(px, pz) >= 0) return { x: px, z: pz };
    }
    return { x: c.x, z: c.z };
  }

  /*
   * 开火判定.
   *
   * 三件事一起解, 不再看一个固定的角度容差:
   * - 横向: 车头方向与 打上真实飞行时间提前量之后的目标 的夹角,
   *   乘上距离折算成 脱靶米数. 远距离 1 度就是一两米, 只看角度会把
   *   四十米外的远射与贴脸齐射当成同一件事;
   * - 纵向: 按每门炮自己的弹速与重力反解仰角, 慢弹才不会再落在目标前面
   *   或者从头顶飞过去;
   * - 射程: 每门炮用自己的射程 × 0.85, 人格的 fireRange 只是上限.
   *
   * 这三条对三档难度完全一样. 反应延迟仍然是唯一的时间旋钮:
   * 瞄上之后要连续稳定这么久才允许开第一炮.
   */
  _updateFire(dt, sp, tp, tv, holdShield = false) {
    const A = CONFIG.ai;
    const AIM = A.aim;
    const P = this.personality;
    const D = this.difficulty;

    this.fireGap = Math.max(0, this.fireGap - dt);
    this.aimWanted = false;
    this.canAttack = false;

    const slots = (this.self.weapon && this.self.weapon.slots) || [];
    if (slots.length === 0) {
      this.aimHold = 0;
      return;
    }

    /*
     * 撑盾窗口里只更新炮口仰角, 不点引擎.
     * 护盾与火炮如果共用一台引擎, 点下去只会开盾并把炮闩锁死,
     * 于是这一步必须彻底让出火力.
     */
    if (holdShield) {
      this.aimHold = 0;
      return;
    }

    const yaw = yawOf(this.self.chassis.rotation());
    const aimY = tp.y + AIM.targetY;
    let best = null;

    for (const slot of slots) {
      const def = WEAPONS[slot.weapon];
      if (!def || def.key === 'smoke' || def.key === 'shield') {
        slot.aiElev = undefined;
        continue;
      }

      const usable = slot.enabled !== false && slot.ammo > 0 && !slot.overheated;
      if (usable) this.canAttack = true;
      const shot = solveSlotAim(this.self, slot, def, tp, tv, aimY, yaw, this._muzzle);

      /*
       * 仰角写回每一门炮.
       *
       * 所有引擎一起点火, 于是侧炮 / 短程炮也会响; 各门炮的炮口位置与弹速
       * 都不同, 解算也必须各算各的. 解不出来 (超出弹道能力) 就压平成 0 度,
       * 至少不会像高射炮那样带着 45 度出厂仰角朝天打.
       */
      slot.aiElev = def.gravity > 0 ? (shot ? shot.elev : 0) : undefined;
      if (!usable || !shot) continue;

      const reach = Math.min(P.fireRange, (def.range || Infinity) * AIM.rangeFactor);
      if (shot.dist > reach) continue;
      if (!best || shot.miss < best.miss) best = { ...shot, slot, def };
    }

    if (!best) {
      this.aimErr = 0;
      this.aimHold = 0;
    } else {
      /*
       * 有可打的炮就主动把车头拧向目标.
       *
       * 只有站位点在目标身上时才会转向目标, 而绕猎 / 射手在远段把站位点
       * 放在圆弧上 —— 车头沿着圆弧切线跑, 炮口永远差十几度, 于是一路
       * 绕圈却不开火. 这里把 aimWanted 交给移动层, 让它优先咬住目标.
       */
      this.aimWanted = true;
      this.aimErr = best.err;
      if (best.miss <= AIM.hitRadius) this.aimHold += dt;
      else this.aimHold = 0;
    }

    if (this.aimHold < D.reactDelay) return;
    if (totalAmmo(this.self) <= 0) return;
    if (this.fireGap > 0) return;

    /*
     * 只点亮 非护盾 引擎.
     *
     * AI 不区分 哪个键管哪门炮 —— 它要的是 全力输出, 而不是 分组点射.
     * 于是多引擎的敌车 (蓝图里枪挂在不同的引擎上) 也能一次全响;
     * 但护盾那台引擎必须留空, 否则同一步会先撑盾再锁死炮闩.
     * 对 护盾与炮共用引擎 的车, shieldUsable 是 false, 这里照旧全点.
     */
    const n = Math.max(1, (this.self.spec.engines || []).length);
    for (let i = 0; i < n && i < this.input.engines.length; i++) {
      this.input.engines[i] = !this.shieldUsable || !this.shieldEngines.has(i);
    }
    this.fireGap = this.hasAuto ? 0 : A.fireGapMin + Math.random() * (A.fireGapMax - A.fireGapMin);
  }

  /*
   * 护盾状态机.
   *
   * 返回 true 表示 这几帧要撑盾, 火力必须让位.
   * 节奏是 hold 秒开 / rest 秒关: 常开会让炮永远打不响, 常关则盾等于没有.
   * 触发条件不是 对方开炮 这种看不见的事件, 而是 对方车头正指向我 ——
   * 炮装在车身上, 车头指向就是炮口指向.
   */
  _updateShield(dt, sp, tp) {
    const A = CONFIG.ai;
    const S = A.shield;
    this.shieldUp = false;
    if (!this.shieldUsable || !this.shieldSlot) return false;

    const slot = this.shieldSlot;
    const blocks = this.self.parts && this.self.parts.blocks;
    const part = blocks && blocks[slot.block];
    const alive = !!part && !part.dead && !part.detached;
    const usable =
      slot.enabled !== false && alive && !slot.overheated &&
      slot.ammo > Math.max(0, S.energyFloor);

    if (!usable) {
      this.shieldHold = 0;
      return false;
    }

    if (this.shieldHold > 0) {
      this.shieldHold = Math.max(0, this.shieldHold - dt);
      if (this.shieldHold > 0) {
        this.shieldUp = true;
        this._lightShield();
        return true;
      }
      /* 窗口结束: 留一段纯火力时间, 让炮闩真的能打开 */
      this.shieldRest = S.rest;
    }

    if (this.shieldRest > 0) {
      this.shieldRest = Math.max(0, this.shieldRest - dt);
      return false;
    }

    if (!this._threatened(sp, tp) && this.hurtTimer <= 0) return false;

    const hp = this.self.rider && this.self.rider.maxHp > 0
      ? this.self.rider.hp / this.self.rider.maxHp
      : 1;
    this.shieldHold = hp < S.lowHp ? S.holdLow : S.hold;
    this.shieldUp = true;
    this._lightShield();
    return true;
  }

  _lightShield() {
    for (const e of this.shieldEngines) {
      if (e >= 0 && e < this.input.engines.length) this.input.engines[e] = true;
    }
  }

  /*
   * 值不值得撑盾.
   *
   * 目标车头与 目标→自己 这条线的夹角小于 threatAngle, 就算 正在瞄我.
   * 目标没有伤害武器时, 只要它进到候选距离内就撑盾 —— 盾车要靠撞,
   * 不能因为对方是木桩就永远不开盾.
   */
  _threatened(sp, tp) {
    const S = CONFIG.ai.shield;
    if (!this.target || !this.target.rider || !this.target.rider.alive) return false;
    const rel = Math.hypot(sp.x - tp.x, sp.z - tp.z);
    if (this.attackSlots.length === 0) return rel < S.threatRange * 1.4;
    if (rel < S.closeRange) return true;

    const tSlots = (this.target.weapon && this.target.weapon.slots) || [];
    let reach = 0;
    for (const s of tSlots) {
      const def = WEAPONS[s.weapon];
      if (!def || def.key === 'smoke' || def.key === 'shield') continue;
      reach = Math.max(reach, def.range || 0);
    }
    const maxDist = Math.max(S.threatRange, reach * 1.15);
    if (rel > maxDist) return false;

    const targetYaw = yawOf(this.target.chassis.rotation());
    const bearing = Math.atan2(sp.x - tp.x, sp.z - tp.z);
    return Math.abs(wrapPi(bearing - targetYaw)) < S.threatAngle;
  }

  /*
   * 撞击回调. 由上层在收到撞击事件后调用, 让 AI 知道该拉开距离了.
   * 不直接读物理事件, 是为了让控制器只依赖被注入的信息.
   */
  notifyImpact() {
    if (this.backoff <= 0 && this.escape <= 0) {
      this.backoff = this.personality.backoff;
    }
  }

  /*
   * 被炮弹打中. 脱离时间比撞车短, 否则挨几发就会一路倒退到底.
   */
  notifyHit() {
    if (this.backoff <= 0 && this.escape <= 0) {
      this.backoff = CONFIG.ai.hurtBackoff;
    }
    /* 挨打之后的几帧无条件撑盾: 这是 AI 唯一能直接观测到的 正在被打 信号 */
    this.hurtTimer = Math.max(this.hurtTimer, 1.4);
  }

  /*
   * 用位移而不是瞬时速度判定卡死: 顶住障碍时速度会抖, 但位移不会增长.
   */
  _trackStall(dt, sp, throttle) {
    this.sampleTimer += dt;
    if (this.sampleTimer < 0.6) return;
    const window = this.sampleTimer;
    this.sampleTimer = 0;

    if (!this.lastPos) {
      this.lastPos = { x: sp.x, z: sp.z };
      return;
    }

    const moved = Math.hypot(sp.x - this.lastPos.x, sp.z - this.lastPos.z);
    this.lastPos = { x: sp.x, z: sp.z };

    if (throttle > 0.5 && moved < 0.5) this.stallTime += window;
    else this.stallTime = 0;
  }
}

/*
 * 一门炮的瞄准解.
 *
 * 输入 目标原点 (车体中心, 不是脚底) 与目标速度, 输出:
 * - dist  炮口到 提前量之后的目标 的水平距离
 * - err   炮口朝向与该目标的夹角
 * - miss  横向脱靶米数 = |err| × dist, 开火门限按这个数判
 * - elev  让弹道落在目标高度上的仰角
 *
 * 提前量与仰角是互相耦合的: 仰角决定飞行时间, 飞行时间决定提前量,
 * 提前量又改变水平距离. 迭代三次足够收敛 (弹速最低的炸弹炮也是
 * 三次之内就到毫米级), 再多算只是浪费帧.
 *
 * 连续武器 (激光 / 烟雾) 没有弹速与重力, 飞行时间取零, 直接瞄当前位置.
 */
function solveSlotAim(car, slot, def, tp, tv, aimY, yaw, out) {
  const m = gunMuzzle(car, slot.block, out);
  const v = def.speed || 0;
  const g = def.gravity || 0;
  const drop = CONFIG.weapons.aimDrop || 0;
  const cap = elevCapOf(def);

  let px = tp.x;
  let pz = tp.z;
  let dist = Math.hypot(px - m.x, pz - m.z) || 1e-6;
  let elev = 0;

  if (v > 0) {
    let tof = dist / v;
    for (let k = 0; k < 3; k++) {
      px = tp.x + tv.x * tof;
      pz = tp.z + tv.z * tof;
      dist = Math.hypot(px - m.x, pz - m.z) || 1e-6;
      const tan = solveLaunchTan(g, v, dist, aimY - m.y);
      if (tan === null) return null;
      elev = Math.atan(tan + drop);
      if (Math.abs(elev) > cap) return null;
      const cos = 1 / Math.sqrt(1 + tan * tan);
      tof = dist / (v * cos);
    }
  }

  const err = wrapPi(Math.atan2(px - m.x, pz - m.z) - (yaw - (slot.rot || 0) * Math.PI / 2));
  return { dist, err, miss: Math.abs(err) * dist, elev: g > 0 ? elev : 0 };
}

/*
 * 反解抛射角的正切.
 *
 * 弹丸以速度 v 飞出, 水平走 dist, 高度差 dy, 竖直加速度 g.
 * 低伸弹道解 (根号前取负) 就是 直接打过去 的那条; 高抛解只在超近距离
 * 越过己方掩体时才有意义, AI 不用.
 *
 * 判别式小于零说明这个目标超出了这门炮的弹道能力, 返回 null ——
 * 调用方据此不开火, 而不是硬打一发必然落地的炮弹.
 */
function solveLaunchTan(g, v, dist, dy) {
  if (!(v > 0) || !(dist > 0)) return null;
  if (!(g > 0)) return 0;
  const v2 = v * v;
  const disc = v2 * v2 - g * (g * dist * dist + 2 * dy * v2);
  if (!(disc >= 0)) return null;
  return (v2 - Math.sqrt(disc)) / (g * dist);
}

export function upOf(q) {
  return 1 - 2 * (q.x * q.x + q.z * q.z);
}

export function yawOf(q) {
  return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
}

/* 把角度归一化到 -PI..PI, 瞄准误差必须用它, 否则跨过正负一百八十度会跳变 */
export function wrapPi(a) {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
