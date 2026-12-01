/* @file src/pilot-idle.js | 主页人物的待机动作 | 见 .agents/MAP.md */
/*
 * 主页封面那个人不能一直像站岗.
 *
 * 七个动作: 抱臂, 叉腰, 躺地翘腿, 原地后空翻, 起跑准备, 伸懒腰, 侧踢.
 * 每次换动作按权重抽一次 (站立 70%, 其余七个动作均分 30%), 时长也随机.
 * 一旦玩家点进人物皮肤页, 立刻立正 —— 特写要看比例, 不能歪着.
 *
 * 人物只有四个关节 (armR / armL / legR / legL) 与 root, 没有肘也没有膝,
 * 所以姿态只能用 整条手臂 / 整条腿 的角度堆出来. 动作要选那些
 * 大关节就能读懂的, 否则只是一团扭着的方块.
 *
 * root 上只有三个通道可动: 绕 X 的前后倾 (spin), 绕 X 的躺倒 (lie, 以 90 度为单位)
 * 与高度 (lift). 空翻就是 spin 从 0 扫到 -2π, 顺便把 root 顶起来 —— 详见 FLIP.
 */

const DEG = Math.PI / 180;

/*
 * 姿态表. 角度用度, 顺序是欧拉 XYZ.
 *
 * - lie: root 绕 X 再转多少 (1 = 90 度, 躺下, 头朝 +Z 即人物正前方)
 * - lift: 把整个人抬高多少, 否则躯干会埋进地里
 * - spin: root 绕 X 的连续角 (弧度), 用于前倾与空翻; 缺省 0
 * - head: 只做小角度, 头是整段绕颈转, 转多了会像断了
 *
 * spin 与 lie 走的是同一根轴, 写的时候相加, 别各写一套.
 */
const POSES = {
  stand: {
    armR: [0, 0, 0], armL: [0, 0, 0],
    legR: [0, 0, 0], legL: [0, 0, 0],
    head: [0, 0, 0],
    lie: 0, lift: 0, spin: 0,
  },
  /*
   * 抱臂.
   *
   * 内收 72 度把两只手送到对侧胸口, 只前抬 18 度 —— 抬得越高手离胸越远,
   * 68 度那版在封面视角里读成 平举. 现在的角度让两条手臂贴着胸横过去,
   * 手停在对侧轮廓之内, 不往外支棱.
   * 头低 8 度, 于是这个动作读起来是 不耐烦, 而不是 冷.
   */
  armsCrossed: {
    armR: [-18 * DEG, 0, -72 * DEG], armL: [-18 * DEG, 0, 72 * DEG],
    legR: [0, 0, 0], legL: [0, 0, 0],
    head: [8 * DEG, 0, 0],
    lie: 0, lift: 0, spin: 0,
  },
  /*
   * 叉腰.
   *
   * 没有肘, 手到不了腰上. 于是反过来用穿模: 手臂只内收 20 度, 下半段
   * 直接插进躯干侧面 —— 手消失了, 露在外面的是 肩到腰的一道斜线,
   * 加上 6 度的前摆, 轮廓就是一个 手撑在腰上 的三角.
   * 头微仰, 是 等人来 的样子.
   */
  handsOnHips: {
    armR: [-6 * DEG, 0, -20 * DEG], armL: [-6 * DEG, 0, 20 * DEG],
    legR: [0, 0, 0], legL: [0, 0, 0],
    head: [-6 * DEG, 0, 0],
    lift: 0, lie: 0, spin: 0,
  },
  /*
   * 躺地上翘二郎腿.
   *
   * root 绕 X 转 -90 度: 脸朝上, 脚朝着相机, 头枕在另一侧的地上.
   * 抬 0.12 离开地面, 否则半个躯干埋进地里. 一条腿抬 50 度搭在另一条上,
   * 再内收 16 度做交叉; 手臂摊在身侧. 这是最费 舞台 的一个, 所以不常出现.
   */
  lieDown: {
    armR: [-14 * DEG, 0, 22 * DEG], armL: [8 * DEG, 0, -12 * DEG],
    legR: [-50 * DEG, 0, -16 * DEG], legL: [-24 * DEG, 0, 0],
    head: [-10 * DEG, 0, 0],
    lie: -1, lift: 0.12, spin: 0,
  },
  /*
   * 起跑准备 (蹲踞式起跑的 各就位 定格, 但不跑).
   *
   * 没有膝, 前伸一条腿只会把脚抬离地面 —— 所以两腿只差四十度上下, 前后微错,
   * 由 root 前倾 26 度把重心压出去: 整个人像一块被斜着立起来的板,
   * 肩在脚的正上方偏前, 这就是 准备冲 的读法.
   *
   * 手臂角度必须减掉身体的前倾: 关节挂在躯干上, 躯干转了 26 度,
   * 手臂就被带着一起转. 直接给 +40 度后摆, 加起来是 66 度, 两条手臂会
   * 横着支出去, 读成 张开翅膀. 现在给 -12 度 (相对躯干朝前),
   * 落到实处是 14 度朝后垂下去: 手贴着身侧偏后, 是起跑前把手臂甩到最后面
   * 的那一下. 全抵消 (-26) 会让两条手臂垂在胸前, 从封面机位看像与身体脱开.
   *
   * 头同理: -28 度抵消前倾, 脸朝前而不是朝地.
   * 前倾会把髋压低约 5 厘米, 于是补 0.01 的抬升, 免得脚陷进地面.
   */
  sprintStart: {
    armR: [-12 * DEG, 0, 6 * DEG], armL: [-12 * DEG, 0, -6 * DEG],
    legR: [-50 * DEG, 0, 0], legL: [8 * DEG, 0, 0],
    head: [-10 * DEG, 0, 0],
    lie: 0, lift: 0.01, spin: 26 * DEG,
  },
  /*
   * 伸懒腰.
   *
   * 双臂举到接近垂直 (-158 度, 再给自己外撇 6 度免得贴着帽子),
   * 身体后仰 8 度, 头再仰 16 度 —— 全是 往上舒展 的方向, 所以读得出来.
   * 举臂动作最容易撞到头饰, 外撇的 6 度就是为它留的; 给多了手臂会
   * 从肩头脱开, 在特写里看起来像两根浮在旁边的木条.
   */
  stretch: {
    armR: [-158 * DEG, 0, 6 * DEG], armL: [-158 * DEG, 0, -6 * DEG],
    legR: [4 * DEG, 0, 0], legL: [-4 * DEG, 0, 0],
    head: [-16 * DEG, 0, 0],
    lie: 0, lift: 0, spin: -8 * DEG,
  },
  /*
   * 侧踢 (抬腿).
   *
   * 前踢在这台机位下读不出来: 封面相机在人的正前方偏右, 腿往前抬正好
   * 朝向镜头, 一条腿在画面里被压成一个短方块. 改成往侧面抬 ——
   * 腿在画面平面里伸出去, 轮廓一眼能认出 一条腿横在那儿.
   * 髋关节抬 62 度, 落地的那条腿动 2 度以内, 双臂往外张当配重.
   */
  sideKick: {
    armR: [-4 * DEG, 0, 24 * DEG], armL: [-4 * DEG, 0, -24 * DEG],
    legR: [0, 0, 62 * DEG], legL: [-2 * DEG, 0, 0],
    head: [0, 0, 0],
    lie: 0, lift: 0, spin: 0,
  },
};

