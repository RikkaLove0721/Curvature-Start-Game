/* @file src/profile.js | 成就 / 称号 / 累计战绩 | 见 .agents/MAP.md */
/*
 * 个人档案: 累计战绩, 成就, 称号.
 *
 * 纯数据, 不碰 DOM 也不碰 three —— 于是能在 node 里直接断言
 * 累计口径 / 解锁条件 / 称号佩戴, 不必起浏览器.
 *
 * 与 名字 的关系: 名字存在 home 自己的键里 (人只有一个, 车可以很多台),
 * 这里只存 称号 id. 显示时由 composeName 拼成 「称号」名字,
 * 于是 名册 / 车顶名牌 / 房间卡 读到的是同一个字符串, 不需要各自知道称号表.
 */
import { MODES } from './rules.js';

export const PROFILE_KEY = 'curvature.profile.v1';
/* 模式称号统一口径: 在地图上赢这么多场 */
export const MODE_TITLE_WINS = 3;

/* ---------- 存档 ---------- */

export function blankProfile() {
  return {
    title: '',
    ach: {},
    stats: {
      matches: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      kills: 0,
      zombieKills: 0,
      damage: 0,
      shots: 0,
      hits: 0,
      modeWins: {},
      modeLosses: {},
    },
  };
}

function num(v) {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function normalize(raw) {
  const p = blankProfile();
  if (!raw || typeof raw !== 'object') return p;
  p.title = typeof raw.title === 'string' ? raw.title : '';
  if (raw.ach && typeof raw.ach === 'object') {
    for (const k of Object.keys(raw.ach)) if (raw.ach[k]) p.ach[k] = true;
  }
  const s = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
  for (const k of ['matches', 'wins', 'losses', 'draws', 'kills', 'zombieKills', 'damage', 'shots', 'hits']) {
    p.stats[k] = num(s[k]);
  }
  for (const k of ['modeWins', 'modeLosses']) {
    const src = s[k] && typeof s[k] === 'object' ? s[k] : {};
    for (const m of Object.keys(src)) p.stats[k][m] = num(src[m]);
  }
  return p;
}

export function loadProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    return raw ? normalize(JSON.parse(raw)) : blankProfile();
  } catch {
    return blankProfile();
  }
}

export function saveProfile(p) {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
  } catch {
    /* 存不上只影响下次打开, 本局照旧 */
  }
}

/* ---------- 成就表 ---------- */

/*
 * 每一条就是一个称号.
 *
 * 不另做一张 TITLES 表: 称号与成就在这个项目里是一对一的,
 * 两张表并存只会多出一处需要同步的 id. 玩家看到的是 成就名 = 称号名.
 *
 * goal 与 cur 分开: 界面要画 进度 (8 / 100), 而不是只有一个 未解锁.
 */
export const ACHIEVEMENTS = [
  { id: 'first_win', name: '初出茅庐', desc: '赢下第一场对局', goal: 1, cur: (s) => s.wins },
  { id: 'wins_10', name: '老练车手', desc: '累计获胜 10 场', goal: 10, cur: (s) => s.wins },
  { id: 'wins_50', name: '传奇车手', desc: '累计获胜 50 场', goal: 50, cur: (s) => s.wins },
  { id: 'matches_20', name: '常客', desc: '累计打完 20 场', goal: 20, cur: (s) => s.matches },
  { id: 'kills_10', name: '拆解工', desc: '累计打倒 10 名对手', goal: 10, cur: (s) => s.kills },
  { id: 'kills_100', name: '百人斩', desc: '累计打倒 100 名对手', goal: 100, cur: (s) => s.kills },
  { id: 'damage_5000', name: '火力全开', desc: '累计造成 5000 伤害', goal: 5000, cur: (s) => s.damage },
  { id: 'zombie_50', name: '清道夫', desc: '末日危机里累计打倒 50 只丧尸', goal: 50, cur: (s) => s.zombieKills },
];

/*
 * 模式专属称号.
 *
 * 名字单独写在表里而不是取 MODES.name: 死斗 配 死斗之王 是文案,
 * 不是 模式名 + 后缀, 自动拼出来会得到 站点争夺之王 这种读不顺的东西.
 */
const MODE_ACH = [
  { id: 'dm_win', mode: 'dm', name: '死斗之王' },
  { id: 'annihilation_win', mode: 'annihilation', name: '歼灭者' },
  { id: 'horde_win', mode: 'horde', name: '末日幸存者' },
  { id: 'bomb_win', mode: 'bomb', name: '拆弹专家' },
  { id: 'bump_win', mode: 'bump', name: '碰碰车之王' },
  { id: 'core_win', mode: 'core', name: '核心看守' },
  { id: 'ring_win', mode: 'ring', name: '缩圈之王' },
  { id: 'point_win', mode: 'point', name: '据点之主' },
  { id: 'hunt_win', mode: 'hunt', name: '荒野猎人' },
  { id: 'redlight_win', mode: 'redlight', name: '木头人冠军' },
  { id: 'intel_win', mode: 'intel', name: '情报护送者' },
];

