/* @file src/net-battle.js | 联机对局同步 (房主权威 / 客机影子车) | 见 .agents/MAP.md */
/*
 * 联机对局同步.
 *
 * 分工只有一句话: 房主跑物理, 客机只负责把收到的状态画出来.
 *
 * 为什么不做 两边各跑一遍:
 * 车是刚体, 一次碰撞的误差会在两秒内放大成 两台车穿模, 而玩家只会看到
 * "我明明撞到他了却没反应". 房主权威没有这个问题: 客机看到的一切都是
 * 房主算出来的结果, 四个人眼里的战场是同一份.
 *
 * 代价是客机自己的车有半个往返的延迟. 局域网里 20Hz 快照 + 插值后,
 * 手感接近 一台略微发沉的车; 快照再稀就会明显拖影, 再密则只是在浪费带宽.
 *
 * 客机侧的车是 影子: 刚体照建 (不 step 世界), 每帧把刚体摆到插值后的位姿,
 * 于是 CarView / 轮子 / 零件损坏这些表现层代码一行都不用改.
 *
 * 快照里除了位姿, 还必须带上 所有会改变 HUD 与画面 的运行时状态:
 * 规则机 (时钟 / 分数 / 复活), 丧尸, 轰炸圈, 木桶与补给, 断下来的碎块,
 * 每台车的油量 / 弹药 / 损伤 / 曲率 / 护盾 / 复位阶段. 客机不跑物理, 本地那份
 * 只会在开局时等于房主; 不逐项同步, 玩家就会看到 满油满弹 与 停在原地的计时.
 */

import * as THREE from 'three';
import { WEAPONS } from './guns.js';
import { rankingOf } from './match.js';
import { modeSnapshot, applyModeSnapshot } from './modes.js';

const SNAP_HZ = 20;
const INPUT_HZ = 20;
const MAX_AGE = 2.0;

/* 四位小数的位置与四元数: 厘米级精度足够, 但比全精度省一半字节 */
function r2(v) {
  return Math.round(v * 100) / 100;
}
function r3(v) {
  return Math.round(v * 1000) / 1000;
}
function r1(v) {
  return Math.round(v * 10) / 10;
}

function emptyInput() {
  return { steer: 0, throttle: 0, brake: false, engines: [], curve: false, spread: 0 };
}

/* 客机上的碎块只被 渲染层 读位姿, 不需要真的刚体 */
function stubBody(x, y, z, qx, qy, qz, qw) {
  return {
    translation: () => ({ x, y, z }),
    rotation: () => ({ x: qx, y: qy, z: qz, w: qw }),
  };
}

export class NetBattle {
  constructor({ net, isHost, mySeat, physics, scene }) {
    this.net = net;
    this.isHost = !!isHost;
    this.mySeat = mySeat | 0;
    this.physics = physics;
    this.scene = scene;
    this.cars = physics.cars;

    this.snapTimer = 0;
    this.inputTimer = 0;
    this.frame = 0;

    /* 房主侧: 座位 -> 最近一次收到的按键 */
    this.remote = new Map();
    /* 房主侧: 这一帧要广播的表现事件 (命中 / 爆炸 / 断裂 / 补给) */
    this.fx = [];
    this.events = [];
    /* 房主侧: 玩法模式的一次性事件, 单独一队 —— 它们由主循环消费, 不在这里 */
    this.modeQueue = [];

    /* 客机侧 */
    this.latest = null;
    this.latestAt = 0;
    this.projMap = new Map();
    this.projList = [];
    this.deadSeen = new Map();
    this.wheelSeen = new Map();
    this.dmgSeen = new Map();
    this._pos = [];
    this._quat = [];
    this._tmpP = new THREE.Vector3();
    this._tmpQ = new THREE.Quaternion();
    this._inited = false;

    /* 结算: 客机靠快照里的 ph 判定, 房主靠 physics.outcome */
    this.over = null;
    this.onOver = null;
  }

  /* ---------------- 输入 ---------------- */

  /* 房主: 这个座位最近一次发来的按键; 没收到过就踩住刹车等它 */
  inputFor(seat) {
    const got = this.remote.get(seat);
    if (got) return got;
    const idle = emptyInput();
    idle.brake = true;
    return idle;
  }

  /* 客机: 把自己的按键发出去. 位置与朝向由房主的快照决定, 这里只发意图 */
  sendLocalInput(input, dt) {
    this.inputTimer += dt;
    if (this.inputTimer < 1 / INPUT_HZ) return;
    this.inputTimer = 0;
    /*
     * 炮位开关与仰角必须一起发.
     *
     * 客机的 HUD 只改本地那门炮的 enabled / elev, 真正开火的是房主.
     * 不带这两个字段时, 玩家点 关 只是把左上角那一行变灰, 房主照旧开炮;
     * 高射炮的仰角滑块也只是本地动了一下, 弹道完全不跟着走.
     */
    const slots = this.physics.player && this.physics.player.weapon
      ? this.physics.player.weapon.slots
      : [];
    this.net.toPeers({
      t: 'i',
      seat: this.mySeat,
      s: input.steer | 0,
      h: input.throttle | 0,
      b: input.brake ? 1 : 0,
      c: input.curve ? 1 : 0,
      e: input.engines.map((v) => (v ? 1 : 0)).join(''),
      w: slots.map((s) => [
        s.enabled === false ? 0 : 1,
        Math.round((s.elev || 0) * 1000),
      ]),
    });
  }

