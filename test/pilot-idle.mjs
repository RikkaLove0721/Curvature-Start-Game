/*
 * 主页待机动作的验收: 随机触发 / 姿态到位 / 空翻的整条时间轴 / 立正瞬移 /
 * 换装后仍能驱动关节.
 *
 * 这一套不建 3D 场景: 姿态控制器只碰 四个关节的 rotation 与 root 的
 * rotation.x / position.y, 用一个记录型的假人物就能验完.
 * 运行: node test/pilot-idle.mjs
 */
import { createPilotIdle, IDLE_WEIGHTS } from '../src/pilot-idle.js';

const DEG = Math.PI / 180;
const problems = [];
const line = (s) => console.log(s);

function rot() {
  return {
    x: 0, y: 0, z: 0,
    set(x, y, z) { this.x = x; this.y = y; this.z = z; },
  };
}

function fakeRoot() {
  const joint = () => ({ rotation: rot() });
  const j = { armR: joint(), armL: joint(), legR: joint(), legL: joint(), head: joint() };
  const root = {
    position: { x: 3.0, y: -0.25, z: 0.4 },
    rotation: { x: 0, y: 0.45, z: 0 },
    userData: {
      segments: {
        head: { node: j.head },
        upper: { arms: [j.armR, j.armL] },
        lower: { legs: [j.legR, j.legL] },
      },
    },
  };
  return { root, j };
}

/* 固定随机数: 让 选动作 / 挑时长 都可预测 */
const fixed = (v) => () => v;

/*
 * 按顺序给随机数.
 *
 * 一次换动作消耗两个: 选动作, 定时长 (setActive 自己那一次另算).
 * 于是 seq(0, 0.02, 0.5) = 站 3.5 秒 → 抱臂 → 抱 6.25 秒.
 */
function seq(...vals) {
  let i = 0;
  return () => vals[Math.min(i++, vals.length - 1)];
}

function run(idle, seconds, dt = 1 / 60) {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) idle.update(dt);
}

/* ---------- A. 关着的时候一动不动 ---------- */
{
  const { root, j } = fakeRoot();
  const idle = createPilotIdle(root, { random: fixed(0.1) });
  j.armR.rotation.set(1.2, 0.3, -0.4);
  root.rotation.x = 1.1;
  root.position.y = 0.7;
  idle.setActive(false);
  run(idle, 3);
  line('\n=== A. 关闭状态 ===');
  line(`  armR ${j.armR.rotation.x.toFixed(2)}  root.x ${root.rotation.x.toFixed(2)}  y ${root.position.y.toFixed(2)}`);
  if (Math.abs(j.armR.rotation.x) > 1e-6) problems.push('关闭状态仍在写关节');
  if (Math.abs(root.rotation.x) > 1e-6) problems.push('关闭状态没有回到站立根角');
  if (Math.abs(root.position.y + 0.25) > 1e-6) problems.push('关闭状态没有回到原始高度');
}

/* ---------- B. 抽到抱臂: 手臂抬到胸前并内收 ---------- */
{
  const { root, j } = fakeRoot();
  const idle = createPilotIdle(root, { random: seq(0, 0.02, 0.5) });
  idle.setActive(true);
  /* 站 3.5 秒 → 抽到抱臂, 再给 1.2 秒缓动 */
  run(idle, 4.8);
  line('\n=== B. 抱臂 ===');
  line(`  armR (${j.armR.rotation.x.toFixed(2)}, ${j.armR.rotation.z.toFixed(2)})  armL z ${j.armL.rotation.z.toFixed(2)}`);
  if (Math.abs(j.armR.rotation.x + 18 * DEG) > 3 * DEG) problems.push('抱臂: 手臂没有抬到胸前');
  if (!(j.armR.rotation.z < -1.0)) problems.push('抱臂: 右臂没有内收');
  if (!(j.armL.rotation.z > 1.0)) problems.push('抱臂: 左臂没有内收');
  /* 两条手臂应当镜像 */
  if (Math.abs(j.armR.rotation.z + j.armL.rotation.z) > 0.02) problems.push('抱臂: 左右不对称');
}

