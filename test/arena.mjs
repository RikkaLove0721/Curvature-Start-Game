/*
 * 场地验收.
 *
 * M6 的验收标准里只有一句 场地有高低差与掩体, 但这句话背后有四件事
 * 各自会让玩家骂人:
 * 1. 高低差算错 -> 车一开局在坡上往下溜;
 * 2. 掩体是动态刚体 -> 几炮就被推平, 掩体变成一次性道具;
 * 3. 掩体挡不住炮弹 -> 玩家躲在一堵形同虚设的墙后面被打死;
 * 4. 出生点被墙顶住 -> 开局动不了.
 *
 * 这四件事全部在这里钉住.
 *
 * 运行: node test/arena.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { buildTerrain, makeGround, profileHeight, profileNames, islandIndexAt, COAST_TRENCHES, spawnHeightOf } from '../src/terrain.js';
import { ARENAS, getArena, spawnsOf, allSpawnsOf, pickSeatSpawns, barrierHp, DEFAULT_ARENA_ID } from '../src/arenas.js';
import { damageProp } from '../src/obstacles.js';
import { compile, starterBlueprint } from '../src/parts.js';
import { AIDriver, upOf } from '../src/ai.js';
import { CONFIG, DIFFICULTY } from '../src/config.js';
import { enemyPreset } from '../src/vehicle-spec.js';

await RAPIER.init();

const line = (s) => console.log(s);
const problems = [];
const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };

/* 固定种子的随机数: 随机出生点也要能被复现, 否则这条验收每次结果不同 */
function seededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/* ---------- A. 场地表 ---------- */
{
  line('=== A. 场地表 ===');
  const ids = new Set();
  for (const a of ARENAS) {
    line(`  ${a.id.padEnd(7)} ${a.name}  地形 ${a.terrain}  掩体 ${a.barriers.length}  木桶 ${a.barrels.count}`);
    if (!a.id || !a.name || !a.tag) problems.push(`场地 ${a.id} 缺少名字或短句`);
    if (ids.has(a.id)) problems.push(`场地 id 重复: ${a.id}`);
    ids.add(a.id);
    if (!profileNames().includes(a.terrain)) problems.push(`场地 ${a.id} 的地形剖面不存在`);
    if (!a.barriers.length && a.id !== 'intel') problems.push(`场地 ${a.id} 一面掩体都没有`);
    if (a.id === 'intel' && a.barriers.length) problems.push('货运场是推箱专用, 不能有掩体挡路');
  }
  if (ARENAS.length < 3) problems.push('场地少于三张');
  if (getArena('不存在').id !== ARENAS[0].id) problems.push('查不到的场地没有退回第一张');
  if (getArena(DEFAULT_ARENA_ID).id !== DEFAULT_ARENA_ID) problems.push('默认场地取不到');
}

/* ---------- B. 高低差与出生点压平 ---------- */
{
  line('\n=== B. 剖面 ===');
  for (const a of ARENAS) {
    const ground = makeGround(a.terrain, allSpawnsOf(a));
    let lo = Infinity;
    let hi = -Infinity;
    for (let x = -80; x <= 80; x += 2) {
      for (let z = -80; z <= 80; z += 2) {
        if (Math.hypot(x, z) > 100) continue;
        const y = ground(x, z);
        lo = Math.min(lo, y);
        hi = Math.max(hi, y);
      }
    }
    /*
     * 出生点压平的目标是 出生点自己的高度, 不是 0.
     * 旧断言直接量 ground 的绝对值, 放到海岛与高原上会把 站在三米高的岛面
     * 判成 没压平.
     */
    const spawns = allSpawnsOf(a);
    let spawnMax = 0;
    for (const s of spawns) {
      const base = ground(s.x, s.z);
      for (const [dx, dz] of [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3], [2.5, 2.5]]) {
        spawnMax = Math.max(spawnMax, Math.abs(ground(s.x + dx, s.z + dz) - base));
      }
    }
    line(`  ${a.name}  高差 ${(hi - lo).toFixed(2)} m  出生点最大倾斜 ${spawnMax.toFixed(3)} m  出生垫 ${spawns.length}`);
    if (spawnMax > 0.06) problems.push(`${a.name} 的出生点没压平, 开局会溜车`);
    if (a.terrain !== 'flat' && hi - lo < 0.8) problems.push(`${a.name} 说是有起伏, 实际高差不到 0.8 米`);
    if (a.terrain === 'flat' && hi - lo > 1e-6) problems.push(`${a.name} 标了平地却有起伏`);
  }
  /* 剖面函数本身不依赖场地, 直接验一条边界 */
  if (profileHeight('ridge', 200, 200) !== 0) problems.push('土脊剖面在场外还有高度, 边界会翘起来');
}

