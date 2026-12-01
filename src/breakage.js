/* @file src/breakage.js | 打爆一块: 关碰撞体/重算连通/拆碎块 | 见 .agents/MAP.md */
/*
 * 断结构.
 *
 * 整辆车是一个刚体, 所以一块方块被打掉时, 物理上其余部分仍然连着.
 * 这条约定让车不会散架抖动, 但也带来一个必须补的洞:
 * A-B-C 三块串着, B 被打爆之后 C 已经没有东西扶着它了, 却还飘在原地.
 *
 * 处理办法是 每次有方块失效就重算一次连通性:
 * 以车身核心块所在的那一组为 车, 其余组整块拆成一个新的动态刚体,
 * 连同当时的速度一起抛出去, 于是 C 会真的掉在地上.
 *
 * 这个模块只碰物理, 不碰渲染: 掉下来的部分记进 physics.debris, 由场景层消费.
 */
import { splitComponents } from './parts.js';
import { CONFIG } from './config.js';

/*
 * 打掉一个零件. 方块与车轮的失效路径不同, 但对外只有这一个入口.
 *
 * 卫兵用 broken 而不是 dead, 这一点不能改回去.
 * 血量归零这件事发生在 applyDamage 里, 它顺手把 part.dead 置成了 true;
 * 调用方随后是 if (result.destroyed) breakPart(...), 如果这里按 dead 拦下,
 * 这条主路径就会 静默成功: 碰撞体照样开着, 结构不重算, 碎块一个也不掉,
 * 玩家只会看到一块零件变成半透明却没有断, 车也没有散架.
 * dead 说的是 这零件废了, broken 说的是 断裂这件事已经办过了, 两者不能复用.
 */
export function breakPart(physics, car, part) {
  if (!part || part.broken || part.detached) return;

  if (part.kind === 'wheel') {
    part.broken = true;
    if (car.stats) car.stats.blocksLost++;
    retireWheel(car, part.index, false);
    return;
  }

  part.broken = true;
  /* 结算页要报 掉了几个零件, 于是失效这件事在这里记一笔 */
  if (car.stats) car.stats.blocksLost++;

  /* 方块: 先在自己身上破一个洞 */
  if (part.collider) part.collider.setEnabled(false);
  part.dead = true;

  /*
   * 炸药桶被点着了.
   *
   * 只记账不入结算: 真正的溅射由 weapons.stepBlasts 在 drain 之后统一做 ——
   * 这里要是直接调 explode, 就会在遍历事件队列的途中改结构
   * (溅射会打坏别的块, 那些块又要重算连通性).
   *
   * 爆炸点取这一块的世界位置. 它在车尾, 于是 炸掉车尾的桶 与 炸掉车头的桶
   * 掀掉的是不同的零件 —— 这一点决定了 桶挂哪儿 是个真选择.
   */
  if (part.slot === 'explosive') {
    const t = car.chassis.translation();
    const q = car.chassis.rotation();
    const w = rotate(q, part.local.x, part.local.y, part.local.z);
    if (physics.blasts) {
      physics.blasts.push({ car, point: { x: t.x + w.x, y: t.y + w.y, z: t.z + w.z } });
    }
  }

  /*
   * 车轮格本身也是一块方块. 打掉它等于把悬挂连根拔掉,
   * 所以这里顺手让那只轮子也失效, 否则会出现 轮子悬在空气里还能转向.
   */
  if (part.wheel !== undefined) retireWheel(car, part.wheel);

  const { chunks } = splitComponents(car.parts.blocks, car.coreIndex);
  if (chunks.length === 0) return;

  for (const chunk of chunks) detachChunk(physics, car, chunk);
}

/*
 * 车轮失效: 从动力链上摘下来.
 *
 * 不能把悬挂直接归零, 那会让车体趴到地面, 掉两个轮子就完全动不了.
 * 这里只降抓地力并把悬挂塌掉一半, 于是 掉一个还能歪着开, 掉光才真趴窝.
 *
 * 塌陷量在 0.16 之后收紧过一次: 原来只降刚度 (0.45), 车身高度几乎不变,
 * 玩家看到的是 轮子没了但车还端着姿态跑 —— 视觉与物理对不上。
 * 现在刚度压到两成、静止长度压到 22%, 车角会真的沉下去, 车架压地,
 * 再配合 physics 里的拖地阻力, 才读得出 这车已经废了.
 */