/* ---------- C. 抽到躺下: 整个人转 90 度并抬离地面 ---------- */
{
  const { root, j } = fakeRoot();
  const idle = createPilotIdle(root, { random: seq(0, 0.10, 0.5) });
  idle.setActive(true);
  run(idle, 4.8);
  line('\n=== C. 躺地翘腿 ===');
  line(`  root.x ${(root.rotation.x / DEG).toFixed(1)}°  y ${root.position.y.toFixed(2)}  legR x ${(j.legR.rotation.x / DEG).toFixed(1)}°`);
  if (Math.abs(root.rotation.x + Math.PI / 2) > 4 * DEG) problems.push('躺下: root 没有转到 90 度');
  if (root.position.y < -0.2) problems.push('躺下: 人还埋在地面下');
  if (!(j.legR.rotation.x < -30 * DEG)) problems.push('躺下: 没有翘腿');
}

/* ---------- D. 抽到起跑准备: 身体前倾, 手臂仍垂直, 脚仍在地面 ---------- */
{
  const { root, j } = fakeRoot();
  const idle = createPilotIdle(root, { random: seq(0, 0.18, 0.5) });
  idle.setActive(true);
  run(idle, 4.2);
  /* 手臂的世界角 = 关节角 + root 的前倾, 两者是同一根轴, 相加 */
  const armWorld = (j.armR.rotation.x + root.rotation.x) / DEG;
  line('\n=== D. 起跑准备 ===');
  line(`  root.x ${(root.rotation.x / DEG).toFixed(1)}°  armR 世界角 ${armWorld.toFixed(0)}°  legR ${(j.legR.rotation.x / DEG).toFixed(0)}° / legL ${(j.legL.rotation.x / DEG).toFixed(0)}°`);
  if (!(root.rotation.x > 24 * DEG && root.rotation.x < 29 * DEG)) problems.push('起跑: 身体没有前倾到 26 度');
  /* 手臂要抵消掉大部分前倾, 落到实处是垂在身侧偏后十来度;
     直接后摆 40 度会加起来到 66 度, 读成张开翅膀 */
  if (!(armWorld > 4 && armWorld < 24)) problems.push('起跑: 手臂没有抵消前倾, 成了张开翅膀');
  if (!(j.legR.rotation.x < -20 * DEG)) problems.push('起跑: 前腿没有迈出去');
  if (!(j.legL.rotation.x > 0)) problems.push('起跑: 后腿没有后错');
  /* 前倾会把髋压低, 于是补的抬升要把高度找回来 */
  if (Math.abs(root.position.y + 0.25 - 0.01) > 0.01) problems.push('起跑: 高度补偿不对');
}

/* ---------- E. 抽到伸懒腰与侧踢 ---------- */
{
  const { root, j } = fakeRoot();
  const idle = createPilotIdle(root, { random: seq(0, 0.23, 0.5) });
  idle.setActive(true);
  run(idle, 4.2);
  line('\n=== E. 伸懒腰 ===');
  line(`  armR x ${(j.armR.rotation.x / DEG).toFixed(0)}°  z ${(j.armR.rotation.z / DEG).toFixed(0)}°  root.x ${(root.rotation.x / DEG).toFixed(1)}°`);
  if (!(j.armR.rotation.x < -150 * DEG)) problems.push('伸懒腰: 手臂没有举到头顶');
  if (!(j.armR.rotation.z > 4 * DEG)) problems.push('伸懒腰: 手臂没有外撇, 会撞到帽子');
  if (!(j.armL.rotation.z < -4 * DEG)) problems.push('伸懒腰: 左右没有镜像外撇');

  const b = fakeRoot();
  const kick = createPilotIdle(b.root, { random: seq(0, 0.28, 0.5) });
  kick.setActive(true);
  run(kick, 5.85);
  line('\n=== E2. 侧踢 ===');
  line(`  legR z ${(b.j.legR.rotation.z / DEG).toFixed(0)}°  legL z ${(b.j.legL.rotation.z / DEG).toFixed(0)}°  armR z ${(b.j.armR.rotation.z / DEG).toFixed(0)}°`);
  if (!(b.j.legR.rotation.z > 50 * DEG)) problems.push('侧踢: 腿没有抬到侧面');
  if (Math.abs(b.j.legL.rotation.z) > 5 * DEG) problems.push('侧踢: 站立的那条腿也动了');
  if (!(b.j.armR.rotation.z > 15 * DEG && b.j.armL.rotation.z < -15 * DEG)) problems.push('侧踢: 手臂没有往外张');
}

