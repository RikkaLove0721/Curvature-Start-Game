/*
 * 场地验收: 平坦地形, 空气墙, 木桶.
 *
 * 这些是 能不能玩 级别的约束, 所以断言刻意写得硬:
 * 车不允许开出边界, 木桶不允许压在出生点上, 打烂的木桶必须真的掉木片.
 *
 * 运行: node test/world.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { buildTerrain } from '../src/terrain.js';
import { spawnProps, damageProp } from '../src/obstacles.js';
import { CONFIG } from '../src/config.js';
import { enginePitch, attenuation } from '../src/audio.js';
import { compile, starterBlueprint } from '../src/parts.js';

await RAPIER.init();

const DT = CONFIG.fixedDt;
const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };
const problems = [];

function line(t) {
  console.log(t);
}

/* ---------- A. 平地 ---------- */
{
  const t = buildTerrain({ flat: true });
  let maxY = 0;
  for (let i = 1; i < t.positions.length; i += 3) {
    maxY = Math.max(maxY, Math.abs(t.positions[i]));
  }

  line('\n=== A. 平坦地形 ===');
  line(`  尺寸 ${t.size} m  顶点 ${t.positions.length / 3}  最大高度 ${maxY.toFixed(3)}`);
  line(`  heightAt(37,-12) = ${t.heightAt(37, -12)}`);

  if (maxY > 1e-6) problems.push('平地地形有高度起伏');
  if (t.heightAt(37, -12) !== 0) problems.push('平地的 heightAt 不为零');
  if (!t.uvs) problems.push('地形缺少 uv, 贴图无法铺');
}

/* ---------- B. 空气墙 ---------- */
{
  const p = createPhysics(RAPIER, { enemy: false, barrels: false });
  const car = p.player;
  const arena = CONFIG.world.arena;

  /* 一路全油门往车头方向冲, 冲够十秒. 车头朝 -Z, 所以冲的是 -Z 那面墙 */
  let maxZ = -Infinity;
  let minZ = Infinity;
  for (let i = 0; i < 620; i++) {
    stepPhysics(p, [{ ...IDLE, throttle: 1 }]);
    const z = car.chassis.translation().z;
    maxZ = Math.max(maxZ, z);
    minZ = Math.min(minZ, z);
  }
  const pos = car.chassis.translation();
  const far = Math.max(Math.abs(maxZ), Math.abs(minZ));

  line('\n=== B. 空气墙 ===');
  line(`  场地半径 ${arena} m  最终位置 z=${pos.z.toFixed(2)}  y=${pos.y.toFixed(2)}`);
  line(`  过程中 z 范围 ${minZ.toFixed(2)} ~ ${maxZ.toFixed(2)}`);

  if (far > arena + 1.5) problems.push('车穿过了空气墙');
  if (pos.y < -3) problems.push('车掉出了地面');
}

/* ---------- B2. 沿对角线冲边界 ---------- */
{
  /*
   * 只测正前方那一面墙是不够的: 旧版是四面方墙, 四个角伸到 141 米,
   * 沿 45 度开出去能比光圈多跑四十米才撞墙, 而正前方的测试永远是绿的.
   * 这里把车摆到 45 度方向, 让它朝圈外冲, 看它停在哪.
   */
  const p = createPhysics(RAPIER, { enemy: false, barrels: false });
  const car = p.player;
  const arena = CONFIG.world.arena;
  const yaw = Math.PI / 4;
  const d = arena - 22;
  car.chassis.setTranslation({ x: Math.sin(yaw) * d, y: 1.2, z: Math.cos(yaw) * d }, true);
  car.chassis.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
  car.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  car.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);

  let far = 0;
  for (let i = 0; i < 900; i++) {
    stepPhysics(p, [{ ...IDLE, throttle: 1 }]);
    const t = car.chassis.translation();
    far = Math.max(far, Math.hypot(t.x, t.z));
  }

  line('\n=== B2. 对角线边界 ===');
  line(`  沿 45 度冲出去, 最远半径 ${far.toFixed(2)} m  光圈 ${arena} m`);

  if (far > arena + 2) problems.push('沿对角线能开出光圈之外, 空气墙不是圆的');
}