  /* 客机: 复位要房主做, 自己 rebase 一次位置没有意义 (下一份快照就打回去) */
  requestReset() {
    this.net.toPeers({ t: 'rst', seat: this.mySeat });
  }

  receiveInput(d) {
    if (!this.isHost) return;
    const seat = d.seat | 0;
    const engines = String(d.e || '');
    this.remote.set(seat, {
      steer: d.s | 0,
      throttle: d.h | 0,
      brake: !!d.b,
      curve: !!d.c,
      spread: 0,
      engines: engines.split('').map((ch) => ch === '1'),
    });

    /*
     * 炮位开关 / 仰角是 玩家的操作, 不是车的状态.
     * 客机发来的是绝对值, 房主直接盖上去; 快照里不再回传 enabled,
     * 否则两边各写一次, 玩家点一下会看到开关抖两下.
     */
    const car = this.cars[seat];
    if (car && car.weapon && Array.isArray(d.w)) {
      d.w.forEach((v, i) => {
        const slot = car.weapon.slots[i];
        if (!slot || !v) return;
        slot.enabled = !!v[0];
        if (v[1] !== undefined && v[1] !== null) slot.elev = v[1] / 1000;
      });
    }
  }

  /* ---------------- 房主: 表现事件 ---------------- */

  /*
   * 客机不跑物理, 于是 爆炸 / 断裂 / 喷焰 / 补给 这些一次性事件不会自己出现.
   * 这里只记 最小字段, 由客机还原成与单机同一条表现队列, 再走同一个 drain.
   */
  _note(e) {
    if (!this.isHost) return;
    this.events.push(e);
    if (this.events.length > 32) this.events.shift();
  }

  noteBlow(ev) {
    if (!ev) return;
    this._note(['bl', ev.car ? ev.car.seatIndex : -1, r2(ev.x), r2(ev.y), r2(ev.z)]);
  }

  noteTear(ev) {
    if (!ev) return;
    this._note([
      'tr', ev.car ? ev.car.seatIndex : -1,
      r2(ev.x), r2(ev.y), r2(ev.z), ev.blocks | 0, ev.heavy ? 1 : 0,
    ]);
  }

  noteBoost(ev) {
    if (!ev || !ev.point) return;
    const dir = ev.dir || { x: 0, z: 1 };
    this._note([
      'bo',
      r2(ev.point.x), r2(ev.point.y), r2(ev.point.z),
      r2(dir.x), r2(dir.z),
    ]);
  }

  noteCurve(ev) {
    if (!ev) return;
    this._note(['cu', ev.car ? ev.car.seatIndex : -1, ev.type === 'start' ? 1 : 0]);
  }

  notePickup(ev) {
    if (!ev) return;
    this._note([
      'pk', ev.kind === 'fuel' ? 1 : 0, ev.car ? ev.car.seatIndex : -1,
      Math.round(ev.amount || 0), r1(ev.x), r1(ev.y), r1(ev.z),
    ]);
  }

  /*
   * 维修火花.
   *
   * 客机的方块颜色可以从损伤百分比快照刷回去, 但 正在修 这件事只有房主
   * 的物理知道. 不转这一条, 客机看到的只是某一格悄悄变淡, 没有火花.
   */
  noteRepair(ev) {
    if (!this.isHost) return;
    if (!ev || !ev.point) return;
    this._note([
      'rp', ev.car ? ev.car.seatIndex : -1, ev.index | 0,
      r2(ev.ratio == null ? 1 : ev.ratio),
      r2(ev.point.x), r2(ev.point.y), r2(ev.point.z),
    ]);
  }

  /* ---------------- 房主: 快照 ---------------- */

  /*
   * 玩法模式的一次性事件 (核心爆炸 / 够狠的碰撞 / 落地 / 加冕 / 圈缩).
   *
   * 主循环消费完就清空了数组, 客机拿不到, 于是这里再记一份纯数据版,
   * 随下一份快照发过去, 客机再还原成同款事件对象 —— 两边走同一个
   * drainModeEvents, 声音与火光不会分叉.
   */
  noteModeEvent(ev) {
    if (!this.isHost || !ev) return;
    const p = ev.point || { x: 0, y: 0, z: 0 };
    this.modeQueue.push([
      ev.type,
      r2(p.x || 0), r2(p.y || 0), r2(p.z || 0),
      ev.car && ev.car.seatIndex != null ? ev.car.seatIndex : -1,
      ev.from && ev.from.seatIndex != null ? ev.from.seatIndex : -1,
      ev.radius != null ? r2(ev.radius) : 0,
    ]);
    if (this.modeQueue.length > 24) this.modeQueue.shift();
  }

