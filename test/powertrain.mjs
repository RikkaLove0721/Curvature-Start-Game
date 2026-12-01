/*
 * 动力系统的验收: 引擎 → 加速度, 油箱 → 油量, 转向轮 → 能不能拐.
 *
 * 这些都是 组件即能力 的规则, 所以每一项都从 拆掉组件 开始测, 而不是只看配置数字.
 * 运行: node test/powertrain.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { compile, starterBlueprint, placeCell, PARTS } from '../src/parts.js';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { breakPart } from '../src/breakage.js';
import { CONFIG } from '../src/config.js';
import {
  enginesOf,
  fuelCapacity,
  fuelFactor,
  steerFactor,
  tanksOf,
} from '../src/powertrain.js';

await RAPIER.init();

const DT = CONFIG.fixedDt;
const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };
const GO = { steer: 0, throttle: 1, brake: false, fire: false };
const problems = [];
const line = (s) => console.log(s);

const speed = (car) => {
  const v = car.chassis.linvel();
  return Math.hypot(v.x, v.z);
};

/* ---------- A. 动力轮决定驱动力, 引擎数量不再影响 ---------- */
{
  const one = compile(starterBlueprint(), { id: 'player' });
  const bpTwo = starterBlueprint();
  placeCell(bpTwo, 1, 1, -2, 'engine');
  const two = compile(bpTwo, { id: 'player' });

  /* 再加一对大号动力轮: 数量与尺寸都变了 */
  const bpBig = starterBlueprint();
  placeCell(bpBig, 2, 0, -3, 'drive', 0, 'l');
  placeCell(bpBig, -2, 0, -3, 'drive', 0, 'l');
  const big = compile(bpBig, { id: 'player' });

  const forceOf = (s) => s.drive.forcePerWheel * s.wheels.filter((w) => w.drive).length;

  line('=== A. 动力轮与驱动力 ===');
  line(`  起始车(两小轮) 总力 ${forceOf(one).toFixed(0)} N  极速 ${one.drive.maxSpeed.toFixed(1)}`);
  line(`  三台引擎 总力 ${forceOf(two).toFixed(0)} N  极速 ${two.drive.maxSpeed.toFixed(1)}`);
  line(`  换上大轮 总力 ${forceOf(big).toFixed(0)} N  极速 ${big.drive.maxSpeed.toFixed(1)}`);

  /*
   * 这三条就是 引擎重构 的核心:
   * 引擎只当闸与按键总线, 真正给力的是轮子 —— 数量越多总力越大, 尺寸越大越快.
   */
  if (Math.abs(forceOf(two) - forceOf(one)) > 1) problems.push('加引擎之后总驱动力变了');
  if (!(forceOf(big) > forceOf(one) * 1.3)) problems.push('换大轮没有明显提高驱动力');
  if (!(big.drive.maxSpeed > one.drive.maxSpeed)) problems.push('大轮没有提高极速');
  if (one.engines.length !== 1 || two.engines.length !== 2) problems.push('引擎表数量不对');
}

/* ---------- B. 油箱数量决定油量上限 ---------- */
{
  const one = compile(starterBlueprint(), { id: 'player' });
  const bpTwo = starterBlueprint();
  placeCell(bpTwo, 1, 1, -3, 'tank');
  const two = compile(bpTwo, { id: 'player' });

  const p1 = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: one });
  const p2 = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: two });

  const c1 = p1.player.fuel.cap;
  const c2 = p2.player.fuel.cap;
  const P = CONFIG.powertrain;

  line('\n=== B. 油箱与油量 ===');
  line(`  单油箱上限 ${c1}  双油箱 ${c2}  每油箱 ${P.fuelPerTank}`);

  if (tanksOf(p1.player) !== 1) problems.push('单油箱车读到的油箱数不对');
  if (Math.abs(c2 - c1 - P.fuelPerTank) > 0.01) problems.push('多一个油箱没有抬高油量上限');
  if (Math.round(c1) !== P.fuelBase + P.fuelPerTank) problems.push('油量上限公式不对');
}

/* ---------- C. 行驶耗油, 怠速回油 ---------- */
{
  const spec = compile(starterBlueprint(), { id: 'player' });
  const drive = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: spec });
  const idle = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: spec });

  for (let i = 0; i < 180; i++) {
    stepPhysics(drive, [GO]);
    stepPhysics(idle, [IDLE]);
  }

  const burnt = drive.player.fuel.value;
  const kept = idle.player.fuel.value;

  line('\n=== C. 三秒油耗 ===');
  line(`  全油门剩 ${burnt.toFixed(1)} / ${drive.player.fuel.cap}  怠速剩 ${kept.toFixed(1)}`);
  line(`  速度 ${(speed(drive.player) * 3.6).toFixed(0)} km/h`);

  if (burnt >= kept) problems.push('全油门不比怠速费油');
  if (kept < drive.player.fuel.cap - 1) problems.push('怠速没有回油');
}

