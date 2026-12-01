/* @file src/music.js | 背景乐谱 | 见 .agents/MAP.md */
/*
 * 背景音乐.
 *
 * 与音效同一个前提: 单文件产物不能有外链资源, 所以一段 mp3 也不能加载.
 * 于是这里不存音频, 只存 乐谱 —— 四小节的和弦进行, 加一张 第几步响什么 的表,
 * 由 audio.js 在 WebAudio 里现场合成。
 *
 * 这个模块是纯数据与纯函数, 不引用 AudioContext:
 * 乐谱对不对 (循环会不会错位、音高会不会跑到听不见的区间、每小节是不是真有一套和声)
 * 全部可以在 node 里断言, 不需要开浏览器听。
 *
 * 调性选 D 小调. 理由不是审美, 是这个游戏的气质:
 * 一堆焊起来的钢板在泥地上互相撞, 配大调会显得像农场游戏.
 * 进行用 i - VI - III - VII (Dm - Bb - F - C), 是最常见的史诗底色,
 * 四小节一循环刚好十几秒, 短到不会腻, 长到听得出旋律在走。
 */

/* 速度. 72 是一分钟七十二拍, 一首 慢而稳 的行进曲 */
export const BPM = 72;

/* 一小节十六步, 一步一个十六分音符. 步进表按十六分音符排, 是这类合成最省事的粒度 */
export const STEPS_PER_BAR = 16;
export const BARS = 4;
export const TOTAL_STEPS = STEPS_PER_BAR * BARS;

/* 一步多少秒. 一分钟 BPM 拍, 一拍四步 */
export const stepSeconds = 60 / BPM / 4;

/* 整个循环多少秒. 十四秒不到, 循环接缝要藏得住 */
export const loopSeconds = stepSeconds * TOTAL_STEPS;

/* MIDI 音高转频率. 69 是 A4 = 440Hz, 这是唯一需要背下来的一个数 */
export function noteFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/*
 * 和弦进行.
 *
 * 每条包含三样东西, 各自对应一个声部:
 * - bass 低音根音, 每小节响两次. 它是节奏的锚, 也是整段唯一敢往低频走的声部;
 * - pad  铺底和声, 一小节一次, 三个音一起, 长音. 它负责 情绪, 不负责 信息;
 * - arp  分解和弦, 八分音符跑一遍. 它是这段音乐里唯一会让人记住的东西,
 *        所以给它在中高频, 且落在和弦音上 —— 随手写半音阶会立刻听起来像错音.
 *
 * 音高全部落在 MIDI 34~74 之间: 低于 33 在笔记本喇叭上直接消失,
 * 高于 76 会盖住引擎声。这是 配乐 与 音效 抢频段的边界。
 */
export const PROGRESSION = [
  { name: 'Dm', bass: 38, pad: [50, 53, 57], arp: [62, 65, 69, 74] },
  { name: 'Bb', bass: 34, pad: [46, 50, 53], arp: [58, 62, 65, 70] },
  { name: 'F', bass: 41, pad: [41, 45, 48], arp: [53, 57, 60, 65] },
  { name: 'C', bass: 36, pad: [48, 52, 55], arp: [60, 64, 67, 72] },
];

/*
 * 分解和弦的节奏型.
 *
 * 八分音符八个位置, 用下标指向 arp 的四个音.
 * 不是 0,1,2,3,0,1,2,3 的平铺 —— 那样听起来像练习曲.
 * 2,3,2,1 这一段回头让旋律有个转折, 才像一句乐句而不是一段琶音器。
 */
const ARP_SHAPE = [0, 1, 2, 3, 2, 1, 3, 2];

/* 底鼓落点. 十六步里打四下半拍错位, 是行进感的来源, 也避开正拍让低音有空间 */
const KICK_STEPS = [0, 6, 8, 14];

/* 踩镲落点. 只在弱拍, 音量极轻, 它的作用是撑住时间感而不是被听见 */
const HAT_STEPS = [2, 6, 10, 14];

/*
 * 第 step 步该响什么.
 *
 * 返回的是 描述 而不是 声音: audio.js 拿它去建振荡器.
 * 把 决定 与 发声 分开之后, 乐谱的正确性就不依赖浏览器了 ——
 * 这是这段音乐唯一能被自动验收的原因。
 */
export function planStep(step) {
  const s = ((step % TOTAL_STEPS) + TOTAL_STEPS) % TOTAL_STEPS;
  const bar = Math.floor(s / STEPS_PER_BAR);
  const i = s % STEPS_PER_BAR;
  const chord = PROGRESSION[bar];

  const out = { step: s, bar, at: i, chord: chord.name, events: [] };

  /*
   * 低音. 每小节两次: 正拍一次, 后半拍一次.
   * 只给正拍会让每小节后半段塌下去, 给满十六步又变成嗡嗡的持续音。
   */
  if (i === 0 || i === 8) {
    out.events.push({
      kind: 'bass',
      midi: chord.bass,
      dur: stepSeconds * 7,
      gain: i === 0 ? 0.2 : 0.15,
    });
  }

  /* 铺底: 一小节一个和弦, 三个音同时起, 长到盖住整小节并溢到下一小节去 */
  if (i === 0) {
    for (const m of chord.pad) {
      out.events.push({ kind: 'pad', midi: m, dur: stepSeconds * (STEPS_PER_BAR + 4), gain: 0.055 });
    }
  }

  /* 分解和弦: 八分音符, 每个偶数步一个音 */
  if (i % 2 === 0) {
    const idx = ARP_SHAPE[(i / 2) % ARP_SHAPE.length];
    out.events.push({
      kind: 'arp',
      midi: chord.arp[idx],
      dur: stepSeconds * 2.2,
      gain: 0.05,
    });
  }

  if (KICK_STEPS.includes(i)) out.events.push({ kind: 'kick', gain: 0.26 });
  if (HAT_STEPS.includes(i)) out.events.push({ kind: 'hat', gain: 0.045 });

  return out;
}