  /* 记录一次命中表现, 随下一份快照发出去 (客机不跑物理, 只有房主知道打中了哪) */
  noteHit(ev) {
    if (!this.isHost) return;
    if (!ev || !ev.point) return;
    const p = ev.point;
    const n = ev.normal || { x: 0, y: 1, z: 0 };
    this.fx.push([
      ev.type || 'ap',
      r2(p.x), r2(p.y), r2(p.z),
      r3(n.x), r3(n.y), r3(n.z),
      ev.car ? ev.car.seatIndex : -1,
      ev.destroyed ? 1 : 0,
      (ev.def && ev.def.key) || '',
    ]);
    if (this.fx.length > 24) this.fx.shift();
  }

  buildSnapshot() {
    const cars = this.cars;
    const c = cars.map((car) => {
      const t = car.chassis.translation();
      const q = car.chassis.rotation();
      const v = car.chassis.linvel();
      const dead = [];
      const wheels = [];
      const dmg = [];
      const boost = [];
      const blocks = car.parts.blocks;
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (b.dead || b.detached) dead.push(i);
        else if (b.maxHp > 0 && b.hp < b.maxHp * 0.995) {
          dmg.push([i, Math.round((1 - b.hp / b.maxHp) * 100)]);
        }
        if (b.slot === 'booster' || b.slot === 'thruster') {
          boost.push([i, r2(b.heat || 0), b.overheated ? 1 : 0]);
        }
      }
      const ws = car.parts.wheels;
      for (let i = 0; i < ws.length; i++) {
        if (ws[i].dead || ws[i].retired) wheels.push(i);
      }

      const slots = [];
      if (car.weapon) {
        for (const s of car.weapon.slots) {
          const beam = s.beam ? [
            r2(s.beam.x), r2(s.beam.y), r2(s.beam.z),
            r2(s.beam.ex), r2(s.beam.ey), r2(s.beam.ez),
          ] : null;
          slots.push([
            s.ammo == null ? -1 : r2(s.ammo),
            Number.isFinite(s.inMag) ? r2(s.inMag) : -1,
            r2(s.reload || 0),
            r2(s.cool || 0),
            r2(s.heat || 0),
            s.overheated ? 1 : 0,
            beam,
          ]);
        }
      }

      const shield = car.shield && car.shield.active
        ? [1, r2(car.shield.x), r2(car.shield.y), r2(car.shield.z), r2(car.shield.radius)]
        : [0];
      const curve = car.curve
        ? [r2(car.curve.charge || 0), car.curve.active ? 1 : 0, r2(car.curve.overload || 0)]
        : [0, 0, 0];
      const stats = car.stats
        ? [car.stats.shots || 0, car.stats.hits || 0, Math.round(car.stats.dealt || 0)]
        : [0, 0, 0];

      return [
        r2(t.x), r2(t.y), r2(t.z),
        r3(q.x), r3(q.y), r3(q.z), r3(q.w),
        car.rider ? (car.rider.alive ? 1 : 0) : 1,
        car.wrecked ? 1 : 0,
        car.empTimer > 0 ? 1 : 0,
        car.rider ? Math.round(car.rider.hp) : 0,
        dead,
        wheels,
        [r1(v.x), r1(v.y), r1(v.z)],
        car.fuel ? r1(car.fuel.value) : -1,
        slots,
        dmg,
        boost,
        shield,
        stats,
        curve,
        /*
         * 复位阶段必须下发: 客机不跑权威物理, 没有这两项就看不到
         * 两秒前摇 / 两秒后摇, HUD 与车身摆动都会缺席.
         * 客机只读, 真正扶正与输入锁仍由房主执行.
         */
        car.uprightPhase || '',
        r2(car.uprightTimer || 0),
      ];
    });

    const p = this.physics.projectiles.map((shot) => [
      shot.id,
      shot.weapon || (shot.def && shot.def.key) || 'ap',
      r1(shot.x), r1(shot.y), r1(shot.z),
      r1(shot.vx), r1(shot.vy), r1(shot.vz),
      shot.type || 'ap',
    ]);

    /*
     * 世界里的纯数据对象.
     *
     * 客机不 step 物理, 这些数组在它那边会永远停在开局:
     * 丧尸不刷新, 轰炸圈不落, 木桶打不烂, 补给捡了还在.
     * 快照里带全量, 数量都很小 (丧尸十几只 / 木桶二十个 / 碎块上限几十).
     */
    const m = this.physics.match;
    const meta = m ? [
      r2(m.clock || 0),
      m.over ? 1 : 0,
      m.scores.map((v2) => Math.round(v2 || 0)),
      m.kills.map((v2) => v2 || 0),
      m.deaths.map((v2) => v2 || 0),
      m.zombieKills.map((v2) => v2 || 0),
      m.respawnAt.map((v2) => r2(v2 || 0)),
    ] : null;
    const mr = m && m.result;
    const rr = mr ? [
      mr.winnerSeat == null ? -1 : mr.winnerSeat,
      mr.bestSeat == null ? -1 : mr.bestSeat,
      mr.draw ? 1 : 0,
      mr.reason || 'time',
      r2(mr.clock || 0),
    ] : null;

