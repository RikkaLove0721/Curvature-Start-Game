/*
 * 背景音乐的验收.
 *
 * 这段音乐是程序化合成的, 没有音频文件可以拿来比对, 于是能验的只有两件事:
 * 乐谱本身对不对, 以及调度器会不会错位. 这两条正好是 听起来不对 的全部成因 ——
 * 音高跑到听不见的区间, 和弦每小节不一致, 循环接缝漏掉一拍,
 * 或者调度游标在取模时丢掉相位, 都会让一段本来不错的曲子变成噪音。
 *
 * 浏览器里那部分 (振荡器, 增益, 总线) 无法在这里验, 但它们不含决策,
 * 只是把这里的 计划 照做。所以把计划钉住, 就把这段音乐钉住了。
 *
 * 运行: node test/music.mjs
 */
import {
  BPM, STEPS_PER_BAR, BARS, TOTAL_STEPS, PROGRESSION,
  stepSeconds, loopSeconds, noteFreq, planStep,
} from '../src/music.js';

const line = (s) => console.log(s);
const problems = [];

/* ---------- A. 乐谱的常量彼此自洽 ---------- */
{
  line('=== A. 谱面常量 ===');
  line(`  ${BPM} BPM  每小节 ${STEPS_PER_BAR} 步  ${BARS} 小节  ${TOTAL_STEPS} 步`);
  line(`  循环 ${loopSeconds.toFixed(2)} s`);

  if (STEPS_PER_BAR * BARS !== TOTAL_STEPS) problems.push('步数不等于 小节×每小节步数');
  if (PROGRESSION.length !== BARS) problems.push('和弦数与小节数不一致, 循环会错位');

  /*
   * 循环长度要落在人能忍受的范围.
   * 短于 8 秒会明显听出重复; 长于 30 秒则四小节的和弦进行撑不住, 会显得散。
   */
  if (loopSeconds < 8 || loopSeconds > 30) problems.push('循环长度不在 8~30 秒之间');
  if (Math.abs(stepSeconds * 4 - 60 / BPM) > 1e-9) problems.push('一步不等于四分之一拍');
}

/* ---------- B. 音高都在听得见的区间 ---------- */
{
  line('\n=== B. 音高区间 ===');
  const all = [];
  for (const c of PROGRESSION) {
    for (const m of [c.bass, ...c.pad, ...c.arp]) all.push(m);
  }
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  line(`  MIDI ${lo} ~ ${hi}   ${noteFreq(lo).toFixed(0)}Hz ~ ${noteFreq(hi).toFixed(0)}Hz`);

  /*
   * 34 是 Bb1, 74 是 D5.
   * 低于 34 在笔记本喇叭上直接消失 (那些喇叭 60Hz 以下基本没有输出);
   * 高于 74 会挤进炮声与机枪的频段, 打起来就听不见了。
   */
  if (lo < 34) problems.push('低音沉到笔记本喇叭听不见的区间');
  if (hi > 74) problems.push('高音挤进音效频段, 打起来会被盖掉');
  /* A4 必须是 440, 否则整套音高都偏了, 而偏半个音的配乐非常刺耳 */
  if (Math.abs(noteFreq(69) - 440) > 1e-9) problems.push('A4 不是 440Hz, 音高换算错了');
}

/* ---------- C. 每小节都有自己的和声与低音 ---------- */
{
  line('\n=== C. 每小节都起得来 ===');
  for (let bar = 0; bar < BARS; bar++) {
    const p = planStep(bar * STEPS_PER_BAR);
    const kinds = p.events.map((e) => e.kind);
    const pad = p.events.filter((e) => e.kind === 'pad');
    line(`  ${p.chord}  事件 ${kinds.join(' ')}  铺底 ${pad.length} 音`);

    /*
     * 一小节的开头必须同时有 低音 / 铺底 / 分解.
     * 缺低音, 这一小节会突然变空; 缺铺底, 情绪会断;
     * 缺分解, 这一小节就没有可记的东西, 听起来像循环卡了一下。
     */
    if (!kinds.includes('bass')) problems.push(`第 ${bar + 1} 小节开头没有低音`);
    if (pad.length !== 3) problems.push(`第 ${bar + 1} 小节的铺底不是三音和弦`);
    if (!kinds.includes('arp')) problems.push(`第 ${bar + 1} 小节开头没有分解和弦`);
    if (pad.some((e) => e.midi !== undefined && PROGRESSION[bar].pad.indexOf(e.midi) < 0)) {
      problems.push(`第 ${bar + 1} 小节的铺底用了不属于该和弦的音`);
    }
  }
}