/* ---------- B2. 每张图都有随机出生垫 ---------- */
{
  line('\n=== B2. 随机出生点 ===');
  for (const a of ARENAS) {
    /*
     * 一二三木头人是固定出生线: 六台车必须并排站在起跑线上, 随机出生
     * 就把 起跑线 这件事拆了. 于是它走另一条口径 —— 线要够长, 且在墙内.
     */
    if (a.spawnLine) {
      if (a.spawnLine.length < 6) problems.push(`${a.name} 的出生线只有 ${a.spawnLine.length} 个位置`);
      for (const p of a.spawnLine) {
        if (Math.hypot(p.x, p.z) > 100) problems.push(`${a.name} 的出生线 (${p.x},${p.z}) 在空气墙外`);
      }
      line(`  ${a.name} · 固定出生线 ${a.spawnLine.length} 位`);
      continue;
    }
    if (!a.spawnPads || !a.randomSpawns) {
      problems.push(`${a.name} 没有随机出生垫`);
      continue;
    }
    if (a.spawnPads.length < 6) problems.push(`${a.name} 只有 ${a.spawnPads.length} 块出生垫, 随机等于没随机`);
    for (const p of a.spawnPads) {
      if (Math.hypot(p.x, p.z) > 100) problems.push(`${a.name} 的出生垫 (${p.x},${p.z}) 在空气墙外`);
    }
    line(`  ${a.name} · ${a.spawnPads.length} 块垫子`);
  }

  /* 海岛: 每台车必须落在不同的一座岛 */
  const island = getArena('island');
  for (let k = 0; k < 8; k++) {
    const seats = pickSeatSpawns(island, 4, () => (k * 0.37 + 0.11) % 1);
    const used = new Set(seats.map((p) => islandIndexAt(p.x, p.z)));
    if (used.size !== 4) problems.push(`海岛的四人局有 ${used.size} 座岛, 不是四座`);
  }
}

/* ---------- C. 建出来的世界 ---------- */
{
  line('\n=== C. 建世界 ===');
  for (const a of ARENAS) {
    const p = createPhysics(RAPIER, { arena: a });
    const ground = p.terrain.heightAt;
    const pt = p.player.chassis.translation();
    const et = p.enemy.chassis.translation();
    const py = ground(pt.x, pt.z);
    const ey = ground(et.x, et.z);

    line(`  ${a.name}  地形剖面 ${p.terrain.profile}  木桶 ${p.props.filter((x) => x.kind === 'barrel').length}  掩体 ${p.barriers.length}`);
    line(`    玩家 y=${pt.y.toFixed(2)} (地面 ${py.toFixed(2)})  敌方 y=${et.y.toFixed(2)} (地面 ${ey.toFixed(2)})`);

    if (a.terrain !== 'flat' && p.terrain.flat) problems.push(`${a.name} 建出来还是平地`);
    if (p.barriers.length !== a.barriers.length) problems.push(`${a.name} 的掩体数量不对`);
    /*
     * 车体原点在车架中心, 不在轮底: 离地约 0.94 米是悬挂行程加车架半高.
     * 判据是 两个出生点的离地量一致, 且落在合理区间 —— 直接比 y 与地面高度
     * 会把所有场地都判成错的.
     */
    const pyOff = pt.y - py;
    const eyOff = et.y - ey;
    if (!(pyOff > 0.6 && pyOff < 1.4) || !(eyOff > 0.6 && eyOff < 1.4)) {
      problems.push(`${a.name} 的车没有摆在出生点地面上 (离地 ${pyOff.toFixed(2)} / ${eyOff.toFixed(2)})`);
    }
    if (Math.abs(pyOff - eyOff) > 0.2) problems.push(`${a.name} 两个出生点的离地量不一致`);
  }
}

