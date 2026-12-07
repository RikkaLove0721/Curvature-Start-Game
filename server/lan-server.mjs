/*
 * 局域网房间服务器.
 *
 * 一个进程做两件事:
 * 1. 把 release/index.html 当成网站发出去 (单文件产物, 里面已经有全部 JS);
 * 2. 在同一个端口上跑一个 WebSocket 房间服务, 只负责转发消息与分配座位.
 *
 * 零第三方依赖: WebSocket 的握手与帧解析都在这里手写, 只是几十行.
 * 于是玩家电脑上只要有 Node, 双击 局域网联机.bat 就能开服, 不需要 npm install.
 *
 * 运行: node server/lan-server.mjs [端口]
 * 端口默认 8137, 被占用时自动往后顺延 (8138, 8139 ...).
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
/* 默认产物. 桌面版打包后由 startLanServer({ htmlPath }) 指向 app 里的那一份 */
const GAME_FILE = path.join(ROOT, 'release', 'index.html');

/* 一局最多四个人: 房主一个座位 + 三个挑战者 */
const MAX_SEATS = 4;
/* 空房间放两小时自动回收, 免得内存里堆着一堆没人记得的房号 */
const ROOM_TTL_MS = 2 * 60 * 60 * 1000;

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/* 公网一键更新口令. 未设置时不开放 /api/deploy */
const DEPLOY_TOKEN = process.env.DEPLOY_TOKEN || '';

/* ---------------------------------------------------------------- 房间 */

class Room {
  constructor(code) {
    this.code = code;
    this.seats = new Array(MAX_SEATS).fill(null);
    this.created = Date.now();
  }

  members() {
    return this.seats.filter((c) => c && !c.closed);
  }

  freeSeat() {
    return this.seats.findIndex((c) => !c || c.closed);
  }
}

const rooms = new Map();

function newCode() {
  for (let i = 0; i < 400; i++) {
    const code = String(1000 + Math.floor(Math.random() * 9000));
    if (!rooms.has(code)) return code;
  }
  return String(1000 + Math.floor(Math.random() * 9000));
}

function send(conn, obj) {
  if (!conn || conn.closed) return;
  try {
    conn.wsSend(JSON.stringify(obj));
  } catch (err) {
    /* 对端已经走了, 下一次 close 事件会把它清理掉 */
  }
}

/* 房主 → 所有挑战者; 挑战者 → 房主. 与客户端 net.js 的约定一致 */
function peersOf(conn) {
  const room = rooms.get(conn.room);
  if (!room) return [];
  if (conn.seat === 0) {
    return room.members().filter((c) => c !== conn);
  }
  const host = room.seats[0];
  return host && !host.closed ? [host] : [];
}

function broadcastPeers(conn) {
  const room = rooms.get(conn.room);
  if (!room) return;
  for (const m of room.members()) {
    if (m === conn) continue;
    send(m, { t: 'peer', d: { t: 'peerJoined', seat: conn.seat, peerName: conn.name } });
    /* 挑战者之间不知道彼此, 但挑战者需要知道 房间里有人进来了 才能显示 等待中 */
  }
}

function leave(conn, notify = true) {
  if (!conn.room) return;
  const room = rooms.get(conn.room);
  const seat = conn.seat;
  conn.room = null;
  conn.seat = -1;
  if (!room) return;
  room.seats[seat] = null;
  if (notify) {
    for (const m of room.members()) {
      send(m, { t: 'peer', d: { t: 'peerLeft', seat } });
    }
  }
  if (seat === 0 || room.members().length === 0) {
    /* 房主走了房间就散了: 挑战者拿不到 谁该开始下一局 的答案 */
    for (const m of room.members()) {
      send(m, { t: 'peer', d: { t: 'peerLeft', seat: m.seat } });
      send(m, { t: 'err', msg: '房主已离开，房间已关闭', fatal: true });
      m.room = null;
      m.seat = -1;
    }
    rooms.delete(room.code);
  }
}

function create(conn) {
  if (conn.room) leave(conn, true);
  const code = newCode();
  const room = new Room(code);
  room.seats[0] = conn;
  rooms.set(code, room);
  conn.room = code;
  conn.seat = 0;
  send(conn, { t: 'created', code, seat: 0 });
  log(`房间 ${code} 由 ${conn.name || '玩家'} 创建`);
}

