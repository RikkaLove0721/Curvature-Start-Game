/* 人物模型与分段换装的验收. 无渲染: 只验结构与材质通道 */
import {
  createCharacter, disposeCharacter, applySegmentSkin, applySkin,
  setSegmentStyle, setDeco,
  SEGMENTS, SKINS, DEFAULT_SKIN, CHARACTER_JOINT, CHARACTER_SIZE,
  UPPER_STYLES, LOWER_STYLES, DECO,
} from '../src/character.js';

const problems = [];
const line = (s) => console.log(s);

/* A. 高度与分段 */
{
  line('=== A. 尺寸与分段 ===');
  const h = CHARACTER_JOINT.top;
  const cells = h / 0.5;
  line(`  总高 ${h.toFixed(3)} m = ${cells.toFixed(2)} 格`);
  line(`  三段节点 ${SEGMENTS.join(' / ')}`);
  if (Math.abs(cells - 1.8) > 0.02) problems.push(`总高不是 1.8 格, 实测 ${cells.toFixed(2)}`);

  /* 三段必须首尾相接且不重叠 */
  const { lower, upper, head } = CHARACTER_SIZE;
  const sum = lower.h + upper.h + head.h;
  line(`  段高合计 ${sum.toFixed(3)} m, 缝隙 ${(h - sum).toFixed(3)} m`);
  if (sum > h) problems.push('三段高度合计超过总高, 段之间有重叠');
  if (h - sum > 0.08) problems.push('段间缝隙过大, 人会被切成三段悬空的柱子');

  /*
   * 常量算得对不等于模型做得对.
   *
   * 头方块一度是 以关节点为中心 建的, 于是有一半沉进躯干:
   * 常量表里写着 0.90, 实际模型只有 0.80, 而且脖子完全被胸腔盖住 ——
   * 这正是 明明加了脖子却看不见 的原因. 这里直接量几何.
   */
  const c0 = createCharacter();
  c0.updateMatrixWorld(true);
  let lo = Infinity;
  let hi = -Infinity;
  c0.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    const bb = g.boundingBox;
    for (const x of [bb.min.x, bb.max.x]) {
      for (const y of [bb.min.y, bb.max.y]) {
        for (const z of [bb.min.z, bb.max.z]) {
          const v = o.position.clone().set(x, y, z).applyMatrix4(o.matrixWorld);
          if (v.y < lo) lo = v.y;
          if (v.y > hi) hi = v.y;
        }
      }
    }
  });
  const real = hi - lo;
  line(`  实际几何高度 ${real.toFixed(3)} m (脚底 ${lo.toFixed(3)})`);
  if (Math.abs(real / 0.5 - 1.8) > 0.05) problems.push(`模型实际高度 ${real.toFixed(2)} m 不是 1.8 格`);
  if (Math.abs(lo) > 0.002) problems.push(`脚底不在原点 (${lo.toFixed(3)})`);

  /* 头底必须高于躯干顶: 那道缝就是留给脖子的, 塌了就说明头又沉下去了 */
  const headNode = c0.getObjectByName('segHead');
  const upperTop = CHARACTER_JOINT.neck;
  const headBottom = headNode.position.y;
  if (Math.abs(headBottom - upperTop) > 1e-6) problems.push('头没有落在颈关节上');
  const gap = headBottom - (CHARACTER_JOINT.waist + upper.h);
  line(`  颈缝 ${(gap * 100).toFixed(1)} cm`);
  if (gap < 0.03) problems.push(`颈缝只有 ${(gap * 100).toFixed(0)} cm, 脖子做出来也看不见`);
  disposeCharacter(c0);
}

/* B. 结构: 三段都是独立 Group, 且挂着各自的材质 */
{
  line('\n=== B. 结构 ===');
  const c = createCharacter();
  const seg = c.userData.segments;
  const names = SEGMENTS.map((s) => `${s}:${seg[s].node.name}/mats${seg[s].mats.length}`);
  line(`  ${names.join('  ')}`);

  for (const s of SEGMENTS) {
    if (!seg[s]) problems.push(`缺少 ${s} 段`);
    if (!seg[s].node || seg[s].node.type !== 'Group') problems.push(`${s} 段不是独立 Group`);
    if (!seg[s].mats || seg[s].mats.length === 0) problems.push(`${s} 段没有主材质`);
  }
  /* 三段材质必须互不相同, 否则换一段会连带改掉另外两段 */
  const mats = SEGMENTS.map((s) => seg[s].mats[0]);
  const uniq = new Set(mats);
  line(`  三段主材质去重后 ${uniq.size} 份`);
  if (uniq.size !== 3) problems.push('三段共用材质, 换装会串色');

  /* 关节 pivot 必须存在, 供后续动画 */
  const joints = ['armR', 'armL', 'legR', 'legL'].filter((n) => c.getObjectByName(n));
  line(`  关节节点 ${joints.join(' ')}`);
  if (joints.length !== 4) problems.push('四肢 pivot 不全, 后续动画没有挂点');

  disposeCharacter(c);
}