/* ---------- D. 掩体是静的, 而且进得了反查表 ---------- */
{
  line('\n=== D. 掩体属性 ===');
  const a = ARENAS[0];
  const p = createPhysics(RAPIER, { arena: a });
  let fixed = 0;
  let registered = 0;
  for (const b of p.barriers) {
    if (!b.body.isDynamic()) fixed++;
    if (p.partByCollider.has(b.collider.handle)) registered++;
  }
  const hp = p.barriers.map((b) => b.part.maxHp);
  line(`  固定刚体 ${fixed} / ${p.barriers.length}  进反查表 ${registered} / ${p.barriers.length}`);
  line(`  血量 ${hp.join(' / ')}  木桶 ${p.props.find((x) => x.kind === 'barrel').part.maxHp}`);

  if (fixed !== p.barriers.length) problems.push('有掩体是动态刚体, 会被推走');
  if (registered !== p.barriers.length) problems.push('有掩体没进反查表, 炮弹打上去算打空');
  const barrelHp = p.props.find((x) => x.kind === 'barrel').part.maxHp;
  if (!(Math.min(...hp) > barrelHp)) problems.push('水泥墩比木桶还脆, 掩体不成立');
  /* 血量必须按体积给: 同一个 id 逐条对上 arenas.js 里那一面的尺寸 */
  for (let i = 0; i < p.barriers.length; i++) {
    if (p.barriers[i].part.maxHp !== barrierHp(a.barriers[i])) {
      problems.push(`第 ${i + 1} 面墙的血量不是按体积给的`);
    }
  }
}

/* ---------- E. 掩体挡得住炮弹 ---------- */
{
  line('\n=== E. 炮弹打在墙上 ===');
  /*
   * 用一个只放一面墙的临时场地, 把玩家摆在墙前 10 米正对着它 (玩家朝 -Z, 所以墙在 -10).
   * 这样弹道不用碰运气 —— 我们要验的是 命中结算走没走到掩体,
   * 不是在测玩家枪法.
   */
  const spec = compile(starterBlueprint(), { id: 'player' });
  const arena = {
    id: 'test',
    name: '测试墙',
    terrain: 'flat',
    barrels: { count: 0 },
    barriers: [{ x: 0, z: -10, w: 6, h: 1.6, d: 1, yaw: 0 }],
  };
  const p = createPhysics(RAPIER, { arena, playerSpec: spec, enemy: false });
  const wall = p.barriers[0];
  const before = wall.part.hp;

  for (let i = 0; i < 120 && wall.part.hp === before; i++) {
    const fire = i % 20 === 0;
    if (fire) p.player.weapon.cool = 0;
    stepPhysics(p, [{ ...IDLE, engines: fire ? [true] : [] }]);
  }

  line(`  墙的血量 ${before} -> ${wall.part.hp.toFixed(0)}`);
  if (wall.part.hp >= before) problems.push('炮弹打在墙上不算命中 (掩体挡不住也拦不住)');
}

