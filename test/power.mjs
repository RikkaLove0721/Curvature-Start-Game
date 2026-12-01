/*
 * 动力组与引擎配对的验收.
 *
 * 这一套规则有四层, 任何一层错都会让玩家遇到 按了键没反应:
 * 1. 编号: 引擎自动领 最小空号, 删掉中间那台之后新放的复用它的号;
 * 2. 配对: 引擎↔动力组物品 双向可配, 删引擎要把它身上的全解绑;
 * 3. 编译: 键位序号, 逐轮出力, 极速加权;
 * 4. 运行时: 按对键才响, 引擎被打掉那一路才哑, 助推烧油而枪不烧.
 *
 * 运行: node test/power.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createBlueprint, placeCell, compile, validate, analyze, starterBlueprint } from '../src/parts.js';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { applyDamage } from '../src/damage.js';
import { breakPart } from '../src/breakage.js';
import {
  MAX_ENGINES,
  bindPower,
  boundTo,
  engineCells,
  engineKeyLabel,
  engineName,
  nextEngineId,
  normalizeBindings,
  pairLineFor,
  powerCells,
  unbindEngine,
  unbindPower,
  unboundPower,
} from '../src/power.js';
import { CONFIG } from '../src/config.js';
import { packBlueprint, unpackBlueprint } from '../src/presets.js';
import { Builder } from '../src/builder.js';

await RAPIER.init();

const IDLE = { steer: 0, throttle: 0, brake: false, fire: false, curve: false, engines: new Array(10).fill(false) };
const GO = { ...IDLE, throttle: 1 };
const problems = [];
const line = (s) => console.log(s);
const bad = (s) => problems.push(s);

/* 带指定引擎数与若干枪的车 */
function build(engines, guns) {
  const bp = createBlueprint();
  for (let x = -1; x <= 1; x++) for (let z = -2; z <= 2; z++) placeCell(bp, x, 0, z, 'frame');
  placeCell(bp, 0, 1, 2, 'seat', 0);
  placeCell(bp, 0, 1, -1, 'tank');
  for (let i = 0; i < engines; i++) placeCell(bp, 1 - i * 2, 1, -2, 'engine');
  for (let i = 0; i < guns; i++) placeCell(bp, -1 + i, 0, 3, 'gun', 0);
  placeCell(bp, 2, 0, 2, 'steer', 0, 's');
  placeCell(bp, -2, 0, 2, 'steer', 0, 's');
  placeCell(bp, 2, 0, -2, 'drive', 0, 's');
  placeCell(bp, -2, 0, -2, 'drive', 0, 's');
  return bp;
}

const key = (i) => {
  const a = new Array(10).fill(false);
  a[i] = true;
  return a;
};

/* ---------- A. 编号 ---------- */
{
  line('\n=== A. 引擎编号 ===');
  const bp = build(3, 0);
  const ids = engineCells(bp).map((c) => c.eid);
  line(`  三台引擎编号 ${ids.join('/')}  名字 ${engineCells(bp).map((c) => engineName(c.eid)).join('/')}`);
  if (ids.join(',') !== '1,2,3') bad('引擎编号不是 1/2/3');

  /* 删掉 引擎2, 新放一台应该又叫 引擎2 */
  const second = engineCells(bp)[1];
  bp.delete(`${second.x},${second.y},${second.z}`);
  line(`  删掉引擎2 之后 可用号 ${nextEngineId(bp)}`);
  if (nextEngineId(bp) !== 2) bad('删掉中间那台之后, 新引擎没有复用它的编号');

  /* 十台上限 */
  const many = build(0, 0);
  for (let i = 0; i < MAX_ENGINES; i++) placeCell(many, i - 5, 1, -3, 'engine');
  const overflow = placeCell(many, 0, 2, -3, 'engine');
  line(`  放满 ${MAX_ENGINES} 台之后再放: ${overflow ? '成功(不该)' : '被拒绝'}`);
  if (overflow) bad('引擎数量没有十台上限');
  if (engineCells(many).length !== MAX_ENGINES) bad('引擎数量不是 10');

  /* 键位标签 */
  line(`  按键标签 ${[0, 1, 2, 9].map(engineKeyLabel).join(' / ')}`);
  if (engineKeyLabel(0) !== 'Shift' || engineKeyLabel(1) !== '1' || engineKeyLabel(9) !== '9') {
    bad('引擎键位标签不对');
  }
}