/* ---------- C. 木桶布置 ---------- */
{
  const p = createPhysics(RAPIER, {});
  const arena = CONFIG.world.arena;

  let minSpawn = Infinity;
  let minGap = Infinity;
  let outside = 0;
  let dynamic = 0;

  for (const prop of p.props) {
    const t = prop.body.translation();
    if (Math.hypot(t.x, t.z) > arena - 6) outside++;
    minSpawn = Math.min(minSpawn, Math.hypot(t.x, t.z));
    if (prop.body.isDynamic()) dynamic++;
  }

  for (let i = 0; i < p.props.length; i++) {
    for (let j = i + 1; j < p.props.length; j++) {
      const a = p.props[i].body.translation();
      const b = p.props[j].body.translation();
      minGap = Math.min(minGap, Math.hypot(a.x - b.x, a.z - b.z));
    }
  }

  line('\n=== C. 木桶布置 ===');
  line(`  数量 ${p.props.length} / ${CONFIG.obstacles.count}  动态刚体 ${dynamic}`);
  line(`  离场地中心最近 ${minSpawn.toFixed(1)} m  最近两桶间距 ${minGap.toFixed(1)} m`);

  if (p.props.length < CONFIG.obstacles.count * 0.6) problems.push('木桶数量明显不足');
  if (outside > 0) problems.push('有木桶落在场地边缘之外');
  if (minSpawn < CONFIG.obstacles.minFromSpawn - 0.5) problems.push('木桶压在出生点上');
  if (minGap < CONFIG.obstacles.minGap - 0.5) problems.push('两个木桶重叠');
  if (dynamic !== p.props.length) problems.push('有木桶不是动态刚体');
}

/* ---------- D. 撞飞木桶 ---------- */
{
  const p = createPhysics(RAPIER, { enemy: false });
  const prop = p.props[0];
  const car = p.player;

  /* 把桶搬到车头正前方三米, 然后给车一个向右的速度 */
  const ct = car.chassis.translation();
  prop.body.setTranslation({ x: ct.x, y: prop.height / 2 + 0.05, z: ct.z - 3 }, true);
  prop.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  prop.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  car.chassis.setLinvel({ x: 0, y: 0, z: -14 }, true);

  const before = prop.body.translation();
  let moved = 0;
  let broke = false;
  for (let i = 0; i < 90; i++) {
    stepPhysics(p, [IDLE]);
    /* 撞得够狠时桶会当场碎掉, 那时它已经没有刚体了 */
    if (prop.dead) {
      broke = true;
      break;
    }
    const t = prop.body.translation();
    moved = Math.max(moved, Math.hypot(t.x - before.x, t.z - before.z));
  }

  line('\n=== D. 撞飞木桶 ===');
  line(`  桶位移 ${moved.toFixed(2)} m  被撞碎 ${broke}  木片 ${p.splinters.length} 片`);

  if (!broke && moved < 1.0) problems.push('车撞不动木桶');
}

/* ---------- D2. 高速撞碎木桶 ---------- */
{
  const p = createPhysics(RAPIER, { enemy: false });
  const prop = p.props[0];
  const car = p.player;
  const ct = car.chassis.translation();

  prop.body.setTranslation({ x: ct.x, y: prop.height / 2 + 0.05, z: ct.z - 3.2 }, true);
  car.chassis.setLinvel({ x: 0, y: 0, z: -24 }, true);

  for (let i = 0; i < 60 && !prop.dead; i++) stepPhysics(p, [IDLE]);

  line('\n=== D2. 高速撞碎 ===');
  line(`  车速 24 m/s 撞过去  已碎 ${prop.dead}  木片 ${p.splinters.length} 片`);

  if (!prop.dead) problems.push('全速撞上去也撞不碎木桶');
}