/* ---------- D. 分解和弦只落在和弦音上 ---------- */
{
  line('\n=== D. 分解和弦没有走音 ===');
  let bad = 0;
  let arps = 0;
  for (let s = 0; s < TOTAL_STEPS; s++) {
    const p = planStep(s);
    const chord = PROGRESSION[p.bar];
    for (const e of p.events) {
      if (e.kind !== 'arp') continue;
      arps++;
      /* 允许高八度: 分解和弦常常把和弦音提上去用 */
      const ok = chord.arp.includes(e.midi) ||
        chord.arp.includes(e.midi - 12) || chord.arp.includes(e.midi + 12);
      if (!ok) bad++;
    }
  }
  line(`  分解音 ${arps} 个  走音 ${bad} 个`);
  if (arps === 0) problems.push('整段没有分解和弦');
  if (bad > 0) problems.push('分解和弦里有不属于当前和弦的音, 听起来会像错音');
}

/* ---------- E. 循环接缝 ---------- */
{
  line('\n=== E. 循环接缝 ===');
  const last = planStep(TOTAL_STEPS - 1);
  const first = planStep(0);
  line(`  末步 ${last.step} (${last.chord} 第 ${last.at} 步)  →  首步 ${first.step} (${first.chord})`);

  /* 越界的步号必须绕回来, 且与第 0 步完全一致 —— 否则第二遍循环会整体偏移 */
  for (const s of [TOTAL_STEPS, TOTAL_STEPS * 3, TOTAL_STEPS * 7 + 5]) {
    const a = planStep(s);
    const b = planStep(s % TOTAL_STEPS);
    if (a.bar !== b.bar || JSON.stringify(a.events) !== JSON.stringify(b.events)) {
      problems.push(`步 ${s} 没有正确绕回, 循环第二遍会错位`);
      break;
    }
  }
  /* 负数步号不该炸: 调度器一旦算错时间就会传进负数 */
  const neg = planStep(-1);
  if (neg.step !== TOTAL_STEPS - 1) problems.push('负数步号没有绕到最后一步');

  /*
   * 接缝处不能有 空小节: 末步之后必须紧接着第 0 步的低音.
   * 这正是 循环听起来有没有断 的唯一判据。
   */
  if (!first.events.some((e) => e.kind === 'bass')) problems.push('循环接缝处没有低音接上');
}

/* ---------- F. 每步都有事发生, 且不炸 ---------- */
{
  line('\n=== F. 全谱逐拍检查 ===');
  let empty = 0;
  let events = 0;
  for (let s = 0; s < TOTAL_STEPS; s++) {
    const p = planStep(s);
    if (p.events.length === 0) empty++;
    events += p.events.length;
    for (const e of p.events) {
      if (e.gain !== undefined && (!(e.gain > 0) || e.gain > 0.5)) {
        problems.push(`步 ${s} 的 ${e.kind} 增益不在合理范围: ${e.gain}`);
        break;
      }
      if (e.dur !== undefined && (!(e.dur > 0) || e.dur > loopSeconds)) {
        problems.push(`步 ${s} 的 ${e.kind} 时长不合理: ${e.dur}`);
        break;
      }
    }
  }
  line(`  总事件 ${events} 个  空步 ${empty} 个  平均每步 ${(events / TOTAL_STEPS).toFixed(2)}`);

  /*
   * 留白的量是刻意的: 分解和弦走八分音符, 于是正好一半的步有旋律,
   * 另一半靠 低音 / 鼓 / 铺底 的尾巴撑着. 全满会糊成一团, 空太多又变成稀疏。
   */
  if (empty === 0) problems.push('每一步都在响, 没有留白, 会糊成一片');
  if (empty !== TOTAL_STEPS / 2) {
    problems.push(`空步 ${empty} 个, 与 八分音符分解 应得的一半不相符, 节奏型被改乱了`);
  }
}

line('\n=== 结论 ===');
if (problems.length === 0) {
  line('  全部通过');
} else {
  for (const p of problems) line(`  × ${p}`);
  process.exitCode = 1;
}