/* ---------- B. 配对与解绑 ---------- */
{
  line('\n=== B. 配对 ===');
  const bp = build(2, 2);
  const engines = engineCells(bp);
  const guns = powerCells(bp);
  line(`  引擎 ${engines.length}  动力组物品 ${guns.length}  未配对 ${unboundPower(bp).length}`);
  if (unboundPower(bp).length !== 2) bad('新放的枪没有默认未配对');

  /* 双向配对 */
  if (!bindPower(guns[0], engines[1])) bad('从物品挂到引擎失败');
  if (!bindPower(guns[1], engines[0])) bad('从物品挂到另一台引擎失败');
  line(`  接线 ${guns[0].bind} / ${guns[1].bind}`);
  if (guns[0].bind !== 2 || guns[1].bind !== 1) bad('配对结果不对');
  if (boundTo(bp, 2).length !== 1) bad('按引擎反查不到挂上去的物品');

  /* 取消配对 */
  unbindPower(guns[0]);
  if (guns[0].bind) bad('取消配对没有生效');
  if (unboundPower(bp).length !== 1) bad('取消之后未配对计数不对');

  /* 删引擎 → 全解绑 */
  bindPower(guns[0], engines[1]);
  unbindEngine(bp, 2);
  line(`  删掉引擎2 之后 它的物品 bind=${guns[0].bind}`);
  if (guns[0].bind) bad('删引擎没有解绑它身上的物品');

  /* 旧车兼容 */
  const legacy = build(1, 1);
  powerCells(legacy)[0].bind = null;
  const n = normalizeBindings(legacy);
  line(`  normalizeBindings 补了 ${n} 条接线`);
  if (n !== 1 || powerCells(legacy)[0].bind !== 1) bad('旧车没有被自动挂到引擎1');
}

/* ---------- C. 编译: 键位与出力 ---------- */
{
  line('\n=== C. 编译 ===');
  const bp = build(2, 2);
  const engines = engineCells(bp);
  const guns = powerCells(bp);
  bindPower(guns[0], engines[0]);
  bindPower(guns[1], engines[1]);
  const spec = compile(bp, { id: 'player' });

  line(`  引擎表 ${spec.engines.map((e) => `${e.name}(key${e.key})`).join(' ')}`);
  line(`  炮位键位 ${spec.weapon.slots.map((s) => s.engine).join('/')}`);
  if (spec.engines.length !== 2) bad('编译后引擎表数量不对');
  if (spec.weapon.slots[0].engine !== 0 || spec.weapon.slots[1].engine !== 1) {
    bad('炮位没有带上正确的键位序号');
  }

  /* 引擎数量不影响出力 */
  const one = compile(build(1, 0), { id: 'a' });
  const two = compile(build(2, 0), { id: 'b' });
  const force = (s) => s.drive.forcePerWheel * s.wheels.filter((w) => w.drive).length;
  line(`  一台引擎 ${force(one).toFixed(0)}N  两台 ${force(two).toFixed(0)}N`);
  if (Math.abs(force(one) - force(two)) > 1) bad('引擎数量仍在改变总推力');

  /* 动力轮数量与尺寸 */
  const small = compile(build(1, 0), { id: 's' });
  const bigBp = build(1, 0);
  placeCell(bigBp, 2, 0, -2, 'drive', 0, 'l');
  placeCell(bigBp, -2, 0, -2, 'drive', 0, 'l');
  const big = compile(bigBp, { id: 'l' });
  line(`  小轮 ${small.drive.maxSpeed.toFixed(1)}m/s  大轮 ${big.drive.maxSpeed.toFixed(1)}m/s`);
  if (!(big.drive.maxSpeed > small.drive.maxSpeed)) bad('大轮没有提高极速');
  if (!(force(big) > force(small))) bad('大轮没有提高推力');
}