/* C. 分段换装: 只改一段, 另外两段不受影响 */
{
  line('\n=== C. 分段换装 ===');
  const c = createCharacter();
  const seg = c.userData.segments;
  const before = SEGMENTS.map((s) => seg[s].mats[0].color.getHex());

  const RED = 0xff0000;
  const ok = applySegmentSkin(c, 'head', { color: RED });
  const after = SEGMENTS.map((s) => seg[s].mats[0].color.getHex());

  line(`  换头部为红: ${ok}`);
  line(`  换前 ${before.map((v) => v.toString(16)).join(' ')}`);
  line(`  换后 ${after.map((v) => v.toString(16)).join(' ')}`);

  if (!ok) problems.push('applySegmentSkin 失败');
  if (after[0] !== RED) problems.push('头部换色没有生效');
  if (after[1] !== before[1] || after[2] !== before[2]) {
    problems.push('换头部时上身或下身跟着变了, 分段没隔开');
  }
  /* 换一段不该改动 geometry */
  const geoBefore = seg.upper.node.children.length;
  applySegmentSkin(c, 'upper', { color: 0x00ff00 });
  if (seg.upper.node.children.length !== geoBefore) problems.push('换装重建了几何');
  disposeCharacter(c);
}

/* D. 整身换肤与非法输入 */
{
  line('\n=== D. 整身换肤与边界 ===');
  const c = createCharacter();
  applySkin(c, 'default');
  const okNone = applySegmentSkin(c, 'nope', { color: 1 });
  const okBadRoot = applySegmentSkin(null, 'head', { color: 1 });
  line(`  非法段 ${okNone}  空对象 ${okBadRoot}  皮肤表 ${Object.keys(SKINS).join(',')}`);
  if (okNone !== false || okBadRoot !== false) problems.push('非法输入没有被拦下, 会静默改坏别的段');
  if (!DEFAULT_SKIN.head || !DEFAULT_SKIN.upper || !DEFAULT_SKIN.lower) {
    problems.push('默认皮肤缺段, 换装界面会拿到 undefined');
  }
  disposeCharacter(c);
}

/* E. 西装款式: 换几何不换颜色 */
{
  line('\n=== E. 西装款式 ===');
  const c = createCharacter('default');
  const upper = c.userData.segments.upper;

  /* 数一下上装里的 mesh 数: 工装是 躯干 + 胸甲 + 两条手臂 */
  const countMeshes = (node) => {
    let n = 0;
    node.traverse((o) => { if (o.isMesh) n++; });
    return n;
  };
  const workN = countMeshes(upper.node);

  /* 先把上装改成红色, 看换款式会不会把颜色冲掉 */
  applySegmentSkin(c, 'upper', { color: 0xcc2222 });
  const okStyle = setSegmentStyle(c, 'upper', 'suit');
  const suitN = countMeshes(c.userData.segments.upper.node);
  const suitColor = c.userData.segments.upper.mats[0].color.getHex();

  line(`  上装 mesh  工装 ${workN} → 西装 ${suitN}`);
  line(`  换款式后颜色 #${suitColor.toString(16).padStart(6, '0')}  记录款式 ${c.userData.style.upper}`);

  if (!okStyle) problems.push('换上装款式失败');
  if (!(suitN > workN)) problems.push('西装没有增加任何几何 (翻领/领带没做出来)');
  if (suitColor !== 0xcc2222) problems.push('换款式把玩家调的颜色冲掉了');
  if (c.userData.style.upper !== 'suit') problems.push('款式状态没有记下来');

  /* 换回去: 几何要恢复, 颜色仍然保留 */
  setSegmentStyle(c, 'upper', 'work');
  const backN = countMeshes(c.userData.segments.upper.node);
  line(`  换回工装 mesh ${backN}  颜色 #${c.userData.segments.upper.mats[0].color.getHex().toString(16)}`);
  if (backN !== workN) problems.push('换回工装之后几何没有恢复');
  if (c.userData.segments.upper.mats[0].color.getHex() !== 0xcc2222) {
    problems.push('换回工装时颜色丢了');
  }

  /* 头没有款式, 必须被拒绝而不是静默重建 */
  if (setSegmentStyle(c, 'head', 'suit') !== false) problems.push('头段不该接受款式切换');
  disposeCharacter(c);
}

