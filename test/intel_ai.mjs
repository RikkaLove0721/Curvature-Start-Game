/*
 * 情报箱 AI 验收: 人机必须真的去撞箱子, 不能站在箱子旁边发呆.
 *
 * 只看 tactics 返回点是不够的: 旧版返回点本身就在箱子侧面, AI 到位后
 * 下一帧还是同一个点, 于是它站住不动. 这里跑真实物理, 让 AI 自己开.
 *
 * 运行: node test/intel_ai.mjs
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { createPhysics, stepPhysics } from '../src/physics.js';
import { CONFIG } from '../src/config.js';
import { createModeState } from '../src/modes.js';
import { createMatch } from '../src/match.js';
import { AIDriver } from '../src/ai.js';

await RAPIER.init();

const DT = CONFIG.fixedDt;
const IDLE = { steer: 0, throttle: 0, brake: false, fire: false };
const problems = [];

function check(cond, msg, extra = '') {
  console.log(`  ${cond ? 'ok  ' : '×   '}${msg}${extra ? ' ' + extra : ''}`);
  if (!cond) problems.push(msg);
}

const names = ['玩家', '人机'];
const st = createModeState('intel', {
  seats: 2,
  names,
  arenaRadius: 100,
  seed: 11,
  teams: ['', ''],
});
const match = createMatch({
  mode: 'intel',
  team: false,
  timeLimit: 0,
  seats: names.map((n) => ({ name: n, team: '' })),
});
const p = createPhysics(RAPIER, { flat: true, match, modeState: st });
const ai = new AIDriver(p.cars[1], p.cars[0], { personality: 'brawler' });
const crate0 = { x: st.crate ? st.crate.x : 0, z: st.crate ? st.crate.z : 0 };

let wonAt = -1;
let pushes = 0;
for (let i = 0; i < 60 * 35; i++) {
  const inp = ai.update(DT);
  stepPhysics(p, [IDLE, inp]);
  if (i % (60 * 5) === 0 && st.crate) {
    const enemyBase = st.bases.find((b) => b.side !== st.sideOf[1]);
    const dBase = enemyBase ? Math.hypot(st.crate.x - enemyBase.x, st.crate.z - enemyBase.z) : -1;
    const g = p.cars[1].modeGoto || {};
    console.log(`  ${(i * DT).toFixed(0)}s 箱子 (${st.crate.x.toFixed(0)},${st.crate.z.toFixed(0)}) 离敌家 ${dBase.toFixed(0)}m 推 ${st.pushes[1] || 0} 车 (${p.cars[1].chassis.translation().x.toFixed(0)},${p.cars[1].chassis.translation().z.toFixed(0)}) goto (${(g.x || 0).toFixed(0)},${(g.z || 0).toFixed(0)})`);
  }
  if (st.won >= 0 && wonAt < 0) wonAt = i;
  if (st.won >= 0) break;
  pushes = Math.max(pushes, st.pushes[1] || 0);
}

const moved = Math.hypot(st.crate.x - crate0.x, st.crate.z - crate0.z);
console.log(`  推 ${pushes} 次, 箱子移动 ${moved.toFixed(1)}m, won=${st.won}, 用时 ${(wonAt >= 0 ? (wonAt * DT).toFixed(1) : '>35')}s`);
check(pushes > 0, '人机要主动撞到情报箱');
check(moved > 8, '人机要把箱子推出开局位置', `${moved.toFixed(1)}m`);
check(st.won === 1, '人机要把箱子顶进对方基地');

console.log('=== 结论 ===');
console.log(problems.length ? `失败 ${problems.length} 项\n${problems.join('\n')}` : '全部通过');
process.exit(problems.length ? 1 : 0);
