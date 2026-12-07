/* @file test/net.mjs | 联机快照验收: 规则机 / 丧尸 / 世界物 / 车辆状态 / 事件 | 见 .agents/MAP.md */
/*
 * 联机快照的验收.
 *
 * 这里不跑 WebSocket, 也不建物理世界: 房主与客机各造一份 假车 + 假物理,
 * 重点检查 快照里的字段有没有被漏掉, 以及客机有没有把字段真的写回本地.
 * 客机不 step 物理, 它看到的一切都必须来自这一份数据, 所以这些字段
 * 少一个, 玩家那边就会多一个永远不动的 HUD 或永远不掉的木桶.
 */
import { createMatch, finish } from '../src/match.js';
import { createHorde } from '../src/horde.js';
import { createBombard } from '../src/bombard.js';
import { NetBattle } from '../src/net-battle.js';
import { createModeState, applyModeSnapshot, MODE_NET } from '../src/modes.js';

let pass = 0;
let fail = 0;

function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  ok   ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (extra ? '  ' + extra : ''));
  }
}

function pose(x, y, z) {
  return {
    translation: () => ({ x, y, z }),
    rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
    linvel: () => ({ x: 2, y: 0, z: 1 }),
    setTranslation() {},
    setRotation() {},
    setLinvel() {},
  };
}

function makeCar(id, seat, opts = {}) {
  const blocks = (opts.blocks || [
    { slot: 'frame', hp: 100, maxHp: 100 },
    { slot: 'booster', hp: 100, maxHp: 100, heat: 0.2, overheated: false },
  ]).map((b) => ({ ...b }));
  return {
    id,
    name: opts.name || `车${seat}`,
    seatIndex: seat,
    chassis: pose(0, 1, 0),
    parts: { blocks, wheels: opts.wheels || [] },
    rider: { alive: true, hp: 100, maxHp: 100 },
    wrecked: false,
    empTimer: 0,
    fuel: { value: 80, cap: 100 },
    stats: { shots: 3, hits: 2, dealt: 40 },
    curve: { charge: 0.4, active: false, overload: 0 },
    shield: null,
    weapon: {
      slots: [{
        weapon: 'ap',
        ammo: 20,
        inMag: 6,
        reload: 0,
        cool: 0,
        heat: 0,
        overheated: false,
        enabled: true,
        elev: 0,
        beam: null,
      }],
    },
  };
}

function makePhysics(cars) {
  return {
    cars,
    player: cars[0],
    projectiles: [],
    outcome: null,
    match: createMatch({
      mode: 'annihilation',
      timeLimit: 90,
      seats: cars.map((c, i) => ({ name: c.name, team: i % 2 ? 'blue' : 'red' })),
    }),
    horde: createHorde(),
    bombard: createBombard({ arenaRadius: 100 }),
    props: [],
    pickups: null,
    debris: [],
    splinters: [],
    blows: [],
    tears: [],
    boosts: [],
    curveEvents: [],
    pickupEvents: [],
    clock: 0,
  };
}

function stubBody(x, y, z, qx = 0, qy = 0, qz = 0, qw = 1) {
  let p = { x, y, z };
  let q = { x: qx, y: qy, z: qz, w: qw };
  return {
    translation: () => p,
    rotation: () => q,
    setTranslation: (v) => { p = { ...v }; },
    setRotation: (v) => { q = { ...v }; },
  };
}

console.log('联机快照');

