/* @file src/net.js | 局域网房间客户端 (WebSocket) | 见 .agents/MAP.md */
/*
 * 局域网联机的客户端.
 *
 * 只做三件事: 连上房间服务器, 收发房间消息, 把 收到什么 转成事件.
 * 它不认识车, 不认识物理, 也不碰 DOM —— 房间卡界面与对局同步各自订阅事件.
 *
 * 谁说了算:
 * - 服务器只做转发与座位分配 (房主 = 0, 挑战者 1..3), 不跑任何游戏逻辑;
 * - 房主权威: 房间设置由房主定, 对局由房主模拟, 其他人只发按键;
 * - 于是 挑战者 → 房主 的消息只有一条路, 房主 → 所有人 的消息也是.
 *
 * 打不开联机的情况必须说清楚: file:// 下没有同源 WebSocket,
 * 双击 HTML 进来的玩家看到的应该是一句 请用局域网地址打开, 而不是一个转圈.
 */

const CODE_LEN = 4;

/*
 * 页面所在的路径前缀.
 *
 * 直接开根路径时是空串; 挂在 /game1/ 下时是 /game1.
 * 不带尾斜杠的 /game1 不能靠这里猜, 由反向代理先 301 到 /game1/.
 */
function pathBase() {
  const p = location.pathname || '/';
  if (p.endsWith('/')) return p.replace(/\/+$/, '');
  const cut = p.lastIndexOf('/');
  return cut > 0 ? p.slice(0, cut) : '';
}

/*
 * 座位号与消息类型.
 *
 * 服务器只认 'hi' / 'create' / 'join' / 'leave' / 'm' 五种;
 * 其余 (pl / room / go / i / s / again) 都是包在 'm' 里的游戏层消息.
 */
export class Net {
  constructor() {
    this.ws = null;
    this.ok = false;
    this.room = null;
    this.isHost = false;
    this.mySeat = 0;
    this.peers = new Map();      /* 座位 -> { name } */
    this.roster = new Map();     /* 座位 -> { name, look, bp, car } 房主收集的档案 */
    this.handlers = new Map();
    this.queue = [];
    this.lanUrls = [];
    this.lanLoading = false;
    this.lastError = '';
    /* 延迟: 只在房主侧有用, 用来在房间卡上标一句 网络正常 */
    this.ping = 0;
  }

  on(kind, fn) {
    if (!this.handlers.has(kind)) this.handlers.set(kind, []);
    this.handlers.get(kind).push(fn);
    return this;
  }

  emit(kind, arg) {
    for (const fn of this.handlers.get(kind) || []) {
      try {
        fn(arg);
      } catch (err) {
        console.warn('[net] 事件处理出错', kind, err);
      }
    }
  }

  get supported() {
    return location.protocol === 'http:' || location.protocol === 'https:';
  }

  get inRoom() {
    return !!this.room;
  }

