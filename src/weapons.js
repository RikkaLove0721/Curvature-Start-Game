/* @file src/weapons.js | 开火, 弹道, 命中与溅射, 弹道透镜 | 见 .agents/MAP.md */
/*
 * 武器与弹道.
 *
 * 弹丸不做成刚体. 刚体弹丸在高射速下会让求解器忙死在高速小物体上,
 * 而且要处理连续碰撞. 这里用 纯数据弹道 加 每步一次射线, 便宜且不会穿透.
 *
 * 命中判定分两层:
 * 射线打碰撞体, 得到方块级的命中;
 * 再单独对车轮做射线与球求交, 因为车轮是射线式悬挂, 根本没有碰撞体.
 * 两者取更近的那个, 于是 打轮胎 与 打车身 是两条真实存在的路径.
 */
import { CONFIG } from './config.js';
import { applyDamage, wheelProtect, riderProtect } from './damage.js';
import { breakPart } from './breakage.js';
import { gunsOf } from './powertrain.js';
import { pushEvent } from './events.js';
import { damageProp } from './obstacles.js';
import { WEAPONS, WEAPON_ORDER, lifeOf } from './guns.js';
import { stepHeat } from './heat.js';
import { emitSmoke } from './smoke.js';
/* 同队免伤的唯一判据. 伤害有六条入口, 但 谁能打谁 只有一个答案 */
import { sameSide } from './match.js';
import { nearestZombie, hurtZombie, zombieWorld, HORDE } from './horde.js';
import {
  damageRider,
  riderLocalPos,
  RIDER_HIT_RADIUS,
  RIDER_HEAD_OFFSET,
  RIDER_HEAD_RADIUS,
} from './rider.js';

export { breakPart, WEAPONS, WEAPON_ORDER };

/*
 * 入伤前的护盾折算.
 *
 * 只有轮胎吃车体完整度的保护: 一辆完整的车轮拱还在, 打轮胎要先把车拆开;
 * 车架打烂之后轮胎就露在外面, 一枪一个. 其余零件照旧, 于是
 * 打装甲 / 打炮 的手感与以前完全一样, 变的只有 打轮胎 这条路的定价.
 */
function shielded(car, slot, amount) {
  /* 模式给的防御倍率 (追猎的猎人): 所有部位一视同仁, 否则 打人减伤、打车不减 */
  const guard = (car && car.modeGuard) || 1;
  if (slot === 'wheel' || slot === 'track') return amount * wheelProtect(car) * guard;
  return amount * guard;
}

/*
 * 一门炮能不能打.
 * 炮是方块, 打掉那一块就等于拆掉这门炮, 只影响它自己这一条火力通道.
 */
function gunAlive(car, slot) {
  const blocks = car.parts && car.parts.blocks;
  if (!blocks) return false;
  const p = blocks[slot.block];
  return !!p && !p.dead && !p.detached;
}

/*
 * 开火.
 *
 * 每个炮位是一条独立的火力通道: 各自有弹药, 各自上膛, 各自积热.
 * 同一帧最多打出去一发, 于是多装一门炮带来的不是 一次齐射, 而是
 * 更密的节奏 —— 车上有两门炮时, 炮声会变成 咚咚 交替, 而不是一声巨响.
 *
 * 三种行为在同一个循环里分叉 (见 guns 表头):
 * - 单发 / 连发: 走冷却与弹夹, 一发一发地打;
 * - 持续 (激光 / 烟雾): 走 每秒能量 与 热量, 没有 发 这个概念.
 *
 * 热量的账对每一个炮位都要算, 包括这一帧没被按下的那些 ——
 * 否则 松开键 的那一刻它就永远停在满热上.
 */
export function updateWeapon(physics, car, input, dt) {
  const w = car.weapon;
  if (!w || !w.slots || w.slots.length === 0) return null;
  if (gunsOf(car) <= 0) return null;

  /* 计时推进对每一门炮都要做, 否则没轮到的那门冷却永远不走 */
  for (const slot of w.slots) {
    /* 光柱是 本帧 的临时数据, 每帧先清掉, 由下面真正开火的那一段重新写 */
    slot.beam = null;
    if (slot.reload > 0) {
      slot.reload = Math.max(0, slot.reload - dt);
      if (slot.reload === 0) slot.inMag = Math.min(slot.mag, slot.ammo);
      continue;
    }
    if (slot.cool > 0) slot.cool = Math.max(0, slot.cool - dt);
  }

  /*
   * 曲率态里炮闩锁死.
   *
   * 这一条是整个机制的取舍所在: 高机动 + 弹道偏折 换来 无法输出.
   * 于是它是一段 退出去、换个位置 的时间, 不是一段 边打边跑 的爆发.
   * 冷却与换弹仍然照常走 (在上面那段), 关闭火炮也照常 —— 不然退出曲率时
   * 会白得一次装填完成.
   */
  if (car.curve && car.curve.active) return null;

  /*
   * 护盾撑起来时不能开火.
   *
   * 规则上 护罩会吸收双方弹药, 于是自己打出去的弹也会被自己挡住;
   * 与其让它白白扣一份弹药再被吸收, 不如在这里直接关掉炮闩 ——
   * 玩家看到的仍然是 开盾的时候打不出炮, 但不会有 打了却没反应 的错觉.
   */
  if (car.shield && car.shield.active) return null;

  /*
   * 进水了就打不出去.
   *
   * 炮口在水面以下时, 火药气体没有地方去 —— 这一条不只是手感,
   * 它决定了 掉进海里 是真的失去还手能力, 而不是 躲在水里对射.
   * 冷饭与换弹照常推进: 浮出水面之后不该白得一次装填完成.
   */
  if (car.submerged) return null;

  for (const slot of w.slots) {
    const def = WEAPONS[slot.weapon];
    if (!def) continue;
    /* 护盾不是 开火, 是 状态: 它由 stepShield 单独推进, 见下面 */
    if (def.continuous && def.key === 'shield') continue;

    /*
     * 玩家关掉的炮不开火.
     *
     * 只拦 工作, 不拦上面的 冷却 / 换弹 / 散热 推进: 关掉一门炮再打开时,
     * 它应该接着原本的节奏走, 而不是从零开始上膛 ——
     * 否则 切炮 就成了一个免费的装填取消, 反而变成高级技巧.
     */
    const want =
      slot.enabled !== false &&
      triggered(car, input, slot.engine) &&
      gunAlive(car, slot) &&
      slot.ammo > 0;

    /*
     * 热量. firing 传的是 真的想工作, 于是 关掉的炮 / 没接线的炮 / 弹尽的炮
     * 都在散热, 而不是一边空转一边积热.
     */
    if (def.heat) {
      const h = stepHeat(
        { heat: slot.heat || 0, overheated: !!slot.overheated },
        want,
        dt,
        def.heat
      );
      slot.heat = h.heat;
      slot.overheated = h.overheated;
      /* 这一帧刚顶到满格: 立刻停手, 不再结算这一步的伤害 */
      if (h.justOverheated) continue;
    }

    if (!want || slot.overheated) continue;

    /* 持续武器: 按住就在工作, 扣的是每秒能量, 不管 发 */
    if (def.continuous) {
      workContinuous(physics, car, slot, def, dt);
      continue;
    }

    if (slot.reload > 0 || slot.cool > 0) continue;

    /*
     * 弹夹空了先换弹.
     * 换弹期间这门炮不出弹, 但别的炮照打 —— 这条差异是机枪与其他炮
     * 手感上最大的区别: 机枪的节奏是 哒哒哒哒 停 哒哒哒哒, 不是匀速.
     */
    if (slot.inMag <= 0) {
      slot.reload = def.reload;
      continue;
    }

    const shot = fireOne(physics, car, slot, def, input);
    if (shot) return shot;
  }

  return null;
}