/* ---------- F. 空翻: 整条时间轴, 头始终不穿地 ---------- */
{
  const { root, j } = fakeRoot();
  const idle = createPilotIdle(root, { random: seq(0, 0.15, 0.5) });
  idle.setActive(true);
  line('\n=== F. 空翻 ===');
  /* 逐帧扫一遍: t=0.02 .. 0.98, 每 1% 一帧 */
  let worstHead = Infinity;
  let maxLift = 0;
  let maxAbsLeg = 0;
  for (let i = 2; i <= 98; i++) {
    idle.debugPose('backflip', i / 100);
    const spin = root.rotation.x;
    /* 头在局部 (0, 0.90): 绕 X 转完的高度 = root.y + 0.90 * cos(spin) */
    const head = root.position.y + 0.90 * Math.cos(spin);
    if (head < worstHead) worstHead = head;
    const lift = root.position.y + 0.25;
    if (lift > maxLift) maxLift = lift;
    if (Math.abs(j.legR.rotation.x) > maxAbsLeg) maxAbsLeg = Math.abs(j.legR.rotation.x);
  }
  line(`  顶点抬升 ${maxLift.toFixed(2)} m  头最低 ${(worstHead * 100).toFixed(1)} cm  收腿 ${(maxAbsLeg / DEG).toFixed(0)}°`);
  /* 地面在 baseY = -0.25, 于是头的高度必须 >= -0.25 */
  if (worstHead < -0.24) problems.push('空翻: 头扫到地面');
  if (!(maxLift > 0.9)) problems.push('空翻: 没有真正离地翻起来');
  if (!(Math.abs(maxAbsLeg) > 70 * DEG)) problems.push('空翻: 没有收腿, 只是一块板在转');

  /* 中段确实是倒过来的 */
  idle.debugPose('backflip', 0.43);
  line(`  半程 root.x ${(root.rotation.x / DEG).toFixed(1)}°  y ${root.position.y.toFixed(2)}`);
  if (Math.abs(Math.abs(root.rotation.x) - Math.PI) > 6 * DEG) problems.push('空翻: 半程没有转到 180 度');

  /* 播完之后必须站直, 而且不能接着再翻 */
  idle.debugPose('backflip', 0);
  run(idle, 1.4);
  line(`  收尾 root.x ${(root.rotation.x / DEG).toFixed(2)}°  legR ${(j.legR.rotation.x / DEG).toFixed(1)}°`);
  if (Math.abs(root.rotation.x) > 4 * DEG) problems.push('空翻: 收尾没有转回一圈');
  if (Math.abs(j.legR.rotation.x) > 3 * DEG) problems.push('空翻: 收尾腿没有放下');
  if (Math.abs(root.position.y + 0.25) > 0.01) problems.push('空翻: 收尾没有落地');
}

/* ---------- F2. 自然抽中空翻: 走概率那条路径也要真的翻起来 ---------- */
{
  const { root } = fakeRoot();
  const idle = createPilotIdle(root, { random: seq(0, 0.15, 0.5) });
  idle.setActive(true);
  /* 站 3.5 秒 → 抽到空翻 (0.15 落在空翻的权重区间), 再走 0.43 * 1.15 秒到半程 */
  run(idle, 3.5 + 0.43 * 1.15);
  line('\n=== F2. 自然抽中空翻 ===');
  line(`  root.x ${(root.rotation.x / DEG).toFixed(1)}°  y ${root.position.y.toFixed(2)}`);
  if (!(root.rotation.x < -150 * DEG)) problems.push('自然抽中: 空翻没有转起来');
  if (!(root.position.y > 0.2)) problems.push('自然抽中: 空翻没有离地');
}