  url() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}${pathBase()}/ws`;
  }

  connect() {
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
    if (!this.supported) {
      this.emit('status', { ok: false, why: 'file' });
      return;
    }
    this.fetchLanUrls();
    let ws;
    try {
      ws = new WebSocket(this.url());
    } catch (err) {
      this.emit('status', { ok: false, why: 'err' });
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.ok = true;
      /* 连上之前点下的 创建 / 加入 先排队, 否则会被静默丢掉 */
      const q = this.queue.splice(0, this.queue.length);
      for (const m of q) this.raw(m);
      this.emit('status', { ok: true });
    };
    ws.onmessage = (e) => {
      let m = null;
      try {
        m = JSON.parse(e.data);
      } catch (err) {
        return;
      }
      this.handle(m);
    };
    ws.onclose = () => {
      const was = this.ok;
      this.ok = false;
      this.room = null;
      this.isHost = false;
      this.peers.clear();
      this.queue.length = 0;
      this.emit('status', { ok: false, why: was ? 'closed' : 'err' });
      this.emit('left', { why: 'closed' });
    };
    ws.onerror = () => this.emit('status', { ok: false, why: 'err' });
  }

  /*
   * 局域网地址.
   *
   * 服务端监听 0.0.0.0, 客户端地址栏里可能是 localhost —— 那个地址发给朋友
   * 是连不上的. 于是向服务器要一份它自己知道的网卡地址列表, 房间卡上全列出来.
   */
  fetchLanUrls() {
    if (this.lanUrls.length || this.lanLoading) return;
    if (!this.supported || typeof fetch !== 'function') return;
    this.lanLoading = true;
    const done = (list) => {
      this.lanUrls = list && list.length ? list : [`${location.origin}${pathBase()}/`];
      this.lanLoading = false;
      this.emit('lan', this.lanUrls);
    };
    try {
      fetch(`${location.origin}${pathBase()}/api/lanip`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('bad'))))
        .then((j) => {
          const port = j && j.port;
          const ips = (j && j.ips) || [];
          done(port ? ips.map((ip) => `${location.protocol}//${ip}:${port}`) : null);
        })
        .catch(() => done(null));
    } catch (err) {
      this.lanLoading = false;
      done(null);
    }
  }

  raw(o) {
    if (this.ws && this.ws.readyState === 1) {
      try {
        this.ws.send(JSON.stringify(o));
      } catch (err) {
        /* 发送失败就丢掉这一条: 输入与快照都是下一帧还会再来的数据 */
      }
      return;
    }
    this.queue.push(o);
    if (this.queue.length > 80) this.queue.shift();
  }

  send(o) {
    this.raw(o);
  }

  /* 游戏层消息: 客机发出去的会到房主, 房主发出去的会到所有客机 */
  toPeers(d) {
    this.raw({ t: 'm', d });
  }

  setName(name) {
    this.raw({ t: 'hi', name: String(name || '').slice(0, 14) });
  }

  create(name) {
    this.setName(name);
    this.raw({ t: 'create' });
  }

  join(code, name) {
    const clean = String(code || '')
      .replace(/[^0-9]/g, '')
      .slice(0, CODE_LEN);
    this.setName(name);
    this.raw({ t: 'join', code: clean });
  }

  leave() {
    if (this.room) this.raw({ t: 'leave' });
    this.room = null;
    this.isHost = false;
    this.peers.clear();
    this.roster.clear();
  }

  /* 关掉连接: 退房之后回主页, 留着连接也可以, 但换房间时会更干净 */
  close() {
    this.leave();
    if (this.ws) {
      try {
        this.ws.close();
      } catch (err) {
        /* 已经断了就不用管 */
      }
      this.ws = null;
    }
    this.ok = false;
  }

  handle(m) {
    switch (m.t) {
      case 'created':
        this.room = m.code;
        this.isHost = true;
        this.mySeat = m.seat || 0;
        this.peers.clear();
        this.roster.clear();
        this.emit('created', { code: m.code, seat: this.mySeat });
        break;

      case 'joined':
        this.room = m.code;
        this.isHost = false;
        this.mySeat = m.seat == null ? 1 : m.seat;
        this.emit('joined', { code: m.code, seat: this.mySeat });
        break;

      case 'err':
        this.lastError = m.msg || '联机出错';
        this.emit('err', this.lastError);
        /* 房主离开会带上 fatal: 房间已经解散, 客户端要把自己当成已退房 */
        if (m.fatal) {
          this.room = null;
          this.isHost = false;
          this.peers.clear();
          this.roster.clear();
          this.emit('left', { why: 'host' });
        }
        break;

      case 'peer': {
        const d = m.d || {};
        if (d.t === 'peerJoined') {
          const seat = d.seat == null ? 1 : d.seat;
          this.peers.set(seat, { name: d.peerName || `玩家 ${seat + 1}` });
          this.emit('peers', this.seatList());
        } else if (d.t === 'peerLeft') {
          /* 服务器只说 有人走了: 房主侧按空出来的座位号删, 客机侧整份名单作废 */
          if (d.seat != null) this.peers.delete(d.seat);
          else this.peers.clear();
          this.roster.clear();
          this.emit('peers', this.seatList());
          this.emit('peerLeft', d.seat == null ? null : d.seat);
        }
        break;
      }

      case 'm':
        this.handleGame(m.d || {});
        break;

      default:
        break;
    }
  }

  handleGame(d) {
    switch (d.t) {
      case 'pl': {
        /* 房主收档案; 客机之间不直接互发, 名单统一由房主下发 */
        const seat = d.seat == null ? this.mySeat : d.seat;
        this.roster.set(seat, d);
        this.emit('profile', d);
        break;
      }
      case 'room':
        this.emit('room', d);
        break;
      case 'go':
        this.emit('go', d);
        break;
      case 'i':
        this.emit('input', d);
        break;
      case 's':
        this.emit('snap', d);
        break;
      case 'rst':
        this.emit('reset', d);
        break;
      case 'sync':
        this.emit('sync', d);
        break;
      case 'again':
        this.emit('again', d);
        break;
      case 'bye':
        this.emit('peerLeft', d.seat == null ? null : d.seat);
        break;
      default:
        break;
    }
  }

  /* 房间里的座位号 (含自己), 升序 */
  seatList() {
    const list = [0];
    for (const seat of this.peers.keys()) {
      if (!list.includes(seat)) list.push(seat);
    }
    return list.sort((a, b) => a - b);
  }

  /* 房间里有几个人 (含自己) */
  playerCount() {
    return this.isHost ? 1 + this.peers.size : this.seatList().length;
  }
}