/*
 * 原地后空翻.
 *
 * 这是整套待机里唯一 不是定格 的动作: 它有起止, 有节奏, 时间轴写在这里,
 * 而不是靠 approach 缓动到一个姿态 (那样只会得到一个歪着不动的板).
 *
 * 三段:
 *   0.00 - 0.10  预备, 还站着, 起跳开始
 *   0.10 - 0.84  转满一圈 (spin 从 0 扫到 -2π, 负角 = 向后翻)
 *   0.84 - 1.00  落地站直
 *
 * 绕哪个点转是关键. root 的原点在脚底, 直接让 root 转, 头会以 0.9 米的
 * 半径扫过地面 —— 半个身体插进地里. 于是把转轴寄到 身体中点 PIVOT=0.46:
 * 干净的做法是 root.position.y = PIVOT * (1 - cos(spin)), 于是整段绕
 * 空间中那个固定点转, root 自己被顶上去, 头永远在轴的另一侧.
 * 再加一段 sin 形的跳跃高度, 中段把身体整体抬离地面 0.20 米,
 * 否则翻到一半时头顶正好擦地 (转轴补偿只管到 头贴地, 不负责留余量).
 *
 * 收腿收手 (tuck) 也用同一个 sin 曲线包住, 两端为 0 —— 所以起手与落地
 * 都还是站姿, 中间才是一团抱紧的方块.
 */
const FLIP = {
  dur: 1.15,
  pivot: 0.46,
  hop: 0.20,
};

