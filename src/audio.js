/* @file src/audio.js | WebAudio 合成与音乐调度 | 见 .agents/MAP.md */
/*
 * 音效.
 *
 * 全部由 WebAudio 现场合成, 一个音频文件都不加载 —— 单文件产物不能有外链资源.
 *
 * 三类声音各自的职责:
 * - 引擎: 两个锯齿波加一路噪声. 频率跟车速走, 音量跟油门走.
 *   它的作用是让玩家不看转速表也知道自己在加速还是在滑行.
 * - 碰撞: 低频冲击加一段金属余响. 力度决定音量, 于是 蹭一下 与 撞实了 能听出来.
 * - 开火: 高频爆裂加低频闷响. 穿甲弹偏脆, 爆破弹偏闷, 机枪是连成一条的哒哒,
 *   三种弹药闭着眼也能分出来.
 * - 命中: 击穿金属, 击破方块, 结构撕裂, 落地 四档, 各自带一点机械脆响.
 *
 * 低频走一条独立总线 (boom), 总线末端挂一条 tanh 软削波曲线.
 * 峰值被压平之后高频让位, 低频浮出来, 砰 才变成 轰 —— 低沉不是靠加低音,
 * 是靠把已经过载的峰值削掉.
 *
 * 背景音乐另走一条总线 (bgm), 不进软削波, 也不进 sfx:
 * 它的音量要能单独压低 (进战场时让位给引擎与炮声), 而不牵连任何音效.
 * 乐谱本身在 music.js, 这里只负责把它排进 WebAudio 的时间轴.
 *
 * 浏览器要求音频必须由用户手势启动, 所以 AudioContext 只在第一次点击或按键时创建.
 */
import { CONFIG } from './config.js';
import { planStep, noteFreq, stepSeconds, TOTAL_STEPS } from './music.js';

/* 车速到引擎基频. 抽成纯函数是为了能在 node 里验它单调且落在合理区间 */
export function enginePitch(speed, throttle) {
  const sp = Math.min(1, Math.max(0, speed / 24));
  return 36 + sp * 58 + Math.max(0, Math.abs(throttle)) * 14;
}

/* 距离衰减: 听者就是玩家车, 因此远处的声音按 1/(1+d/ref) 变轻 */
export function attenuation(dist) {
  const ref = CONFIG.audio.refDistance;
  return 1 / (1 + Math.max(0, dist) / ref);
}

/*
 * 软削波曲线.
 *
 * tanh 在 |x| 小时近似线性, 大了才弯下去, 于是 轻的撞击不失真,
 * 重的爆炸被压成一块厚实的方波边缘 —— 这就是 低频冲击听起来有重量 的机制.
 */
function softClip(k) {
  const n = 2048;
  const curve = new Float32Array(n);
  const norm = Math.tanh(k);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * k) / norm;
  }
  return curve;
}