/*
 * 持续武器的一次工作 (激光 / 烟雾).
 *
 * 两件事共用同一段骨架:
 * - 先扣能量, 扣不起就直接停 (这一步不会再有任何效果);
 * - 再按各自的节拍产生效果 (激光按 tick 结算伤害, 烟雾按 interval 丢雾团).
 *
 * 没有 冷却 与 弹夹: 它们由 热量 与 能量 两只旋钮管着, 再加一层冷却
 * 只会让 按住 这件事变得断断续续, 读不出 我一直按着.
 */
function workContinuous(physics, car, slot, def, dt) {
  const cost = (def.ammoPerSecond || 0) * dt;
  if (cost > 0) {
    if (slot.ammo < cost) {
      slot.ammo = 0;
      return;
    }
    slot.ammo -= cost;
  }

  if (def.key === 'laser') fireLaser(physics, car, slot, def, dt);
  else if (def.key === 'smoke') emitSmokeAt(physics, car, slot, def, dt);
}

/*
 * 激光: 一根会穿透的光柱.
 *
 * 它不发射弹丸, 于是 命中 这件事要在这一步自己算:
 * 1. 从炮口沿炮口方向打一条射线, 撞到地形或别的车就停在撞点;
 * 2. 把这条线段上所有活着零件都算进来 —— 这就是 穿透;
 * 3. 每 tick 秒结算一次伤害, 而不是每帧: 60 帧结算会变成 60 倍伤害.
 *
 * 光柱本身写进 slot.beam, 由渲染层画一根白柱; 物理层不留任何 mesh.
 */
function fireLaser(physics, car, slot, def, dt) {
  const from = gunMuzzle(car, slot.block, {});
  /* 激光不压枪口: 一根 26 米的光柱按 2% 下压会在 13 米处钻进地里 */
  const elev = slot.aiElev !== undefined && slot.aiElev !== null ? slot.aiElev : slot.elev || 0;
  const dir = aimDirRot(car, slot.rot || 0, {}, elev, elevCapOf(def), def.aimDrop);
  const maxLen = def.range;

  /* 地形 / 道具 / 敌车 都会挡住光柱: 取最近的那个交点作为光柱终点 */
  let len = maxLen;
  const ray = new physics.RAPIER.Ray(from, dir);
  const hit = physics.world.castRay(
    ray,
    maxLen,
    true,
    undefined,
    undefined,
    undefined,
    car.chassis
  );
  if (hit) len = Math.max(0.5, hit.timeOfImpact);

  slot.beam = {
    x: from.x,
    y: from.y,
    z: from.z,
    ex: from.x + dir.x * len,
    ey: from.y + dir.y * len,
    ez: from.z + dir.z * len,
    len,
  };

  slot.tickTimer = (slot.tickTimer || 0) + dt;
  if (slot.tickTimer < def.tick) return;
  slot.tickTimer -= def.tick;

  const r = (def.penRadius || 0.25) + 0.28;
  const v = { x: 0, y: 0, z: 0 };

  for (const target of physics.cars) {
    if (target === car) continue;
    /* 护盾挡光: 光柱打上去只扣能量, 不伤零件 */
    if (target.shield && target.shield.active && raySphere(
      from.x, from.y, from.z, dir.x, dir.y, dir.z,
      target.shield.x, target.shield.y, target.shield.z, target.shield.radius
    ) >= 0) {
      drainShield(physics, target, def.damage, { x: from.x, y: from.y, z: from.z }, { x: -dir.x, y: -dir.y, z: -dir.z });
      pushEvent(physics, {
        type: 'shield',
        def,
        point: { x: target.shield.x, y: target.shield.y, z: target.shield.z },
        normal: { x: -dir.x, y: -dir.y, z: -dir.z },
        car: target,
        part: null,
        damage: 0,
        destroyed: false,
        splash: false,
      });
      continue;
    }

    for (const part of target.parts.blocks) {
      if (part.dead || part.detached) continue;
      if (!part.local) continue;
      partCenter(target, part, v);
      if (pointSegDist(v, from, dir, len) > r) continue;
      const result = applyDamage(part, def.type, def.damage);
      noteDamage(target, result.damage, car);
      pushEvent(physics, {
        type: def.type,
        def,
        point: { x: v.x, y: v.y, z: v.z },
        normal: { x: -dir.x, y: -dir.y, z: -dir.z },
        car: target,
        part,
        damage: result.damage,
        destroyed: result.destroyed,
        splash: false,
      });
      if (result.destroyed) breakPart(physics, target, part);
    }

    for (const part of target.parts.wheels) {
      if (part.dead) continue;
      const c = wheelCenter(target, part.index, {});
      if (pointSegDist(c, from, dir, len) > r) continue;
      const result = applyDamage(part, def.type, def.damage);
      noteDamage(target, result.damage, car);
      pushEvent(physics, {
        type: def.type,
        def,
        point: c,
        normal: { x: -dir.x, y: -dir.y, z: -dir.z },
        car: target,
        part,
        damage: result.damage,
        destroyed: result.destroyed,
        splash: false,
      });
      if (result.destroyed) breakPart(physics, target, part);
    }
  }
}

/*
 * 烟雾: 按节拍在炮口前方丢一团雾.
 *
 * 雾团不跟着车走 —— 车开过去, 背后留下一条烟墙, 这才是烟雾器该有的用法.
 */
function emitSmokeAt(physics, car, slot, def, dt) {
  if (!physics.smoke) return;
  const S = CONFIG.smoke;
  slot.emitTimer = (slot.emitTimer || 0) + dt;
  if (slot.emitTimer < S.interval) return;
  slot.emitTimer -= S.interval;

  const from = gunMuzzle(car, slot.block, {});
  emitSmoke(physics.smoke, S, from.x, from.y + 0.2, from.z);
  /*
   * 这里刻意不投命中事件.
   *
   * 雾团是 环境 而不是 命中: 投 event 会让 applyHit 每 0.26 秒在车上
   * 打一片火星并响一声金属撞击 —— 一罐烟变成一挺没有子弹的机枪.
   * 表现层读 physics.smoke 就够了.
   */
}

/* 点到线段 (起点 + 单位方向 + 长度) 的距离 */
function pointSegDist(p, from, dir, len) {
  const px = p.x - from.x;
  const py = p.y - from.y;
  const pz = p.z - from.z;
  let t = px * dir.x + py * dir.y + pz * dir.z;
  t = Math.max(0, Math.min(len, t));
  return Math.hypot(px - dir.x * t, py - dir.y * t, pz - dir.z * t);
}


/*
 * 某台引擎键 现在是不是被按着.
 *
 * input.engines 是十个布尔 (Shift, 1..9), 下标就是引擎在表里的顺序.
 * 这是唯一的开火入口 —— 鼠标左键 与 KeyF 都不再算数.
 *
 * 为什么砍掉那条老路: 它让 引擎1 有两个键 (Shift 和左键), 而车库里的接线图
 * 只会写出 Shift. 玩家按着左键打不出炮时, 会以为是接线错了;
 * 反过来 在建造界面里左键是选中, 同一个键在两种模式里意思相反, 迟早出事.
 */
export function triggered(car, input, engineIndex) {
  if (engineIndex === undefined || engineIndex === null || engineIndex < 0) return false;
  if (!engineAlive(car, engineIndex)) return false;
  return !!(input.engines && input.engines[engineIndex]);
}

