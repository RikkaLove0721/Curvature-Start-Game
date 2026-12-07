/*
 * 曲率启动 · 桌面版桥接.
 *
 * 只暴露三样东西: 我是不是桌面版 / 内置服务器的端口与地址 / 版本号.
 * 页面用 isDesktop 决定多人游戏里那几句提示要写成 双击 bat 还是 服务器已就绪.
 */
const { contextBridge, ipcRenderer } = require('electron');

let info = {};
try {
  info = ipcRenderer.sendSync('desktop:info') || {};
} catch (err) {
  info = {};
}

contextBridge.exposeInMainWorld('curvatureDesktop', {
  isDesktop: true,
  port: info.port || 0,
  urls: info.urls || [],
  version: info.version || '',
  openExternal: (url) => ipcRenderer.send('desktop:open', url),
});