{
  const hostCars = [makeCar('a', 0), makeCar('b', 1, { name: '对手' })];
  const host = new NetBattle({
    net: {},
    isHost: true,
    mySeat: 0,
    physics: makePhysics(hostCars),
    scene: null,
  });
  const p = host.physics;

  /* 规则机: 时钟 / 分数 / 击杀 / 复活倒计时 */
  p.match.clock = 42.5;
  p.match.scores[0] = 120;
  p.match.scores[1] = 30;
  p.match.kills[0] = 1;
  p.match.deaths[1] = 1;
  p.match.zombieKills[0] = 2;
  p.match.respawnAt[1] = 45.5;
  p.clock = 42.5;

  /* 车辆: 损伤 / 弹药 / 油量 / 曲率 / 护盾 / 速度 */
  hostCars[0].parts.blocks[0].hp = 60;
  hostCars[0].weapon.slots[0].ammo = 11;
  hostCars[0].weapon.slots[0].reload = 0.8;
  hostCars[0].weapon.slots[0].beam = {
    x: 0, y: 1, z: 0, ex: 0, ey: 1, ez: 3,
  };
  hostCars[0].shield = { active: true, x: 0, y: 1, z: 0, radius: 2.2 };
  hostCars[0].uprightPhase = 'windup';
  hostCars[0].uprightTimer = 1.25;

  /* 丧尸: 一只跑, 一只趴在 1 号车上 */
  p.horde.list = [
    { id: 7, x: 3, y: 0, z: 4, yaw: 0.2, phase: 0.4, state: 'run', seat: -1, local: null },
    {
      id: 8, x: 0, y: 1, z: 0, yaw: 0.6, phase: 0.9, state: 'ride', seat: 1,
      local: { x: 0.5, y: 1.2, z: -0.5 },
    },
  ];
  for (const z of p.horde.list) {
    z.wx = z.x;
    z.wy = z.y;
    z.wz = z.z;
  }

  /* 轰炸圈与木桶 / 补给 / 碎块 */
  p.bombard.strikes = [{ id: 1, x: 5, z: 6, t: 1.2 }];
  p.props.push({
    id: 5,
    kind: 'barrel',
    fixed: false,
    dead: true,
    body: stubBody(1, 0.5, 2),
  });
  p.pickups = { list: [{ id: 0, active: false, x: 8, y: 0, z: 9, phase: 1.1 }] };
  p.debris.push({
    id: 9,
    carId: 'a',
    origin: { x: 0.2, y: 0.3, z: 0.4 },
    blocks: [1],
    wheels: [],
    body: stubBody(10, 1, 2, 0, 0.2, 0, 0.9),
  });
  p.splinters.push({ id: 3, w: 0.1, h: 0.4, d: 0.05, body: stubBody(4, 0.1, 5) });

  /* 收局数据 */
  finish(p.match, hostCars, 'time');

  const s = host.buildSnapshot();
  ok('快照带规则机时钟', s.m && s.m[0] === 42.5, s.m ? `实际 ${s.m[0]}` : '缺 m');
  ok('快照带比分', s.m && s.m[2][0] === 120 && s.m[2][1] === 30);
  ok('快照带复活倒计时', s.m && Math.abs(s.m[6][1] - 45.5) < 0.01);
  ok('快照带收局结果', s.r && s.r[0] === p.match.result.winnerSeat, s.r ? `实际 ${s.r[0]}` : '缺 r');
  ok('快照带丧尸', s.z && s.z.length === 2 && s.z[1][6] === 1);
  ok('快照带轰炸圈', s.bm && s.bm.length === 1 && s.bm[0][3] === 1.2);
  ok('快照带木桶生死', s.po && s.po[0][8] === 1);
  ok('快照带补给状态', s.pu && s.pu[0][1] === 0);
  ok('快照带碎块', s.db && s.db[0][12][0] === 1);
  ok('快照带木片', s.sp && s.sp.length === 1);
  ok('快照带损伤百分比', s.c[0][16] && s.c[0][16][0][1] === 40, s.c[0][16] ? `实际 ${s.c[0][16][0][1]}` : '缺 dmg');
  ok('快照带弹药', s.c[0][15][0][0] === 11);
  ok('快照带油量', s.c[0][14] === 80);
  ok('快照带曲率', s.c[0][20][0] === 0.4);
  ok('快照带护盾', s.c[0][18][0] === 1 && s.c[0][18][4] === 2.2);
  ok('快照带速度', s.c[0][13][0] === 2 && s.c[0][13][2] === 1);
  ok(
    '快照带复位阶段',
    s.c[0][21] === 'windup' && s.c[0][22] === 1.25,
    `实际 ${s.c[0][21]} / ${s.c[0][22]}`,
  );

  /* 客机 */
  const clientCars = [makeCar('a', 0), makeCar('b', 1, { name: '对手' })];
  const client = new NetBattle({
    net: {},
    isHost: false,
    mySeat: 0,
    physics: makePhysics(clientCars),
    scene: null,
  });
  const cp = client.physics;
  cp.props.push({
    id: 5,
    kind: 'barrel',
    fixed: false,
    dead: false,
    body: stubBody(1, 0.5, 2),
  });
  cp.pickups = { list: [{ id: 0, active: true, x: 0, y: 0, z: 0, phase: 0 }] };

  let over = null;
  client.onOver = (seat, ws, res) => { over = { seat, ws, res }; };
  client.receiveSnapshot(s);

  ok('客机收到规则机时钟', cp.match.clock === 42.5, `实际 ${cp.match.clock}`);
  ok('客机收到比分', cp.match.scores[0] === 120 && cp.match.scores[1] === 30);
  ok('客机收到复活倒计时', Math.abs(cp.match.respawnAt[1] - 45.5) < 0.01);
  ok('客机收到收局结果', cp.match.result && cp.match.result.winnerSeat === p.match.result.winnerSeat);
  ok('客机触发收局回调', over && over.res && over.res.bestSeat === p.match.result.bestSeat);
  ok('客机生成丧尸列表', cp.horde.list.length === 2);
  ok('客机识别趴车的丧尸', cp.horde.list[1].state === 'ride' && cp.horde.list[1].seat === 1);
  ok('客机收到轰炸圈', cp.bombard.strikes.length === 1 && cp.bombard.strikes[0].t === 1.2);
  ok('客机木桶判死', cp.props[0].dead === true);
  ok('客机补给隐藏', cp.pickups.list[0].active === false && cp.pickups.list[0].x === 8);
  ok('客机生成碎块', cp.debris.length === 1 && cp.debris[0].blocks[0] === 1);
  ok('客机碎块位姿可读', cp.debris[0].body.translation().x === 10);
  ok('客机生成木片', cp.splinters.length === 1 && cp.splinters[0].w === 0.1);
  ok('客机方块血量', clientCars[0].parts.blocks[0].hp === 60);
  ok('客机弹药', clientCars[0].weapon.slots[0].ammo === 11);
  ok('客机换弹进度', clientCars[0].weapon.slots[0].reload === 0.8);
  ok('客机激光光柱', clientCars[0].weapon.slots[0].beam && clientCars[0].weapon.slots[0].beam.ez === 3);
  ok('客机油量', clientCars[0].fuel.value === 80);
  ok('客机曲率', clientCars[0].curve.charge === 0.4);
  ok('客机护盾', clientCars[0].shield && clientCars[0].shield.radius === 2.2);
  ok('客机速度', clientCars[0].chassis.linvel().x === 2);
  ok(
    '客机收到复位阶段',
    clientCars[0].uprightPhase === 'windup' && clientCars[0].uprightTimer === 1.25,
    `实际 ${clientCars[0].uprightPhase} / ${clientCars[0].uprightTimer}`,
  );

  /* 炮位开关与仰角从客机发回房主 */
  host.receiveInput({
    seat: 1,
    s: 0,
    h: 0,
    b: 0,
    c: 0,
    e: '1',
    w: [[0, 450]],
  });
  const remote = hostCars[1].weapon.slots[0];
  ok('房主收到炮位开关', remote.enabled === false);
  ok('房主收到仰角', Math.abs(remote.elev - 0.45) < 1e-6);

  /* 事件: 爆炸 / 断裂 / 喷焰 / 曲率 / 补给 */
  host.noteBlow({ car: hostCars[1], x: 2, y: 1, z: 3 });
  host.noteTear({ car: hostCars[1], x: 4, y: 1, z: 5, blocks: 3, heavy: true });
  host.noteBoost({ point: { x: 1, y: 0, z: 2 }, dir: { x: 0, z: 1 } });
  host.noteCurve({ car: hostCars[1], type: 'start' });
  host.notePickup({ kind: 'fuel', car: clientCars[0], amount: 20, x: 1, y: 0, z: 2 });
  const s2 = host.buildSnapshot();
  ok('快照带一次性事件', s2.ev && s2.ev.length === 5, s2.ev ? `实际 ${s2.ev.length}` : '缺 ev');
  client.receiveSnapshot(s2);
  ok('客机还原爆炸', cp.blows.length === 1 && cp.blows[0].car.seatIndex === 1);
  ok('客机还原断裂', cp.tears.length === 1 && cp.tears[0].blocks === 3);
  ok('客机还原喷焰', cp.boosts.length === 1 && cp.boosts[0].dir.z === 1);
  ok('客机还原曲率启停', cp.curveEvents.length === 1 && cp.curveEvents[0].type === 'start');
  ok('客机只提示自己的补给', cp.pickupEvents.length === 1 && cp.pickupEvents[0].amount === 20);
}

