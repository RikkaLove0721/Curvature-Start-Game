/* @file test/match.mjs | 规则机验收: 计分 / 复活 / 判胜 / 最佳 / 队伍 | 见 .agents/MAP.md */
/*
 * 规则机的验收.
 *
 * 这里造的是 假车: 只有 seatIndex / rider.alive / stats.dealt / lastHitBy 四样.
 * 规则机本来就只读这四样, 于是 计分与判胜 可以完全脱离物理跑一遍 ——
 * 这正是把它从 physics 拆出来的目的.
 */
import { createMatch, stepMatch, finish, sameSide, teamSuffix, noteZombieKill, MATCH } from '../src/match.js';

let pass = 0;
let fail = 0;

function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  ok   ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (extra ? '  ' + extra : ''));
  }
}

function car(seat, opts = {}) {
  return {
    seatIndex: seat,
    rider: { alive: opts.alive !== false },
    stats: { dealt: opts.dealt || 0 },
    lastHitBy: opts.killer === undefined ? null : opts.killer,
  };
}

console.log('规则机');

{
  /* 伤害增量翻成分数, 击杀单独给一笔 */
  const m = createMatch({
    mode: 'annihilation',
    timeLimit: 60,
    /* 复活时长由模式定义传进来, 主循环就是这么填的 */
    respawn: 3,
    seats: [{ name: 'A', team: 'red' }, { name: 'B', team: 'blue' }],
  });
  const cars = [car(0), car(1)];

  cars[0].stats.dealt = 120;
  stepMatch(m, cars, 0.1);
  ok('伤害计分 120 伤害 = 120 分', m.scores[0] === 120, `实际 ${m.scores[0]}`);

  cars[0].stats.dealt = 120;
  stepMatch(m, cars, 0.1);
  ok('没有新伤害就不再计分', m.scores[0] === 120, `实际 ${m.scores[0]}`);

  /* 打死 1 号, 归属 0 号 */
  cars[1].lastHitBy = 0;
  cars[1].rider.alive = false;
  stepMatch(m, cars, 0.1);
  ok('击杀加分', m.scores[0] === 120 + MATCH.killScore, `实际 ${m.scores[0]}`);
  ok('击杀计数', m.kills[0] === 1);
  ok('死亡计数', m.deaths[1] === 1);

  const down = m.events.find((e) => e.type === 'down');
  ok('倒下事件', !!down && down.seat === 1);
  const rt = m.events.find((e) => e.type === 'respawnAt');
  ok('排了 3 秒后的复活', !!rt && Math.abs(rt.at - (m.clock + 3)) < 0.01, rt ? `at ${rt.at}` : '');

  /* 快进 3 秒: 复活事件要出来 */
  stepMatch(m, cars, 2.9);
  ok('还没到点不复活', !m.events.some((e) => e.type === 'respawn'));
  stepMatch(m, cars, 0.15);
  ok('到点复活', m.events.some((e) => e.type === 'respawn' && e.seat === 1));
}

{
  /* 同为 红队 的人互相打不到; 组队关闭时全员敌对 */
  const m = createMatch({ mode: 'dm', team: true, seats: [{ team: 'red' }, { team: 'red' }, { team: 'blue' }] });
  const cars = [car(0), car(1), car(2)];
  ok('同队免伤', sameSide(m, cars[0], cars[1]));
  ok('异队不免伤', !sameSide(m, cars[0], cars[2]));

  const off = createMatch({ mode: 'dm', team: false, seats: [{ team: 'red' }, { team: 'red' }] });
  ok('组队关闭时同队也算敌对', !sameSide(off, cars[0], cars[1]));

  const horde = createMatch({ mode: 'horde', seats: [{ team: 'red' }, { team: 'blue' }] });
  ok('末日危机里车手一律免伤', sameSide(horde, cars[0], cars[1]));

  ok('结算名字带队名', teamSuffix(m, 0) === '（红队）', teamSuffix(m, 0));
  ok('组队关闭时不带队名', teamSuffix(off, 0) === '');
}

{
  /* 时间到: 分高者胜, 全场最佳同一人; 末日危机的 最后幸存者 优先 */
  const m = createMatch({
    mode: 'annihilation',
    timeLimit: 10,
    seats: [{ name: 'A' }, { name: 'B' }],
  });
  const cars = [car(0, { dealt: 30 }), car(1, { dealt: 10 })];
  stepMatch(m, cars, 10.2);
  ok('时间到收局', m.over && m.result && m.result.reason === 'time');
  ok('赢家是分高的 0 号', m.result && m.result.winnerSeat === 0, JSON.stringify(m.result && m.result.winnerSeat));
  ok('全场最佳也是 0 号', m.result && m.result.bestSeat === 0);

  const h = createMatch({ mode: 'horde', timeLimit: 0, seats: [{ name: 'A' }, { name: 'B' }] });
  const hc = [car(0), car(1)];
  hc[0].rider.alive = false;
  stepMatch(h, hc, 0.2);
  ok('末日危机只剩一个人就收局', h.over && h.result.reason === 'lastAlive');
  ok('幸存者获胜', h.result.winnerSeat === 1, JSON.stringify(h.result && h.result.winnerSeat));
}

{
  /* 一分未得的限时局判平, 全场最佳为空 */
  const m = createMatch({ mode: 'annihilation', timeLimit: 5, seats: [{}, {}] });
  stepMatch(m, [car(0), car(1)], 5.2);
  ok('零分平局', m.result.draw === true && m.result.winnerSeat === null);

  /* 打丧尸的分 */
  const z = createMatch({ mode: 'horde', timeLimit: 30, seats: [{}, {}] });
  noteZombieKill(z, 1, 2);
  ok('打丧尸加分', z.scores[1] === MATCH.zombieScore * 2, `实际 ${z.scores[1]}`);
  ok('打丧尸计数', z.zombieKills[1] === 2);
}

{
  /* 排行: 分 → 击杀 → 少出局 */
  const m = createMatch({ mode: 'annihilation', timeLimit: 30, seats: [{}, {}, {}] });
  const cars = [car(0), car(1), car(2)];
  m.scores = [50, 50, 20];
  m.kills = [0, 2, 0];
  const r = finish(m, cars, 'time');
  ok('同分时击杀多的在前', r.winnerSeat === 1, `实际 ${r.winnerSeat}`);
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