function join(conn, code) {
  if (conn.room) leave(conn, true);
  const room = rooms.get(code);
  if (!room) {
    send(conn, { t: 'err', msg: `房间 ${code || '????'} 不存在，请确认房号` });
    return;
  }
  if (!room.seats[0] || room.seats[0].closed) {
    rooms.delete(room.code);
    send(conn, { t: 'err', msg: '房主已离开，房间已关闭' });
    return;
  }
  const seat = room.freeSeat();
  if (seat < 0) {
    send(conn, { t: 'err', msg: '房间已满（4/4）' });
    return;
  }
  room.seats[seat] = conn;
  conn.room = code;
  conn.seat = seat;
  send(conn, { t: 'joined', code, seat });
  broadcastPeers(conn);
  log(`房间 ${code} 现在 ${room.members().length}/4 人`);
}

function handleMessage(conn, text) {
  let msg = null;
  try {
    msg = JSON.parse(text);
  } catch (err) {
    return;
  }
  if (!msg || typeof msg !== 'object') return;
  switch (msg.t) {
    case 'hi':
      conn.name = String(msg.name || '').slice(0, 14);
      break;
    case 'create':
      create(conn);
      break;
    case 'join':
      join(conn, String(msg.code || '').replace(/[^0-9]/g, '').slice(0, 4));
      break;
    case 'leave':
      leave(conn, true);
      break;
    case 'm':
      for (const peer of peersOf(conn)) send(peer, { t: 'm', d: msg.d });
      break;
    default:
      break;
  }
}

/* 定时清理空房间与超时房间 */
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const members = room.members();
    if (!members.length || now - room.created > ROOM_TTL_MS) {
      rooms.delete(code);
    }
  }
}, 60 * 1000).unref();

/* ---------------------------------------------------------------- WebSocket */

function wsAccept(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

/* 不带掩码的服务端帧 */
function encodeFrame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.alloc(2);
    head[1] = len;
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  head[0] = 0x80 | opcode;
  return Buffer.concat([head, payload]);
}

function attach(conn, socket, head) {
  conn.socket = socket;
  conn.closed = false;
  conn.buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
  conn.frag = Buffer.alloc(0);

  conn.wsSend = (text) => {
    if (conn.closed) return;
    socket.write(encodeFrame(0x1, Buffer.from(text, 'utf8')));
  };

  const close = () => {
    if (conn.closed) return;
    conn.closed = true;
    try {
      socket.end();
    } catch (err) {
      /* 已经断了 */
    }
    leave(conn, true);
  };
  conn.close = close;

  socket.on('data', (chunk) => {
    conn.buf = Buffer.concat([conn.buf, chunk]);
    while (conn.buf.length >= 2) {
      const b0 = conn.buf[0];
      const b1 = conn.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;

      if (len === 126) {
        if (conn.buf.length < 4) return;
        len = conn.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (conn.buf.length < 10) return;
        len = Number(conn.buf.readBigUInt64BE(2));
        off = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (conn.buf.length < off + maskLen + len) return;

      let payload = conn.buf.subarray(off + maskLen, off + maskLen + len);
      if (masked) {
        const mask = conn.buf.subarray(off, off + 4);
        const out = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
        payload = out;
      } else {
        payload = Buffer.from(payload);
      }
      conn.buf = conn.buf.subarray(off + maskLen + len);

      if (opcode === 0x8) {
        close();
        return;
      }
      if (opcode === 0x9) {
        socket.write(encodeFrame(0xa, payload));
        continue;
      }
      if (opcode === 0xa) continue;
      if (opcode === 0x1 || opcode === 0x0) {
        conn.frag = Buffer.concat([conn.frag, payload]);
        if (!fin) continue;
        const text = conn.frag.toString('utf8');
        conn.frag = Buffer.alloc(0);
        handleMessage(conn, text);
      }
    }
  });

  socket.on('close', close);
  socket.on('error', close);
  /* 心跳: 掉线不一定会发出 close 帧, 尤其笔记本合盖之后 */
  const ping = setInterval(() => {
    if (conn.closed) {
      clearInterval(ping);
      return;
    }
    try {
      socket.write(encodeFrame(0x9, Buffer.alloc(0)));
    } catch (err) {
      close();
    }
  }, 20000);
  ping.unref();
}

/* ---------------------------------------------------------------- HTTP */

function lanIps(port) {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family !== 'IPv4' || net.internal) continue;
      out.push(net.address);
    }
  }
  if (port) return out;
  return out;
}

function log(text) {
  const t = new Date().toTimeString().slice(0, 8);
  console.log(`[${t}] ${text}`);
}

