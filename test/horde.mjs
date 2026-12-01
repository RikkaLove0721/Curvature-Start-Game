/* @file test/horde.mjs | 丧尸场验收: 刷新 / 扑车 / 撕咬 / 中弹 | 见 .agents/MAP.md */
/*
 * 丧尸场的验收.
 *
 * 丧尸没有刚体, 于是这里只需要一台 假车: 一个 chassis.translation() 返回固定点.
 * 刷新 / 追击 / 爬车 / 咬 / 中弹 五条都不碰物理, 可以直接跑.
 */
import { createHorde, stepHorde, hurtZombie, nearestZombie, hordeAlive, zombieWorld, HORDE } from '../src/horde.js';

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ' + extra : '')); }
}

/* 一台不动的假车: 停在原点, 人还活着 */
function fakeCar(seat, x = 0, z = 0, alive = true) {
  return {
    seatIndex: seat,
    rider: { alive },
    chassis: {
      translation: () => ({ x, y: 0, z }),
      rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
    },
  };
}

const rand = () => 0.5;
const ctx = (cars, dt) => ({ cars, dt, ground: () => 0, rand });

console.log('丧尸场');

{
  const h = createHorde({ seed: rand });
  const cars = [fakeCar(0)];
  const ground = { ground: () => 0 };

  /* 第一波在 firstWave 秒之后 */
  stepHorde(h, { cars, dt: HORDE.firstWave - 0.01, rand, ground: ground.ground });
  ok('第一波之前场上没有丧尸', hordeAlive(h) === 0);

  stepHorde(h, { cars, dt: 0.05, rand, ground: ground.ground });
  ok('第一波刷出来', hordeAlive(h) === HORDE.waveSize, `实际 ${hordeAlive(h)}`);
  ok('刷在目标车附近', h.list.every((z) => Math.hypot(z.x, z.z) <= HORDE.spawnNear[1] + 1));

  /* 追击: 一直往前走, 直到爬上车 */
  let climbed = false;
  for (let i = 0; i < 400 && !climbed; i++) {
    stepHorde(h, { cars, dt: 0.1, rand, ground: ground.ground });
    climbed = h.events.some((e) => e.type === 'climb');
  }
  ok('丧尸会扑到车边并爬上来', climbed, `最近距离 ${Math.min(...h.list.map((z) => Math.hypot(z.x, z.z)))}`);

  const riding = h.list.filter((z) => z.state === 'ride');
  ok('爬上车后状态是 ride', riding.length > 0, `实际 ${riding.length}`);
  ok('ride 带座位号', riding.every((z) => z.seat === 0));

  /* 咬: 每 biteEvery 秒一次 */
  let bites = 0;
  for (let i = 0; i < 60; i++) {
    stepHorde(h, { cars, dt: 0.1, rand, ground: ground.ground });
    bites += h.events.filter((e) => e.type === 'bite').length;
  }
  ok('停在车上会持续咬', bites >= 2, `6 秒内咬了 ${bites} 次`);
  ok('咬的累计伤害有记账', h.bitten > 0);

  /* 趴在车上的位置由车的姿态决定, 车一动它跟着动 */
  const wz = zombieWorld(riding[0], cars, {});
  ok('趴车时的世界坐标在车附近', Math.hypot(wz.x, wz.z) < 1.2, `${wz.x.toFixed(2)}, ${wz.z.toFixed(2)}`);
}

{
  /* 中弹: 球求交, 打死发 kill 事件并从场上摘掉 */
  const h = createHorde({ seed: rand });
  const cars = [fakeCar(0)];
  h.list.push({ id: 9, x: 0, y: 0, z: 8, yaw: 0, phase: 0, hp: HORDE.hp, state: 'run', seat: -1, bite: 0, local: null });

  const hit = nearestZombie(h, cars, 0, 0.52, 0, 0, 0, 1, 20);
  ok('射线打得到正前方的丧尸', !!hit && Math.abs(hit.toi - 8) < 0.5, hit ? `toi ${hit.toi}` : '未命中');

  const miss = nearestZombie(h, cars, 0, 0.52, 0, 0, 0, -1, 20);
  ok('背对时打不到', !miss);

  hurtZombie(h, h.list[0], HORDE.hp, 1);
  ok('打死后状态是 dead', h.list[0].state === 'dead');
  ok('打死发 kill 事件并带击杀座位', h.events.some((e) => e.type === 'kill' && e.seat === 1));
  stepHorde(h, { cars, dt: 0.05, rand, ground: () => 0 });
  ok('死掉的从场上摘掉', hordeAlive(h) === 0, `实际 ${hordeAlive(h)}`);
}

{
  /* 没有活着的车就不再刷新 */
  const h = createHorde({ seed: rand });
  const cars = [fakeCar(0, 0, 0, false)];
  stepHorde(h, { cars, dt: HORDE.firstWave + 0.1, rand, ground: () => 0 });
  ok('全员出局后不再刷丧尸', hordeAlive(h) === 0);
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
