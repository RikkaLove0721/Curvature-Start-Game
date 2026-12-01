/*
 * 俯视缩略图的验收.
 *
 * 缩略图是 玩家在列表里辨认车形 的唯一线索, 所以它错起来很难被察觉 ——
 * 车头画反了, 长短被拉扁了, 轮子画成方块, 一张 34 像素的图里全都看得见,
 * 但没人会为它专门去盯着看. 于是把几何先钉死在这里.
 *
 * 只测 planTopDown: 那是纯投影, 没有 canvas 也能算.
 * 绘制部分 (drawTopDown) 只是把 rect 照画, 不含决策。
 *
 * 运行: node test/thumb.mjs
 */
import { createBlueprint, placeCell } from '../src/parts.js';
import { planTopDown, cssColor } from '../src/thumb.js';

const line = (s) => console.log(s);
const problems = [];

/* 一台手搭的车: 4 长 2 宽, 四角四个轮子, 座椅在中间偏后 */
function sampleCar() {
  const bp = createBlueprint();
  for (let x = 0; x < 2; x++) {
    for (let z = 0; z < 4; z++) placeCell(bp, x, 0, z, 'frame');
  }
  placeCell(bp, 0, 1, 1, 'seat', 0);
  placeCell(bp, 0, 0, 4, 'gun', 0);
  placeCell(bp, 0, 0, 0, 'wheel', 0);
  return bp;
}

/* ---------- A. 空蓝图不能炸 ---------- */
{
  line('=== A. 空蓝图 ===');
  const plan = planTopDown(createBlueprint());
  line(`  块数 ${plan.rects.length}  基准边 ${plan.side}`);
  if (plan.rects.length !== 0) problems.push('空蓝图却画出了块');
  if (plan.side !== 1) problems.push('空蓝图的基准边不是 1, 除零会算出 NaN');
}

/* ---------- B. 长宽比与居中 ---------- */
{
  line('\n=== B. 长宽比 ===');
  const bp = createBlueprint();
  /* 2 宽 6 长的一根: 缩略图必须还是竖的长条, 不能被拉成方的 */
  for (let x = 0; x < 2; x++) {
    for (let z = 0; z < 6; z++) placeCell(bp, x, 0, z, 'frame');
  }
  const plan = planTopDown(bp);
  line(`  ${plan.cols} 列 × ${plan.rows} 行  基准边 ${plan.side}`);
  if (plan.cols !== 2 || plan.rows !== 6) problems.push('列行数算错');
  if (plan.side !== 6) problems.push('基准边不是最大边, 长条会被拉扁');

  const step = plan.rects[0].size;
  /* 一行 6 格 + 两侧 7% 留白, 每格应当占 (1 - 0.14) / 6 */
  const want = (1 - 0.14) / 6;
  if (Math.abs(step - want) > 1e-9) problems.push(`格宽应为 ${want.toFixed(4)}, 实际 ${step.toFixed(4)}`);

  /* 短边居中: 两列的左边应当是 pad 加上 (6-2)/2 格 */
  const minU = Math.min(...plan.rects.map((r) => r.u));
  const wantU = 0.07 + ((6 - 2) / 2) * step;
  if (Math.abs(minU - wantU) > 1e-9) problems.push('短边没有居中, 车会贴在一边');
}

/* ---------- C. 车头朝上 ---------- */
{
  line('\n=== C. 车头方向 ===');
  /*
   * 两块用不同颜色, 于是能认出哪块是哪块:
   * z=5 的是 车头(hull, 浅灰), z=0 的是 车尾(frame, 中灰).
   * +z 是车头, 屏幕上必须画在上面 (v 更小).
   */
  const bp = createBlueprint();
  placeCell(bp, 0, 0, 0, 'frame');
  placeCell(bp, 0, 0, 5, 'hull');
  const plan = planTopDown(bp);
  const tail = plan.rects.find((r) => cssColor(r.color) === '#8d959d');
  const head = plan.rects.find((r) => cssColor(r.color) === '#b3bac1');
  line(`  车头 v=${head ? head.v.toFixed(3) : '缺失'}  车尾 v=${tail ? tail.v.toFixed(3) : '缺失'}`);
  if (!head || !tail) problems.push('两块没区分出来');
  else if (!(head.v < tail.v)) problems.push('车头画到下面去了, 列表里所有车都会屁股朝上');
}

/* ---------- D. 高处盖住低处 ---------- */
{
  line('\n=== D. 遮挡顺序 ===');
  const bp = createBlueprint();
  placeCell(bp, 0, 0, 0, 'frame');
  placeCell(bp, 0, 2, 0, 'hull');
  placeCell(bp, 1, 1, 0, 'weight');
  const plan = planTopDown(bp);
  const ys = plan.rects.map((r) => r.y);
  line(`  绘制顺序 y = ${ys.join(' → ')}`);
  for (let i = 1; i < ys.length; i++) {
    if (ys[i] < ys[i - 1]) {
      problems.push('y 不是递增, 低处的块会盖住高处的块');
      break;
    }
  }
}

/* ---------- E. 轮子与座椅被认出来 ---------- */
{
  line('\n=== E. 零件识别 ===');
  const bp = createBlueprint();
  placeCell(bp, 0, 0, 0, 'drive', 0, 'm');
  placeCell(bp, 1, 0, 0, 'steer', 0, 'm');
  placeCell(bp, 2, 0, 0, 'seat', 1);
  placeCell(bp, 3, 0, 0, 'hull', 0);
  const plan = planTopDown(bp);
  const wheels = plan.rects.filter((r) => r.wheel).length;
  const seats = plan.rects.filter((r) => r.seat).length;
  line(`  轮子 ${wheels} 个  座椅 ${seats} 个  座椅朝向 ${plan.seatRot}`);
  if (wheels !== 2) problems.push('车轮没有被识别, 会画成方块');
  if (seats !== 1) problems.push('座椅没有被识别, 看不出车往哪边开');
  if (plan.seatRot !== 1) problems.push('座椅朝向没带出来, 三角会指错方向');
}

/* ---------- F. 未知零件不吞块 ---------- */
{
  line('\n=== F. 认不出的零件 ===');
  const bp = createBlueprint();
  placeCell(bp, 0, 0, 0, 'frame');
  bp.set('9,0,9', { x: 9, y: 0, z: 9, kind: 'goneKind', rot: 0 });
  const plan = planTopDown(bp);
  line(`  块数 ${plan.rects.length}  兜底色 ${cssColor(plan.rects[1].color)}`);
  if (plan.rects.length !== 2) problems.push('认不出的零件被丢掉了, 预设会看起来缺一块');
  if (cssColor(plan.rects[1].color) !== '#8d959d') problems.push('兜底色不是中性灰');
}

/* ---------- G. 全在 0~1 之内 ---------- */
{
  line('\n=== G. 归一化范围 ===');
  const plan = planTopDown(sampleCar());
  let over = 0;
  for (const r of plan.rects) {
    if (r.u < -1e-9 || r.v < -1e-9 || r.u + r.size > 1 + 1e-9 || r.v + r.size > 1 + 1e-9) over++;
  }
  line(`  越界块 ${over} 个  (${plan.rects.length} 块)`);
  if (over > 0) problems.push('有块画到画布外面去了');
}

line('\n=== 结论 ===');
if (problems.length === 0) {
  line('  全部通过');
} else {
  for (const p of problems) line(`  × ${p}`);
  process.exitCode = 1;
}