    const z = this.physics.horde
      ? this.physics.horde.list.map((v2) => {
        const x = v2.wx !== undefined ? v2.wx : v2.x;
        const y = v2.wy !== undefined ? v2.wy : v2.y;
        const zz = v2.wz !== undefined ? v2.wz : v2.z;
        const l = v2.state === 'ride' && v2.local
          ? [r2(v2.local.x), r2(v2.local.y), r2(v2.local.z)]
          : [0, 0, 0];
        return [
          v2.id, r1(x), r1(y), r1(zz), r2(v2.yaw || 0), r2(v2.phase || 0),
          v2.seat | 0, ...l,
        ];
      })
      : null;

    const bm = this.physics.bombard
      ? this.physics.bombard.strikes.map((s2) => [s2.id, r2(s2.x), r2(s2.z), r2(s2.t)])
      : null;

    const po = (this.physics.props || []).map((prop) => {
      /*
       * 打烂的木桶在物理层会把 body 置空; 这里必须退回出生点,
       * 否则每份快照都会在 prop.body.translation() 上抛异常.
       */
      const t2 = prop.body
        ? prop.body.translation()
        : { x: prop.spawn ? prop.spawn.x : 0, y: prop.spawn ? prop.spawn.y : 0, z: prop.spawn ? prop.spawn.z : 0 };
      const q2 = prop.body
        ? prop.body.rotation()
        : { x: 0, y: 0, z: 0, w: 1 };
      return [
        prop.id,
        r2(t2.x), r2(t2.y), r2(t2.z),
        r3(q2.x), r3(q2.y), r3(q2.z), r3(q2.w),
        prop.dead ? 1 : 0,
      ];
    });

    const pu = this.physics.pickups && this.physics.pickups.list
      ? this.physics.pickups.list.map((it) => [
        it.id, it.active ? 1 : 0,
        r1(it.x), r1(it.y), r1(it.z), r2(it.phase || 0),
      ])
      : null;

    const db = (this.physics.debris || []).map((d) => {
      const t2 = d.body.translation();
      const q2 = d.body.rotation();
      const w2 = (d.wheels || []).map((w) => [
        w.k, r2(w.x), r2(w.y), r2(w.z), r2(w.radius || 0), r2(w.width || 0), w.steer ? 1 : 0,
      ]);
      return [
        d.id, d.carId,
        r2(d.origin.x), r2(d.origin.y), r2(d.origin.z),
        r2(t2.x), r2(t2.y), r2(t2.z),
        r3(q2.x), r3(q2.y), r3(q2.z), r3(q2.w),
        (d.blocks || []).slice(), w2,
      ];
    });

    const sp = (this.physics.splinters || []).map((s2) => {
      const t2 = s2.body.translation();
      const q2 = s2.body.rotation();
      return [
        s2.id, r2(t2.x), r2(t2.y), r2(t2.z),
        r3(q2.x), r3(q2.y), r3(q2.z), r3(q2.w),
        r2(s2.w), r2(s2.h), r2(s2.d),
      ];
    });