/* ---------- D. 运行时: 按对键才响 ---------- */
{
  line('\n=== D. 按键与哑火 ===');
  const bp = build(2, 2);
  const engines = engineCells(bp);
  const guns = powerCells(bp);
  bindPower(guns[0], engines[0]); // Shift
  bindPower(guns[1], engines[1]); // 1
  const spec = compile(bp, { id: 'player' });
  const p = createPhysics(RAPIER, { playerSpec: spec, flat: true, barrels: false, enemy: false });
  const car = p.player;

  /* 只按 Shift: 只有引擎1 那门响 */
  for (let i = 0; i < 6; i++) stepPhysics(p, [{ ...IDLE, engines: key(0) }]);
  const afterShift = car.stats.shots;
  line(`  只按 Shift: 开火 ${afterShift} 发`);
  if (afterShift !== 1) bad('按 Shift 没有只让引擎1 的炮开火');

  /* 再按 1: 另一门响 */
  for (let i = 0; i < 90; i++) stepPhysics(p, [IDLE]);
  for (let i = 0; i < 6; i++) stepPhysics(p, [{ ...IDLE, engines: key(1) }]);
  line(`  再按 1: 累计 ${car.stats.shots} 发`);
  if (car.stats.shots !== 2) bad('按 1 没有让引擎2 的炮开火');

  /* 打掉引擎1 那块 → 它的炮哑, 引擎2 的照响 */
  const e1 = car.parts.blocks[car.engines[0].block];
  const res = applyDamage(e1, 'ap', 99999);
  breakPart(p, car, e1);
  car.engineAlive[0] = false;
  const before = car.stats.shots;
  for (let i = 0; i < 90; i++) stepPhysics(p, [IDLE]);
  for (let i = 0; i < 10; i++) stepPhysics(p, [{ ...IDLE, engines: key(0) }]);
  line(`  引擎1 被打掉后按 Shift: 新增 ${car.stats.shots - before} 发`);
  if (car.stats.shots !== before) bad('引擎被打掉之后它挂的炮还能开火');
  void res;

  /* 未接线: 怎么按都不响 */
  const bp2 = build(1, 1);
  const spec2 = compile(bp2, { id: 'x' });
  const p2 = createPhysics(RAPIER, { playerSpec: spec2, flat: true, barrels: false, enemy: false });
  for (let i = 0; i < 90; i++) stepPhysics(p2, [{ ...IDLE, fire: true, engines: new Array(10).fill(true) }]);
  line(`  未接线的炮 1.5s 内开火 ${p2.player.stats.shots} 发`);
  if (p2.player.stats.shots !== 0) bad('未配对的炮仍然能开火');
}

/* ---------- E. 助推: 按键 / 烧油 ---------- */
{
  line('\n=== E. 助推 ===');
  const bp = build(1, 0);
  placeCell(bp, 0, 0, -3, 'booster', 0);
  placeCell(bp, 0, 1, -3, 'booster', 0);
  const spec0 = compile(bp, { id: 'player' });
  const p = createPhysics(RAPIER, { playerSpec: spec0, flat: true, barrels: false, enemy: false });
  const car = p.player;

  /* 未接线: 按什么都没用 */
  stepPhysics(p, [{ ...IDLE, engines: key(0) }]);
  if (car.boosts) bad('未接线的助推点火了');

  /* 接上引擎1 之后按 Shift 才喷 */
  const boosterCells = powerCells(bp);
  void boosterCells;
  const withBind = (() => {
    const b = build(1, 0);
    placeCell(b, 0, 0, -3, 'booster', 0);
    normalizeBindings(b);
    return compile(b, { id: 'player' });
  })();
  const p3 = createPhysics(RAPIER, { playerSpec: withBind, flat: true, barrels: false, enemy: false });
  const fuel0 = p3.player.fuel.value;
  for (let i = 0; i < 3; i++) stepPhysics(p3, [{ ...IDLE, engines: key(0) }]);
  line(`  Shift 点火 ${p3.player.boosts} 次  油 ${fuel0.toFixed(0)} → ${p3.player.fuel.value.toFixed(0)}`);
  if (p3.player.boosts !== 1) bad('接线之后的助推按 Shift 没点火');
  if (!(p3.player.fuel.value < fuel0)) bad('助推没有消耗油量');

  /* 油不够就点不着 */
  p3.player.fuel.value = CONFIG.booster.fuelCost * 0.5;
  for (let i = 0; i < 60; i++) stepPhysics(p3, [IDLE]);
  const before = p3.player.boosts;
  for (let i = 0; i < 3; i++) stepPhysics(p3, [{ ...IDLE, engines: key(0) }]);
  line(`  油量不足时点火 ${p3.player.boosts - before} 次 (应当 0)`);
  if (p3.player.boosts !== before) bad('油不够也能点助推');
}

