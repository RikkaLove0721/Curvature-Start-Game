/* @file src/powertrain.js | 引擎/油箱/转向的存活账本与油量 | 见 .agents/MAP.md */
/*
 * 动力系统: 引擎, 油量, 转向能力.
 *
 * 这一层只读零件账本, 不改物理状态, 也不引用物理引擎,
 * 因此可以在 node 里直接对 装几个引擎能跑多快, 油够不够烧 这类问题做数值验收.
 *
 * 三条规则:
 * 一, 驱动力总量只由 活着的引擎 决定, 引擎被打掉就真的变慢;
 * 二, 油量上限只由 活着的油箱 决定, 油桶被打掉上限立刻下降;
 * 三, 转向角只由 活着的转向轮 决定, 转向轮全掉就再也拐不了弯.
 * 三条都是 组件即能力, 不存在 缺件但靠某张表补回来 的后门.
 */
import { CONFIG } from './config.js';
import { WEAPON_FOR_SLOT, emptyWeaponCount } from './guns.js';

/* 存活且仍连在车身上的某类方块数 */
export function countLive(car, slot) {
  if (!car || !car.parts) return 0;
  let n = 0;
  for (const p of car.parts.blocks) {
    if (p.slot !== slot || p.dead || p.detached) continue;
    n++;
  }
  return n;
}

export function enginesOf(car) {
  return countLive(car, 'engine');
}

export function tanksOf(car) {
  return countLive(car, 'tank');
}

/*
 * 活着的制油机数.
 *
 * 与油箱分开数: 油箱决定 上限, 制油机决定 恢复. 打掉油箱是 腿变短,
 * 打掉制油机是 再也补不回来 —— 两件事的后果完全不同, 于是不能共用一个计数.
 */
export function oilMakersOf(car) {
  if (!car) return 0;
  const extra = car.extraOilMakers || 0;
  return countLive(car, 'oilMaker') + extra;
}

/*
 * 存活炮数. 三种炮都算炮, 于是 打光所有武器 这条判定对
 * 三门混装的车与单炮车是同一句话.
 */
export function gunsOf(car) {
  if (!car || !car.parts) return 0;
  let n = 0;
  for (const p of car.parts.blocks) {
    if (p.dead || p.detached) continue;
    if (WEAPON_FOR_SLOT[p.slot]) n++;
  }
  return n;
}

/* 按弹种分开数, 用于 还剩几门穿甲炮 这类判定 */
export function weaponsOf(car) {
  const out = emptyWeaponCount();
  if (!car || !car.parts) return out;
  for (const p of car.parts.blocks) {
    if (p.dead || p.detached) continue;
    const w = WEAPON_FOR_SLOT[p.slot];
    if (w) out[w]++;
  }
  return out;
}

/*
 * 油量上限 = 基础 加 每个油箱一份.
 *
 * 预设车没有 油箱 这种方块, 于是给一个等效的 两桶油 基数,
 * 否则敌方 AI 会在一分钟内烧干, 变成一台停着的靶子.
 */
export function fuelCapacity(car) {
  const P = CONFIG.powertrain;
  const extra = car && car.extraTanks ? car.extraTanks : 0;
  return P.fuelBase + (tanksOf(car) + extra) * P.fuelPerTank;
}

export function createFuel(car) {
  const cap = fuelCapacity(car);
  return { value: cap, cap };
}

/*
 * 每个固定步推进一次油量.
 *
 * 消耗与 油门开度 和 车速 都相关: 原地空踩油门几乎不费油,
 * 顶着极速跑最费油. 恢复只来自 活着的制油机 —— 松油门不再回油,
 * 于是 油 是一份会用完的补给, 而不是一条 别一直踩着 的软约束.
 * 上限每步重算, 因为油箱随时可能被打掉.
 */
export function stepFuel(car, input, speed, dt) {
  const P = CONFIG.powertrain;
  const f = car.fuel;
  if (!f) return 0;

  const cap = fuelCapacity(car);
  f.cap = cap;
  if (f.value > cap) f.value = cap;

  const throttle = Math.abs(input && input.throttle ? input.throttle : 0);
  const burn = (P.burnBase + speed * P.burnPerSpeed) * throttle + P.idleBurn;
  const regen = oilMakersOf(car) * (car.oilRate ?? P.oilmakerRate);
  f.value = Math.max(0, Math.min(cap, f.value + (regen - burn) * dt));
  return f.value;
}

/*
 * 引擎还能不能供力.
 *
 * 曲率引擎重构之后, 引擎不再按台数叠加驱动力 (那会逼出 堆引擎 的最优解),
 * 改成一道 闸: 只要还有一台活的, 动力系统就是通的; 全毁就彻底不动.
 * 于是这个函数只剩 0 / 1 两个值 —— 但它仍然叫 factor,
 * 因为上层把它乘进 power 里的写法没有变.
 *
 * 电磁脉冲优先于一切: 熄火期间连 隐形引擎 的预设车也动不了.
 * 这一条必须放在 enginesInitial 判断之前, 否则手写预设车会对 EMP 免疫.
 *
 * 没有引擎方块的车 (手写预设车) 返回 1: 它们不需要 引擎 这个概念.
 */