/*
 * 这一号引擎还在不在.
 *
 * 没有引擎表的车 (手写预设车) 一律当作 有 —— 它们本来就是 一台隐形引擎,
 * 不该因为没填引擎数组就全车哑火.
 *
 * 电磁脉冲生效期间 全部引擎失灵: 炮位与助推一起哑, 驱动力也归零
 * (后者在 powertrain.engineFactor 里). 这一条放在这里, 于是 熄火 这件事
 * 只有一个判据, 不会出现 炮还能打但车不能开 的半瘫状态.
 */
export function engineAlive(car, engineIndex) {
  if (!car) return false;
  if (car.empTimer > 0) return false;
  const list = car.engineAlive;
  if (!list || list.length === 0) return true;
  return !!list[engineIndex];
}

/* ---------- 电子护盾 ---------- */

/*
 * 护罩半径: 按车身包围球算, 再加一层边距.
 *
 * 用 所有方块到原点的最远距离 而不是 长宽高 来算, 于是 长车上是一个长椭球
 * 退化成的球 —— 它会把车头和车尾都罩住, 但不会在侧面留出一大块空气.
 * 算一次就缓存在车上: 车身结构在对局中不会变长变短.
 */
export function shieldRadius(car) {
  if (car._shieldR) return car._shieldR;
  const S = CONFIG.shield;
  let r = 1.1;
  const blocks = (car.spec && car.spec.blocks) || [];
  for (const b of blocks) {
    const half = Math.max(b.w || 0.5, b.h || 0.5, b.d || 0.5) * 0.5;
    const d = Math.hypot(b.x || 0, b.y || 0, b.z || 0) + half;
    if (d > r) r = d;
  }
  car._shieldR = r * S.radiusScale + S.radiusPad;
  return car._shieldR;
}

/*
 * 撑盾.
 *
 * 与开火同一层, 但它不是 打一发, 是 维持一个状态:
 * 按住 + 有能量 + 没锁死 → 罩子存在, 每帧扣能量并积热.
 *
 * 为什么要 每帧重算 而不是缓存在车上: 罩子的位置必须跟车走,
 * 而 车每帧都在动. 缓存的罩子会在车开出去三米之后还留在原地.
 */
export function stepShield(physics, car, input, dt) {
  car.shield = null;
  const w = car.weapon;
  if (!w || !w.slots) return;

  for (const slot of w.slots) {
    if (slot.weapon !== 'shield') continue;
    const def = WEAPONS.shield;
    const alive = gunAlive(car, slot);
    const want = slot.enabled !== false && alive && triggered(car, input, slot.engine) && slot.ammo > 0;

    const h = stepHeat(
      { heat: slot.heat || 0, overheated: !!slot.overheated },
      want,
      dt,
      def.heat
    );
    slot.heat = h.heat;
    slot.overheated = h.overheated;
    if (h.justOverheated || !want || slot.overheated) continue;

    slot.ammo = Math.max(0, slot.ammo - (def.ammoPerSecond || 0) * dt);
    if (slot.ammo <= 0) {
      /* 能量烧干: 直接锁死, 要等热量归零才能再撑 */
      slot.overheated = true;
      continue;
    }

    const t = car.chassis.translation();
    car.shield = {
      active: true,
      slot,
      radius: shieldRadius(car),
      x: t.x,
      y: t.y,
      z: t.z,
    };
    break;
  }
}

/*
 * 扣护盾能量.
 *
 * 伤害越高扣得越多: 一发炸弹炮能一下子打掉小半池, 一发机枪弹只是刮掉一层.
 * 能量归零时护罩立刻消失并锁死 —— 于是 破盾 是一个能被看见的时刻,
 * 而不是 看着还有一点点血 却怎么打都不破.
 */
export function drainShield(physics, car, damage, point, normal) {
  const s = car && car.shield;
  if (!s || !s.active) return 0;
  const S = CONFIG.shield;
  const cost = Math.max(1, damage * S.absorb);
  s.slot.ammo = Math.max(0, s.slot.ammo - cost);
  if (s.slot.ammo <= 0) {
    s.slot.overheated = true;
    car.shield = null;
    pushEvent(physics, {
      type: 'shieldBreak',
      def: WEAPONS.shield,
      point,
      normal,
      car,
      part: null,
      damage: 0,
      destroyed: false,
      splash: false,
    });
  }
  return cost;
}

function fireOne(physics, car, slot, def, input) {
  const from = gunMuzzle(car, slot.block, {});
  /* 弹道沿这门炮自己的朝向: 侧向炮打侧面, 与 车头指哪打哪 并不冲突,
   * 因为整车仍然一起转向, 转过的炮只是在车身上换了个朝向 */
  const elev = slot.aiElev !== undefined && slot.aiElev !== null ? slot.aiElev : slot.elev || 0;
  const dir = aimDirRot(car, slot.rot || 0, {}, elev, elevCapOf(def));

  /*
   * 散布.
   *
   * 每条弹道都带一点基础散布, 这是武器自己的性格: 机枪本来就该散, 穿甲弹不该.
   * AI 再额外叠一层 spread, 那一层由难度决定, 见 ai.js.
   * 玩家没有额外那层, 于是玩家的枪永远比同款 AI 稳.
   */
  const spread = (def.spread || 0) + (input.spread || 0);
  if (spread > 0) {
    dir.x += (Math.random() * 2 - 1) * spread;
    dir.y += (Math.random() * 2 - 1) * spread * 0.6;
    dir.z += (Math.random() * 2 - 1) * spread;
    const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
    dir.x /= len;
    dir.y /= len;
    dir.z /= len;
  }

  /*
   * 攻击力倍率.
   *
   * 大师档的人机打得更疼. 把倍率写进弹丸本身, 而不是在结算处回头查 车 的难度:
   * 弹丸可能飞过半个场地, 也可能在射手已经被打掉之后才落地,
   * 那时再去问 谁开的炮 已经不可靠了. 倍率跟着弹走, 命中就算谁头上.
   *
   * 两个额外的乘数:
   * - physics.modeGunScale 是这一局的枪械强度 (竞技模式整体压低, 见 rules.js)
   * - car.modeDamage 是模式给射手的临时强化 (追猎的猎人)
   * 两项都写进弹丸, 于是 弹道上换了谁开火 不影响这一发的定价.
   */
  const damageScale =
    ((car.spec && car.spec.damageScale) || 1) *
    (physics.modeGunScale || 1) *
    (car.modeDamage || 1);

  const shot = {
    id: physics.nextShotId++,
    owner: car,
    type: def.type,
    weapon: def.key,
    def,
    /* 写死伤害, 后面所有结算都读这一个数 */
    damage: def.damage * damageScale,
    damageScale,
    x: from.x,
    y: from.y,
    z: from.z,
    vx: dir.x * def.speed,
    vy: dir.y * def.speed,
    vz: dir.z * def.speed,
    /* 射程由武器数据给出, 生命期按初速反推, 于是 射程 是唯一的射程事实 */
    life: lifeOf(def),
  };

  physics.projectiles.push(shot);
  while (physics.projectiles.length > CONFIG.weapons.maxLive) physics.projectiles.shift();

  /*
   * 开火数在 发射 这一步记, 不在 命中 那一步记.
   * 命中率的分母必须是 真的打出去了几发, 否则 打空 的弹道不计数,
   * 一场乱扫下来命中率会显示成 100%.
   */
  if (car.stats) car.stats.shots++;

  slot.ammo = Math.max(0, slot.ammo - 1);
  if (slot.inMag !== Infinity) slot.inMag = Math.max(0, slot.inMag - 1);
  slot.cool = def.cooldown;

  /*
   * 后坐力.
   *
   * 冲量作用在炮口而不是质心, 于是重炮打出去时车头会明显地抬一下,
   * 而不是整台车平移. 机枪的后坐力小到几乎看不见, 但连发时会把车头顶住,
   * 这就是 压制 的手感来源.
   */
  const R = CONFIG.weapons.recoilScale * def.recoil;
  if (R > 0 && car.chassis.applyImpulseAtPoint) {
    car.chassis.applyImpulseAtPoint(
      { x: -dir.x * R, y: -dir.y * R * 0.45, z: -dir.z * R },
      from,
      true
    );
  }

  return shot;
}