/* ---------- F. 掩体可以被摧毁 ---------- */
{
  line('\n=== F. 打穿掩体 ===');
  const arena = {
    id: 'test2',
    name: '测试墙',
    terrain: 'flat',
    barrels: { count: 0 },
    barriers: [{ x: 0, z: -10, w: 4, h: 1.6, d: 1, yaw: 0 }],
  };
  const p = createPhysics(RAPIER, { arena, enemy: false });
  const wall = p.barriers[0];
  const handle = wall.collider.handle;

  damageProp(p, wall, 'he', 99999);

  line(`  已摧毁 ${wall.dead}  残留反查 ${p.partByCollider.has(handle)}  刚体 ${wall.body ? '还在' : '已移除'}`);
  const ev = p.pendingHits.find((e) => e.prop === wall);
  line(`  事件类型 ${ev ? ev.type : '缺失'}`);

  if (!wall.dead) problems.push('掩体打不穿');
  if (p.partByCollider.has(handle)) problems.push('掩体碎了但反查表还留着它');
  if (wall.body) problems.push('掩体碎了但刚体没移除');
  if (!ev || ev.type !== 'stone') problems.push('掩体碎掉没有发 stone 事件, 表现层会当成木头');
}

/* ---------- G. 起伏地形上能正常开 ---------- */
{
  line('\n=== G. 起伏地形行驶 ===');
  const a = getArena('dunes');
  const spec = compile(starterBlueprint(), { id: 'player' });
  const p = createPhysics(RAPIER, { arena: a, playerSpec: spec, enemy: false });
  const start = p.player.chassis.translation();
  for (let i = 0; i < 200; i++) stepPhysics(p, [{ ...IDLE, throttle: 1 }]);
  const end = p.player.chassis.translation();
  const moved = Math.hypot(end.x - start.x, end.z - start.z);
  const groundY = p.terrain.heightAt(end.x, end.z);

  line(`  三秒行进 ${moved.toFixed(1)} m  最终 y=${end.y.toFixed(2)}  地面 ${groundY.toFixed(2)}`);
  if (moved < 8) problems.push('起伏地形上三秒走不到 8 米, 车被地形卡住了');
  if (end.y < groundY - 1.5) problems.push('车陷进地形里');
}

/* ---------- H. 每张图上都打得起来 ---------- */
{
  line('\n=== H. 各场地实战 ===');
  const DT = 1 / 60;
  const IDLE_IN = { steer: 0, throttle: 0, brake: false, fire: false };

  for (const a of ARENAS) {
    const p = createPhysics(RAPIER, {
      arena: a,
      enemySpec: enemyPreset(DIFFICULTY.normal.car),
      spawnRand: seededRand(0x51ca + ARENAS.indexOf(a)),
    });
    const ai = new AIDriver(p.enemy, p.player, { personality: 'brawler', difficulty: 'normal' });

    let closest = Infinity;
    let minUp = 1;
    let impacts = 0;
    const startAmmo = p.enemy.weapon.slots.reduce((s, x) => s + x.ammo, 0);

    /* 随机出生把开局距离拉到 120 米以上, 25 秒不够跨过整张图; 一分钟足够 */
    for (let i = 0; i < 3600; i++) {
      const hits = stepPhysics(p, [IDLE_IN, ai.update(DT)]);
      impacts += hits.length;
      const d = Math.hypot(
        p.enemy.chassis.translation().x - p.player.chassis.translation().x,
        p.enemy.chassis.translation().z - p.player.chassis.translation().z
      );
      closest = Math.min(closest, d);
      minUp = Math.min(minUp, upOf(p.enemy.chassis.rotation()));
    }

    const ammoLeft = p.enemy.weapon.slots.reduce((s, x) => s + x.ammo, 0);
    line(`  ${a.name}  最近 ${closest.toFixed(1)} m  撞击 ${impacts} 次  开火 ${startAmmo - ammoLeft} 发  最低 upY ${minUp.toFixed(2)}`);

    /*
     * 判据只要求 打得到 与 不翻车. AI 的站位细节由 test/ai.mjs 管,
     * 这里的问题是 这张图会不会让 AI 找不到人, 或者卡在坡上翻掉.
     */
    if (closest > 18) problems.push(`${a.name} 上 AI 一分钟都没接近到 18 米内`);
    if (minUp < 0.3) problems.push(`${a.name} 上 AI 翻车了`);
  }
}