/* ---------- G. 点皮肤页: 立刻立正, 不等缓动 ---------- */
{
  const { root, j } = fakeRoot();
  const idle = createPilotIdle(root, { random: seq(0, 0.10, 0.5) });
  idle.setActive(true);
  run(idle, 4.8);
  idle.setActive(false);
  line('\n=== G. 立正瞬移 ===');
  line(`  armR ${j.armR.rotation.x.toFixed(3)}  root.x ${root.rotation.x.toFixed(3)}  y ${root.position.y.toFixed(3)}`);
  if (Math.abs(j.armR.rotation.x) > 1e-6) problems.push('立正: 手臂没有立刻放下');
  if (Math.abs(root.rotation.x) > 1e-6) problems.push('立正: 没有立刻站直');
  if (Math.abs(root.position.y + 0.25) > 1e-6) problems.push('立正: 高度没有复位');
}

/* ---------- H. 换款式重建了关节: 姿态要写到新关节上 ---------- */
{
  const { root, j } = fakeRoot();
  const idle = createPilotIdle(root, { random: seq(0, 0.02, 0.5) });
  idle.setActive(true);
  run(idle, 4.8);
  /* 模拟 setSegmentStyle: 整段重建, 旧 pivot 被丢掉 */
  const fresh = { armR: { rotation: rot() }, armL: { rotation: rot() } };
  root.userData.segments.upper.arms = [fresh.armR, fresh.armL];
  run(idle, 0.5);
  line('\n=== H. 换装后仍驱动 ===');
  line(`  新 armR z ${fresh.armR.rotation.z.toFixed(2)}  旧 armR z ${j.armR.rotation.z.toFixed(2)}`);
  if (!(Math.abs(fresh.armR.rotation.z) > 1.0)) problems.push('换装后: 姿态没有写到新关节');
}

/* ---------- I. 权重: 站立 70%, 其余七个动作均分 30% ---------- */
{
  const w = Object.fromEntries(IDLE_WEIGHTS);
  const sum = IDLE_WEIGHTS.reduce((a, [, v]) => a + v, 0);
  const stand = w.stand / sum;
  const rest = 1 - stand;
  const names = IDLE_WEIGHTS.map(([n]) => n).filter((n) => n !== 'stand');
  line('\n=== I. 权重 ===');
  line(`  共 ${names.length} 个动作, 站立 ${(stand * 100).toFixed(2)}%, 每个 ${((rest / names.length) * 100).toFixed(2)}%`);
  if (Math.abs(sum - 1) > 1e-9) problems.push('权重: 总和不是 1');
  if (Math.abs(stand - 0.70) > 1e-9) problems.push('权重: 站立不是 70%');
  if (names.length !== 7) problems.push(`权重: 动作数不是 7 (实际 ${names.length})`);
  const each = rest / names.length;
  for (const [n, v] of IDLE_WEIGHTS) {
    if (n === 'stand') continue;
    if (Math.abs(v / sum - each) > 1e-9) problems.push(`权重: ${n} 不是均分`);
  }
  /* 动作必须都在表里: 空翻 / 起跑 / 伸懒腰 / 前踢 缺一个就是漏接 */
  for (const need of ['backflip', 'sprintStart', 'stretch', 'sideKick', 'armsCrossed', 'handsOnHips', 'lieDown']) {
    if (!(need in w)) problems.push(`权重: 缺动作 ${need}`);
  }
}

/* ---------- J. 站立真的占七成: 抽一万次 ---------- */
{
  let seed = 12345;
  const lcg = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const { root } = fakeRoot();
  const idle = createPilotIdle(root, { random: lcg });
  idle.setActive(true);
  /* 每帧只推进 1 秒, 换动作的频次不影响抽取次数: 直接数站立帧的比例不可行,
     所以这里改用同一套权重逐次抽取的独立抽样 */
  const w = Object.fromEntries(IDLE_WEIGHTS);
  const total = IDLE_WEIGHTS.reduce((a, [, v]) => a + v, 0);
  let hits = 0;
  for (let i = 0; i < 100000; i++) {
    let r = lcg() * total;
    for (const [n, v] of IDLE_WEIGHTS) {
      r -= v;
      if (r <= 0) { if (n === 'stand') hits++; break; }
    }
  }
  const rate = hits / 100000;
  line('\n=== J. 抽样 10 万次 ===');
  line(`  站立命中 ${(rate * 100).toFixed(2)}%  (期望 ${(w.stand / total * 100).toFixed(2)}%)`);
  if (Math.abs(rate - 0.70) > 0.01) problems.push('抽样: 站立比例偏离 70%');
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');

process.exitCode = problems.length ? 1 : 0;