/*
 * 某一门炮的炮口世界坐标.
 * 每一种炮的 3D 模型都把炮管末端对到 方块中心 + 朝向 × (d/2 + 0.32),
 * 差一点就会出现 火光从炮管里面冒出来 或者 火光飘在管子前面.
 * 朝向是车身本地的: 转过 90 度的炮, 炮口在车身侧面.
 */
function gunMuzzle(car, index, out) {
  const b = car.spec.blocks[index];
  if (!b) return muzzleWorld(car, out);
  const rot = b.rot || 0;
  const reach = b.d / 2 + 0.32;
  let lx = 0;
  let lz = reach;
  if (rot === 1) { lx = -reach; lz = 0; }
  else if (rot === 2) { lz = -reach; }
  else if (rot === 3) { lx = reach; lz = 0; }
  const q = car.chassis.rotation();
  const t = car.chassis.translation();
  rotateVec(q, b.x + lx, b.y + 0.06, b.z + lz, out);
  out.x += t.x;
  out.y += t.y;
  out.z += t.z;
  return out;
}

/* 车的炮口. AI 用它算瞄准, 于是 AI 永远瞄的是 最靠前那门炮 */
export { gunMuzzle };

/*
 * 推进所有弹丸. 每颗弹丸用 上一位置到当前位置 的线段做射线,
 * 所以速度再快也不会穿过去.
 */