/* ---------- D. 油烧干之后不出力 ---------- */
{
  const spec = compile(starterBlueprint(), { id: 'player' });
  const p = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: spec });
  for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE]);

  p.player.fuel.value = 0;
  const x0 = p.player.chassis.translation().x;
  const z0 = p.player.chassis.translation().z;
  for (let i = 0; i < 90; i++) stepPhysics(p, [GO]);
  const moved = Math.hypot(
    p.player.chassis.translation().x - x0,
    p.player.chassis.translation().z - z0
  );

  line('\n=== D. 没油了 ===');
  line(`  一格油都没有时全油门 1.5s 位移 ${moved.toFixed(2)} m  油量 ${p.player.fuel.value.toFixed(2)}`);
  line(`  油量系数 ${fuelFactor(p.player).toFixed(2)}`);

  /* 没油之后仍在回油, 所以会慢慢恢复一点, 但一秒半之内绝不该跑起来 */
  if (moved > 1.5) problems.push('油量为零还能开动');
}

/* ---------- E. 引擎被打掉就变慢 ---------- */
{
  const bp = starterBlueprint();
  placeCell(bp, 1, 1, -2, 'engine');
  placeCell(bp, -1, 1, -2, 'engine');
  const spec = compile(bp, { id: 'player' });

  const timeTo = (kill) => {
    const p = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: spec });
    for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE]);
    if (kill) {
      for (const part of p.player.parts.blocks) {
        if (part.slot === 'engine') breakPart(p, p.player, part);
      }
    }
    let t = 0;
    while (t < 6 && speed(p.player) < 12) {
      stepPhysics(p, [GO]);
      t += DT;
    }
    return { t, engines: enginesOf(p.player) };
  };

  const full = timeTo(false);
  const dead = timeTo(true);

  line('\n=== E. 引擎被打掉 ===');
  line(`  引擎 ${full.engines} 个: 到 12m/s 用时 ${full.t.toFixed(2)}s`);
  line(`  引擎 ${dead.engines} 个: ${dead.t.toFixed(2)}s`);

  if (dead.engines !== 0) problems.push('引擎没有全部打掉');
  if (dead.t <= full.t + 0.3) problems.push('引擎全毁之后加速没有变慢');
}

/* ---------- F. 转向轮被打光就拐不了弯 ---------- */
{
  const spec = compile(starterBlueprint(), { id: 'player' });

  const yawAfter = (killSteer) => {
    const p = createPhysics(RAPIER, { flat: true, enemy: false, playerSpec: spec });
    for (let i = 0; i < 60; i++) stepPhysics(p, [IDLE]);
    const q0 = p.player.chassis.rotation();
    const yaw0 = Math.atan2(2 * (q0.w * q0.y + q0.x * q0.z), 1 - 2 * (q0.y * q0.y + q0.x * q0.x));
    if (killSteer) {
      for (const part of p.player.parts.wheels) {
        if (spec.wheels[part.index].steer) breakPart(p, p.player, part);
      }
    }
    for (let i = 0; i < 120; i++) stepPhysics(p, [{ steer: 1, throttle: 0.6, brake: false }]);
    const q = p.player.chassis.rotation();
    const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
    /*
     * 转弯量要按 相对初始朝向 的增量算.
     * 出生点一改朝向, 绝对 yaw 就从 0 附近变成 PI 附近,
     * 于是 转没转弯 这件事被一个常量淹掉, 两条断言会同时失真.
     */
    const delta = Math.atan2(Math.sin(yaw - yaw0), Math.cos(yaw - yaw0));
    return { yaw: delta, factor: steerFactor(p.player) };
  };

  const normal = yawAfter(false);
  const broken = yawAfter(true);

  line('\n=== F. 转向轮被打光 ===');
  line(`  正常 2s 转过 ${(Math.abs(normal.yaw) * 57.3).toFixed(0)} 度  转向系数 ${normal.factor.toFixed(2)}`);
  line(`  转向轮全掉 ${(Math.abs(broken.yaw) * 57.3).toFixed(0)} 度  转向系数 ${broken.factor.toFixed(2)}`);

  if (Math.abs(normal.yaw) < 0.4) problems.push('正常情况下转弯角度太小, 测不出差异');
  if (Math.abs(broken.yaw) > Math.abs(normal.yaw) * 0.35) problems.push('转向轮全掉之后还能拐弯');
  if (broken.factor !== 0) problems.push('转向轮全掉但转向系数不为零');
}