/* ---------- I. 水面与桥头衔接 ---------- */
{
  line('\n=== I. 水面与桥头 ===');
  const IDLE_IN = { steer: 0, throttle: 0, brake: false, fire: false };
  const p = createPhysics(RAPIER, { arena: getArena('island'), seed: 1 });
  const car = p.player;

  /* 桥头: 桥面高度 1.0, 岛岸也必须是 1.0, 差几厘米以上车就会磕一下 */
  let worstBridge = 0;
  for (const br of p.bridges || []) {
    const ya = p.terrain.heightAt(br.ax, br.az);
    const yb = p.terrain.heightAt(br.bx, br.bz);
    worstBridge = Math.max(worstBridge, Math.abs(ya - br.deck), Math.abs(yb - br.deck));
  }
  line(`  桥 ${(p.bridges || []).length} 条  桥头与地面的最大落差 ${worstBridge.toFixed(2)} m`);
  if (worstBridge > 0.35) problems.push('木桥端头与岛面接不上, 车会卡在桥头');

  /* 把人放到两座岛之间的水面上, 三秒后应当沉下去, 而且开不出炮 */
  car.chassis.setTranslation({ x: 0, y: 4, z: 0 }, true);
  car.chassis.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
  car.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
  car.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
  let submerged = false;
  let shots = 0;
  const before = p.projectiles.length;
  for (let i = 0; i < 180; i++) {
    stepPhysics(p, [{ steer: 0, throttle: 1, brake: false, engines: [true] }]);
    if (car.submerged) submerged = true;
  }
  shots = p.projectiles.length - before;
  const t = car.chassis.translation();
  line(`  落水后 y=${t.y.toFixed(2)}  沉底=${car.submerged}  水下开炮 ${shots} 发`);

  if (!submerged) problems.push('车开进水里没有进入沉底状态');
  if (t.y > -0.2) problems.push('车在水里没有往下沉');
  if (shots > 0) problems.push('沉在水里的车还能把炮弹打出去');
}

/* ---------- J. 诺曼底工事与战壕 ---------- */
{
  line('\n=== J. 诺曼底工事与战壕 ===');
  const a = getArena('normandy');
  const bunkers = a.barriers.filter((b) => b.kind === 'bunker').length;
  const bags = a.barriers.filter((b) => b.kind === 'sandbag').length;
  const posts = (a.decor.posts || []).length;
  line(`  碉堡 ${bunkers} 座  沙袋 ${bags} 段  木桩 ${posts} 根  战壕 ${COAST_TRENCHES.length} 道`);

  if (bunkers < 5) problems.push('崖上的碉堡少于五座');
  if (bags < 8) problems.push('滩头与战壕沿的沙袋少于八段');
  if (!COAST_TRENCHES.length) problems.push('海岸没有挖战壕');

  /* 壕底要比两侧地面低一米以上, 否则 只是染色 不是工事 */
  for (const t of COAST_TRENCHES) {
    const mx = (t.x0 + t.x1) / 2;
    const mz = (t.z0 + t.z1) / 2;
    const mid = profileHeight('coast', mx, mz);
    const out = profileHeight('coast', mx, mz + 8);
    if (out - mid < 1.0) problems.push(`战壕 (${mx},${mz}) 只比地面低 ${(out - mid).toFixed(2)} 米`);
  }

  /* 滩上的出生垫必须在水线以上: 在水里开局等于一开局就沉底 */
  for (const p of a.spawnPads) {
    const y = spawnHeightOf('coast', p.x, p.z);
    if (p.z < 0 && y < 0.02) problems.push(`诺曼底滩头出生垫 (${p.x},${p.z}) 在水下`);
  }
}

line('\n=== 结论 ===');
if (problems.length === 0) line('  全部通过');
else {
  for (const p of problems) line(`  × ${p}`);
  process.exitCode = 1;
}