export function engineFactor(car) {
  if (!car) return 1;
  if (car.empTimer > 0) return 0;
  if (!car.enginesInitial) return 1;
  return car.enginesAlive > 0 ? 1 : 0;
}

/* 油量系数: 最后十升按比例掉劲, 见底为 0, 于是 没油 有一个可以感觉到的过程 */
export function fuelFactor(car) {
  if (!car || !car.fuel) return 1;
  return Math.min(1, car.fuel.value / 10);
}

/* 转向能力: 转向轮全掉就是 0, 只掉一半仍然是满舵, 因为剩下那半能打到同样角度 */
export function steerFactor(car) {
  if (!car || !car.steerInitial) return 1;
  return car.steerAlive > 0 ? 1 : 0;
}

/*
 * 存活轮子的绝对数与缺失比例.
 *
 * 与 steerFactor 分开是有意的: 前者回答 还能不能拐弯, 这里回答
 * 还剩下几只脚. 掉两只转向轮时车仍能拐 (只要还有一只转向轮), 但车身
 * 已经在拖地, 速度必须掉下来 —— 两件事不该共用一个 0/1 开关.
 */
export function wheelStateOf(car) {
  const list = (car && car.parts && car.parts.wheels) || [];
  let alive = 0;
  for (const w of list) if (!w.dead) alive++;
  const total = list.length;
  return { alive, total, missing: total - alive, loss: total > 0 ? (total - alive) / total : 0 };
}

/*
 * 还能不能给油.
 *
 * 只剩一只轮子时不再出动力: 三个轮子掉两个的车, 现实中是趴在原地打转,
 * 而不是 用最后一只脚把两吨铁推到时速二十. 这一条比阻力更硬,
 * 因为它直接决定 AI 车会不会顶着残骸继续冲脸.
 */
export function canDrive(car) {
  const P = CONFIG.powertrain;
  const s = wheelStateOf(car);
  if (s.total === 0) return false;
  if (car && car.driveAlive === 0) return false;
  return s.alive >= (P.minWheelsToDrive ?? 2);
}


/*
 * 每步刷新一次组件存活快照. 伤害发生在任意时刻, 但控制只在这里读,
 * 于是 打掉一个轮子 到 手感变化 之间不会有一帧的错位.
 */
export function refreshComponents(car) {
  if (!car || !car.parts) return;
  car.enginesAlive = enginesOf(car);
  car.tanksAlive = tanksOf(car);
  car.gunsAlive = gunsOf(car);
  car.oilMakersAlive = oilMakersOf(car);

  /*
   * 制弹机的存活配对.
   *
   * 每门炮旁边还有几台 活着的 制弹机 —— 打掉制弹机那一块, 这台炮的补弹就慢下来;
   * 打掉炮本身, 附近的制弹机也跟着空转. 这里逐块数, 于是 补给 与 火力
   * 之间那条线是 组件即能力, 不是一个全局的开关.
   */
  if (car.weapon && car.weapon.slots) {
    const counts = new Map();
    for (const p of car.parts.blocks) {
      if (p.slot !== 'ammoMaker' || p.dead || p.detached) continue;
      const gi = p.pair;
      if (gi === undefined || gi < 0) continue;
      const gun = car.parts.blocks[gi];
      if (!gun || gun.dead || gun.detached) continue;
      counts.set(gi, (counts.get(gi) || 0) + 1);
    }
    for (const s of car.weapon.slots) {
      s.makers = (counts.get(s.block) || 0) + (car.makerBaseline || 0);
    }
  }

  /*
   * 每台引擎的存活快照.
   *
   * 打掉某一台引擎方块 = 这台引擎死了, 挂在它身上的炮与助推一起哑火;
   * block 为 -1 的隐形引擎 (手写预设车) 永远活着.
   * 这个数组就是 按键 与 火力 之间那道闸, 所以每步都要刷新.
   */
  if (car.engines && car.engines.length) {
    car.engineAlive = car.engines.map((e) => {
      if (e.block < 0) return true;
      const p = car.parts.blocks[e.block];
      return !!p && !p.dead && !p.detached;
    });
  }

  let steer = 0;
  let drive = 0;
  car.parts.wheels.forEach((p) => {
    if (p.dead) return;
    const w = car.spec.wheels[p.index];
    if (!w) return;
    if (w.steer) steer++;
    if (w.drive) drive++;
  });
  car.steerAlive = steer;
  car.driveAlive = drive;
}
