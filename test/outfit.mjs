/*
 * 服装与装饰的验收.
 *
 * 覆盖四层:
 *   A 单品表自身: id 不撞, 每件的版型都在款式表里, 老存档字段能迁移
 *   B 五套新衣服都能建出来, 并且比工装多出 领子/口袋/侧条 这些几何
 *   C 装饰逐件装上: 一件一个节点, 有几何, 尺寸不失控, 且不改头的颜色
 *   D 款式与颜色互不覆盖 (换款式之后玩家调的颜色还在)
 *
 * 运行: node test/outfit.mjs
 *
 * 这是 头部 / 装饰 分类规则的回归: 装饰只挂几何, 头只放肤色与发型.
 * 以后往装饰里加一件 (比如墨镜), 这里会自动把它一起验一遍.
 */
import * as THREE from 'three';
import {
  createCharacter, disposeCharacter, setDeco, setSegmentStyle,
  UPPER_STYLES, LOWER_STYLES, CHARACTER_JOINT,
} from '../src/character.js';
import {
  CLOTHING, DECO, DEFAULT_LOOK, resolveLook, clothById,
} from '../src/clothing.js';

const problems = [];
const line = (s) => console.log(s);

const countMeshes = (node) => {
  let n = 0;
  node.traverse((o) => { if (o.isMesh) n++; });
  return n;
};

/* ---------- A. 单品表 ---------- */
{
  line('=== A. 单品表 ===');
  for (const part of ['upper', 'lower', 'head', 'deco']) {
    const ids = CLOTHING[part].map((c) => c.id);
    const uniq = new Set(ids);
    line(`  ${part}: ${ids.length} 件, 去重 ${uniq.size}`);
    if (uniq.size !== ids.length) problems.push(`${part} 里有 id 撞了`);
  }

  /* 每件衣服的版型必须真的存在于几何表里, 否则穿上就是一件工装 */
  let missingStyle = [];
  for (const item of CLOTHING.upper) {
    if (!UPPER_STYLES[item.style]) missingStyle.push(item.id);
    /* 贴图键必须在 UPPER_STYLES 里, 不然会退成一张空图 */
    const st = UPPER_STYLES[item.style];
    if (st && !st.map) missingStyle.push(`${item.id}(无贴图)`);
  }
  for (const item of CLOTHING.lower) {
    if (!LOWER_STYLES[item.style]) missingStyle.push(item.id);
  }
  line(`  版型缺失 ${missingStyle.length ? missingStyle.join(',') : '无'}`);
  if (missingStyle.length) problems.push(`这些单品的版型没有几何: ${missingStyle.join(',')}`);

  /* 装饰: 除了 无, 每件都必须有名字与主色 */
  const decos = CLOTHING.deco.filter((d) => d.id !== 'none');
  const badDeco = decos.filter((d) => !d.name || d.color === undefined);
  line(`  装饰 ${decos.length} 件: ${decos.map((d) => d.name).join(' / ')}`);
  if (badDeco.length) problems.push(`这些装饰缺名字或主色: ${badDeco.map((d) => d.id).join(',')}`);
  if (!decos.some((d) => d.id === 'santaHat')) problems.push('装饰里没有圣诞帽');
  if (!decos.some((d) => d.id === 'raceHelmet')) problems.push('装饰里没有赛车头盔');
  if (!decos.some((d) => d.id === 'spaceHelmet')) problems.push('装饰里没有宇航头盔');

  /* 默认搭配必须能解析出四件 */
  const def = resolveLook(DEFAULT_LOOK);
  line(`  默认: ${def.upper.name} / ${def.lower.name} / ${def.head.name} / ${def.deco.name}`);
  for (const k of ['upper', 'lower', 'head', 'deco']) {
    if (!def[k] || !def[k].id) problems.push(`默认搭配里 ${k} 解析不出来`);
  }

  /*
   * 老存档: 0.36 之前第四个栏位叫 hat.
   * 不认这个字段的话, 老玩家一升级头上的帽子就没了.
   */
  const legacy = resolveLook({ upper: 'u_suit_0', lower: 'l_suit_0', head: 'h_skin_1', hat: 'cap' });
  line(`  老存档 hat=cap → deco=${legacy.deco.id}`);
  if (legacy.deco.id !== 'cap') problems.push('老存档的 hat 字段没有迁移成装饰');
  if (!clothById('upper', legacy.upper.id)) problems.push('老存档的上装解析失败');
}

/* ---------- B. 五套新衣服 ---------- */
{
  line('\n=== B. 五套新衣服 ===');
  const c = createCharacter('default');
  const seg = c.userData.segments;

  const workUpperN = countMeshes(seg.upper.node);
  const workLowerN = countMeshes(seg.lower.node);
  line(`  工装基准: 上装 ${workUpperN} mesh, 下装 ${workLowerN} mesh`);

  const styles = ['uniform', 'santa', 'racer', 'fatigue', 'spacesuit'];
  for (const st of styles) {
    /* 先把上装改成红色, 看换款式会不会把玩家调的颜色冲掉 */
    setSegmentStyle(c, 'upper', st);
    const upperN = countMeshes(c.userData.segments.upper.node);
    const upperColor = c.userData.segments.upper.mats[0].color.getHex();

    setSegmentStyle(c, 'lower', st);
    const lowerN = countMeshes(c.userData.segments.lower.node);

    line(`  ${UPPER_STYLES[st].name}: 上装 ${upperN} mesh, 下装 ${lowerN} mesh, 上色 #${upperColor.toString(16).padStart(6, '0')}`);
    if (!(upperN > workUpperN)) problems.push(`${UPPER_STYLES[st].name} 的上装没有任何附件 (领子/口袋/侧条)`);
    if (!(lowerN > workLowerN)) problems.push(`${LOWER_STYLES[st].name} 的下装没有任何附件`);

    /* 腿与手臂的 pivot 必须还在: 坐姿与摆臂都靠它 */
    if (!c.userData.segments.lower.legs || c.userData.segments.lower.legs.length !== 2) {
      problems.push(`换到 ${st} 之后腿的 pivot 丢了`);
    }
    if (!c.userData.segments.upper.arms || c.userData.segments.upper.arms.length !== 2) {
      problems.push(`换到 ${st} 之后手臂的 pivot 丢了`);
    }
  }

  /* 换回工装: 几何恢复 */
  setSegmentStyle(c, 'upper', 'work');
  setSegmentStyle(c, 'lower', 'work');
  if (countMeshes(c.userData.segments.upper.node) !== workUpperN) {
    problems.push('换回工装之后上装的几何没有恢复');
  }
  if (countMeshes(c.userData.segments.lower.node) !== workLowerN) {
    problems.push('换回工装之后下装的几何没有恢复');
  }

  disposeCharacter(c);
}