export function retireWheel(car, k, count = true) {
  const part = car.parts.wheels[k];
  /*
   * 守卫用 retired 而不是 dead.
   *
   * 打爆轮胎时 applyDamage 已经把 dead 置成 true, 这里若按 dead 拦截,
   * 下面的 断油 / 降抓地 / 塌悬挂 全都不会执行 —— 轮子物理上还是好的,
   * 车还按四轮抓地跑, 只是仪表上少了一只. 这个坑与 breakPart 的 dead/broken
   * 是同一个: dead 说 废了, retired 说 摘下来了, 两件事不能共用字段.
   */
  if (!part || part.retired) return;
  part.retired = true;
  part.dead = true;
  /* count=false 用于 车轮格 被打掉时顺手带走的那只轮子: 那一次已经记过一块了 */
  if (count && car.stats) car.stats.blocksLost++;

  /*
   * 履带是一条整体: 任何一节退役, 整条一起停.
   *
   * 这不是额外惩罚, 而是 一条履带共用一份血量 的必然结果 ——
   * 血池空了意味着整条链被打断, 断开之后的履带不该还能从剩下的几节上跑.
   * 同一次事件里只会记一次掉件: 级联出去的那几节传 count=false,
   * 各自的那一次记录由 打爆它的那条路径 (breakPart / 验收脚本) 自己给.
   */
  if (part.track && part.pool) {
    for (const m of part.pool.members) {
      if (m === part || m.retired) continue;
      retireWheel(car, m.index, false);
    }
  }

  const v = car.vehicle;
  const W = car.spec.wheels[k] || car.spec.wheel;
  const stiff = W.suspensionStiffness ?? car.spec.wheel.suspensionStiffness;
  const rest = W.suspensionRestLength ?? car.spec.wheel.suspensionRestLength;
  const sink = CONFIG.powertrain.suspensionSink ?? 0.22;

  v.setWheelEngineForce(k, 0);
  v.setWheelBrake(k, 0);
  v.setWheelSteering(k, 0);
  v.setWheelFrictionSlip(k, 0.08);
  v.setWheelSuspensionStiffness(k, stiff * 0.18);
  if (v.setWheelSuspensionRestLength) v.setWheelSuspensionRestLength(k, rest * sink);
}

/*
 * 把一组方块拆成一个独立刚体.
 *
 * 新刚体的原点放在这一组的几何中心, 于是碰撞体相互位置不用变,
 * 只是把参照系从车身原点搬到碎块重心. 速度与角速度整份继承,
 * 再加一点向外的推力, 否则碎块会贴着车身被一起拖走.
 *
 * opts.blast 是 整车爆炸 那一档: 每一块都单独成块, 沿 车身中心 → 这一块
 * 的方向甩出去, 速度大一个量级. 用同一段代码而不是另写一份, 是因为
 * 碰撞体 / 反查表 / 轮子退役这几步在两条路径上完全一样 ——
 * 分成两份迟早会有一边漏掉 removeCollider.
 */