/* ---------- F. 船体: 警告与校验 ---------- */
{
  line('\n=== F. 校验 ===');
  const bp = build(1, 2);
  const v = validate(bp);
  line(`  ok=${v.ok}  issues=${v.issues.length}  warnings=${(v.warnings || []).join('；')}`);
  if (!v.ok) bad('带未配对炮的车不该被拦下 (车主可以先开再接线)');
  if (!v.warnings || !v.warnings.length) bad('未配对没有给出警告');

  const a = analyze(bp);
  if (a.unbound !== 2) bad('analyze 的未配对计数不对');
  if (a.powerItems !== 2) bad('analyze 的动力组物品计数不对');

  /* 起始车必须是 接好线 的, 否则新手第一局按 Shift 没反应 */
  const st = analyze(starterBlueprint());
  line(`  起始车 引擎 ${st.engines}  动力组 ${st.powerItems}  未配对 ${st.unbound}`);
  if (st.unbound !== 0) bad('起始车有未配对的动力组物品');
}

/* ---------- G. 存档往返 ---------- */
{
  line('\n=== G. 存档往返 ===');
  const bp = build(2, 2);
  const engines = engineCells(bp);
  const guns = powerCells(bp);
  bindPower(guns[0], engines[1]);
  const packed = packBlueprint(bp);
  const back = unpackBlueprint(packed);
  const e2 = engineCells(back);
  const g2 = powerCells(back);
  line(`  引擎编号 ${e2.map((e) => e.eid).join('/')}  接线 ${g2.map((g) => g.bind).join('/')}`);
  if (e2.map((e) => e.eid).join(',') !== '1,2') bad('存档往返丢了引擎编号');
  if (g2[0].bind !== 2) bad('存档往返丢了配对');
  if (g2[1].bind !== null) bad('未配对被存档改成了已配对');

  /* 老存档 (五元组, 没有 link) 必须自动补接线 */
  const legacy = {
    cells: [
      [0, 0, 0, 'frame', 0],
      [0, 1, 0, 'engine', 0],
      [0, 0, 1, 'gun', 0],
    ],
  };
  const lb = unpackBlueprint(legacy);
  const lg = powerCells(lb)[0];
  line(`  老存档的炮 bind=${lg.bind}`);
  if (lg.bind !== 1) bad('老存档的炮没有被自动挂到引擎1');
}

/* ---------- H. 配对入口走哪条线 ---------- */
{
  line('\n=== H. 配对入口 ===');

  /*
   * 直接点车上的制弹机 → 点 配对武器, 必须进 供弹线.
   * 旧版按钮写死 'power', 于是点任何一门炮都判不中, 玩家看到的是 点了没反应.
   */
  const fake = (kind) => ({
    selectedCell: () => ({ x: 0, y: 0, z: 0, kind }),
    canPair: Builder.prototype.canPair,
    _setMode() {},
    setView() {},
    rebuild() {},
    onPairChange: null,
    pairFrom: null,
    pairMode: 'power',
  });

  const maker = fake('ammoMaker');
  const okMaker = Builder.prototype.beginPair.call(maker);
  const gun = fake('gun');
  const okGun = Builder.prototype.beginPair.call(gun);
  const gunFeed = fake('gun');
  Builder.prototype.beginPair.call(gunFeed, 'feed');

  line(`  pairLineFor: 制弹机 ${pairLineFor('ammoMaker')}  炮 ${pairLineFor('gun')}`);
  line(`  beginPair 不传线: 制弹机 → ${maker.pairMode}, 炮 → ${gun.pairMode}`);
  line(`  beginPair 明确 feed: 炮 → ${gunFeed.pairMode}`);

  if (pairLineFor('ammoMaker') !== 'feed') bad('pairLineFor 没把制弹机判给供弹线');
  if (!okMaker || maker.pairMode !== 'feed') bad('选中制弹机进入配对态时走的是动力线, 点炮配不上');
  if (!okGun || gun.pairMode !== 'power') bad('选中炮进入配对态时走错了线');
  if (gunFeed.pairMode !== 'feed') bad('明确要求供弹线时被改成了动力线');
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');
process.exitCode = problems.length ? 1 : 0;