/* ---------- E. 炮弹打烂木桶 ---------- */
{
  const spec = compile(starterBlueprint(), { id: 'player' });
  const p = createPhysics(RAPIER, { enemy: false, playerSpec: spec });
  const prop = p.props[0];
  const car = p.player;

  /* 摆到炮口正前方十二米, 高度与炮线齐平 */
  const ct = car.chassis.translation();
  prop.body.setTranslation({ x: ct.x, y: 0.7, z: ct.z - 12 }, true);
  prop.body.setLinvel({ x: 0, y: 0, z: 0 }, true);

  const handle = prop.collider.handle;
  let shots = 0;
  for (let i = 0; i < 240 && !prop.dead; i++) {
    const fire = i % 70 === 0;
    if (fire) {
      car.weapon.cool = 0;
      shots++;
    }
    stepPhysics(p, [{ ...IDLE, engines: fire ? [true] : [] }]);
  }

  line('\n=== E. 打烂木桶 ===');
  line(`  开火 ${shots} 次  血量 ${prop.part.hp.toFixed(0)} / ${prop.part.maxHp}  已摧毁 ${prop.dead}`);
  line(`  木片 ${p.splinters.length} 片  残留反查 ${p.partByCollider.has(handle) ? '是' : '否'}`);

  if (!prop.dead) problems.push('木桶打不烂');
  if (p.splinters.length === 0) problems.push('木桶碎了却不掉木片');
  if (p.partByCollider.has(handle)) problems.push('木桶碎了但反查表还留着它');
  if (prop.body !== null) problems.push('木桶碎了但刚体没有被移除');
}

/* ---------- F. 暴击伤害与摧毁 ---------- */
{
  const p = createPhysics(RAPIER, { enemy: false, count: 4 });
  const prop = p.props[0];
  const r = damageProp(p, prop, 'he', 999);

  line('\n=== F. 伤害入口 ===');
  line(`  已摧毁 ${r.destroyed}  死亡标记 ${prop.dead}  木片 ${p.splinters.length}`);

  if (!r.destroyed || !prop.dead) problems.push('直接施加致死伤害没有摧毁木桶');

  /* 再打一次不应该产生第二份木片 */
  const n = p.splinters.length;
  damageProp(p, prop, 'he', 999);
  if (p.splinters.length !== n) problems.push('重复摧毁同一个木桶');
}

/* ---------- G. 音频映射 ---------- */
{
  const p0 = enginePitch(0, 0);
  const p1 = enginePitch(12, 0.5);
  const p2 = enginePitch(24, 1);
  const a0 = attenuation(0);
  const a1 = attenuation(CONFIG.audio.refDistance);

  line('\n=== G. 音频映射 ===');
  line(`  引擎基频 ${p0.toFixed(1)} → ${p1.toFixed(1)} → ${p2.toFixed(1)} Hz`);
  line(`  距离衰减 ${a0.toFixed(2)} (0m) → ${a1.toFixed(2)} (${CONFIG.audio.refDistance}m)`);

  if (!(p0 < p1 && p1 < p2)) problems.push('引擎基频不随车速单调上升');
  if (p2 > 200) problems.push('引擎基频高到不像引擎');
  if (Math.abs(a0 - 1) > 1e-6) problems.push('零距离衰减不是 1');
  if (!(a1 < 0.6 && a1 > 0.2)) problems.push('参考距离处衰减量不合理');
}

/* ---------- H. 木桶受碰撞影响但不影响车的手感 ---------- */
{
  const p = createPhysics(RAPIER, { enemy: false, barrels: false });
  const placed = spawnProps(p, { count: 6, seed: 7 });

  line('\n=== H. 追加木桶 ===');
  line(`  新放置 ${placed.length} 个  总数 ${p.props.length}`);

  if (placed.length !== 6) problems.push('追加木桶数量不对');
  if (p.props.length !== 6) problems.push('追加木桶把旧桶挤掉了');
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');
if (problems.length) process.exitCode = 1;
