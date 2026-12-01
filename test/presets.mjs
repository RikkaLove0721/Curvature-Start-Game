/*
 * 出战车辆的验收.
 *
 * 覆盖四层:
 *   A 蓝图 打包/解包 是无损的 (格坐标 / 零件 / 朝向 都要还原)
 *   B 增删改查 的纯函数语义
 *   C 换装只改一段 (不串色), 且非法输入被拦
 *   D 预设里存的朝向往返之后不丢
 *   E 出战车辆: 来源 / 同一台车的判据 / 没有 localStorage 时的退路
 *
 * 运行: node test/presets.mjs
 *
 * 注意: 这一段不碰 localStorage (那是浏览器环境), 只验纯函数部分.
 * 真正的持久化由 无头浏览器 逐条点击验证过 (.shot/deploy_flow.mjs).
 */
import {
  packBlueprint, unpackBlueprint, addPreset, updatePreset, removePreset, getPreset,
  deployedFromPreset, sameCells, loadDeployed, saveDeployed,
} from '../src/presets.js';
import { createBlueprint, placeCell, compile, starterBlueprint, analyze } from '../src/parts.js';
import { bindGun, gunOf } from '../src/power.js';
import {
  createCharacter, disposeCharacter, applySegmentSkin, SEGMENTS, DEFAULT_SKIN,
} from '../src/character.js';

const problems = [];
const line = (s) => console.log(s);

/* ---------- A. 打包解包无损 ---------- */
{
  line('=== A. 蓝图打包/解包 ===');
  const bp = starterBlueprint();
  /* 加几块带朝向的, 验证 rot 也往返 */
  placeCell(bp, 0, 2, 1, 'gun', 3);
  placeCell(bp, 1, 2, 1, 'spike', 1);

  const packed = packBlueprint(bp);
  const back = unpackBlueprint(packed);

  line(`  原始 ${bp.size} 格 -> 打包 ${packed.cells.length} 条 -> 还原 ${back.size} 格`);

  if (back.size !== bp.size) problems.push('打包解包之后格数变了');

  let rotLost = 0;
  let kindLost = 0;
  for (const [k, c] of bp) {
    const d = back.get(k);
    if (!d) {
      problems.push(`格子 ${k} 在还原时丢了`);
      break;
    }
    if (d.kind !== c.kind) kindLost++;
    if ((d.rot || 0) !== (c.rot || 0)) rotLost++;
  }
  line(`  零件种类丢失 ${kindLost}  朝向丢失 ${rotLost}`);
  if (kindLost) problems.push('还原之后零件种类变了');
  if (rotLost) problems.push('还原之后零件朝向丢了');

  /* 体积: 紧凑格式应该明显小于 对象形式 */
  const cellsJson = JSON.stringify(packed);
  line(`  紧凑体积 ${cellsJson.length} 字节`);
  if (cellsJson.length > bp.size * 40) problems.push('紧凑格式不够紧凑, 每格超过 40 字节');
}

/* ---------- A2. 制弹机的供弹线: 存得下, 老存档补得出 ---------- */
{
  line('\n=== A2. 供弹线往返 ===');
  const bp = starterBlueprint();
  placeCell(bp, 1, 1, 3, 'mg');
  placeCell(bp, 0, 1, 3, 'ammoMaker');
  /* 手动改配到机枪: 默认会接最近的 火炮, 存下来必须是玩家选的那一门 */
  bindGun(bp.get('0,1,3'), bp.get('1,1,3'));

  const back = unpackBlueprint(packBlueprint(bp));
  const bm = back.get('0,1,3');

  /* 老存档: 制弹机只有 [x,y,z,kind,rot] 五个字段, 没有供弹线这一位 */
  const legacy = packBlueprint(bp).cells.map((r) => (r[3] === 'ammoMaker' ? r.slice(0, 5) : r));
  const backLegacy = unpackBlueprint({ cells: legacy });
  const lm = backLegacy.get('0,1,3');
  const lGun = lm ? gunOf(backLegacy, lm) : null;

  line(`  往返之后接 ${bm && bm.gunPair}   老存档补出 ${lGun ? `${lGun.x},${lGun.y},${lGun.z}` : 'none'}`);
  if (!bm || bm.gunPair !== '1,1,3') problems.push('供弹线没有存进预设');
  if (!lGun) problems.push('老存档里的制弹机没有补上默认供弹线');
}