export function stepProjectiles(physics, dt) {
  const list = physics.projectiles;
  if (list.length === 0) return;

  const RAPIER = physics.RAPIER;

  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i];
    if (!p.def) {
      list.splice(i, 1);
      continue;
    }

    p.life -= dt;
    if (p.life <= 0) {
      list.splice(i, 1);
      continue;
    }

    p.vy -= p.def.gravity * dt;
    /* 曲率透镜: 在推进之前扭一下速度, 于是本步的射线就已经是弯的 */
    applyCurvatureLens(physics, p, dt);
    const px = p.x;
    const py = p.y;
    const pz = p.z;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z += p.vz * dt;

    let dx = p.x - px;
    let dy = p.y - py;
    let dz = p.z - pz;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) continue;
    dx /= len;
    dy /= len;
    dz /= len;

    /*
     * 水面.
     *
     * 弹丸落到水面上就没了: 打进水里的炮弹不会继续在水下飞,
     * 更不会穿过海床打到另一边. 一颗弹只该属于一个介质.
     */
    if (physics.water && p.y < physics.water.level) {
      const gh = physics.terrain.heightAt(p.x, p.z);
      if (gh < physics.water.level - 0.05) {
        pushEvent(physics, {
          type: 'water',
          def: p.def,
          point: { x: p.x, y: physics.water.level + 0.04, z: p.z },
          normal: { x: 0, y: 1, z: 0 },
          car: null,
          part: null,
          damage: 0,
          destroyed: false,
          splash: true,
        });
        list.splice(i, 1);
        continue;
      }
    }

    /*
     * 护盾拦截.
     *
     * 必须在射线之前判: 罩子比车身外一层, 如果先打车身就已经穿进去了.
     * 判定用 这一段位移 与 罩球 求交, 于是 一秒飞一百二十米的弹 也不会漏.
     *
     * 罩子挡的是 所有 弹, 包括打出去的那台车自己的 —— 开盾的时候炮闩
     * 本来就被锁住了, 在飞的都是抬盾之前打出去的残弹, 它们被自己挡下来
     * 正好读成 罩子通电了.
     */
    let blockedByShield = false;
    for (const car of physics.cars) {
      const s = car.shield;
      if (!s || !s.active) continue;
      const toi = raySphere(px, py, pz, dx, dy, dz, s.x, s.y, s.z, s.radius);
      if (toi < 0 || toi > len) continue;
      const point = { x: px + dx * toi, y: py + dy * toi, z: pz + dz * toi };
      drainShield(physics, car, p.def.damage || 1, point, { x: -dx, y: -dy, z: -dz });
      pushEvent(physics, {
        type: 'shield',
        def: p.def,
        point,
        normal: { x: -dx, y: -dy, z: -dz },
        car,
        part: null,
        damage: 0,
        destroyed: false,
        splash: false,
        shield: true,
      });
      blockedByShield = true;
      break;
    }
    if (blockedByShield) {
      list.splice(i, 1);
      continue;
    }

    const ray = new RAPIER.Ray({ x: px, y: py, z: pz }, { x: dx, y: dy, z: dz });
    const hit = physics.world.castRayAndGetNormal(
      ray,
      len,
      true,
      undefined,
      undefined,
      undefined,
      p.owner.chassis
    );

    let toi = hit ? hit.timeOfImpact : len;
    let target = null;
    let part = null;
    /* 木桶与车辆零件走同一张反查表, 这里靠这个字段分开 */
    let prop = null;
    /* 命中人: 与命中零件互斥, 命中人时 part 为 null */
    let riderHit = null;
    /* 命中丧尸: 又一条独立的命中通道, 与上面两条也互斥 */
    let zombieHit = null;

    if (hit) {
      const found = physics.partByCollider.get(hit.collider.handle);
      if (found) {
        if (found.prop) {
          prop = found.prop;
          part = found.part;
        } else {
          target = found.car;
          part = found.part;
        }
      }
    }


    /* 车轮没有碰撞体, 单独求交. 取更近的那个, 于是打轮胎确实打得中 */
    const wheel = nearestWheel(physics, px, py, pz, dx, dy, dz, toi, p.owner);
    if (wheel) {
      toi = wheel.toi;
      target = wheel.car;
      prop = null;
      part = wheel.car.parts.wheels[wheel.index];
    }

    /*
     * 打中座椅 = 打中坐在上面的人.
     *
     * 座椅那一格同时是 那把椅子 与 人的躯干: 人坐在格心里, 上半身正好填满
     * 这一格. 于是 一枚子弹打进来, 先撞上的永远是椅子方块的碰撞体 ——
     * 如果按 零件 结算, 人就永远躲在自己的座位后面, 看得见、打不着.
     *
     * 这一条把 命中座椅 改判成 命中人: 椅子本身不吃这一发 (它没有理由替人挡),
     * 人照常掉血. 装甲挡人 那条规则不受影响 —— 这里只认 slot 为 seat 的那一块.
     */
    if (!wheel && part && part.slot === 'seat' && target && target.rider && target.rider.alive) {
      riderHit = { car: target, toi };
      part = null;
    }

    /*
     * 人也没有碰撞体 (他只是坐在椅子上), 同样单独求交.
     *
     * 这是打人唯一的路径. 不给人物加碰撞体是有意的:
     * 加了之后 车架挡住人 这件事就不成立了 —— 人会被自己的车挡住,
     * 于是 从敞开的驾驶舱一枪打倒对方驾驶员 这个最精彩的击杀就不存在了.
     * 现在车架是真的挡人 (方块有碰撞体), 人是真的裸在外面.
     */
    const rider = nearestRider(physics, px, py, pz, dx, dy, dz, toi, p.owner);
    if (rider) {
      toi = rider.toi;
      target = rider.car;
      prop = null;
      part = null;
      /* 打到人就不再走 零件 那条路, 由下面单独结算 */
      riderHit = rider;
    }

    /* 打空: 什么都没碰到, 继续飞. 只剩生命期在管它什么时候消失 */
    /*
     * 丧尸是 没有碰撞体的目标: 单独求一次交.
     * 与车轮 / 人同一个做法, 取更近的那个, 于是 子弹先打到挡在车前的丧尸.
     */
    const z = physics.horde
      ? nearestZombie(physics.horde, physics.cars, px, py, pz, dx, dy, dz, toi)
      : null;
    if (z) {
      toi = z.toi;
      target = null;
      prop = null;
      part = null;
      riderHit = null;
      zombieHit = z.zombie;
    }

    if (!hit && !wheel && !riderHit && !zombieHit) continue;

    const point = { x: px + dx * toi, y: py + dy * toi, z: pz + dz * toi };
    const normal = zombieHit
      ? { x: -dx, y: -dy, z: -dz }
      : hit && !wheel
        ? hit.normal
        : { x: -dx, y: -dy, z: -dz };

    /*
     * 电磁脉冲.
     *
     * 只要打中那台车 (零件或人都算), 就把它的所有引擎熄掉两秒.
     * 结算放在 命中定位之后 伤害之前: 熄火是这一发的主要效果,
     * 那几点伤害只是附带的.
     */
    if (p.def.empSeconds && target) {
      target.empTimer = Math.max(target.empTimer || 0, p.def.empSeconds);
      pushEvent(physics, {
        type: 'emp',
        def: p.def,
        point,
        normal,
        car: target,
        part: null,
        damage: 0,
        destroyed: false,
        splash: false,
      });
    }

    if (zombieHit) {
      /*
       * 打丧尸.
       *
       * 伤害按这一发的直击值算, 不折扣: 丧尸没有装甲也没有人体护盾,
       * 一枪就是那一枪. 打死之后由 horde 发 kill 事件, 主循环据此加分补油.
       */
      const dmg = p.damage ?? p.def.damage;
      hurtZombie(physics.horde, zombieHit, dmg, p.owner ? p.owner.seatIndex : -1);
      pushEvent(physics, {
        type: p.def.type,
        def: p.def,
        point,
        normal,
        car: null,
        part: null,
        damage: dmg,
        destroyed: zombieHit.state === 'dead',
        splash: false,
        zombie: true,
      });
      if (p.def.splash) doSplash(physics, point, p.def, p.owner, p.damageScale);
    } else if (prop) {
      /*
       * 打木桶. 摧毁时由 breakProp 自己推一条 wood 事件, 这里只补未摧毁的那一条,
       * 否则同一个桶会在一帧里被表现层处理两次.
       */
      const result = damageProp(physics, prop, p.def.type, p.damage ?? p.def.damage);
      if (!result.destroyed) {
        pushEvent(physics, {
          type: p.def.type,
          def: p.def,
          point,
          normal,
          car: null,
          part: prop.part,
          prop,
          damage: result.damage,
          destroyed: false,
          splash: false,
        });
      }
      if (p.def.splash) doSplash(physics, point, p.def, p.owner, p.damageScale);
    } else if (riderHit) {
      /*
       * 打中驾驶员.
       *
       * 人的伤害走自己的通道, 不进零件账本: 他不是零件, 没有 被打掉 这个状态,
       * 只有 活着 与 倒下. 命中后照样吃溅射 —— 一颗爆破弹正中驾驶舱,
       * 人不该因为 溅射只算零件 就毫发无伤.
       */
      applyRiderHit(physics, riderHit.car, p.def, p.damage ?? p.def.damage, point, normal, p.owner);
      if (p.def.splash) doSplash(physics, point, p.def, p.owner, p.damageScale);
    } else if (target && part) {
      /*
       * 同队: 炮弹打上去了, 但只留一下火星.
       *
       * 不为队友单独做一套 穿过 的判定 —— 子弹本来就不该穿过一台实车,
       * 而 掉血 这件事在 谁能打谁 那一层已经被拦掉了. 这里只把 扣血 / 击退 /
       * 溅射 三样一起跳过, 伤害事件照发 (damage 0), 表现层仍然有 打中了 的一下.
       */
      const friendly = sameSide(physics.match, p.owner, target);
      if (!friendly) {
        /*
         * 击退. 冲量按 弹速 与 弹重(以 knock 表示) 换算, 打在哪儿就推哪儿,
         * 于是擦到车尾会把车推得转过去, 正中车头才会把整台车顶退.
         * 这件事必须在扣血之前做: 打掉的那一块已经没有碰撞体了,
         * 冲量要落在还连着的车身上.
         */
        knockCar(target, p.def, dx, dy, dz, point);
      }

      const result = friendly
        ? { damage: 0, destroyed: false }
        : applyDamage(part, p.def.type, shielded(target, part.slot, p.damage ?? p.def.damage));
      if (!friendly) noteDamage(target, result.damage, p.owner);
      pushEvent(physics, {
        type: p.def.type,
        def: p.def,
        point,
        normal,
        car: target,
        part,
        damage: result.damage,
        destroyed: result.destroyed,
        splash: false,
      });
      if (result.destroyed) breakPart(physics, target, part);
      if (p.def.splash && !friendly) doSplash(physics, point, p.def, p.owner, p.damageScale);
    } else {
      /*
       * 打在地上: 有火星没有直击伤害.
       * 但带溅射的弹种要在这一刻结算 —— 炸弹炮打偏落在车边,
       * 靠的就是这一下把轮胎掀掉; 少了它, 炸弹炮就只剩 砸出一个坑.
       */
      pushEvent(physics, {
        type: p.def.type,
        def: p.def,
        point,
        normal,
        car: null,
        part: null,
        damage: 0,
        destroyed: false,
        splash: false,
      });
      if (p.def.splash) doSplash(physics, point, p.def, p.owner, p.damageScale);
    }

    list.splice(i, 1);
  }
}

/*
 * 记一笔对局统计.
 *
 * 统计不是 账本, 它只服务结算页上的三行数字, 所以规则从简:
 * - 直击命中 (hit) 才给命中数 +1. 溅射命中不重复计命中,
 *   否则一发爆破弹炸到六块零件, 命中数会凭空跳到 7, 命中率破 100%;
 * - 伤害两边都记: 打的人 +dealt, 挨的人 +taken. 溅射也算伤害,
 *   因为它确确实实扣了血 —— 统计的是 造成了多少伤害, 不是 打了几发.
 */
function noteDamage(car, amount, owner, opt) {
  const hit = !opt || opt.hit !== false;
  if (owner && owner.stats) {
    if (hit) owner.stats.hits++;
    if (amount > 0) owner.stats.dealt += amount;
  }
  if (car && car.stats && amount > 0) {
    car.stats.taken += amount;
    /*
     * 击杀归属.
     *
     * 只记 最近一次造成伤害的人. 被打倒的那一刻, 规则机读这个座位号
     * 给击杀分; 没有它, 歼灭战里谁打死的就只能算 自然死亡.
     */
    if (owner && owner.seatIndex !== undefined) car.lastHitBy = owner.seatIndex;
  }
}