    const out = this.physics.outcome;
    /* 歼灭战 / 末日危机的收局在规则机里, 没有 physics.outcome */
    const winSeat = out && out.winner ? out.winner.seatIndex : mr ? mr.winnerSeat : -1;
    /*
     * 胜者的三个数 (开火 / 直击 / 伤害) 也随快照走.
     * 客机不跑物理, 本地 statistical 一直是 0, 全场最佳那一行若只取本地数据,
     * 客机看到的永远是 命中率 -- / 伤害 0.
     */
    const ws = out && out.winner ? [
      out.winner.stats ? out.winner.stats.shots : 0,
      out.winner.stats ? out.winner.stats.hits : 0,
      out.winner.stats ? out.winner.stats.dealt : 0,
    ] : null;
    return {
      t: 's',
      n: this.frame++,
      ph: out || mr ? 'over' : 'run',
      w: winSeat === null ? -1 : winSeat,
      ws,
      c,
      p,
      m: meta,
      r: rr,
      /*
       * 玩法模式的私有状态.
       *
       * 客机不 step 模式, 圈不会缩、核心不会落、炸弹不会换人 ——
       * 这三件事全是房主算完随快照下发的. 老三个模式 (死斗 / 歼灭战 /
       * 末日危机) 没有 modeState, 这里就是 null.
       */
      md: modeSnapshot(this.physics.modeState),
      /* 模式的一次性事件: 爆炸 / 碰撞 / 落地 / 加冕 / 圈缩 */
      mo: this.modeQueue.splice(0, this.modeQueue.length),
      z,
      bm,
      po,
      pu,
      db,
      sp,
      fx: this.fx.splice(0, this.fx.length),
      ev: this.events.splice(0, this.events.length),
    };
  }

  /* ---------------- 客机: 收快照 ---------------- */

  receiveSnapshot(s) {
    if (this.isHost || !s) return;
    this.latest = s;
    this.latestAt = performance.now();

    if (!this._inited) {
      /* 第一份快照直接落位, 不做插值, 否则开局会从出生点慢慢飘到实际位置 */
      s.c.forEach((a, i) => {
        const car = this.cars[i];
        if (!car) return;
        car.chassis.setTranslation({ x: a[0], y: a[1], z: a[2] }, true);
        car.chassis.setRotation({ x: a[3], y: a[4], z: a[5], w: a[6] }, true);
      });
      this._inited = true;
    }

    this.applyDiscrete(s);
    this.applyVehicleState(s);
    this.applyMatch(s);
    this.applyMode(s);
    this.applyWorld(s);
    this.applyFx(s.fx);
    this.applyEvents(s.ev);
    this.syncProjectiles(s.p);

    if (s.ph === 'over' && !this.over) {
      this.over = { winnerSeat: s.w };
      const res = this.physics.match && this.physics.match.result;
      if (this.onOver) this.onOver(s.w, s.ws || null, res || null);
    }
  }

  /*
   * 一次性状态: 哪些方块没了, 哪些轮子退役了, 谁被打倒了.
   *
   * 与位姿分开处理, 因为它们不需要每帧重建 —— 但也不能只做 单向.
   * 歼灭战里有人复活: 同一台车的方块会从 全没了 变回 全在,
   * 于是这里按快照做一次双向同步, 把已经活过来的方块与轮子重新打开.
   */
  applyDiscrete(s) {
    s.c.forEach((a, i) => {
      const car = this.cars[i];
      if (!car) return;
      car.empTimer = a[9] ? 0.3 : 0;
      const view = this.scene && this.scene.views.get(car.id);
      if (car.rider) {
        car.rider.alive = !!a[7];
        if (a[10] != null) car.rider.hp = a[10];
        /* 人被打倒之后车还在, 但座位上不该还坐着一个满血的人; 复活要把人放回来 */
        if (view && view.rider) view.rider.visible = !!car.rider.alive;
      }

      /* 车毁灭 -> 复活: 整车画回来, 残骸标记也要退掉 */
      const wrecked = !!a[8];
      if (wrecked && !car.wrecked) car.wrecked = true;
      if (!wrecked && car.wrecked) {
        car.wrecked = false;
        if (view && view.restoreAll) view.restoreAll();
      }

      let seen = this.deadSeen.get(i);
      if (!seen) {
        seen = new Set();
        this.deadSeen.set(i, seen);
      }
      const nowDead = (a[11] || []).slice();
      for (const idx of nowDead) {
        if (seen.has(idx)) continue;
        seen.add(idx);
        const b = car.parts.blocks[idx];
        if (b) {
          b.dead = true;
          if (view) view.killBlock(idx);
        }
      }
      if (seen.size) {
        for (const idx of [...seen]) {
          if (nowDead.includes(idx)) continue;
          seen.delete(idx);
          const b = car.parts.blocks[idx];
          if (b) {
            b.dead = false;
            if (view && view.blocks[idx]) view.blocks[idx].obj.visible = true;
          }
        }
      }

      let ws = this.wheelSeen.get(i);
      if (!ws) {
        ws = new Set();
        this.wheelSeen.set(i, ws);
      }
      const nowDown = (a[12] || []).slice();
      for (const idx of nowDown) {
        if (ws.has(idx)) continue;
        ws.add(idx);
        const w = car.parts.wheels[idx];
        if (w) w.dead = true;
        if (view) view.killWheel(idx);
      }
      if (ws.size) {
        for (const idx of [...ws]) {
          if (nowDown.includes(idx)) continue;
          ws.delete(idx);
          const w = car.parts.wheels[idx];
          if (w) w.dead = false;
          if (view && view.wheels[idx]) view.wheels[idx].root.visible = true;
        }
      }
    });
  }

  /*
   * 车辆的连续状态: 油量 / 弹药 / 损伤 / 曲率 / 护盾 / 速度.
   *
   * 这些字段在客机上不会自己变 (不 step 物理), 于是必须每份快照覆盖.
   * enabled 不回写: 它是玩家的操作, 由客机发回房主 (见 receiveInput).
   */
  applyVehicleState(s) {
    s.c.forEach((a, i) => {
      const car = this.cars[i];
      if (!car) return;
      const view = this.scene && this.scene.views.get(car.id);

      if (a[13]) car.chassis.setLinvel({ x: a[13][0], y: a[13][1], z: a[13][2] }, true);

      /*
       * 复位阶段是 表现 + 锁输入 的状态, 不是位置.
       * 房主每帧推进, 客机只把阶段与剩余秒数抄过来:
       * 这样 HUD 倒计时与车身前后俯仰摆动在客机上也成立.
       */
      car.uprightPhase = a[21] || '';
      car.uprightTimer = a[22] || 0;

      if (a[14] != null && a[14] >= 0 && car.fuel) car.fuel.value = a[14];

      if (a[15] && car.weapon) {
        a[15].forEach((v, k) => {
          const slot = car.weapon.slots[k];
          if (!slot) return;
          if (v[0] >= 0) slot.ammo = v[0];
          slot.inMag = v[1] >= 0 ? v[1] : Infinity;
          slot.reload = v[2];
          slot.cool = v[3];
          slot.heat = v[4];
          slot.overheated = !!v[5];
          slot.beam = v[6] ? {
            x: v[6][0], y: v[6][1], z: v[6][2],
            ex: v[6][3], ey: v[6][4], ez: v[6][5],
          } : null;
        });
      }

      /*
       * 损伤: 客机原先只在方块消失时才知道它坏了, 于是满车看起来永远是新的.
       * 这里按百分比重新上色; 修好 (从列表里消失) 的那一格要刷回本色.
       */
      let dmgSeen = this.dmgSeen.get(i);
      if (!dmgSeen) {
        dmgSeen = new Set();
        this.dmgSeen.set(i, dmgSeen);
      }
      const nowDmg = new Map();
      for (const v of a[16] || []) nowDmg.set(v[0], v[1]);
      for (const [idx, pct] of nowDmg) {
        const b = car.parts.blocks[idx];
        if (b && b.maxHp > 0) b.hp = b.maxHp * (1 - pct / 100);
        dmgSeen.add(idx);
        if (view) view.damageBlock(idx, pct / 100);
      }
      for (const idx of [...dmgSeen]) {
        if (nowDmg.has(idx)) continue;
        dmgSeen.delete(idx);
        const b = car.parts.blocks[idx];
        if (b && b.maxHp > 0) b.hp = b.maxHp;
        if (view) view.damageBlock(idx, 0);
      }

      for (const v of a[17] || []) {
        const b = car.parts.blocks[v[0]];
        if (!b) continue;
        b.heat = v[1];
        b.overheated = !!v[2];
      }

      if (a[18] && a[18][0]) {
        const slot = car.weapon
          ? car.weapon.slots.find((x) => x.weapon === 'shield') || null
          : null;
        car.shield = {
          active: true,
          x: a[18][1], y: a[18][2], z: a[18][3], radius: a[18][4],
          slot,
        };
      } else {
        car.shield = null;
      }

      if (a[19]) {
        if (!car.stats) car.stats = { shots: 0, hits: 0, dealt: 0, taken: 0, blocksLost: 0 };
        car.stats.shots = a[19][0];
        car.stats.hits = a[19][1];
        car.stats.dealt = a[19][2];
      }

      if (a[20] && car.curve) {
        car.curve.charge = a[20][0];
        car.curve.active = !!a[20][1];
        car.curve.overload = a[20][2];
      }
    });
  }

  /*
   * 规则机.
   *
   * 客机本地的 match 是空的: 计时不走, 分数全零, 复活倒计时也不动.
   * 快照里的 m 就是房主那一份的 只读镜像, 收局时再把 result 重建出来,
   * 于是客机的 HUD 与结算页读的还是同一套字段, 不需要额外分支.
   */
  applyMatch(s) {
    const m = this.physics.match;
    if (!m || !s.m) return;
    const [clock, over, scores, kills, deaths, zk, respawn] = s.m;
    m.clock = clock;
    m.over = !!over;
    this.physics.clock = clock;

    for (let i = 0; i < m.scores.length; i++) {
      if (scores && scores[i] != null) m.scores[i] = scores[i];
      if (kills && kills[i] != null) m.kills[i] = kills[i];
      if (deaths && deaths[i] != null) m.deaths[i] = deaths[i];
      if (zk && zk[i] != null) m.zombieKills[i] = zk[i];
      if (respawn && respawn[i] != null) m.respawnAt[i] = respawn[i];
    }

    if (s.r && !m.result) {
      const [w, best, draw, reason, rclock] = s.r;
      m.result = {
        mode: m.mode,
        winnerSeat: w >= 0 ? w : null,
        bestSeat: best >= 0 ? best : null,
        draw: !!draw,
        reason,
        rows: rankingOf(m, this.cars),
        clock: rclock,
      };
    }
  }

  /*
   * 玩法模式的读数.
   *
   * 客机这一侧只还原, 不推进. 拿到 md 之后 modeState 就是一份 每帧被覆盖的镜像,
   * HUD / 名册 / 场上标记全都照旧读它, 于是表现层一行都不用改.
   *
   * 老房主 (0.39.x) 的快照里没有 md: 这时不要硬撑一个全零的模式状态,
   * 而是记一个标记让主循环提示 房主版本不支持, 比让玩家看着一个不动的圈更好.
   */
  applyMode(s) {
    const st = this.physics.modeState;
    /*
     * 模式事件要还原, 哪怕这一局的 modeState 是空的 (比如房主开着模式而客机
     * 还没建状态): 事件不影响输赢, 只是声音与火光, 丢了就会 炸了却没人听见.
     */
    if (s && Array.isArray(s.mo)) {
      for (const a of s.mo) {
        this.physics.modeEvents.push({
          type: a[0],
          point: { x: a[1], y: a[2], z: a[3] },
          car: a[4] >= 0 ? this.cars[a[4]] : null,
          from: a[5] >= 0 ? this.cars[a[5]] : null,
          radius: a[6] || 0,
        });
      }
    }
    if (!st) return;
    if (s && s.md) {
      applyModeSnapshot(st, s.md);
      this.modeSynced = true;
      return;
    }
    if (!this.modeSynced && !this.modeMissing) {
      this.modeMissing = true;
      if (this.onModeMissing) this.onModeMissing();
    }
  }

  /* 丧尸 / 轰炸 / 木桶 / 补给 / 碎块: 客机上全是只读数据 */
  applyWorld(s) {
    const h = this.physics.horde;
    if (h) {
      h.list = (s.z || []).map((v) => {
        const seat = v[6] | 0;
        const local = seat >= 0
          ? { x: v[7], y: v[8], z: v[9] }
          : null;
        return {
          id: v[0],
          x: v[1], y: v[2], z: v[3],
          wx: v[1], wy: v[2], wz: v[3],
          yaw: v[4],
          phase: v[5],
          seat,
          state: seat >= 0 ? 'ride' : 'run',
          local,
          hp: 1,
          bite: 0,
        };
      });
      h.events.length = 0;
    }

    if (this.physics.bombard) {
      this.physics.bombard.strikes = (s.bm || []).map((v) => ({
        id: v[0], x: v[1], z: v[2], t: v[3],
      }));
      this.physics.bombard.events.length = 0;
    }

    const props = this.physics.props || [];
    for (const v of s.po || []) {
      const prop = props.find((p) => p.id === v[0]);
      if (!prop) continue;
      prop.dead = !!v[8];
      /* 固定的掩体不会动, 只同步生死 */
      if (!prop.fixed && prop.body) {
        prop.body.setTranslation({ x: v[1], y: v[2], z: v[3] }, true);
        prop.body.setRotation({ x: v[4], y: v[5], z: v[6], w: v[7] }, true);
      }
    }

    const pu = this.physics.pickups;
    if (pu && pu.list) {
      for (const v of s.pu || []) {
        const item = pu.list.find((p) => p.id === v[0]);
        if (!item) continue;
        item.active = !!v[1];
        item.x = v[2];
        item.y = v[3];
        item.z = v[4];
        item.phase = v[5];
      }
    }

    this.physics.debris = (s.db || []).map((d) => ({
      id: d[0],
      carId: d[1],
      origin: { x: d[2], y: d[3], z: d[4] },
      blocks: d[12] || [],
      wheels: (d[13] || []).map((w) => ({
        k: w[0], x: w[1], y: w[2], z: w[3],
        radius: w[4], width: w[5], steer: !!w[6],
      })),
      body: stubBody(d[5], d[6], d[7], d[8], d[9], d[10], d[11]),
    }));

    this.physics.splinters = (s.sp || []).map((p) => ({
      id: p[0],
      w: p[8], h: p[9], d: p[10],
      body: stubBody(p[1], p[2], p[3], p[4], p[5], p[6], p[7]),
    }));
  }

  /*
   * 一次性事件还原成 单机同款队列, 之后仍由 main 的 drain* 消费.
   *
   * 不直接调 scene: 客机上的 提示 / 红屏 / 远近音量 与单机是同一套逻辑,
   * 复制一份必然分叉.
   */
  applyEvents(list) {
    if (!list || !list.length) return;
    const p = this.physics;
    for (const e of list) {
      if (e[0] === 'bl') {
        const car = this.cars[e[1]] || null;
        p.blows.push({
          car,
          carId: car ? car.id : '',
          name: car ? car.name || '' : '',
          x: e[2], y: e[3], z: e[4],
          size: 5.5,
        });
      } else if (e[0] === 'tr') {
        const car = this.cars[e[1]] || null;
        p.tears.push({
          car,
          x: e[2], y: e[3], z: e[4],
          blocks: e[5] | 0,
          heavy: !!e[6],
        });
      } else if (e[0] === 'bo') {
        p.boosts.push({
          point: { x: e[1], y: e[2], z: e[3] },
          dir: { x: e[4], z: e[5] },
        });
      } else if (e[0] === 'cu') {
        const car = this.cars[e[1]] || null;
        if (!car) continue;
        p.curveEvents.push({ car, type: e[2] ? 'start' : 'end' });
      } else if (e[0] === 'pk') {
        /* 只提示自己的补给: 别人捡到的东西不该在本地弹字 */
        const car = this.cars[e[2]] || null;
        if (!car || e[2] !== this.mySeat) continue;
        p.pickupEvents.push({
          kind: e[1] ? 'fuel' : 'ammo',
          car,
          x: e[4], y: e[5], z: e[6],
          amount: e[3],
        });
      } else if (e[0] === 'rp') {
        const car = this.cars[e[1]] || null;
        if (!car) continue;
        const part = car.parts.blocks[e[2]] || null;
        p.repairs.push({
          car,
          part,
          index: e[2] | 0,
          point: { x: e[4], y: e[5], z: e[6] },
          ratio: e[3],
        });
      }
    }
    while (p.blows.length > 8) p.blows.shift();
    while (p.tears.length > 12) p.tears.shift();
    while (p.boosts.length > 16) p.boosts.shift();
    while (p.curveEvents.length > 8) p.curveEvents.shift();
    while (p.pickupEvents.length > 16) p.pickupEvents.shift();
    if (p.repairs) while (p.repairs.length > 24) p.repairs.shift();
  }

  applyFx(list) {
    if (!this.scene || !list || !list.length) return;
    /*
     * 不直接调 scene: 客机的命中反馈与单机是同一套 (震屏 / 受击闪红 /
     * AI 还手提醒), 都由 main 的 drainHits 决定播放什么. 这里只把快照里的
     * 事件还原成同款数据, 丢进 pendingHits.
     */
    const p = this.physics;
    if (!p.pendingHits) p.pendingHits = [];
    for (const e of list) {
      const car = e[7] >= 0 ? this.cars[e[7]] : null;
      const def = e[9] ? WEAPONS[e[9]] : null;
      p.pendingHits.push({
        type: e[0],
        point: { x: e[1], y: e[2], z: e[3] },
        normal: { x: e[4], y: e[5], z: e[6] },
        car: car || undefined,
        destroyed: !!e[8],
        def,
      });
    }
  }

  /*
   * 弹道.
   *
   * 客机不跑物理, 弹丸不会自己飞. 这里按快照里的位置对齐, 中间帧用速度外推,
   * 于是尾迹是连续的而不是 20Hz 一跳. 快照里没有的弹丸就是已经命中或到寿了.
   */
  syncProjectiles(list) {
    const live = new Set();
    for (const a of list || []) {
      live.add(a[0]);
      let p = this.projMap.get(a[0]);
      if (!p) {
        p = {
          id: a[0],
          weapon: a[1],
          type: a[8],
          def: WEAPONS[a[1]] || WEAPONS.ap,
          x: a[2],
          y: a[3],
          z: a[4],
          vx: a[5],
          vy: a[6],
          vz: a[7],
        };
        this.projMap.set(a[0], p);
      } else {
        /* 只做小步修正: 直接赋值会让尾迹在每一份快照之间抽搐一下 */
        p.x += (a[2] - p.x) * 0.5;
        p.y += (a[3] - p.y) * 0.5;
        p.z += (a[4] - p.z) * 0.5;
        p.vx = a[5];
        p.vy = a[6];
        p.vz = a[7];
      }
    }
    for (const id of [...this.projMap.keys()]) {
      if (!live.has(id)) this.projMap.delete(id);
    }
    this.projList = [...this.projMap.values()];
  }

  /* ---------------- 每帧 ---------------- */

  tick(dt) {
    if (this.isHost) {
      this.snapTimer += dt;
      if (this.snapTimer >= 1 / SNAP_HZ) {
        this.snapTimer = 0;
        this.net.toPeers(this.buildSnapshot());
      }
      return;
    }

    const s = this.latest;
    if (!s) return;

    /*
     * 位置插值.
     *
     * 指数平滑而不是线性外推: 外推在对手急转弯时会冲出去, 而平滑只是慢半拍.
     * 掉线时 latestAt 不再更新, 这里也就不再平滑 (位置停在最后一次快照),
     * 玩家看到的是一台停住的车, 而不是一台继续往前飞的车.
     */
    if (performance.now() - this.latestAt > MAX_AGE * 1000) return;
    const k = 1 - Math.exp(-16 * dt);

    s.c.forEach((a, i) => {
      const car = this.cars[i];
      if (!car) return;
      if (!this._pos[i]) {
        this._pos[i] = new THREE.Vector3(a[0], a[1], a[2]);
        this._quat[i] = new THREE.Quaternion(a[3], a[4], a[5], a[6]);
      }
      this._pos[i].lerp(this._tmpP.set(a[0], a[1], a[2]), k);
      this._quat[i].slerp(this._tmpQ.set(a[3], a[4], a[5], a[6]), k);
      const p = this._pos[i];
      const q = this._quat[i];
      car.chassis.setTranslation({ x: p.x, y: p.y, z: p.z }, true);
      car.chassis.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
      /* 悬挂与轮子的姿态由本地控制器补: 刚体位置是我们摆的, 射线打得到 */
      car.vehicle.updateVehicle(dt);
    });

    for (const p of this.projList) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
    }
  }

  /* 客机用来替代 physics.projectiles 的那一份 */
  projectiles() {
    return this.isHost ? this.physics.projectiles : this.projList;
  }

  dispose() {
    this.remote.clear();
    this.projMap.clear();
    this.projList = [];
    this.events.length = 0;
    this.deadSeen.clear();
    this.wheelSeen.clear();
    this.dmgSeen.clear();
    this.latest = null;
  }
}