/*
 * 玩法模式的私有状态.
 *
 * 客机不 step 模式: 圈不会缩, 核心不会落, 炸弹不会换人. 这三件事全靠快照,
 * 少一个字段客机就是一个 永远不动的世界 —— 于是单独一段验 打包 / 还原 双向.
 */
{
  const near = (a, b) => Math.abs(a - b) < 0.02;

  const hostCars = [makeCar('a', 0), makeCar('b', 1, { name: '对手' })];
  const hp = makePhysics(hostCars);
  hp.modeEvents = [];
  hp.modeState = createModeState('ring', { seats: 2, names: ['甲', '乙'], arenaRadius: 100 });
  hp.modeState.radius = 55;
  hp.modeState.timer = 12.5;
  hp.modeState.stage = 3;
  hp.modeState.clock = 41.2;
  hp.modeState.scores[0] = 7;
  hp.modeState.scores[1] = 2;

  const host = new NetBattle({ net: {}, isHost: true, mySeat: 0, physics: hp, scene: null });
  host.noteModeEvent({ type: 'ringShrink', point: { x: 0, y: 0, z: 0 }, radius: 55 });
  const s = host.buildSnapshot();
  ok('快照带模式状态', Array.isArray(s.md) && s.md[1] === 'ring', s.md ? `实际 ${s.md[1]}` : '缺 md');
  ok('快照带模式事件', s.mo && s.mo.length === 1 && s.mo[0][0] === 'ringShrink');

  const clientCars = [makeCar('a', 0), makeCar('b', 1, { name: '对手' })];
  const cp = makePhysics(clientCars);
  cp.modeEvents = [];
  cp.modeState = createModeState('ring', { seats: 2, names: ['甲', '乙'], arenaRadius: 100 });
  const client = new NetBattle({ net: {}, isHost: false, mySeat: 0, physics: cp, scene: null });
  client.receiveSnapshot(s);

  ok('客机收到圈半径', near(cp.modeState.radius, 55), `实际 ${cp.modeState.radius}`);
  ok('客机收到圈计时', near(cp.modeState.timer, 12.5));
  ok('客机收到收缩阶段', cp.modeState.stage === 3);
  ok('客机收到模式分', cp.modeState.scores[0] === 7 && cp.modeState.scores[1] === 2);
  ok('客机还原模式事件', cp.modeEvents.length === 1 && cp.modeEvents[0].type === 'ringShrink');
  ok('客机事件带半径', cp.modeEvents[0] && near(cp.modeEvents[0].radius, 55));

  /* 炸弹车: 持有者 / 引信 / 锁定 / 挨炸表 */
  const bh = makePhysics([makeCar('a', 0), makeCar('b', 1)]);
  bh.modeEvents = [];
  bh.modeState = createModeState('bomb', { seats: 2, names: ['甲', '乙'] });
  bh.modeState.holder = 1;
  bh.modeState.fuse = 17.4;
  bh.modeState.lock = 1.2;
  bh.modeState.burned[0] = true;
  const bh1 = new NetBattle({ net: {}, isHost: true, mySeat: 0, physics: bh, scene: null });
  bh1.noteModeEvent({ type: 'bombPass', car: bh.cars[1], from: bh.cars[0], point: { x: 1, y: 0, z: 2 } });
  const sb = bh1.buildSnapshot();

  const bc = makePhysics([makeCar('a', 0), makeCar('b', 1)]);
  bc.modeEvents = [];
  bc.modeState = createModeState('bomb', { seats: 2, names: ['甲', '乙'] });
  const bc1 = new NetBattle({ net: {}, isHost: false, mySeat: 0, physics: bc, scene: null });
  bc1.receiveSnapshot(sb);
  ok('客机收到炸弹持有者', bc.modeState.holder === 1, `实际 ${bc.modeState.holder}`);
  ok('客机收到引信', near(bc.modeState.fuse, 17.4));
  ok('客机收到锁定', near(bc.modeState.lock, 1.2));
  ok('客机收到挨炸表', bc.modeState.burned[0] === true);
  ok('客机事件的车型号能对上', bc.modeEvents[0] && bc.modeEvents[0].car === bc.cars[1]);

  /* 曲率核心: 落点 / 剩余 / 充能峰值 */
  const ch = makePhysics([makeCar('a', 0), makeCar('b', 1)]);
  ch.modeEvents = [];
  ch.modeState = createModeState('core', { seats: 2, names: ['甲', '乙'] });
  ch.modeState.core = { x: 4.5, z: -6.5, left: 9.2, born: 0 };
  ch.modeState.charge[1] = 2.4;
  ch.modeState.boostUntil[0] = 88.5;
  const ch1 = new NetBattle({ net: {}, isHost: true, mySeat: 0, physics: ch, scene: null });
  const sc = ch1.buildSnapshot();

  const cc = makePhysics([makeCar('a', 0), makeCar('b', 1)]);
  cc.modeEvents = [];
  cc.modeState = createModeState('core', { seats: 2, names: ['甲', '乙'] });
  const cc1 = new NetBattle({ net: {}, isHost: false, mySeat: 0, physics: cc, scene: null });
  cc1.receiveSnapshot(sc);
  ok('客机收到核心落点', cc.modeState.core && near(cc.modeState.core.x, 4.5) && near(cc.modeState.core.z, -6.5));
  ok('客机收到核心剩余', cc.modeState.core && near(cc.modeState.core.left, 9.2));
  ok('客机收到充能峰值', near(Math.max(...cc.modeState.charge), 2.4), `实际 ${Math.max(...cc.modeState.charge)}`);
  ok('客机收到加成到期', near(cc.modeState.boostUntil[0], 88.5));

  /* 核心消失之后客机也要收回去, 否则场上留一个没有效果的光柱 */
  ch.modeState.core = null;
  cc1.receiveSnapshot(ch1.buildSnapshot());
  ok('核心没了客机也清掉', cc.modeState.core === null);

  /* 版本 / 模式对不上: 拒绝写入, 且不把老房主的快照当成 全零状态 */
  const bad = makePhysics([makeCar('a', 0), makeCar('b', 1)]);
  bad.modeEvents = [];
  bad.modeState = createModeState('ring', { seats: 2, names: ['甲', '乙'] });
  bad.modeState.radius = 88;
  const mism = [MODE_NET + 9, 'ring', 1, [0, 0], 10, 1, 0];
  ok('版本不对不写入', applyModeSnapshot(bad.modeState, mism) === false && bad.modeState.radius === 88);
  ok('模式 id 不对不写入', applyModeSnapshot(bad.modeState, [MODE_NET, 'bomb', 1]) === false);

  /* 老房主: 快照里没有 md, 客机要记下 缺模式, 只提示一次 */
  let warned = 0;
  const oldHost = new NetBattle({ net: {}, isHost: false, mySeat: 0, physics: bad, scene: null });
  oldHost.onModeMissing = () => { warned++; };
  const noMd = host.buildSnapshot();
  delete noMd.md;
  oldHost.receiveSnapshot(noMd);
  oldHost.receiveSnapshot(noMd);
  ok('老房主只提示一次', warned === 1, `实际 ${warned}`);
  ok('老房主不把客机状态清零', bad.modeState.radius === 88, `实际 ${bad.modeState.radius}`);
}

console.log(`\n通过 ${pass} 项, 失败 ${fail} 项`);
if (fail) process.exitCode = 1;