/* ---------- G. 零件表自洽 ---------- */
{
  const wheels = Object.keys(PARTS).filter((k) => PARTS[k].wheel);
  line('\n=== G. 零件表 ===');
  line(`  车轮种类 ${wheels.length}  四类核心零件 ${['engine', 'tank', 'gun', 'weight'].every((k) => PARTS[k])}`);

  /*
   * 合并之后只剩 动力轮 / 转向轮 / 履带轮.
   * 判据要的是 每种职能都有轮子能装上车, 而不是数到六个 ——
   * 尺寸已经是这一格的属性, 再按尺寸乘一遍会把 少一种轮子 当成正常.
   */
  const steer = wheels.filter((k) => PARTS[k].steer);
  const drive = wheels.filter((k) => PARTS[k].drive);
  if (!wheels.includes('drive') || !wheels.includes('steer')) {
    problems.push('缺少动力轮或转向轮');
  }
  if (!wheels.includes('track')) problems.push('缺少履带轮');
  if (steer.length < 2 || drive.length < 2) problems.push('能转向或能驱动的轮子种类太少');
}

void fuelCapacity;

/* ---------- H. 缺轮梯度: 打爆轮胎必须真的跑不动 ---------- */
{
  line('\n=== H. 缺轮之后还能跑多远 ===');
  /*
   * 这一段的来历: 玩家反馈 敌方车轮胎被打爆了还在跑.
   * 查到两处叠加: retireWheel 被 dead 守卫挡住什么都不做, 于是坏轮物理上完好;
   * 以及剩下轮子按初始分摊出力, 没有拖地阻力.
   *
   * 判据不是 能不能动 (四轮车掉一个还能歪着开是设计), 而是 位移随缺失单调下降,
   * 且 掉到只剩一只轮时彻底趴窝. 只测 能动/不能动 的话,
   * 掉一半还能跑 14 米也会被放过.
   */
  const run = (kill) => {
    const p = createPhysics(RAPIER, {
      playerSpec: compile(starterBlueprint(), { id: 'player' }),
      flat: true,
      barrels: false,
      enemy: false,
    });
    const car = p.player;
    for (const i of kill) {
      const part = car.parts.wheels[i];
      /* 走真实路径: 先扣血 (置 dead), 再断裂 (进 retireWheel) */
      part.hp = 0;
      part.dead = true;
      breakPart(p, car, part);
    }
    const y0 = car.chassis.translation().y;
    const t0 = car.chassis.translation();
    for (let i = 0; i < 150; i++) stepPhysics(p, [GO]);
    const t1 = car.chassis.translation();
    return {
      d: Math.hypot(t1.x - t0.x, t1.z - t0.z),
      v: speed(car),
      sink: y0 - t1.y,
      retired: car.parts.wheels.filter((w) => w.retired).length,
    };
  };

  const full = run([]);
  const one = run([0]);
  const two = run([0, 1]);
  const three = run([0, 1, 2]);

  line(`  全活   ${full.d.toFixed(2)}m   ${full.v.toFixed(2)} m/s`);
  line(`  掉一个 ${one.d.toFixed(2)}m   ${one.v.toFixed(2)} m/s   车身下沉 ${one.sink.toFixed(2)}m`);
  line(`  掉两个 ${two.d.toFixed(2)}m   ${two.v.toFixed(2)} m/s`);
  line(`  掉三个 ${three.d.toFixed(2)}m   ${three.v.toFixed(2)} m/s`);

  /* 坏轮必须真的被摘下来: 这一条能抓到 被 dead 守卫静默返回 的回归 */
  if (one.retired !== 1) problems.push('打爆的轮子没有进退役流程, 物理参数没改');
  /* 掉一个必须明显掉速, 但不能完全不能开 */
  if (!(one.d < full.d * 0.75)) problems.push('掉一个轮子之后几乎没掉速');
  if (!(one.d > 3)) problems.push('掉一个轮子就完全开不动了, 梯度断了');
  /* 掉两个只能爬 */
  if (!(two.d < one.d * 0.5)) problems.push('掉两个轮子还能跑出掉一个的一半以上');
  /* 掉到只剩一个轮子: 断油, 只剩滑行 */
  if (!(three.d < 1.2)) problems.push('只剩一个轮子还在跑, 断油没生效');
  /* 坏轮塌陷: 掉一个之后车身要真的沉下去一点 */
  if (!(one.sink > 0.03)) problems.push('坏轮没有塌陷, 车身高度不变');
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');

process.exitCode = problems.length ? 1 : 0;
