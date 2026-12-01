/*
 * 主页背景风的验收: 关着没风 / 会起阵风 / 旗面真的被吹动 / 停风后旗面复位.
 *
 * 这一套不建 3D 场景: 风只推进几个标量, 旗面只改一份顶点数组,
 * 用假的几何就能验完. 运行: node test/wind.mjs
 */
import { createWind, waveCloth, restCloth } from '../src/wind.js';

const problems = [];
const line = (s) => console.log(s);

/* 与真实旗面同尺寸的一块布: 9x5 顶点, x 是法线方向 (起点 0), z 是离杆的距离 */
function fakeCloth() {
  const arr = [];
  const nz = 11;
  const ny = 5;
  for (let i = 0; i < nz; i++) {
    for (let j = 0; j < ny; j++) {
      arr.push(0, -0.30 + 0.60 * (j / (ny - 1)), -0.43 + 0.86 * (i / (nz - 1)));
    }
  }
  const position = {
    count: arr.length / 3,
    array: Float32Array.from(arr),
    needsUpdate: false,
    setX(k, v) { this.array[k * 3] = v; },
    setY(k, v) { this.array[k * 3 + 1] = v; },
    setZ(k, v) { this.array[k * 3 + 2] = v; },
  };
  let normalCalls = 0;
  const mesh = {
    geometry: { attributes: { position }, computeVertexNormals() { normalCalls++; } },
    userData: { base: Float32Array.from(arr) },
  };
  return { mesh, position, normalCalls: () => normalCalls };
}

const run = (wind, seconds, dt = 1 / 60) => {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) wind.step(dt);
};

/* ---------- A. 没开就没有风 ---------- */
{
  const wind = createWind({ random: () => 0.5 });
  run(wind, 3);
  line('\n=== A. 关闭 ===');
  line(`  active ${wind.active}  strength ${wind.strength.toFixed(3)}  phase ${wind.phase.toFixed(3)}`);
  if (wind.active) problems.push('关闭状态仍然 active');
  if (wind.strength > 1e-9) problems.push('关闭状态风力不为 0');
  if (wind.phase > 1e-9) problems.push('关闭状态相位仍在推进');
}

/* ---------- B. 开着会起阵风, 阵风收掉之后回微风 ---------- */
{
  /* 固定随机数: 阵风必然触发, 强度可预测 */
  const wind = createWind({ random: () => 0.5 });
  wind.setActive(true);
  let peak = 0;
  let peakAt = 0;
  let t = 0;
  for (let i = 0; i < 60 * 12; i++) {
    wind.step(1 / 60);
    t += 1 / 60;
    if (wind.strength > peak) { peak = wind.strength; peakAt = t; }
  }
  line('\n=== B. 阵风 ===');
  line(`  峰值 ${peak.toFixed(2)} @${peakAt.toFixed(1)}s  当前 ${wind.strength.toFixed(2)}`);
  if (!(peak > 0.6)) problems.push('12 秒内没有起阵风');
  if (peak > 1.001) problems.push('风力超过 1');
  if (!(wind.strength > 0.1)) problems.push('阵风收掉之后没有回微风');
}

/* ---------- C. 旗面被吹动: 离杆越远摆得越多, 但不会飞出去 ---------- */
{
  const wind = createWind({ random: () => 0.5 });
  wind.setActive(true);
  run(wind, 3);
  const { mesh, position, normalCalls } = fakeCloth();
  waveCloth(mesh, wind);
  const base = mesh.userData.base;
  let near = 0;
  let far = 0;
  let max = 0;
  for (let i = 0; i < position.count; i++) {
    const along = Math.max(0, base[i * 3 + 2] + 0.20);
    const dx = Math.abs(position.array[i * 3] - base[i * 3]);
    if (along < 0.1) near = Math.max(near, dx);
    if (along > 0.5) far = Math.max(far, dx);
    max = Math.max(max, dx);
  }
  line('\n=== C. 旗面摆动 ===');
  line(`  近杆 ${near.toFixed(3)}  远端 ${far.toFixed(3)}  法线重算 ${normalCalls()}`);
  if (!(far > 0.01)) problems.push('旗面没有被吹动');
  if (near > 0.02) problems.push('贴杆处被吹动了, 布会从杆上撕开');
  if (max > 0.45) problems.push('摆幅过大, 旗子会穿进车体');
  if (position.needsUpdate !== true) problems.push('顶点改了却没有 needsUpdate');
  if (normalCalls() < 1) problems.push('没有重算法线, 光照会僵住');
}

/* ---------- D. 停风: 风力归零, 旗面回到基准 ---------- */
{
  const wind = createWind({ random: () => 0.5 });
  wind.setActive(true);
  run(wind, 3);
  const { mesh, position } = fakeCloth();
  waveCloth(mesh, wind);
  const base = Float32Array.from(mesh.userData.base);
  wind.setActive(false);
  restCloth(mesh);
  let diff = 0;
  for (let i = 0; i < position.count * 3; i++) {
    diff = Math.max(diff, Math.abs(position.array[i] - base[i]));
  }
  run(wind, 2);
  line('\n=== D. 停风 ===');
  line(`  strength ${wind.strength.toFixed(3)}  顶点残差 ${diff.toExponential(1)}`);
  if (wind.strength > 1e-9) problems.push('停风后风力没有归零');
  if (diff > 1e-9) problems.push('停风后旗面没有回到基准姿态');
}

/* ---------- E. 重新开风: 从微风起步, 不是从 0 跳 ---------- */
{
  const wind = createWind({ random: () => 0.5 });
  wind.setActive(true);
  run(wind, 3);
  wind.setActive(false);
  wind.setActive(true);
  const atStart = wind.strength;
  wind.step(1 / 60);
  line('\n=== E. 再开风 ===');
  line(`  起步 ${atStart.toFixed(3)}  一步后 ${wind.strength.toFixed(3)}`);
  if (!(atStart > 0 && atStart < 0.3)) problems.push('再开风没有从半股微风起步');
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');

process.exitCode = problems.length ? 1 : 0;
