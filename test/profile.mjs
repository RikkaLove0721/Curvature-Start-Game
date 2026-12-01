/* 个人档案: 累计战绩 / 成就解锁 / 称号佩戴 / 名字拼接. 纯数据, 无渲染. */
import {
  blankProfile, recordBattle, progressOf, equipTitle, currentTitle, composeName,
  splitTitle, summary, loadProfile, saveProfile, ACHIEVEMENTS, MODE_TITLE_WINS,
} from '../src/profile.js';

let fails = 0;
function ok(cond, name, extra = '') {
  if (!cond) fails++;
  console.log(`  ${cond ? 'ok  ' : '×   '}${name}${extra ? '  ' + extra : ''}`);
}

console.log('=== A. 空档 ===');
{
  const p = blankProfile();
  const s = summary(p);
  ok(s.matches === 0 && s.wins === 0 && s.rate === 0, '空档战绩全零');
  ok(Object.keys(p.ach).length === 0 && p.title === '', '空档没有成就与称号');
  ok(ACHIEVEMENTS.length >= 15, '成就表有量', `${ACHIEVEMENTS.length} 条`);
  const bad = new Set();
  for (const a of ACHIEVEMENTS) {
    if (bad.has(a.id)) bad.add(`${a.id}-dup`);
    bad.add(a.id);
    if (!a.name || !a.desc || !(a.goal > 0) || typeof a.cur !== 'function') bad.add(`${a.id}-shape`);
  }
  ok(![...bad].some((k) => k.endsWith('-dup')), '成就 id 不重复');
  ok(![...bad].some((k) => k.endsWith('-shape')), '成就字段齐全');
}

console.log('=== B. 战绩与解锁 ===');
{
  const p = blankProfile();
  const got = recordBattle(p, { mode: 'dm', won: true, kills: 2, damage: 130, shots: 5, hits: 3 });
  ok(p.stats.matches === 1 && p.stats.wins === 1, '一场胜利记账', `场 ${p.stats.matches} 胜 ${p.stats.wins}`);
  ok(p.stats.modeWins.dm === 1, '死斗胜场 +1');
  ok(p.stats.kills === 2 && p.stats.damage === 130, '击杀与伤害累加');
  ok(got.some((a) => a.id === 'first_win'), '初出茅庐当场解锁');

  /* 再赢两场: 死斗满 MODE_TITLE_WINS 就给模式称号 */
  recordBattle(p, { mode: 'dm', won: true });
  const third = recordBattle(p, { mode: 'dm', won: true });
  ok(p.stats.modeWins.dm === MODE_TITLE_WINS, '死斗胜场到口径', String(p.stats.modeWins.dm));
  ok(third.some((a) => a.id === 'dm_win'), '死斗之王解锁');

  /* 平局不进胜场, 但算打完一场 */
  const before = p.stats.modeWins.dm;
  recordBattle(p, { mode: 'dm', draw: true });
  ok(p.stats.modeWins.dm === before, '平局不算模式胜场');
  ok(p.stats.draws === 1 && p.stats.matches === 4, '平局仍记场次');
}

console.log('=== C. 累计口径 ===');
{
  const p = blankProfile();
  for (let i = 0; i < 10; i++) recordBattle(p, { mode: 'hunt', won: false, kills: 1 });
  ok(p.stats.kills === 10, '十次一杀累计到 10');
  ok(!!p.ach.kills_10, '拆解工在 10 杀时解锁');
  ok(!p.ach.kills_100, '百人斩还没到');
  for (let i = 0; i < 90; i++) recordBattle(p, { mode: 'hunt', won: false, kills: 1 });
  ok(!!p.ach.kills_100, '百人斩在 100 杀时解锁');
  const pr = progressOf(p, ACHIEVEMENTS.find((a) => a.id === 'wins_10'));
  ok(pr.cur === 0 && pr.goal === 10 && !pr.done, '未解锁的进度从 0 起', `${pr.cur}/${pr.goal}`);
}

console.log('=== D. 称号 ===');
{
  const p = blankProfile();
  ok(!equipTitle(p, 'kills_10'), '未解锁不能佩戴');
  recordBattle(p, { mode: 'bump', won: true, kills: 12 });
  ok(equipTitle(p, 'kills_10'), '解锁后可以佩戴');
  ok(currentTitle(p) && currentTitle(p).name === '拆解工', '当前称号正确');
  ok(composeName('旅人 36', p.title) === '「拆解工」旅人 36', '名字拼接', composeName('旅人 36', p.title));
  const sp = splitTitle(composeName('旅人 36', p.title));
  ok(sp.title === '拆解工' && sp.body === '旅人 36', '拆回称号与名字');
  const plain = splitTitle('旅人 36');
  ok(plain.title === '' && plain.body === '旅人 36', '没有称号时原样返回');
  equipTitle(p, '');
  ok(p.title === '' && composeName('旅人 36', p.title) === '旅人 36', '摘下之后名字回到原样');
  ok(equipTitle(p, 'no_such_id') === false, '不存在的 id 拒绝');
}

console.log('=== E. 存档 ===');
{
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  const p = blankProfile();
  recordBattle(p, { mode: 'point', won: true });
  equipTitle(p, 'first_win');
  saveProfile(p);
  const back = loadProfile();
  ok(back.stats.wins === 1 && back.title === 'first_win', '存回来战绩与称号都在');
  store.set('curvature.profile.v1', '{坏掉的 json');
  ok(loadProfile().stats.wins === 0, '坏档退回空档');
  store.set('curvature.profile.v1', JSON.stringify({ stats: { wins: '9', modeWins: { dm: 2 } } }));
  const part = loadProfile();
  ok(part.stats.wins === 0 && part.stats.modeWins.dm === 2, '脏字段被归一化');
}

console.log(fails ? `\n${fails} 项失败` : '\n全部通过');
process.exitCode = fails ? 1 : 0;