function isDeployToken(value) {
  if (!DEPLOY_TOKEN) return false;
  const a = Buffer.from(String(value || ''));
  const b = Buffer.from(DEPLOY_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

let cached = { file: '', mtime: 0, body: null };

function gameHtml(file) {
  const st = fs.statSync(file);
  if (!cached.body || cached.file !== file || cached.mtime !== st.mtimeMs) {
    cached = { file, mtime: st.mtimeMs, body: fs.readFileSync(file) };
  }
  return cached.body;
}

/*
 * 启动房间服务器.
 *
 * 返回 { port, urls, server, close() }, 而不是直接 process.exit ——
 * 桌面版把它当成主进程里的一个子服务, 端口被占时要能换一个继续跑,
 * 失败时要能报错给窗口, 而不是把整个程序带走.
 *
 * opts.htmlPath: 发给浏览器的单文件产物; 不给就用 release/index.html.
 * opts.quiet: 不打印启动横幅 (桌面版自己在窗口里显示地址).
 */
export function startLanServer(opts = {}) {
  const port = Number(opts.port) > 0 ? Number(opts.port) : 8137;
  const htmlFile = opts.htmlPath ? path.resolve(opts.htmlPath) : GAME_FILE;
  const quiet = !!opts.quiet;

  if (!fs.existsSync(htmlFile)) {
    throw new Error(`找不到游戏文件 ${htmlFile}, 先在项目里执行 npm run build:single`);
  }

  let actualPort = port;

  const server = http.createServer((req, res) => {
    const pathname = (req.url || '/').split('?')[0].split('#')[0];

    if (pathname === '/api/lanip') {
      /* 公网部署时不要回内网网卡地址: 客户端会把它当成可发给朋友的网址 */
      const ips = process.env.PUBLIC_MODE === '1' ? [] : lanIps(actualPort);
      const body = JSON.stringify({ port: actualPort, ips });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(body);
      return;
    }

    if (pathname === '/api/deploy') {
      if (req.method !== 'POST' || !isDeployToken(req.headers['x-deploy-token'])) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: 'forbidden' }));
        return;
      }

      const chunks = [];
      let bytes = 0;
      let tooLarge = false;
      req.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > 32 * 1024 * 1024) {
          tooLarge = true;
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (tooLarge) return;
        const tmp = path.join(os.tmpdir(), `curvature-deploy-${Date.now()}.tgz`);
        try {
          fs.writeFileSync(tmp, Buffer.concat(chunks));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: `写入临时包失败: ${err.message}` }));
          return;
        }
        execFile('tar', ['-xzf', tmp, '-C', ROOT], { timeout: 30000 }, (err) => {
          try {
            fs.unlinkSync(tmp);
          } catch (cleanupErr) {
            /* 临时文件删不掉不影响本次部署 */
          }
          if (err) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: `解包失败: ${err.message}` }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ ok: true, bytes }));
          /* systemd 的 Restart=always 会把这个进程重新拉起来 */
          setTimeout(() => process.exit(0), 800);
        });
      });
      req.on('error', () => {
        /* 客户端断开时不用回包 */
      });
      return;
    }

    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    /* 单文件产物: 任何路径都返回同一个 HTML, 于是刷新 / 直接贴地址都能进得去 */
    try {
      const body = gameHtml(htmlFile);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
      });
      res.end(body);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('读取游戏文件失败: ' + err.message);
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const url = (req.url || '').split('?')[0];
    if (url !== '/ws') {
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = wsAccept(key);
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    const conn = { id: Math.random().toString(36).slice(2), name: '', room: null, seat: -1 };
    attach(conn, socket, head);
  });

  return new Promise((resolve, reject) => {
    const listen = (p) => {
      actualPort = p;
      server.listen(p, '0.0.0.0');
    };

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE' && actualPort < port + 12) {
        listen(actualPort + 1);
        return;
      }
      reject(err);
    });

    server.once('listening', () => {
      const ips = lanIps(actualPort);
      if (!quiet) {
        console.log('');
        console.log('  曲率启动 · 局域网房间服务器已启动');
        console.log(`  本机:   http://127.0.0.1:${actualPort}`);
        for (const ip of ips) console.log(`  局域网: http://${ip}:${actualPort}`);
        console.log('');
        console.log('  把 局域网 那一行发给朋友, 打开后点 多人游戏 → 输入房号加入.');
        console.log('  按 Ctrl+C 停止.');
        console.log('');
      }
      resolve({
        port: actualPort,
        ips,
        urls: ips.map((ip) => `http://${ip}:${actualPort}`),
        server,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });

    listen(port);
  });
}

/* 直接 node server/lan-server.mjs 时才走命令行那一套 */
const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const argPort = Number(process.argv[2] || process.env.PORT || 8137);
  startLanServer({ port: Number.isFinite(argPort) && argPort > 0 ? argPort : 8137 }).catch((err) => {
    console.error('服务器启动失败:', err.message);
    process.exit(1);
  });
}