function detachChunk(physics, car, chunk, opts = {}) {
  const { world, RAPIER } = physics;
  const blast = !!opts.blast;
  const blastSpeed = opts.blastSpeed || 0;

  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of chunk) {
    cx += p.local.x;
    cy += p.local.y;
    cz += p.local.z;
  }
  cx /= chunk.length;
  cy /= chunk.length;
  cz /= chunk.length;

  const q = car.chassis.rotation();
  const t = car.chassis.translation();
  const world0 = rotate(q, cx, cy, cz);

  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(t.x + world0.x, t.y + world0.y, t.z + world0.z)
      .setRotation(q)
      .setLinearDamping(0.08)
      .setAngularDamping(0.35)
      /* 爆炸碎块成百件地飞, 逐块开 CCD 不值得; 单块断裂仍然要开, 免得穿透 */
      .setCcdEnabled(!blast)
  );

  const lv = car.chassis.linvel();
  const av = car.chassis.angvel();
  body.setLinvel({ x: lv.x, y: lv.y, z: lv.z }, true);
  body.setAngvel({ x: av.x, y: av.y, z: av.z }, true);

  const blockIndexes = [];
  const wheelList = [];

  for (const p of chunk) {
    const b = car.spec.blocks[p.index];
    if (b) {
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(b.w / 2, b.h / 2, b.d / 2)
          .setTranslation(p.local.x - cx, p.local.y - cy, p.local.z - cz)
          .setDensity(b.density ?? car.spec.bodyDensity)
          .setFriction(0.62)
          .setRestitution(0.04),
        body
      );
    }

    /* 先从车的账本里注销, 再删碰撞体: handle 删掉之后就读不出来了 */
    if (p.collider) {
      physics.partByCollider.delete(p.collider.handle);
      world.removeCollider(p.collider, true);
      p.collider = null;
    }
    p.detached = true;
    blockIndexes.push(p.index);

    if (p.wheel !== undefined) {
      const w = car.spec.wheels[p.wheel];
      retireWheel(car, p.wheel);
      /* 轮子已经跟着这块方块走了, 整车爆炸时不要再补一只 */
      if (car.parts.wheels[p.wheel]) car.parts.wheels[p.wheel].blownDebris = true;
      if (w) {
        wheelList.push({
          k: p.wheel,
          size: w.size || 's',
          steer: !!w.steer,
          radius: w.radius,
          width: w.width,
          x: w.x - cx,
          y: (w.y ?? car.spec.wheel.hardPointY) -
            (w.suspensionRestLength ?? car.spec.wheel.suspensionRestLength) - cy,
          z: w.z - cz,
        });
      }
    }
  }

  /*
   * 给整块一个向外的初速度. 不给的话碎块会跟着车体一起继续跑,
   * 看起来像车尾拖着一段铁而不是 掉了一块.
   *
   * 爆炸档不按 块自身的朝向 推, 而是从车体中心往外炸开:
   * 一整车被炸散时, 玩家要看的是 从中心向四面开花, 而不是几十块一起往上飘.
   */
  const away = Math.hypot(world0.x, world0.z) || 1;
  if (blast) {
    const jitter = (Math.random() - 0.5) * 0.55;
    const up = 1.6 + Math.random() * 2.4;
    body.setLinvel(
      {
        x: lv.x + (world0.x / away + jitter) * blastSpeed,
        y: lv.y + up + Math.abs(jitter) * 3,
        z: lv.z + (world0.z / away - jitter) * blastSpeed,
      },
      true
    );
    body.setAngvel(
      { x: (Math.random() - 0.5) * 9, y: (Math.random() - 0.5) * 9, z: (Math.random() - 0.5) * 9 },
      true
    );
  } else {
    body.setLinvel(
      {
        x: lv.x + (world0.x / away) * 0.9,
        y: lv.y + 0.5,
        z: lv.z + (world0.z / away) * 0.9,
      },
      true
    );
  }

  physics.debris.push({
    id: physics.nextDebrisId++,
    carId: car.id,
    origin: { x: cx, y: cy, z: cz },
    blocks: blockIndexes,
    wheels: wheelList,
    body,
  });

  /*
   * 断裂本身也要有反馈.
   * 这是 一辆车散架 与 一辆车掉块漆 的分水岭: 后者只有火花,
   * 前者应该同时有撕裂声, 碎块, 尘土, 以及一次明显的震屏.
   */
  if (physics.tears && !blast) {
    physics.tears.push({
      car,
      carId: car.id,
      x: t.x + world0.x,
      y: t.y + world0.y,
      z: t.z + world0.z,
      blocks: blockIndexes.length,
      heavy: blockIndexes.length >= 4,
    });
    while (physics.tears.length > 12) physics.tears.shift();
  }

  /*
   * 碎块只是场面, 攒太多会拖慢物理, 超出上限就从最老的开始回收.
   * 上限放到 56: 一台四十格的车整台炸开就是四十来件, 卡在 18 会让
   * 同一个爆炸里先飞出去的那些块被后面新生成的挤掉, 画面上只剩一半.
   */
  while (physics.debris.length > DEBRIS_CAP) {
    const old = physics.debris.shift();
    world.removeRigidBody(old.body);
    old.removed = true;
  }
}

/* 场上同时存在的碎块上限. 见 detachChunk 末尾的说明 */
const DEBRIS_CAP = 56;