/* F. 下装款式与西裤 */
{
  line('\n=== F. 西裤 ===');
  const c = createCharacter('default');
  const workNode = c.userData.segments.lower.node;
  const workN = (() => { let n = 0; workNode.traverse((o) => { if (o.isMesh) n++; }); return n; })();
  setSegmentStyle(c, 'lower', 'suit');
  let suitN = 0;
  c.userData.segments.lower.node.traverse((o) => { if (o.isMesh) suitN++; });
  line(`  下装 mesh  工装 ${workN} → 西裤 ${suitN}  (多出的是裤线)`);
  if (!(suitN > workN)) problems.push('西裤没有裤线, 与工装裤看不出区别');

  /* 腿的 pivot 必须还在: 坐下时靠它弯腿 */
  const legs = c.userData.segments.lower.legs;
  if (!legs || legs.length !== 2) problems.push('换款式之后腿的 pivot 丢了, 坐姿会失效');
  disposeCharacter(c);
}

/* G. 装饰 */
{
  line('\n=== G. 装饰 ===');
  const c = createCharacter('default');
  const headNode = c.userData.segments.head.node;
  const decosOf = () => headNode.children.filter((x) => x.name === 'deco');
  const headColorBefore = c.userData.segments.head.mats[0].color.getHex();

  if (decosOf().length !== 0) problems.push('默认就戴着装饰');

  const okCap = setDeco(c, 'cap');
  const decos = decosOf();
  let capColor = null;
  if (decos.length === 1) {
    /* 帽顶是 deco 组里的第一个 mesh */
    let first = null;
    decos[0].traverse((o) => { if (!first && o.isMesh) first = o; });
    capColor = first ? first.material.color.getHex() : null;
  }
  line(`  戴上鸭舌帽 ${okCap}  节点 ${decos.length}  帽色 #${capColor ? capColor.toString(16).padStart(6, '0') : '--'}`);

  if (!okCap || decos.length !== 1) problems.push('鸭舌帽没有挂到头上');
  if (capColor !== 0xe0b53a) problems.push('鸭舌帽不是黄色');

  /* 装饰必须挂在 head 里, 否则头一转装饰留在原地 */
  if (decos.length === 1 && decos[0].parent !== headNode) problems.push('装饰没有挂在 head 节点下');

  /* 换回 无: 必须真的移除, 而不是隐藏 */
  setDeco(c, 'none');
  line(`  摘下之后 节点 ${decosOf().length}  记录 ${c.userData.deco}`);
  if (decosOf().length !== 0) problems.push('选 无 之后装饰还在头上');
  if (c.userData.deco !== 'none') problems.push('装饰状态没有记成 无');

  /* 连续换两次不能叠加 */
  setDeco(c, 'cap');
  setDeco(c, 'cap');
  if (decosOf().length !== 1) problems.push('重复戴同一顶帽子会叠出两顶');

  /*
   * 每一件装饰都要能装上去, 并且不能改头的颜色.
   * 这是 头部 / 装饰 分类的判据: 装饰只挂几何, 不碰肤色.
   */
  const all = Object.keys(DECO).filter((id) => id !== 'none');
  const empty = [];
  for (const id of all) {
    setDeco(c, id);
    const n = decosOf().length;
    let meshes = 0;
    decosOf().forEach((g) => g.traverse((o) => { if (o.isMesh) meshes++; }));
    if (n !== 1 || meshes === 0) empty.push(id);
    if (c.userData.deco !== id) empty.push(`${id}(状态)`);
  }
  const headColorAfter = c.userData.segments.head.mats[0].color.getHex();
  line(`  ${all.length} 件装饰逐件装上: 空件 ${empty.length ? empty.join(',') : '无'}`);
  line(`  头色 #${headColorBefore.toString(16)} → #${headColorAfter.toString(16)}`);
  if (empty.length) problems.push(`这些装饰装不上: ${empty.join(',')}`);
  if (headColorAfter !== headColorBefore) problems.push('换装饰把头的颜色改了, 两者没有分开');

  setDeco(c, 'none');
  disposeCharacter(c);
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');
process.exitCode = problems.length ? 1 : 0;