function modeName(id) {
  const m = MODES.find((x) => x.id === id);
  return m ? m.name : id;
}

for (const t of MODE_ACH) {
  ACHIEVEMENTS.push({
    id: t.id,
    name: t.name,
    desc: `在「${modeName(t.mode)}」里获胜 ${MODE_TITLE_WINS} 次`,
    goal: MODE_TITLE_WINS,
    mode: t.mode,
    cur: (s) => s.modeWins[t.mode] || 0,
  });
}

export function achById(id) {
  return ACHIEVEMENTS.find((a) => a.id === id) || null;
}

export function earned(p, id) {
  return !!(p && p.ach && p.ach[id]);
}

/* 界面的进度: 未解锁时最多到 goal - 1, 于是 3 / 3 只会出现在已解锁那一条 */
export function progressOf(p, a) {
  const done = earned(p, a.id);
  const cur = Math.max(0, Math.min(a.goal, Math.floor(a.cur(p.stats) || 0)));
  return { cur, goal: a.goal, done };
}

/* ---------- 称号 ---------- */

export function currentTitle(p) {
  return p && p.title ? achById(p.title) : null;
}

/*
 * 佩戴 / 摘下.
 *
 * id 为空串表示摘下. 返回 false 只出现在 未解锁 或 不存在的 id 上 ——
 * 界面据此提示, 而不是静默把状态改掉.
 */
export function equipTitle(p, id) {
  if (!id) {
    p.title = '';
    return true;
  }
  if (!earned(p, id) || !achById(id)) return false;
  p.title = id;
  return true;
}

/*
 * 名字 + 称号.
 *
 * 称号写成 「」 包着名字前面的形式, 与参考项目一致:
 * 它是字符串的一部分, 于是名册 / 名牌 / 房间卡 / 结算 都不用改一行代码.
 * 颜色要在渲染那一层拆 (场景里金色, 名册里金色), 拆法就是 splitTitle.
 */
export function composeName(name, titleId) {
  const n = String(name || '').trim();
  const t = titleId ? achById(titleId) : null;
  if (!t) return n;
  return `「${t.name}」${n}`;
}

const TITLE_RE = /^「([^」]*)」(.*)$/;

export function splitTitle(text) {
  const m = TITLE_RE.exec(String(text || ''));
  if (!m) return { title: '', body: String(text || '') };
  return { title: m[1], body: m[2] };
}

/* ---------- 战绩 ---------- */

/*
 * 一局打完记一笔.
 *
 * 只记玩家自己那本账: 对手准不准与玩家无关.
 * 平局既不算胜也不算负, 但仍算打完一场 —— 常客 这一条看的是场次.
 * 模式胜场只认 真赢 (平局不累计), 否则 在 死斗 里平一局 也算一场进度,
 * 模式称号会变成 苟满三局 就能拿到.
 */
export function recordBattle(p, info = {}) {
  const s = p.stats;
  const won = !!info.won && !info.draw;
  s.matches += 1;
  if (info.draw) s.draws += 1;
  else if (won) s.wins += 1;
  else s.losses += 1;

  s.kills += Math.max(0, Math.floor(info.kills || 0));
  s.zombieKills += Math.max(0, Math.floor(info.zombieKills || 0));
  s.damage += Math.max(0, Math.round(info.damage || 0));
  s.shots += Math.max(0, Math.floor(info.shots || 0));
  s.hits += Math.max(0, Math.floor(info.hits || 0));

  const mode = info.mode;
  if (mode && MODES.some((m) => m.id === mode)) {
    if (won) s.modeWins[mode] = (s.modeWins[mode] || 0) + 1;
    else if (!info.draw) s.modeLosses[mode] = (s.modeLosses[mode] || 0) + 1;
  }

  return checkAch(p);
}

/* 逐条对条件, 返回本次新解锁的成就 (顺序即表的顺序) */
export function checkAch(p) {
  const got = [];
  for (const a of ACHIEVEMENTS) {
    if (earned(p, a.id)) continue;
    if ((a.cur(p.stats) || 0) >= a.goal) {
      p.ach[a.id] = true;
      got.push(a);
    }
  }
  return got;
}

export function summary(p) {
  const s = p.stats;
  const total = s.wins + s.losses + s.draws;
  return {
    matches: s.matches,
    wins: s.wins,
    losses: s.losses,
    draws: s.draws,
    rate: total > 0 ? Math.round((s.wins / total) * 100) : 0,
    kills: s.kills,
    zombieKills: s.zombieKills,
    damage: Math.round(s.damage),
    achDone: ACHIEVEMENTS.filter((a) => earned(p, a.id)).length,
    achTotal: ACHIEVEMENTS.length,
  };
}