/* ---------- B. 增删改查 ---------- */
{
  line('\n=== B. 预设增删改查 ===');
  const bp = starterBlueprint();
  let list = [];

  list = addPreset(list, '一号车', bp);
  list = addPreset(list, '二号车', bp);
  line(`  新增两条: ${list.map((p) => p.name).join(' / ')}`);

  if (list.length !== 2) problems.push('addPreset 没有把预设加进列表');
  if (new Set(list.map((p) => p.id)).size !== 2) problems.push('两条预设的 id 撞了');
  if (list.some((p) => !Array.isArray(p.cells))) problems.push('预设里没有存 cells');

  /* 改名 */
  const target = list[0];
  list = updatePreset(list, target.id, { name: '改名后' });
  const got = getPreset(list, target.id);
  line(`  改名: ${got.name}`);
  if (got.name !== '改名后') problems.push('updatePreset 没改名');
  if (list.length !== 2) problems.push('updatePreset 让列表长度变了');

  /* 覆盖内容: 传 bp 应该重算 cells, 并把临时 bp 字段去掉 */
  const small = createBlueprint();
  placeCell(small, 0, 0, 0, 'frame');
  list = updatePreset(list, target.id, { bp: small });
  const got2 = getPreset(list, target.id);
  line(`  覆盖内容后 cells ${got2.cells.length} 条, 残留 bp 字段 ${got2.bp ? '有' : '无'}`);
  if (got2.cells.length !== 1) problems.push('updatePreset 没有用新蓝图覆盖内容');
  if (got2.bp) problems.push('updatePreset 把临时 bp 字段留在了预设里');

  /* 删除 */
  list = removePreset(list, target.id);
  line(`  删除后剩 ${list.length} 条`);
  if (list.length !== 1) problems.push('removePreset 没删掉');
  if (getPreset(list, target.id)) problems.push('删除之后还能查到');

  /* 查不到要给 null, 不能抛 */
  if (getPreset(list, 'nope') !== null) problems.push('查不到时没有返回 null');
}

/* ---------- C. 换装只改一段 ---------- */
{
  line('\n=== C. 换装隔离 ===');
  const c = createCharacter();
  const seg = c.userData.segments;
  const before = SEGMENTS.map((s) => seg[s].mats[0].color.getHex());

  const newHead = 0x123456;
  applySegmentSkin(c, 'head', { color: newHead });
  const after = SEGMENTS.map((s) => seg[s].mats[0].color.getHex());

  line(`  换头: ${before[0].toString(16)} -> ${after[0].toString(16)}`);
  line(`  上身 ${after[1].toString(16)}  下身 ${after[2].toString(16)}`);

  if (after[0] !== newHead) problems.push('换头没生效');
  if (after[1] !== before[1]) problems.push('换头把上身也改了');
  if (after[2] !== before[2]) problems.push('换头把下身也改了');

  /* 非法段必须返回 false 且不报错 */
  const bad = applySegmentSkin(c, 'nope', { color: 0xff0000 });
  const nullRoot = applySegmentSkin(null, 'head', { color: 0xff0000 });
  line(`  非法段 ${bad}  空对象 ${nullRoot}`);
  if (bad !== false || nullRoot !== false) problems.push('非法换装输入没有被拦下');

  disposeCharacter(c);
}