/*
 * 击退.
 *
 * 冲量 = 弹种基数 × 当前弹速 / 初速 × 全局倍率.
 * 除以初速是为了让 弹丸飞了一半之后 减弱: 越远的命中推得越轻.
 *
 * 竖直分量默认压到三成, 否则一发爆破弹就能把一吨的车掀起来.
 * 气炮是唯一的例外: 它自己给 knockLift (大于 1), 于是它真的能把轻车吹翻 ——
 * 冲量是固定的, 轻车吃到的加速度更大, 这一条由物理自己完成, 不需要
 * 在这里按质量再写一次分支.
 */
function knockCar(car, def, dx, dy, dz, point) {
  if (!def || !def.knock || !car.chassis.applyImpulseAtPoint) return;
  const k = CONFIG.weapons.knockScale * def.knock;
  if (k <= 0) return;
  /*
   * 竖直分量. 默认是三成的 掠射角, 于是普通炮弹只会把车顶退;
   * 气炮给一个直接的比例 (0.55), 于是它真的把轻车抬起来翻过去.
   */
  const lift =
    def.knockLift === undefined
      ? Math.max(0.05, dy) * 0.3
      : def.knockLift;
  car.chassis.applyImpulseAtPoint(
    {
      x: dx * k,
      y: lift * k,
      z: dz * k,
    },
    point,
    true
  );
}

/*
 * 曲率透镜.
 *
 * 曲率态的车在周围一小圈里把空间拧弯, 掠过的弹丸会顺着弯的那一侧滑开.
 * 实现上只做一件事: 给弹丸加一份 切向 加速度 (垂直于 车→弹 的连线),
 * 于是弹道绕着车拐了一下, 原来的瞄准点就落空了.
 *
 * 四条细节:
 * - 只在内圈 (lensRadius 的 3/4) 生效. 让 十米外飞过 的弹也拐弯,
 *   等于告诉玩家 这游戏的弹道不可信; 只有 本来要打中你 的那几发才该被扭开.
 * - 切向, 不是径向向外. 径向会把弹推开但方向不变, 看起来像一阵风;
 *   切向才会让弹 划过去, 那才像光在引力场里拐弯.
 * - 自己的弹只扭一半. 曲率态不能开火, 在飞的都是开火前打出去的残弹;
 *   全扭的话 一开曲率 自己的弹就全飘, 玩家会觉得 是我把炮弹弄丢了.
 * - 用固定步长算, 与帧率无关: 每步加的是 加速度 × dt, 与其它积分同源.
 */
function applyCurvatureLens(physics, p, dt) {
  const C = CONFIG.curve;
  if (!C || !C.lensRadius) return;

  for (const car of physics.cars) {
    if (!car.curve || !car.curve.active) continue;

    const t = car.chassis.translation();
    const rx = p.x - t.x;
    const rz = p.z - t.z;
    const d = Math.hypot(rx, rz);
    const inner = C.lensRadius * C.lensInner;
    if (d > inner || d < 0.05) continue;

    /*
     * 权重不是 越靠近车心越强, 而是 进来就吃满, 只有最外圈一道软边.
     *
     * 第一版写成线性衰减 (1 - d/inner), 结果是 一发烧到车旁的弹
     * 只在离车两米内才吃到力 —— 而穿甲弹一秒飞一百二十米, 那点距离
     * 连一步都走不完. 实测偏折量 0.05 米, 等于没有.
     * 曲率场该在弹 进入它 的那一刻就开始拐它, 这才是 场 的行为.
     */
    const t01 = d / inner;
    const falloff = t01 < 0.75 ? 1 : (1 - t01) / 0.25;
    const scale = p.owner === car ? C.lensOwnScale : 1;

    /*
     * 切向 + 一点向外的径向.
     *
     * 只给切向的话, 弹会绕着车转圈 —— 角动量守恒, 它会一直留在场里,
     * 于是 曲率态 = 绝对免伤, 而且那颗弹会从别的方向绕回来.
     * 掺一点径向之后弹会被 甩出去, 场的作用有边界, 观感也才像 被推开 而不是 被抓住.
     */
    const a = C.lensAccel * falloff * scale * dt;
    const ax = rz / d;
    const az = -rx / d;
    p.vx += (ax + (rx / d) * C.lensRadial) * a;
    p.vz += (az + (rz / d) * C.lensRadial) * a;
  }
}

/*
 * 车上炸药桶的爆炸.
 *
 * 物理层在 breakPart 里只把 爆炸点 记进 physics.blasts, 这里把它兑现成
 * 一次真正的溅射结算. 三个决定:
 *
 * - owner 传 null: 这一炸不归任何人. 打爆它的人未必是 凶手 ——
 *   桶是被流弹点着的, 而这个位置恰好在那台车自己的车尾. 记给谁都会记错,
 *   于是谁都不记, 但伤害照算, 包括挂着桶的那台车自己.
 * - 复用 doSplash: 溅射要打零件、打轮子、打人、打木桶、推开整车五件事,
 *   再写一份必有一处漏. 炸药桶只是 一枚装在自己车上的炸弹炮炮弹.
 * - 再推一条 地面爆炸 事件: doSplash 产生的都是 零件被打中 的事件,
 *   桶在车尾炸开时车上未必有零件落在半径内 (比如挂在车外的一格),
 *   没有这条事件就会出现 炸了但什么都没有 的静默爆炸.
 */
export function stepBlasts(physics) {
  const list = physics.blasts;
  if (!list || list.length === 0) return 0;

  const X = CONFIG.explosive;
  let n = 0;
  for (const b of list) {
    /*
     * def 必须每炸一次建一份: selfCar 是 挂着这只桶的那台车,
     * 同一帧里两台车各有一只桶被点着时, 共用一个 def 会让自伤折扣落错车.
     */
    const def = {
      type: 'he',
      name: '炸药桶',
      damage: X.splash,
      splash: X.splash,
      splashRadius: X.splashRadius,
      splashFalloff: X.splashFalloff,
      knock: X.knock,
      shake: X.shake,
      fxSize: X.fxSize,
      fxLife: 0.5,
      /* 挂桶的那台车吃自伤折扣, 其余车全额 —— 见 doSplash 里的说明 */
      selfCar: b.car || null,
      selfScale: X.selfScale,
    };

    doSplash(physics, b.point, def, null);
    pushEvent(physics, {
      type: 'he',
      def,
      point: b.point,
      normal: { x: 0, y: 1, z: 0 },
      car: null,
      blast: true,
    });
    n++;
  }
  list.length = 0;
  return n;
}

/*
 * 溅射. 同一辆车的所有零件都参与, 包括已经贴着爆炸点的其他零件,
 * 但已经摧毁的零件不再吃伤害, 由其内部判断.
 *
 * damageScale 是射手的攻击力倍率: 直击那一套已经乘过, 溅射同样要乘,
 * 否则 大师档的炸弹炮 变成 直击很疼、炸开却和平常一样.
 */