class GameAudio {
  constructor() {
    this.ctx = null;
    this.ready = false;
    this.muted = false;
    this.last = new Map();
    this.engineReady = false;
    this._lastEngine = 0;

    /* 背景音乐的循环游标. _bgmNext 是 下一步该响的绝对时间, 单调递增 */
    this._bgmOn = false;
    this._bgmStep = 0;
    this._bgmNext = 0;
    /* 玩家想不想听. 与 _bgmOn 分开: 后者还取决于音频上下文有没有建起来 */
    this.musicWanted = false;
  }

  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return this.ctx;
    }
    const AC =
      typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
    if (!AC) return null;
    try {
      this._build(new AC());
      /*
       * 补播.
       *
       * 玩家可能在音频上下文建起来之前就点过 音乐开 —— 那时 startMusic 无路可走.
       * 这里在建好之后把那个意图兑现掉, 否则按钮显示 开 但一点声音都没有.
       */
      if (this.musicWanted) this.startMusic();
    } catch (err) {
      /* 没有音频也要能玩, 这里失败就静默降级 */
      this.ctx = null;
      this.ready = false;
    }
    return this.ctx;
  }

  _build(ctx) {
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : CONFIG.audio.master;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 18;
    comp.ratio.value = 4;
    comp.attack.value = 0.004;
    comp.release.value = 0.22;

    master.connect(comp);
    comp.connect(ctx.destination);

    this.master = master;

    /* 音效走独立的支路, 便于整体压低而不影响引擎 */
    const sfx = ctx.createGain();
    sfx.gain.value = 1;
    sfx.connect(master);
    this.sfx = sfx;

    /*
     * 武器与爆炸单独走一条 带软削波 的总线.
     *
     * 这是 力量感 的来源: 一堆正弦与噪声直接叠加只会变响, 不会变厚.
     * 过一遍软限幅之后, 峰值被压平, 低频的基波浮上来,
     * 听感从 砰 变成 轰. 削得越狠越脏, 1.9 是既有厚度又不糊的分界.
     */
    const shaper = ctx.createWaveShaper();
    shaper.curve = softClip(1.9);
    shaper.oversample = '2x';
    const boom = ctx.createGain();
    boom.gain.value = 1;
    boom.connect(shaper);
    shaper.connect(master);
    this.boom = boom;

    /*
     * 背景音乐总线.
     *
     * 不接进 sfx: 进战场时要把音乐压低让位给引擎, 而 sfx 还要保持原样,
     * 两者共用一条母线就只能一起变小. 也不接进软削波 ——
     * 铺底和声本来就是长音, 削它只会变成嗡嗡的失真。
     *
     * bgmGain 是 玩家想不想听 (开关), bgmDuck 是 当前该让多少 (战场里压低).
     * 分成两级而不是一个数, 是因为这两件事来自不同的地方:
     * 开关是玩家的选择, 压低是场景的需要, 谁也不该覆盖谁。
     */
    const bgmDuck = ctx.createGain();
    bgmDuck.gain.value = 1;
    bgmDuck.connect(master);
    const bgm = ctx.createGain();
    bgm.gain.value = 0;
    bgm.connect(bgmDuck);
    this.bgm = bgm;
    this.bgmDuck = bgmDuck;

    this.noiseBuf = this._noiseBuffer(2.2);
    this.ready = true;
  }

  _noiseBuffer(seconds) {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      /* 稍微平滑一点, 纯白噪声听起来像收音机底噪 */
      last = last * 0.35 + white * 0.65;
      d[i] = last;
    }
    return buf;
  }

  /* ---------- 引擎 ---------- */

  startEngine() {
    if (!this.ready || this.engineReady) return;
    const ctx = this.ctx;

    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(this.master);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 320;
    filter.Q.value = 3.5;
    filter.connect(gain);

    const a = ctx.createOscillator();
    a.type = 'sawtooth';
    a.frequency.value = 40;
    a.connect(filter);

    const b = ctx.createOscillator();
    b.type = 'sawtooth';
    b.frequency.value = 61;
    b.detune.value = 7;
    b.connect(filter);

    const c = ctx.createOscillator();
    c.type = 'square';
    c.frequency.value = 20;
    const cg = ctx.createGain();
    cg.gain.value = 0.36;
    c.connect(cg);
    cg.connect(filter);

    /* 路噪: 轮胎滚过地面的沙沙声, 只有高速时才明显 */
    const road = ctx.createBufferSource();
    road.buffer = this.noiseBuf;
    road.loop = true;
    const roadFilter = ctx.createBiquadFilter();
    roadFilter.type = 'bandpass';
    roadFilter.frequency.value = 780;
    roadFilter.Q.value = 0.9;
    const roadGain = ctx.createGain();
    roadGain.gain.value = 0;
    road.connect(roadFilter);
    roadFilter.connect(roadGain);
    roadGain.connect(this.master);

    a.start();
    b.start();
    c.start();
    road.start();

    this.engine = { gain, filter, a, b, c, roadGain };
    this.engineReady = true;
  }

  stopEngine() {
    if (!this.engineReady) return;
    const t = this.ctx.currentTime;
    this.engine.gain.gain.cancelScheduledValues(t);
    this.engine.gain.gain.setTargetAtTime(0, t, 0.08);
    this.engine.roadGain.gain.setTargetAtTime(0, t, 0.08);
  }

  /*
   * 每帧更新. 内部按 30Hz 节流: 音频参数每帧重设一次并不会更好听,
   * 但会让 setTargetAtTime 的调度队列堆起来.
   */
  setEngine(speed, throttle, alive = 1) {
    if (!this.engineReady) return;
    const now = this.ctx.currentTime;
    if (now - this._lastEngine < 0.033) return;
    this._lastEngine = now;

    const sp = Math.min(1, Math.max(0, speed / 24));
    const th = Math.max(0, Math.abs(throttle));
    const level = CONFIG.audio.engineLevel;

    const f = enginePitch(speed, throttle);
    const e = this.engine;
    e.a.frequency.setTargetAtTime(f, now, 0.07);
    e.b.frequency.setTargetAtTime(f * 1.52, now, 0.07);
    e.c.frequency.setTargetAtTime(f * 0.5, now, 0.09);
    e.filter.frequency.setTargetAtTime(230 + sp * 880 + th * 320, now, 0.08);

    const target = level * (0.32 + 0.68 * th) * (0.25 + 0.75 * Math.max(0, alive));
    e.gain.gain.setTargetAtTime(target, now, 0.09);
    e.roadGain.gain.setTargetAtTime(level * sp * 0.42, now, 0.12);
  }

  /* ---------- 背景音乐 ---------- */

  /*
   * 起播.
   *
   * 调度方式是 前瞻: 每帧不看 现在该响哪一步, 而是看 未来 0.25 秒内有哪些步,
   * 把它们按准确的绝对时间排进 WebAudio. 这是 WebAudio 里做循环的标准做法,
   * 因为 setTimeout 的抖动有几十毫秒, 直接靠它触发会听出节奏不稳;
   * 而 oscillator.start(t) 的时间是采样级准确的, 排进去就不用再管了。
   *
   * 游标 _bgmStep 只增不减, 取模交给 planStep ——
   * 这样 第几遍循环 这件事不会因为取模而丢掉相位。
   */
  startMusic() {
    if (!this.ready) return;
    if (this._bgmOn) return;
    this._bgmOn = true;
    this._bgmStep = 0;
    /* 头一步稍微往后放, 免得第一个音和点击音重叠成一下爆音 */
    this._bgmNext = this.ctx.currentTime + 0.12;
    this.bgm.gain.setTargetAtTime(CONFIG.audio.bgmLevel, this.ctx.currentTime, 0.35);
  }

  stopMusic(fade = 0.5) {
    if (!this.ready) return;
    this._bgmOn = false;
    this.bgm.gain.setTargetAtTime(0, this.ctx.currentTime, Math.max(0.05, fade / 3));
  }

  /*
   * 玩家对音乐的选择, 唯一入口.
   *
   * 不能只写 startMusic/stopMusic 让外面自己判断: 主页的按钮可以在
   * AudioContext 还没建起来之前就被点到 (第一次交互才建), 那时 startMusic
   * 会因为 !ready 直接返回, 玩家的选择就被吞掉了.
   * 于是把 想不想听 单独记在 musicWanted 上, ensure() 建好之后自己补播。
   */
  setMusic(on) {
    this.musicWanted = !!on;
    if (this.musicWanted) {
      if (this.ready) this.startMusic();
    } else {
      this.stopMusic();
    }
    return this.musicWanted;
  }

  isMusicOn() {
    return !!this._bgmOn;
  }

  /*
   * 战场里把音乐压下去.
   *
   * 不直接停: 停了之后回主页要重新起, 而且 忽然静音 比 变小声 更像出错.
   * 0.18 是 还能听出在放, 但完全盖不住引擎 的量。
   */
  duckMusic(on) {
    if (!this.ready) return;
    this.bgmDuck.gain.setTargetAtTime(on ? 0.18 : 1, this.ctx.currentTime, 0.4);
  }

  /*
   * 每帧调用. 把未来的步排进时间轴.
   *
   * lookahead 取 0.25s: 小于一帧的被调度窗口会让播放出现空档,
   * 大于半秒则一次要建太多节点, 反而卡帧。
   */
  tickMusic() {
    if (!this.ready || !this._bgmOn) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const horizon = now + 0.25;

    /*
     * 追上时间.
     *
     * 切到后台标签页时浏览器会把 rAF 降到每秒一帧甚至完全停掉,
     * 于是 _bgmNext 会远远落在 currentTime 后面. 回来后如果照着老游标补,
     * 排进去的全是 过去的时间 —— WebAudio 对过去的时间会立刻触发,
     * 一瞬间几十个音同时炸响, 听起来像音箱爆了.
     *
     * 这里直接把游标挪到 现在: 落后超过一整步就算掉队, 丢掉那几个音,
     * 从当前这一拍接上去. 丢几个音没人听得出来, 叠一次爆音全场都听得见。
     */
    if (this._bgmNext < now - stepSeconds) {
      const behind = now - this._bgmNext;
      const skip = Math.round(behind / stepSeconds);
      this._bgmStep = (this._bgmStep + skip) % TOTAL_STEPS;
      this._bgmNext = now + 0.02;
    }

    /* 一帧最多排 64 步, 防止标签页切回来时一口气建上千个节点 */
    let guard = 64;
    while (this._bgmNext < horizon && guard-- > 0) {
      const plan = planStep(this._bgmStep);
      for (const ev of plan.events) this._voice(ev, this._bgmNext);
      this._bgmNext += stepSeconds;
      this._bgmStep = (this._bgmStep + 1) % TOTAL_STEPS;
    }
  }

  /*
   * 一个声部.
   *
   * 四个声部的音色不是随便定的:
   * - bass 用三角波加一点点低通. 正弦太干净会像测试音, 锯齿太脏会糊住低频;
   * - pad  用两个略微失谐的锯齿, 过一个慢慢打开的滤波器. 失谐产生拍频,
   *        于是长音会自己 呼吸, 不需要写任何自动化;
   * - arp  用方波, 短促, 带一点衰减. 它要在混音里被听见, 所以给它中高频与最短的音长;
   * - kick 与 hat 复用音效那套 _thump / _noise, 但走 bgm 总线, 于是被压低时一起变小。
   */
  _voice(ev, t) {
    const ctx = this.ctx;

    if (ev.kind === 'kick') {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(96, t);
      o.frequency.exponentialRampToValueAtTime(38, t + 0.13);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(ev.gain, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.24);
      o.connect(g);
      g.connect(this.bgm);
      o.start(t);
      o.stop(t + 0.28);
      return;
    }

    if (ev.kind === 'hat') {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      src.loop = true;
      src.playbackRate.value = 1.6;
      const f = ctx.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = 6200;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(ev.gain, t + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0006, t + 0.07);
      src.connect(f);
      f.connect(g);
      g.connect(this.bgm);
      src.start(t);
      src.stop(t + 0.09);
      return;
    }

    const f0 = noteFreq(ev.midi);
    const g = ctx.createGain();
    g.connect(this.bgm);

    if (ev.kind === 'bass') {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = f0;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 320;
      lp.Q.value = 0.8;

      /*
       * 低音的包络必须自己收尾.
       * 直接用 dur 当收尾时间会让 长音 与 下一个音 之间留出空档,
       * 而低音一断, 整段音乐就散架了 —— 所以尾巴延到 dur 之外,
       * 由下一个音自己盖上来, 形成 legato。
       */
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(ev.gain, t + 0.02);
      g.gain.setTargetAtTime(ev.gain * 0.72, t + 0.05, 0.28);
      g.gain.setTargetAtTime(0.0001, t + ev.dur, 0.12);

      o.connect(lp);
      lp.connect(g);
      o.start(t);
      o.stop(t + ev.dur + 0.6);
      return;
    }

    if (ev.kind === 'pad') {
      /*
       * 两路锯齿, 一路 +7 音分.
       * 失谐量必须小: 大了会听出 两个音, 小了要好几秒才拍一次.
       * 七音分大约每两秒拍一次, 正好落在 铺底 该有的呼吸频率上。
       */
      for (const detune of [0, 7]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = f0;
        o.detune.value = detune;

        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(600, t);
        lp.frequency.linearRampToValueAtTime(1150, t + ev.dur * 0.55);
        lp.frequency.linearRampToValueAtTime(620, t + ev.dur);
        lp.Q.value = 1.1;

        o.connect(lp);
        lp.connect(g);
        o.start(t);
        o.stop(t + ev.dur + 0.7);
      }

      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(ev.gain, t + 0.55);
      g.gain.setTargetAtTime(0.0001, t + ev.dur * 0.72, 0.5);
      return;
    }

    /* arp */
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.value = f0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2400, t);
    lp.frequency.exponentialRampToValueAtTime(900, t + ev.dur);
    lp.Q.value = 1.4;

    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(ev.gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0006, t + ev.dur);

    o.connect(lp);
    lp.connect(g);
    o.start(t);
    o.stop(t + ev.dur + 0.05);
  }

  /* ---------- 基础音色 ---------- */

  _gate(kind, gap) {
    const now = this.ctx.currentTime;
    const last = this.last.get(kind) || 0;
    if (now - last < (gap === undefined ? CONFIG.audio.minGap : gap)) return false;
    this.last.set(kind, now);
    return true;
  }

  /* 一段噪声, 低通或带通后按指数收尾. bus 决定它走普通支路还是带削波的支路 */
  _noise({ dur, freq, gain, type = 'lowpass', q = 1, attack = 0.004, bus = null, rate = null }) {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    src.playbackRate.value = rate === null ? 0.8 + Math.random() * 0.5 : rate;

    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, gain), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);

    src.connect(f);
    f.connect(g);
    g.connect(bus || this.sfx);
    src.start(t);
    src.stop(t + dur + 0.03);
  }

  /* 一段扫频. 低频收尾的就是 那一下闷响, 高频的就是 那一声脆 */
  _sweep({ f0, f1, dur, gain, type = 'sine', bus = null, attack = 0.008 }) {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(12, f1), t + dur);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, gain), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);

    osc.connect(g);
    g.connect(bus || this.sfx);
    osc.start(t);
    osc.stop(t + dur + 0.03);
  }

  /*
   * 低频冲击. 这是所有 有力量感 的声音的底座.
   *
   * 单独一层正弦扫频不够, 加上一个略微失谐的第二路之后,
   * 两路会缓慢地互相拍频, 听感上就是 一坨会动的东西 而不是一个电子音.
   */
  _thump({ f0 = 110, f1 = 32, dur = 0.35, gain = 0.5, bus = null }) {
    const b = bus || this.boom || this.sfx;
    this._sweep({ f0, f1, dur, gain, type: 'sine', bus: b, attack: 0.004 });
    this._sweep({ f0: f0 * 1.98, f1: f1 * 1.6, dur: dur * 0.8, gain: gain * 0.3, type: 'triangle', bus: b });
  }

  /* ---------- 具体音效 ---------- */

  /*
   * 曲率启停.
   *
   * 一对相反的声音: 进 是上扫 + 噪声往内收, 出 是下扫 + 一层散开的空气声.
   * 用驻波感的三角波而不是锯齿: 锯齿太 电, 而这个机制要的是 空间在嗡.
   *
   * 两个都走 boom 总线: 曲率是低频事件, 软削波之后那一声才有厚度.
   */
  curveIn(dist = 0) {
    if (!this.ready || !this._gate('curvein', 0.15)) return;
    const a = attenuation(dist);
    this._sweep({ f0: 70, f1: 320, dur: 0.5, gain: 0.4 * a, type: 'triangle', bus: this.boom, attack: 0.02 });
    this._sweep({ f0: 140, f1: 640, dur: 0.42, gain: 0.14 * a, type: 'sine', bus: this.boom });
    this._noise({ dur: 0.45, freq: 900, gain: 0.16 * a, type: 'bandpass', q: 1.4, bus: this.boom, attack: 0.02 });
  }

  curveOut(dist = 0) {
    if (!this.ready || !this._gate('curveout', 0.15)) return;
    const a = attenuation(dist);
    this._sweep({ f0: 300, f1: 62, dur: 0.55, gain: 0.34 * a, type: 'triangle', bus: this.boom, attack: 0.01 });
    this._noise({ dur: 0.6, freq: 420, gain: 0.22 * a, bus: this.boom, attack: 0.01 });
    this._thump({ f0: 96, f1: 34, dur: 0.4, gain: 0.24 * a, bus: this.boom });
  }

  /*
   * 开炮.
   *
   * 三种炮的差别必须闭着眼也听得出来:
   * - 穿甲弹: 短, 硬, 开头一声金属脆响, 尾巴收得快
   * - 炸弹炮: 长, 闷, 低频一直往下走, 像一扇铁门被气浪撞上
   * - 机枪:   极短, 频率更高, 连起来是一串 哒哒哒
   */
  fire(kind, dist = 0) {
    if (!this.ready) return;
    const a = attenuation(dist);
    const boom = this.boom;

    if (kind === 'bomb') {
      if (!this._gate('fire')) return;
      /* 空气声: 一大团气被推开 */
      this._noise({ dur: 0.55, freq: 240, gain: 0.62 * a, bus: boom, attack: 0.006 });
      this._thump({ f0: 96, f1: 24, dur: 0.62, gain: 0.72 * a, bus: boom });
      /* 炮闩与制退器的金属撞击 */
      this._noise({ dur: 0.07, freq: 2100, gain: 0.16 * a, type: 'bandpass', q: 1.6, bus: boom });
      return;
    }

    if (kind === 'mg') {
      /* 机枪射速高, 节流放宽到 0.02, 否则连发会被网关切成断续的单响 */
      if (!this._gate('mg', 0.02)) return;
      this._noise({ dur: 0.055, freq: 900, gain: 0.3 * a, bus: boom, attack: 0.002 });
      this._thump({ f0: 190, f1: 86, dur: 0.075, gain: 0.22 * a, bus: boom });
      return;
    }

    if (!this._gate('fire')) return;
    this._noise({ dur: 0.3, freq: 340, gain: 0.5 * a, bus: boom, attack: 0.004 });
    this._thump({ f0: 132, f1: 34, dur: 0.34, gain: 0.52 * a, bus: boom });
    /* 炮口那一记脆响, 高频只留一丝, 多了就变成玩具枪 */
    this._noise({ dur: 0.045, freq: 3000, gain: 0.12 * a, type: 'highpass', bus: boom });
  }

  /* 车体撞击: 闷响加一点点金属余韵 */
  impact(strength = 0.5, dist = 12) {
    if (!this.ready || !this._gate('impact')) return;
    const a = attenuation(dist);
    const s = Math.min(1, Math.max(0.12, strength));
    this._noise({ dur: 0.22, freq: 300, gain: 0.42 * s * a, bus: this.boom });
    this._thump({ f0: 108, f1: 36, dur: 0.26, gain: 0.34 * s * a });
    this._noise({ dur: 0.1, freq: 1800, gain: 0.06 * s * a, type: 'bandpass', q: 2.4 });
  }

  /* 打穿装甲: 金属被砸出一个坑 */
  hitMetal(dist = 8, power = 1) {
    if (!this.ready || !this._gate('metal')) return;
    const a = attenuation(dist) * Math.min(1.4, Math.max(0.2, power));
    this._noise({ dur: 0.13, freq: 780, gain: 0.36 * a, bus: this.boom });
    this._thump({ f0: 240, f1: 62, dur: 0.2, gain: 0.34 * a, bus: this.boom });
    /* 钢板被打中的那一声 当 */
    this._sweep({ f0: 1450, f1: 520, dur: 0.16, gain: 0.1 * a, type: 'triangle' });
  }

  /* 打在地上: 钝, 全是土, 没有金属音 */
  hitGround(dist = 8, power = 1) {
    if (!this.ready || !this._gate('ground')) return;
    const a = attenuation(dist) * Math.min(1.4, Math.max(0.2, power));
    this._noise({ dur: 0.24, freq: 210, gain: 0.4 * a, bus: this.boom });
    this._thump({ f0: 92, f1: 28, dur: 0.26, gain: 0.34 * a, bus: this.boom });
  }

  /* 爆炸: 三重叠加, 低频最重 */  explosion(dist = 8, size = 1) {
    if (!this.ready || !this._gate('boom')) return;
    const a = attenuation(dist);
    const k = Math.min(1.6, Math.max(0.3, size));
    this._noise({ dur: 0.6 * k, freq: 180, gain: 0.5 * a * k, bus: this.boom, attack: 0.005 });
    this._thump({ f0: 84, f1: 22, dur: 0.72 * k, gain: 0.6 * a * k, bus: this.boom });
    /* 碎屑雨: 高频噪声拖尾, 让爆炸之后还有东西在落下来 */
    this._noise({ dur: 0.4 * k, freq: 2600, gain: 0.08 * a * k, type: 'highpass', bus: this.boom });
  }

  /*
   * 火箭点火.
   *
   * 与开炮的区别在于 它是持续的喷流, 不是一次爆裂:
   * - 一段 0.5 秒的带通噪声, 频率偏高, 像气体高速喷出;
   * - 一条向下扫的锯齿, 给 推力 的重量;
   * - 一记短促的低频, 当作 点火 的那一下.
   *
   * 三者都不放在最响的档位: 助推是 玩家主动按的, 贴着自己的耳朵,
   * 只要比炮声轻, 就一定听得见.
   */
  boost(dist = 0, power = 1) {
    if (!this.ready || !this._gate('boost', 0.06)) return;
    const a = attenuation(dist) * Math.min(1.5, Math.max(0.3, power));
    this._noise({ dur: 0.5, freq: 1100, gain: 0.34 * a, type: 'bandpass', q: 0.9, bus: this.boom, attack: 0.012 });
    this._sweep({ f0: 320, f1: 90, dur: 0.42, gain: 0.26 * a, type: 'sawtooth' });
    this._thump({ f0: 120, f1: 46, dur: 0.22, gain: 0.3 * a });
  }

  /*
   * 方块被打爆.
   *
   * 与 打穿装甲 的区别是 一次性: 金属被撕开而不是被砸凹,
   * 于是给它更宽的频带与更长的尾巴, 听起来是 一块东西没了.
   */
  breakMetal(dist = 8, big = false) {
    if (!this.ready || !this._gate('breakmetal', 0.03)) return;
    const a = attenuation(dist);
    const k = big ? 1.35 : 1;
    this._noise({ dur: 0.26 * k, freq: 1500, gain: 0.3 * a * k, type: 'bandpass', q: 0.7, bus: this.boom });
    this._noise({ dur: 0.18, freq: 260, gain: 0.3 * a * k, bus: this.boom });
    this._thump({ f0: 170, f1: 48, dur: 0.3 * k, gain: 0.26 * a * k, bus: this.boom });
    /* 第二下, 铁片落地 */
    setTimeout(() => {
      if (this.ready) this._noise({ dur: 0.1, freq: 2200, gain: 0.1 * a, type: 'bandpass', q: 1.8 });
    }, 90);
  }

  /*
   * 结构被撕开.
   *
   * 这是一整截车身离开的时刻, 必须比 打爆一块 更重:
   * 低频更久, 噪声更宽, 外加一声金属被拉扯的长音.
   */
  tear(dist = 8, heavy = false) {
    if (!this.ready || !this._gate('tear', 0.06)) return;
    const a = attenuation(dist);
    const k = heavy ? 1.5 : 1;
    this._noise({ dur: 0.5 * k, freq: 620, gain: 0.34 * a, type: 'bandpass', q: 0.5, bus: this.boom });
    this._thump({ f0: 120, f1: 26, dur: 0.55 * k, gain: 0.4 * a, bus: this.boom });
    /* 拉扯的长音: 从 900 滑到 380, 像钢板在慢慢弯 */
    this._sweep({ f0: 900, f1: 380, dur: 0.3 * k, gain: 0.08 * a, type: 'sawtooth' });
    setTimeout(() => {
      if (this.ready) this._noise({ dur: 0.16, freq: 1900, gain: 0.12 * a, type: 'bandpass', q: 1.4 });
    }, 120);
  }

  hitWood(dist = 8) {
    if (!this.ready || !this._gate('wood')) return;
    const a = attenuation(dist);
    this._noise({ dur: 0.16, freq: 900, gain: 0.3 * a, type: 'bandpass', q: 1.1, bus: this.boom });
    this._thump({ f0: 210, f1: 74, dur: 0.18, gain: 0.16 * a });
  }

  woodBreak(dist = 8) {
    if (!this.ready || !this._gate('woodbreak')) return;
    const a = attenuation(dist);
    this._noise({ dur: 0.28, freq: 1200, gain: 0.38 * a, type: 'bandpass', q: 0.8, bus: this.boom });
    this._thump({ f0: 170, f1: 58, dur: 0.24, gain: 0.2 * a });
    /* 第二下, 桶板裂开不是一声就完 */
    setTimeout(() => {
      if (this.ready) this._noise({ dur: 0.12, freq: 2000, gain: 0.16 * a, type: 'bandpass', q: 1.6 });
    }, 70);
  }

  /*
   * 打在水泥上.
   *
   * 与木头分开的理由不是礼貌: 木头是 空腔里的回响 (低频软, 高频散),
   * 水泥是 实心被砸中的短促爆响 —— 频带更宽, 尾巴更干,
   * 玩家闭眼也该听得出子弹是打在桶上还是墙上.
   */
  hitStone(dist = 8) {
    if (!this.ready || !this._gate('stone')) return;
    const a = attenuation(dist);
    this._noise({ dur: 0.11, freq: 2400, gain: 0.32 * a, type: 'bandpass', q: 1.5, bus: this.boom });
    this._thump({ f0: 320, f1: 150, dur: 0.1, gain: 0.1 * a });
  }

  stoneBreak(dist = 8) {
    if (!this.ready || !this._gate('stonebreak')) return;
    const a = attenuation(dist);
    /* 塌方是低频先到: 一整面墙往下压, 声音是 闷 的而不是 脆 的 */
    this._noise({ dur: 0.5, freq: 520, gain: 0.42 * a, type: 'lowpass', q: 0.7, bus: this.boom });
    this._thump({ f0: 96, f1: 38, dur: 0.42, gain: 0.3 * a });
    setTimeout(() => {
      if (this.ready) this._noise({ dur: 0.2, freq: 1500, gain: 0.14 * a, type: 'bandpass', q: 1.2 });
    }, 110);
  }

  ui() {
    if (!this.ready || !this._gate('ui')) return;
    this._sweep({ f0: 660, f1: 880, dur: 0.07, gain: 0.06, type: 'sine' });
  }

  /* ---------- 开关 ---------- */

  setMuted(on) {
    this.muted = !!on;
    if (this.ready) {
      this.master.gain.setTargetAtTime(
        this.muted ? 0 : CONFIG.audio.master,
        this.ctx.currentTime,
        0.05
      );
    }
    return this.muted;
  }

  toggleMute() {
    return this.setMuted(!this.muted);
  }
}

export const audio = new GameAudio();