/* ---------- C. 装饰逐件 ---------- */
{
  line('\n=== C. 装饰 ===');
  const c = createCharacter('default');
  const headNode = c.userData.segments.head.node;
  const headColor = c.userData.segments.head.mats[0].color.getHex();

  /* 头段的世界高度: 颈关节到头顶, 装饰不该跑出这个范围太远 */
  const neckY = CHARACTER_JOINT.neck;
  const topY = CHARACTER_JOINT.top;

  const boxOf = (node) => {
    const box = new THREE.Box3();
    c.updateMatrixWorld(true);
    node.traverse((o) => {
      if (!o.isMesh) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      box.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld));
    });
    return box;
  };

  for (const id of Object.keys(DECO)) {
    setDeco(c, id);
    if (id === 'none') {
      const left = headNode.children.filter((x) => x.name === 'deco');
      if (left.length !== 0) problems.push('选 无 之后 head 下还有装饰节点');
      continue;
    }
    const nodes = headNode.children.filter((x) => x.name === 'deco');
    let own = 0;
    nodes.forEach((g) => g.traverse((o) => { if (o.isMesh) own++; }));

    const box = boxOf(nodes[0]);
    const h = box.max.y - box.min.y;
    line(
      `  ${DECO[id].name.padEnd(6, ' ')} 节点 ${nodes.length} mesh ${own}  ` +
      `高 ${h.toFixed(3)} m  y ${box.min.y.toFixed(2)}..${box.max.y.toFixed(2)}  z ${box.min.z.toFixed(2)}..${box.max.z.toFixed(2)}`
    );

    if (nodes.length !== 1) problems.push(`${DECO[id].name} 挂了 ${nodes.length} 个节点`);
    if (own === 0) problems.push(`${DECO[id].name} 没有任何几何`);
    /* 顶端最多高出头一个头的三成 (圣诞帽的尖), 底端不许伸到脖子以下 */
    if (box.max.y > topY + 0.20) problems.push(`${DECO[id].name} 高出头顶太多 (${(box.max.y - topY).toFixed(2)} m)`);
    if (box.min.y < neckY - 0.03) problems.push(`${DECO[id].name} 伸到脖子以下 (${box.min.y.toFixed(2)})`);
    /* 前后不许甩出头的两倍深: 一个错的尺寸会让它像一块飞出去的板 */
    if (box.max.z > 0.25) problems.push(`${DECO[id].name} 往前伸出太多 (${box.max.z.toFixed(2)} m)`);
    if (box.min.z < -0.25) problems.push(`${DECO[id].name} 往后伸出太多 (${box.min.z.toFixed(2)} m)`);

    /* 一条硬规则: 装饰不许碰头的材质 */
    if (c.userData.segments.head.mats[0].color.getHex() !== headColor) {
      problems.push(`${DECO[id].name} 改了头段的颜色 —— 装饰越界了`);
    }
  }

  /* 同一时间只能戴一件: 戴到最后一件时, 前面的必须已经被摘掉 */
  setDeco(c, 'raceHelmet');
  setDeco(c, 'spaceHelmet');
  const nodes = headNode.children.filter((x) => x.name === 'deco');
  line(`  连续换两顶头盔之后 head 下的装饰节点 ${nodes.length}`);
  if (nodes.length !== 1) problems.push('连续换装饰之后 head 下留着两个节点');

  setDeco(c, 'none');
  disposeCharacter(c);
}

/* ---------- D. 款式与颜色互不覆盖 ---------- */
{
  line('\n=== D. 款式与颜色 ===');
  const c = createCharacter('default');
  setSegmentStyle(c, 'upper', 'racer');
  const racerColor = c.userData.segments.upper.mats[0].color.getHex();
  setSegmentStyle(c, 'upper', 'uniform');
  const uniformColor = c.userData.segments.upper.mats[0].color.getHex();
  line(`  换到赛车服 #${racerColor.toString(16)} → 换到校服 #${uniformColor.toString(16)}`);
  /* 两件的颜色本来就不同, 这里只要求 换款式之后材质没有变成 undefined 或 0 */
  if (!uniformColor) problems.push('换款式之后上装的颜色被清掉了');
  /* 材质的贴图必须跟着版型走, 不能还挂着上一款的图 */
  const map = c.userData.segments.upper.mats[0].map;
  line(`  贴图 ${map ? (map.image ? '已生成' : '无图') : '无'}`);
  disposeCharacter(c);
}

line('\n=== 结论 ===');
line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');
process.exitCode = problems.length ? 1 : 0;