function doSplash(physics, point, def, owner, damageScale = 1) {
  const r = def.splashRadius;
  const v = { x: 0, y: 0, z: 0 };
  const amp = damageScale || 1;

  for (const car of physics.cars) {
    if (car === owner) continue;
    /* 同队不吃溅射: 一发炸弹落在队友脚边, 他也不该掉血 */
    if (sameSide(physics.match, owner, car)) continue;

    /*
     * 自伤折扣.     *
     * 默认 1, 只有 炸药桶 会把自己的车填进 def.selfCar 并给一个小于 1 的值.
     * 不为这类爆炸单写一条路径, 是为了让 打人 / 打轮子 / 伤驾驶员 / 推车
     * 这四件事仍然只有一份实现 —— 差别只在一个乘数.
     */
    const scale = def.selfCar === car ? (def.selfScale === undefined ? 1 : def.selfScale) : 1;

    /*
     * 爆炸的冲击波整体推一下车身, 每辆车只推一次.
     * 这是 炸弹炮 与 穿甲弹 体感上最大的区别: 前者是一团气把人推开,
     * 后者是一根针把人扎穿.
     */
    if (def.knock && car.chassis.applyImpulseAtPoint) {
      const t = car.chassis.translation();
      const dd = Math.hypot(t.x - point.x, t.y - point.y, t.z - point.z);
      if (dd <= r) {
        const fall = 1 - (dd / r) * def.splashFalloff;
        const k = CONFIG.weapons.knockScale * def.knock * 0.55 * fall * scale;
        let ax = t.x - point.x;
        let az = t.z - point.z;
        const len = Math.hypot(ax, az) || 1;
        ax /= len;
        az /= len;
        car.chassis.applyImpulseAtPoint(
          { x: ax * k, y: k * 0.22, z: az * k },
          point,
          true
        );
      }
    }

    for (const part of car.parts.blocks) {
      partCenter(car, part, v);
      const d = Math.hypot(v.x - point.x, v.y - point.y, v.z - point.z);
      if (d > r) continue;
      const falloff = 1 - (d / r) * def.splashFalloff;
      const result = applyDamage(part, def.type, shielded(car, part.slot, def.splash * falloff * scale * amp));
      if (result.damage <= 0) continue;
      noteDamage(car, result.damage, owner, { splash: true, hit: false });
      pushEvent(physics, {
        type: def.type,
        def,
        point: { x: v.x, y: v.y, z: v.z },
        normal: { x: 0, y: 1, z: 0 },
        car,
        part,
        damage: result.damage,
        destroyed: result.destroyed,
        splash: true,
      });
      if (result.destroyed) breakPart(physics, car, part);
    }

    for (const part of car.parts.wheels) {
      const c = wheelCenter(car, part.index, {});
      const d = Math.hypot(c.x - point.x, c.y - point.y, c.z - point.z);
      if (d > r) continue;
      const falloff = 1 - (d / r) * def.splashFalloff;
      const result = applyDamage(part, def.type, shielded(car, part.slot, def.splash * falloff * scale * amp));
      if (result.damage <= 0) continue;
      noteDamage(car, result.damage, owner, { splash: true, hit: false });
      pushEvent(physics, {
        type: def.type,
        def,
        point: c,
        normal: { x: 0, y: 1, z: 0 },
        car,
        part,
        damage: result.damage,
        destroyed: result.destroyed,
        splash: true,
      });
      if (result.destroyed) breakPart(physics, car, part);
    }

    /*
     * 溅射也伤人.
     *
     * 少了这一段, 一颗爆破弹正中敞开的驾驶舱, 人却毫发无伤 ——
     * 因为溅射原本只遍历零件, 而人不是零件. 这是这一版最容易漏的一处.
     *
     * 与直击一样, 不再问 座椅还在不在: 座椅被炸掉之后人还坐在残骸上,
     * 那就该继续吃伤害. 人什么时候算完, 由 车毁 那条规则决定.
     */
    const rider = car.rider;
    if (rider && rider.alive) {
      const rc = riderWorld(car, {});
      const dd = Math.hypot(rc.x - point.x, rc.y - point.y, rc.z - point.z);
      if (dd <= r) {
        const falloff = 1 - (dd / r) * def.splashFalloff;
        applyRiderHit(physics, car, def, def.splash * falloff * scale * amp, point, { x: 0, y: 1, z: 0 }, owner, {
          splash: true,
          hit: false,
        });
      }
    }
  }

  /*
   * 溅射也炸丧尸.
   *
   * 少了这一段, 一颗炸弹落在一群丧尸中间只会把地炸出一个坑 ——
   * 而 炮弹打丧尸 是 末日危机 里最主要的处理手段.
   */
  if (physics.horde) {
    for (const z of physics.horde.list) {
      if (z.state === 'dead') continue;
      const wz = zombieWorld(z, physics.cars, { x: 0, y: 0, z: 0 });
      const d = Math.hypot(wz.x - point.x, wz.y + HORDE.hitY - point.y, wz.z - point.z);
      if (d > r) continue;
      const falloff = 1 - (d / r) * def.splashFalloff;
      hurtZombie(physics.horde, z, def.splash * falloff * amp, owner ? owner.seatIndex : -1);
    }
  }

  /* 溅射对木桶同样有效: 一发爆破弹掀翻一圈桶, 是这个武器最好看的时候 */
  for (const prop of physics.props) {    if (prop.dead) continue;
    const t = prop.body.translation();
    const d = Math.hypot(t.x - point.x, t.y - point.y, t.z - point.z);
    if (d > r) continue;
    const falloff = 1 - (d / r) * def.splashFalloff;
    damageProp(physics, prop, def.type, def.splash * falloff * amp);
  }
}

/*
 * 人的受击体积.
 *
 * 与车轮同一套做法: 射线与球求交, 取最近的.
 * 差别是人有两个球 (躯干 + 头, 见 rider.js): 打得中胸口, 也打得中脑袋.
 *
 * 这里不再检查 座椅还在不在.
 *
 * 旧代码在座椅方块被打掉之后就把人从命中列表里剔掉, 理由是 人已经不在车上了.
 * 可根本没有 下车 这件事 —— 那个人还坐在原来的位置上飘着, 看得见、打不着,
 * 而胜负又只看 人还活着, 于是那一局就再也结束不了.
 * 人是不是该留在车上, 由 车毁 那条规则去管 (见 physics 的 wreckCar).
 */
function nearestRider(physics, ox, oy, oz, dx, dy, dz, limit, owner) {
  let best = null;
  for (const car of physics.cars) {
    if (car === owner) continue;
    /* 同队的驾驶员不是目标: 子弹从他身上穿过去, 打在后面的东西上 */
    if (sameSide(physics.match, owner, car)) continue;
    const r = car.rider;
    if (!r || !r.alive) continue;

    const c = riderWorld(car, {});
    const head = headWorld(car, c, {});
    const bodyToi = raySphere(ox, oy, oz, dx, dy, dz, c.x, c.y, c.z, RIDER_HIT_RADIUS);
    const headToi = raySphere(ox, oy, oz, dx, dy, dz, head.x, head.y, head.z, RIDER_HEAD_RADIUS);
    /* 两个球都算, 取更近的那个: 球心不同, 谁先被射线碰到就按谁算 */
    let toi = bodyToi;
    if (toi < 0 || (headToi >= 0 && headToi < toi)) toi = headToi;
    if (toi < 0 || toi > limit) continue;
    if (!best || toi < best.toi) best = { car, toi };
  }
  return best;
}

/* 头的世界坐标: 躯干球心沿车身本地 +Y 抬 RIDER_HEAD_OFFSET */
function headWorld(car, torso, out) {
  const q = car.chassis.rotation();
  rotateVec(q, 0, RIDER_HEAD_OFFSET, 0, out);
  out.x += torso.x;
  out.y += torso.y;
  out.z += torso.z;
  return out;
}

/* 人的世界坐标: 座位本地位置按车身旋转 */
function riderWorld(car, out) {
  const local = riderLocalPos(car.rider);
  const q = car.chassis.rotation();
  const t = car.chassis.translation();
  rotateVec(q, local.x, local.y, local.z, out);
  out.x += t.x;
  out.y += t.y;
  out.z += t.z;
  return out;
}

