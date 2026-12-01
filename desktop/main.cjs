/*
 * 曲率启动 · 桌面版主进程.
 *
 * 三件事:
 * 1. 在进程内起一台局域网房间服务器 (与 局域网联机.bat 跑的是同一份代码);
 * 2. 开一个没有地址栏、没有标签页的窗口, 指向 http://127.0.0.1:<端口>/;
 * 3. 把端口与地址通过 preload 交给页面, 于是多人模式里的 创建房间 是 点了就有.
 *
 * 为什么一定要走 http 而不是直接加载本地文件:
 * 联机靠 WebSocket, 而 file:// 页面既没有 ws 源, 也拿不到局域网地址表.
 * 用一个本地端口把单文件产物发出去, 页面就是正常的网站, 联机代码一行都不用分叉.
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');

/* 桌面版没有控制台, 出问题时唯一的线索是这份日志 */
const LOG = path.join(os.tmpdir(), 'curvature-desktop.log');
function note(text) {
  try {
    fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${text}\n`);
  } catch (err) { /* 写不了日志也不能拖住启动 */ }
}
note('--- boot ---');

let electron = null;
try {
  electron = require('electron');
} catch (err) {
  note('require(electron) 失败: ' + err.message);
}
const { app, BrowserWindow, Menu, ipcMain, shell } = electron || {};

process.on('uncaughtException', (err) => {
  note('uncaught: ' + (err && err.stack ? err.stack : err));
});
process.on('unhandledRejection', (err) => {
  note('rejection: ' + (err && err.stack ? err.stack : err));
});

/* 端口被占用时服务器会自己往后顺延, 这里只给一个起点 */
const BASE_PORT = 8137;

let win = null;
let server = null;
let serverInfo = { port: 0, urls: [] };
let bootError = null;

function readVersion() {
  try {
    return fs.readFileSync(path.join(__dirname, 'VERSION'), 'utf8').trim();
  } catch (err) {
    return '';
  }
}

async function bootServer() {
  const modulePath = path.join(__dirname, 'lan-server.mjs');
  const mod = await import(pathToFileURL(modulePath).href);
  server = await mod.startLanServer({
    port: BASE_PORT,
    htmlPath: path.join(__dirname, 'index.html'),
    quiet: true,
  });
  serverInfo = {
    port: server.port,
    urls: server.urls && server.urls.length ? server.urls : [`http://127.0.0.1:${server.port}`],
  };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#e8f0f6',
    title: '曲率启动',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; });

  /* 页面里出现的任何外链都交给系统浏览器, 不在游戏窗口里开新窗 */
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  /* F11 全屏: 全屏时隐藏光标以外的系统边框, 退出用同一个键 */
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    }
  });

  if (bootError) {
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`
      <body style="font:14px/1.8 system-ui;padding:40px;color:#8a2f26;background:#f7fafc">
      <h2 style="font-size:18px">内置联机服务器没有起来</h2>
      <p>${bootError}</p>
      <p style="opacity:.6">端口 ${BASE_PORT} 起不来时通常是防火墙拦了 node, 或上一个实例还没退出。</p>
      </body>`));
  } else {
    win.loadURL(`http://127.0.0.1:${serverInfo.port}/`);
  }
}

/* 页面在启动时同步问一次 端口 / 地址, preload 据此挂上 window.curvatureDesktop */
ipcMain.on('desktop:info', (event) => {
  event.returnValue = {
    port: serverInfo.port,
    urls: serverInfo.urls,
    version: readVersion(),
  };
});

ipcMain.on('desktop:open', (event, url) => {
  if (typeof url === 'string' && /^https?:/i.test(url)) shell.openExternal(url);
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      await bootServer();
    } catch (err) {
      bootError = (err && err.message) || String(err);
    }
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    if (server) {
      try { server.close(); } catch (err) { /* 退出时关不掉也不该拦住退出 */ }
      server = null;
    }
  });
}