/*
 * 整车爆炸.
 *
 * 触发条件是 车上的人倒了 —— 胜负已经分出来, 车留在原地慢慢散架没有意义.
 * 这里不扣任何血: 爆炸只是反馈, 伤害在让人倒下那一发里已经结算完了.
 * 于是 击杀 的最后一帧是 一台车从中间炸开, 零件各自飞出去落地,
 * 而不是 一台完好的车停在原地, 驾驶座上的人不见了.
 *
 * 顺序:
 * 1. 先让全部轮子退役 (悬挂塌掉, 动力断掉), 这台车不可能再被开走;
 * 2. 每一块还连着的方块单独拆成一个刚体, 从车体中心往外甩;
 * 3. 轮子没有方块可拆, 单独给一个没有碰撞体的小刚体当作飞出去的轮子;
 * 4. 记一条 blow 事件, 表现层据此放火球 / 冲击环 / 震屏 / 爆炸声.
 */
export function blowUpCar(physics, car) {
  if (!car || car.blown) return false;
  car.blown = true;
  car.wrecked = true;
  if (car.stats) car.stats.wrecked = true;

  for (let i = 0; i < car.parts.wheels.length; i++) retireWheel(car, i);

  const t = car.chassis.translation();
  const alive = car.parts.blocks.filter((p) => !p.dead && !p.detached);
  for (const part of alive) {
    if (car.stats) car.stats.blocksLost++;
    if (part.collider) part.collider.setEnabled(false);
    part.dead = true;
    part.broken = true;
    detachChunk(physics, car, [part], { blast: true, blastSpeed: 7.5 });
  }

  /*
   * 还挂在车上的轮子.
   *
   * 有方块的那些轮子已经在 detachChunk 里跟着方块一起飞了 (wheels 字段),
   * 这里只补 没有方块 的轮子 —— 否则玩家会看到一只轮胎凭空消失.
   */
  for (let k = 0; k < car.parts.wheels.length; k++) {
    const part = car.parts.wheels[k];
    if (part.blownDebris) continue;
    part.blownDebris = true;
    const W = car.spec.wheels[k];
    if (!W) continue;
    const q = car.chassis.rotation();
    const rest = W.suspensionRestLength ?? car.spec.wheel.suspensionRestLength;
    const w = rotate(q, W.x, (W.y ?? car.spec.wheel.hardPointY) - rest, W.z);
    const body = physics.world.createRigidBody(
      physics.RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(t.x + w.x, t.y + w.y, t.z + w.z)
        .setLinearDamping(0.06)
        .setAngularDamping(0.4)
    );
    const away = Math.hypot(w.x, w.z) || 1;
    body.setLinvel(
      {
        x: (w.x / away) * 7 + (Math.random() - 0.5) * 2,
        y: 2.5 + Math.random() * 2.5,
        z: (w.z / away) * 7 + (Math.random() - 0.5) * 2,
      },
      true
    );
    body.setAngvel(
      { x: (Math.random() - 0.5) * 12, y: (Math.random() - 0.5) * 12, z: (Math.random() - 0.5) * 12 },
      true
    );
    physics.debris.push({
      id: physics.nextDebrisId++,
      carId: car.id,
      origin: { x: w.x, y: w.y, z: w.z },
      blocks: [],
      wheels: [{
        k,
        size: W.size || 's',
        steer: !!W.steer,
        radius: W.radius,
        width: W.width,
        x: 0,
        y: 0,
        z: 0,
      }],
      body,
    });
  }

  while (physics.debris.length > DEBRIS_CAP) {
    const old = physics.debris.shift();
    physics.world.removeRigidBody(old.body);
    old.removed = true;
  }

  if (physics.blows) {
    physics.blows.push({
      car,
      carId: car.id,
      name: car.name || '',
      x: t.x,
      y: t.y + 0.5,
      z: t.z,
      /* 表现层按这个半径决定火球多大 */
      size: 5.5,
    });
    while (physics.blows.length > 8) physics.blows.shift();
  }

  /*
   * 车身刚体还要关掉.
   *
   * 零件全拆走之后它只剩一个空壳, 但轮子的悬挂还在往它身上算力,
   * 不关的话这台 不存在的车 会继续往地里沉, 结算运镜里能看到一坨
   * 看不见的东西在地上拖出阴影.
   */
  if (car.chassis.setEnabled) car.chassis.setEnabled(false);

  return true;
}

function rotate(q, x, y, z) {
  const ix = q.w * x + q.y * z - q.z * y;
  const iy = q.w * y + q.z * x - q.x * z;
  const iz = q.w * z + q.x * y - q.y * x;
  const iw = -q.x * x - q.y * y - q.z * z;
  return {
    x: ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
    y: iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
    z: iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x,
  };
}