/*
 * 结算一次打人.
 *
 * 事件带上 rider: true, 表现层据此播 人被打中 而不是 零件被打中 的效果.
 * 致死时再推一条 riderDown 事件, 主循环看到它就知道该判负了.
 *
 * opt.hit 与 noteDamage 同一套口径: 只有直击才计命中数.
 * 溅射打到人同样要扣血、同样要进伤害, 但它不是 打中了这一发,
 * 否则一发爆破弹落在车边, 零件与人各记一次命中, 命中率立刻翻倍.
 */
function applyRiderHit(physics, car, def, amount, point, normal, owner, opt) {
  const r = car.rider;
  if (!r || !r.alive) return;
  /* 同队免伤: 打到队友身上只当 擦了一下, 一滴血都不掉 */
  if (sameSide(physics.match, owner, car)) return;

  /*
   * 人体护盾: 车越完整, 人越难被打到.
   * 折算放在这里而不是每个调用点, 于是 直击 / 溅射 / 爆炸桶 三条来源
   * 自动共用同一套定价, 不会有某一条忘了打折.
   */
  const result = damageRider(r, def.type, amount * riderProtect(car) * ((car && car.modeGuard) || 1), physics.clock || 0);
  if (result.damage <= 0) return;

  r.lastHit = { x: normal.x, y: normal.y, z: normal.z };

  /*
   * 打人也进统计.
   *
   * 人不是零件, 但他挨的伤害同样该出现在 造成了多少伤害 里 ——
   * 否则一场靠精准点射打赢的局, 结算页会显示 伤害 0, 玩家会以为统计坏了.
   */
  noteDamage(car, result.damage, owner, opt);

  pushEvent(physics, {
    type: def.type,
    def,
    point,
    normal,
    car,
    part: null,
    damage: result.damage,
    destroyed: false,
    splash: false,
    /* 打到人: 表现层用它区分 火花打铁 与 血花 */
    rider: true,
    killed: result.killed,
  });

  if (result.killed) {
    pushEvent(physics, {
      type: 'riderDown',
      def,
      point,
      normal,
      car,
      part: null,
      damage: 0,
      destroyed: false,
      splash: false,
      rider: true,
      killer: owner || null,
    });
  }
}

/*
 * 车轮的判定球.
 *
 * 半径按轮径逐只换算, 于是大轮 与 小轮 被打中的难度确实不同,
 * 而不是所有轮子共用一个 0.42 的魔法数字.
 */
function nearestWheel(physics, ox, oy, oz, dx, dy, dz, limit, owner) {
  let best = null;
  for (const car of physics.cars) {
    if (car === owner) continue;
    if (sameSide(physics.match, owner, car)) continue;
    for (const part of car.parts.wheels) {
      if (part.dead) continue;
      const c = wheelCenter(car, part.index, {});
      const w = car.spec.wheels[part.index];
      const r = (w.radius ?? car.spec.wheel.radius) * CONFIG.weapons.wheelHitScale;
      const toi = raySphere(ox, oy, oz, dx, dy, dz, c.x, c.y, c.z, r);
      if (toi < 0 || toi > limit) continue;
      if (!best || toi < best.toi) best = { car, index: part.index, toi };
    }
  }
  return best;
}

function raySphere(ox, oy, oz, dx, dy, dz, cx, cy, cz, r) {
  const ex = cx - ox;
  const ey = cy - oy;
  const ez = cz - oz;
  const t = ex * dx + ey * dy + ez * dz;
  if (t < 0) return -1;
  const d2 = ex * ex + ey * ey + ez * ez - t * t;
  const r2 = r * r;
  if (d2 > r2) return -1;
  return Math.max(0, t - Math.sqrt(r2 - d2));
}

export function wheelCenter(car, k, out) {
  const w = car.spec.wheels[k];
  const W = car.spec.wheel;
  const rest = w.suspensionRestLength ?? W.suspensionRestLength;
  const len = car.vehicle.wheelSuspensionLength(k);
  const sag = len === null || len === undefined ? rest : len;
  const q = car.chassis.rotation();
  const t = car.chassis.translation();
  rotateVec(q, w.x, (w.y === undefined ? W.hardPointY : w.y) - sag, w.z, out);
  out.x += t.x;
  out.y += t.y;
  out.z += t.z;
  return out;
}

function partCenter(car, part, out) {
  const q = car.chassis.rotation();
  const t = car.chassis.translation();
  rotateVec(q, part.local.x, part.local.y, part.local.z, out);
  out.x += t.x;
  out.y += t.y;
  out.z += t.z;
  return out;
}

export function muzzleWorld(car, out) {
  const m = car.spec.muzzle;
  const q = car.chassis.rotation();
  const t = car.chassis.translation();
  rotateVec(q, m.x, m.y, m.z, out);
  out.x += t.x;
  out.y += t.y;
  out.z += t.z;
  return out;
}

/* 炮口朝向: 车头方向加一点下压, 否则平射会从对方车顶飞过去 */
export function aimDir(car, out) {
  return aimDirRot(car, 0, out);
}

/*
 * 按炮位朝向取弹道. rot 是 90 度档位, 车身本地.
 * 下压量与正前炮一致: 转过的炮同样平射会飘, 同样需要这一点下压.
 */
/*
 * 这门炮允许的最大仰角.
 *
 * 高射炮的 45 度是基准而不是上限: 它的可调范围是 30 到 60 度,
 * 于是夹取的上界必须是 base + limit. 直接拿 limit 当上界的话,
 * 45 度的炮会被夹回 15 度 —— 模型是斜的, 弹道却是平的.
 */
export function elevCapOf(def) {
  const base = (def && def.elevBase) || 0;
  const lim =
    def && def.elevLimit !== undefined
      ? def.elevLimit
      : CONFIG.weapons.elevLimit ?? Math.PI / 12;
  return base + lim;
}

export function aimDirRot(car, rot, out, elev = 0, limit, dropOverride) {
  const q = car.chassis.rotation();
  const drop = dropOverride === undefined ? CONFIG.weapons.aimDrop : dropOverride;
  let lx = 0;
  let lz = 1;
  if (rot === 1) { lx = -1; lz = 0; }
  else if (rot === 2) { lz = -1; }
  else if (rot === 3) { lx = 1; lz = 0; }
  /*
   * 仰角.
   *
   * 用 tan 而不是 sin: 要的是 每前进一米抬高多少, 也就是斜率.
   * 上限逐门取: 普通炮是 CONFIG.weapons.elevLimit (15 度), 高射炮用自己的
   * 45 度基准再上下 15 度 —— 它本来就是一门 朝天打 的炮, 不该被焊死在地上.
   * 下压量仍然保留 —— 它是 炮口与瞄准线之间的固定修正, 与仰角叠加.
   */
  const cap = limit === undefined || limit === null ? CONFIG.weapons.elevLimit ?? Math.PI / 12 : limit;
  const rise = Math.tan(Math.max(-cap, Math.min(cap, elev))) - drop;
  rotateVec(q, lx, rise, lz, out);
  const len = Math.hypot(out.x, out.y, out.z) || 1;
  out.x /= len;
  out.y /= len;
  out.z /= len;
  return out;
}

/* 四元数旋转向量, 与 three 的 Vector3.applyQuaternion 同义, 免去引 three */
function rotateVec(q, x, y, z, out) {
  const ix = q.w * x + q.y * z - q.z * y;
  const iy = q.w * y + q.z * x - q.x * z;
  const iz = q.w * z + q.x * y - q.y * x;
  const iw = -q.x * x - q.y * y - q.z * z;
  out.x = ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y;
  out.y = iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z;
  out.z = iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x;
  return out;
}
