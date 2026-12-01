/* @file src/pickups.js | 地图上的补给: 油桶与弹药箱 | 见 .agents/MAP.md */
/*
 * 可拾取补给.
 *
 * 取消自动回油之后, 续航必须有一个 顺手就能拿到 的来源, 否则 油烧干
 * 就只剩 停车等制油机 这一种玩法, 而那是一段没有输入的时间.
 * 于是地图上撒了一圈 油桶 与 弹药箱: 开过去就加上, 捡完隔一会儿在别处重生.
 *
 * 它们刻意不是刚体:
 * 一个会被撞飞、会被炮弹打烂、会卡在轮子底下的补给, 会让 捡 变成 追.
 * 这里只做两件事 —— 距离判定 与 定时重生 —— 于是它的全部行为只有一句话:
 * 开过去, 就加上了. 表现层拿去画一个悬浮旋转的小箱子就够了.
 *
 * 本模块不引用 three / rapier, 只读车的运行时状态, 因此可以在 node 里直接测.
 */
import { CONFIG } from './config.js';

/* 与 obstacles 同一套 xorshift: 同一台机器每次开局的布置一致, 便于复现 */
function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

/*
 * 撒一圈补给.
 *
 * 油桶与弹药箱交替出现, 于是场上不会出现 六个油桶一个弹药箱 这种偏差.
 * 拒绝采样与木桶同一套: 离出生点太近、离别的补给太近就重来.
 */
export function createPickups(physics, opts = {}) {
  const P = CONFIG.pickups;
  const rand = rng(opts.seed ?? P.seed);
  const limit = CONFIG.world.arena - 12;
  const ground = physics.terrain && physics.terrain.heightAt ? physics.terrain.heightAt : () => 0;
  const avoid = (opts.avoid || physics.cars.map((c) => c.spawn)).map((s) => ({ x: s.x, z: s.z }));
  const count = opts.count ?? P.count;

  const list = [];
  const minGap = P.minGap ?? 10;

  for (let i = 0; i < count; i++) {
    const kind = i % 2 === 0 ? 'fuel' : 'ammo';
    let spot = null;
    for (let tries = 0; tries < 50; tries++) {
      const x = (rand() * 2 - 1) * limit;
      const z = (rand() * 2 - 1) * limit;
      if (Math.hypot(x, z) > limit) continue;
      if (avoid.some((a) => Math.hypot(x - a.x, z - a.z) < P.minFromSpawn)) continue;
      if (list.some((p) => Math.hypot(x - p.x, z - p.z) < minGap)) continue;
      spot = { x, z };
      break;
    }
    /* 放不下就少放一个: 与其把场地塞满, 不如让补给真的是 要去找 的 */
    if (!spot) continue;
    list.push({
      id: i,
      kind,
      x: spot.x,
      z: spot.z,
      y: ground(spot.x, spot.z),
      /* 被捡走之后 active = false, timer 走完就在别处复活 */
      active: true,
      timer: 0,
      /* 表现层用它做 轻微上下浮动 与 自转的初相位, 于是九个箱子不会齐步走 */
      phase: rand() * Math.PI * 2,
    });
  }

  return { list, rand, rand01: rand, limit, seed: opts.seed ?? P.seed };
}

/*
 * 找一个新位置. 与创建时同一套约束, 只是把它挪到别处 —— 于是
 * 捡完的补给不会在原地长回来, 玩家不能守着一个点刷.
 */
function relocate(pickups, item, avoid) {
  const P = CONFIG.pickups;
  const rand = pickups.rand;
  for (let tries = 0; tries < 40; tries++) {
    const x = (rand() * 2 - 1) * pickups.limit;
    const z = (rand() * 2 - 1) * pickups.limit;
    if (Math.hypot(x, z) > pickups.limit) continue;
    if (avoid.some((a) => Math.hypot(x - a.x, z - a.z) < P.minFromSpawn)) continue;
    if (
      pickups.list.some(
        (p) => p !== item && p.active && Math.hypot(x - p.x, z - p.z) < (P.minGap ?? 10)
      )
    ) continue;
    item.x = x;
    item.z = z;
    return true;
  }
  return false;
}

/* 补给件给车加东西. 返回实际生效的量, 供提示文案与测试 */
function applyFuel(car, amount) {
  const f = car && car.fuel;
  if (!f) return 0;
  const cap = f.cap || f.value;
  const before = f.value;
  f.value = Math.min(cap, f.value + amount);
  return f.value - before;
}

/*
 * 弹药箱.
 *
 * 与 零件 弹药箱 一样按炮位平分: 弹药是整发的东西, 平分之后每门取整,
 * 取整剩下的丢掉了 —— 一台四机枪车捡弹药箱应该觉得 不太够, 而不是 白捡.
 */
function applyAmmo(car, amount) {
  const w = car && car.weapon;
  if (!w || !w.slots.length) return 0;
  const per = amount / w.slots.length;
  let added = 0;
  for (const s of w.slots) {
    const cap = s.maxAmmo === undefined ? s.ammo : s.maxAmmo;
    if (s.ammo >= cap) continue;
    const next = Math.min(cap, s.ammo + per);
    added += next - s.ammo;
    s.ammo = next;
  }
  return added;
}

/*
 * 每步推进一次.
 *
 * 判定用 水平距离 + 一点竖直容差: 车能飞起来, 但飞过补给上方时
 * 不该顺手把地上的油桶捡走. 竖直容差 2.2 米大约是一台车的高度.
 */
export function stepPickups(physics, dt) {
  const P = CONFIG.pickups;
  const store = physics.pickups;
  if (!store || !store.list) return [];

  const events = [];
  const cars = physics.cars || [];
  const avoid = cars.map((c) => c.spawn);

  for (const item of store.list) {
    if (!item.active) {
      item.timer -= dt;
      if (item.timer <= 0) {
        if (relocate(store, item, avoid)) {
          const ground = physics.terrain && physics.terrain.heightAt ? physics.terrain.heightAt : () => 0;
          item.y = ground(item.x, item.z);
          item.active = true;
          item.phase = (item.phase + 1.7) % (Math.PI * 2);
        } else {
          /* 实在放不下就原地重生: 宁可重复一个点, 也不要少一个补给 */
          item.active = true;
        }
      }
      continue;
    }

    for (const car of cars) {
      if (car.rider && !car.rider.alive) continue;
      const t = car.chassis.translation();
      if (Math.hypot(t.x - item.x, t.z - item.z) > P.radius) continue;
      if (Math.abs(t.y - item.y) > 2.4) continue;

      const amount = item.kind === 'fuel' ? P.fuel : P.ammo;
      const got = item.kind === 'fuel' ? applyFuel(car, amount) : applyAmmo(car, amount);

      /*
       * 加不上就不捡: 满油的车上碾过油桶, 油桶应该还在 ——
       * 否则 满油开过去 会把补给浪费掉, 而玩家完全不知道自己做错了什么.
       */
      if (got <= 0.5) continue;

      item.active = false;
      item.timer = P.respawn;
      events.push({
        kind: item.kind,
        car,
        x: item.x,
        y: item.y + 0.5,
        z: item.z,
        amount: got,
        at: physics.clock || 0,
      });
    }
  }

  if (events.length) {
    physics.pickupEvents.push(...events);
    /* 没人消费时也要有界: 仿真脚本会连着跑几千步而不进主循环 */
    while (physics.pickupEvents.length > 16) physics.pickupEvents.shift();
  }
  return events;
}