/* ---------- D. 带座椅与朝向的预设仍能编译 ---------- */
{
  line('\n=== D. 预设编译 ===');
  const bp = starterBlueprint();
  const packed = packBlueprint(bp);
  const back = unpackBlueprint(packed);
  const spec = compile(back, { id: 'p' });
  const a = analyze(back);

  line(`  座椅 ${a.seats} 个  方块 ${spec.blocks.length}  炮位 ${spec.weapon ? spec.weapon.slots.length : 0}`);
  if (a.seats !== 1) problems.push('预设往返之后座椅数量变了');
  if (!spec.seat || spec.seat.block < 0) problems.push('预设编译之后找不到座椅块');

  /* 旋转座椅的预设也要能编译 */
  const rot = starterBlueprint();
  for (const c of [...rot.values()]) {
    if (c.kind === 'seat') c.rot = 2;
  }
  const spec2 = compile(unpackBlueprint(packBlueprint(rot)), { id: 'p2' });
  line(`  座椅朝后编译: seatYaw=${spec2.seatYaw.toFixed(2)}`);
  if (Math.abs(spec2.seatYaw + Math.PI) > 0.01) problems.push('座椅朝后时 seatYaw 不是 -PI');
}

/* ---------- E. 出战车辆 ---------- */
{
  line('\n=== E. 出战车辆 ===');

  const bp = starterBlueprint();
  const p = { id: 'p1', name: '一号车', cells: packBlueprint(bp).cells };
  const d = deployedFromPreset(p);
  line(`  从预设取: name=${d.name} from=${d.from} cells=${d.cells.length}`);
  if (d.name !== '一号车' || d.from !== 'p1') problems.push('deployedFromPreset 没有带上名字与来源');
  if (d.cells.length !== p.cells.length) problems.push('deployedFromPreset 没有复制 cells');

  /* 复制而不是引用: 之后改预设不能把出战车辆带着改 */
  d.cells.push([9, 9, 9, 'frame', 0]);
  if (p.cells.length !== d.cells.length - 1) problems.push('deployedFromPreset 与预设共享了同一份 cells');

  /*
   * 同一台车的判据. 三种 看起来不同但其实是同一台 的情况都必须判等:
   *   换序 / 老存档只有五个字段 / 引擎编号变了.
   */
  const a = packBlueprint(bp).cells;
  const shuffled = [...a].reverse();
  line(`  换序判等 ${sameCells(a, shuffled)}`);
  if (!sameCells(a, shuffled)) problems.push('换序之后被判成另一台车');

  /* 老存档: 车轮只到 size 位, 接线位与供弹位都没有 —— 读的时候按 未配对 补 */
  const legacy = a.map((r) => r.slice(0, 6));
  line(`  老五字段判等 ${sameCells(a, legacy)}`);
  if (!sameCells(a, legacy)) problems.push('老存档的短字段被判成另一台车');

  const renumber = a.map((r) => (r[3] === 'engine' ? [r[0], r[1], r[2], r[3], r[4], r[5], 99] : r));
  line(`  换引擎号判等 ${sameCells(a, renumber)}`);
  if (!sameCells(a, renumber)) problems.push('引擎重新编号被判成另一台车');

  /* 真改了就要判不等: 多一块 / 转向变了 / 轮径变了 */
  const extra = [...a, [5, 0, 5, 'frame', 0]];
  const turn = a.map((r, i) => (i === 0 ? [r[0], r[1], r[2], r[3], ((r[4] || 0) + 1) % 4] : r));
  const wheel = a.map((r) => (r[3] === 'drive' ? [...r.slice(0, 5), 'l'] : r));
  line(`  多一块 ${sameCells(a, extra)}  转向变 ${sameCells(a, turn)}  轮径变 ${sameCells(a, wheel)}`);
  if (sameCells(a, extra)) problems.push('多一块还被判成同一台车');
  if (sameCells(a, turn)) problems.push('改了朝向还被判成同一台车');
  if (sameCells(a, wheel)) problems.push('改了轮径还被判成同一台车');

  /* Node 里没有 localStorage: 读写都要安静地给出 没有 / 存不上, 不能抛 */
  const none = loadDeployed();
  const saved = saveDeployed(d);
  line(`  没有 localStorage: 读 ${none}  写 ${saved}`);
  if (none !== null || saved !== false) problems.push('没有 localStorage 时没有安全退路');
}

line(problems.length ? '  待调:\n   - ' + problems.join('\n   - ') : '  全部通过');
process.exitCode = problems.length ? 1 : 0;