/* 0..1 截断 */
function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/* 空翻在 t (0..1) 时刻的整个姿态 */
function flipAt(t) {
  const ramp = clamp01((t - 0.03) / 0.80);
  const e = ramp * ramp * (3 - 2 * ramp);
  const spin = -Math.PI * 2 * e;
  const s = clamp01((t - 0.02) / 0.86);
  const hop = FLIP.hop * Math.sin(Math.PI * s);
  const tuck = Math.sin(Math.PI * s);
  return {
    armR: [-72 * DEG * tuck, 0, -16 * DEG * tuck],
    armL: [-72 * DEG * tuck, 0, 16 * DEG * tuck],
    legR: [-96 * DEG * tuck, 0, 0],
    legL: [-80 * DEG * tuck, 0, 0],
    head: [14 * DEG * tuck, 0, 0],
    lie: 0,
    lift: FLIP.pivot * (1 - Math.cos(spin)) + hop,
    spin,
  };
}

/*
 * 动作表: 名字 → 是否带动画.
 *
 * 带动画的动作有自己的时长, 播完就回站立, 不再按 hold 随机换 ——
 * 时间轴一旦被随机截断, 空翻就只翻一半.
 */
const ANIMS = { backflip: { ...FLIP, at: flipAt } };

/*
 * 动作出现的权重.
 *
 * 站立 70%; 剩下 30% 由七个动作 均分, 每个 30/7 ≈ 4.29%.
 * 早先的比例是 抱臂:叉腰:躺下 = 34:34:12, 现在一律拉平 ——
 * 用户要的是 其余各种动作平均分配, 那就没有主次.
 *
 * 权重按 名字 → 份额 写, 抽取时用总和归一化: 30/7 除不尽,
 * 七个一加会和 1 差 1e-17, 归一化之后就不怕这点误差.
 */
const TRICKS = [
  'armsCrossed', 'handsOnHips', 'lieDown',
  'backflip', 'sprintStart', 'stretch', 'sideKick',
];
const STAND_SHARE = 0.70;
const TRICK_SHARE = (1 - STAND_SHARE) / TRICKS.length;

export const IDLE_WEIGHTS = [
  ...TRICKS.map((name) => [name, TRICK_SHARE]),
  ['stand', STAND_SHARE],
];

const WEIGHT_TOTAL = IDLE_WEIGHTS.reduce((a, [, w]) => a + w, 0);

function pickName(rand) {
  const r = rand() * WEIGHT_TOTAL;
  let acc = 0;
  for (const [name, w] of IDLE_WEIGHTS) {
    acc += w;
    if (r < acc) return name;
  }
  return 'stand';
}

/*
 * 一个动作停多久.
 *
 * 空翻由 FLIP.dur 定死, 其余随机:
 * - 站立停得久, 否则封面一直在动, 像卡了
 * - 起跑准备与伸懒腰是 撑一会儿 的动作, 给到四秒上下才像在 准备
 * - 侧踢是 试一下, 两三秒就收
 */
function holdOf(name, rand) {
  if (ANIMS[name]) return ANIMS[name].dur;
  if (name === 'stand') return 3.5 + rand() * 4.5;
  if (name === 'lieDown') return 4.5 + rand() * 2.5;
  if (name === 'sprintStart') return 3.0 + rand() * 1.5;
  if (name === 'stretch') return 4.0 + rand() * 2.0;
  if (name === 'sideKick') return 2.0 + rand() * 1.0;
  return 4.5 + rand() * 3.5;
}

/*
 * root 是 createCharacter 出来的那个人.
 *
 * 关掉时立刻立正: 皮肤页的特写第一帧就必须是站直的, 不能看到 正在起身.
 */
export function createPilotIdle(root, opt = {}) {
  const rand = opt.random || Math.random;
  const baseY = root.position.y;
  const baseRotX = root.rotation.x;

  const cur = {
    armR: [0, 0, 0], armL: [0, 0, 0],
    legR: [0, 0, 0], legL: [0, 0, 0],
    head: [0, 0, 0],
    lie: 0, lift: 0, spin: 0,
  };

  let active = false;
  let name = 'stand';
  let hold = 0;

  /*
   * 关节每帧重新取, 不缓存.
   *
   * 换装换款式时 setSegmentStyle 会重建那一段的 pivot, 缓存下来的
   * 是已经离开场景的旧对象 —— 姿态就会写进空气里.
   */
  function joints() {
    const S = root.userData.segments;
    return {
      arms: S && S.upper ? S.upper.arms : null,
      legs: S && S.lower ? S.lower.legs : null,
      head: S && S.head ? S.head.node : null,
    };
  }

  /*
   * 三个 root 通道一起写.
   *
   * lie 以 90 度为单位, spin 直接用弧度, 两者都在同一根 X 轴上, 相加.
   * 分开写就会互相盖掉: 躺下的同时前倾, 只有一个能生效.
   */
  function write() {
    const j = joints();
    if (j.arms) {
      if (j.arms[0]) j.arms[0].rotation.set(cur.armR[0], cur.armR[1], cur.armR[2]);
      if (j.arms[1]) j.arms[1].rotation.set(cur.armL[0], cur.armL[1], cur.armL[2]);
    }
    if (j.legs) {
      if (j.legs[0]) j.legs[0].rotation.set(cur.legR[0], cur.legR[1], cur.legR[2]);
      if (j.legs[1]) j.legs[1].rotation.set(cur.legL[0], cur.legL[1], cur.legL[2]);
    }
    if (j.head) j.head.rotation.set(cur.head[0], cur.head[1], cur.head[2]);
    root.rotation.x = baseRotX + cur.lie * (Math.PI / 2) + cur.spin;
    root.position.y = baseY + cur.lift;
  }

  /* 姿态里的缺省值: 老姿态表没写 spin, 一律按 0 算 */
  const spinOf = (pose) => pose.spin || 0;

  function snap(pose) {
    for (const key of ['armR', 'armL', 'legR', 'legL', 'head']) {
      cur[key][0] = pose[key][0];
      cur[key][1] = pose[key][1];
      cur[key][2] = pose[key][2];
    }
    cur.lie = pose.lie;
    cur.lift = pose.lift;
    cur.spin = spinOf(pose);
    write();
  }

  function approach(pose, k) {
    for (const key of ['armR', 'armL', 'legR', 'legL', 'head']) {
      for (let i = 0; i < 3; i++) {
        cur[key][i] += (pose[key][i] - cur[key][i]) * k;
      }
    }
    cur.lie += (pose.lie - cur.lie) * k;
    cur.lift += (pose.lift - cur.lift) * k;
    cur.spin += (spinOf(pose) - cur.spin) * k;
  }

  /*
   * 换动作.
   *
   * 抽到动画动作就直接从第 0 帧开始; 抽到定格就按 hold 停.
   * 动画播完 (hold 归零) 一定回站立, 不接着抽下一个 ——
   * 否则可能 空翻→空翻 连翻, 那不是待机, 是杂技.
   */
  function next() {
    name = pickName(rand);
    hold = holdOf(name, rand);
  }

  function stepAnim(anim, dt) {
    const t = clamp01(1 - hold / anim.dur);
    const pose = anim.at(t);
    /*
     * 关节用缓动追, 别硬贴: 从 躺着 / 抱臂 直接进空翻时,
     * 四肢一秒内掰直会像断帧. spin 与 lift 必须直接给, 缓动会让
     * 转轴与补偿高度错开, 头就扫到地上了.
     */
    const k = 1 - Math.exp(-12 * dt);
    for (const key of ['armR', 'armL', 'legR', 'legL', 'head']) {
      for (let i = 0; i < 3; i++) {
        cur[key][i] += (pose[key][i] - cur[key][i]) * k;
      }
    }
    cur.lie += (pose.lie - cur.lie) * k;
    cur.lift = pose.lift;
    cur.spin = pose.spin;
    write();
  }

  return {
    setActive(on) {
      active = !!on;
      name = 'stand';
      hold = holdOf('stand', rand);
      /* 关掉的那一下不缓动, 直接站直 */
      if (!on) snap(POSES.stand);
    },

    update(dt) {
      if (!active) return;
      hold -= dt;
      if (hold <= 0) {
        if (ANIMS[name]) {
          /* 动画收尾: 站直再从头抽, spin 必须归零, 否则会倒着再转回去 */
          snap(POSES.stand);
          name = 'stand';
          hold = holdOf('stand', rand);
        } else {
          /* 每次换动作都按权重抽一次, 站立也在候选里 */
          next();
        }
      }
      const anim = ANIMS[name];
      if (anim) {
        stepAnim(anim, dt);
        return;
      }
      /* 起身比躺下快一点, 但都不硬切, 否则像掉帧 */
      const k = 1 - Math.exp(-(name === 'stand' ? 8 : 6) * dt);
      approach(POSES[name], k);
      write();
    },

    /*
     * 调试: 立刻切到某个动作, t 用于把动画定格在某一帧.
     *
     * 只在截图脚本里用 (?dbg 下的 __builder.pilotIdle). 待机是随机抽的,
     * 想拍 翻到一半 的那一帧, 靠等墙钟等不到 —— 无头浏览器只有三帧每秒.
     */
    debugPose(next, t) {
      if (!POSES[next] && !ANIMS[next]) return false;
      name = next;
      const anim = ANIMS[name];
      if (anim) {
        hold = anim.dur * (1 - clamp01(t == null ? 0 : t));
        stepAnim(anim, 1 / 60);
      } else {
        hold = holdOf(name, () => 0.5);
        snap(POSES[name]);
      }
      return true;
    },
  };
}
