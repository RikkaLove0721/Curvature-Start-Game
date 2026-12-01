/*
 * 曲率启动 · 打桌面版.
 *
 * 步骤:
 * 1. 把 单文件产物 / 房间服务器 / 主进程 / 桥接 收进 desktop/build/app;
 * 2. 用 @electron/packager 把这个目录打成 曲率启动.exe.
 *
 * 用法: npm run exe  (会先跑 build:single)
 * 产物: desktop/exe/曲率启动-win32-x64/曲率启动.exe
 *
 * 只在 换 electron 版本 / 换机器 / 桌面版目录被删 时用这里的完整打包.
 * 日常改完代码同步到玩家桌面, 走 desktop/sync.mjs (npm run sync):
 * 它只覆盖桌面版里的 resources/app, 不碰 188 MB 的 electron 外壳.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const APP = path.join(HERE, 'build', 'app');
const OUT = path.join(HERE, 'exe');

const version = fs.readFileSync(path.join(ROOT, 'src', 'VERSION'), 'utf8').trim();
const gameHtml = path.join(ROOT, 'release', 'index.html');

if (!fs.existsSync(gameHtml)) {
  console.error('缺少 release/index.html, 先跑 npm run build:single');
  process.exit(1);
}

/* ---------------- 1. 组装 app 目录 ---------------- */

/*
 * 不清理这个目录, 直接覆盖.
 *
 * 原来这里用 fs.rmSync 删干净重来, 但这个环境的删除会被安全策略转交给回收站程序,
 * 递归删一个小目录也要几十秒然后 ETIMEDOUT —— 看起来像打包脚本坏了.
 * 目录里只有下面 copies 那几个固定文件, 逐个覆盖的结果与删了重建一样;
 * 只有以后从 copies 里移除文件时才需要手动删一次残留.
 */
fs.mkdirSync(APP, { recursive: true });

const copies = [
  [gameHtml, 'index.html'],
  [path.join(ROOT, 'server', 'lan-server.mjs'), 'lan-server.mjs'],
  [path.join(HERE, 'main.cjs'), 'main.cjs'],
  [path.join(HERE, 'preload.cjs'), 'preload.cjs'],
];
for (const [from, to] of copies) {
  fs.copyFileSync(from, path.join(APP, to));
}

fs.writeFileSync(path.join(APP, 'VERSION'), version, 'utf8');
fs.writeFileSync(
  path.join(APP, 'package.json'),
  JSON.stringify(
    {
      name: 'curvature',
      productName: '曲率启动',
      version,
      description: '曲率启动 - 3D 方块造车对战',
      main: 'main.cjs',
    },
    null,
    2
  ),
  'utf8'
);

/* ---------------- 2. 打包 ---------------- */

/*
 * 旧产物不删, 交给 packager 的 overwrite 覆盖.
 *
 * 同上的原因: 递归删 188 MB 的目录在这个环境里必定 ETIMEDOUT.
 * 同名文件 (exe 与全部 dll/pak/dat) 都在, 覆盖后就是新的一版;
 * 只有升级 electron 大版本、旧版多出文件时, 才需要手动删一次 OUT.
 * 还开着 曲率启动.exe 会锁文件, 覆盖会失败, 报错时先关掉它.
 */
const paths = await packager({
  dir: APP,
  out: OUT,
  name: '曲率启动',
  platform: 'win32',
  arch: 'x64',
  appVersion: version,
  overwrite: true,
  /*
   * 不用 asar 包: 房间服务器是以 ES module 动态 import 进来的,
   * 从 asar 里 import 在部分 Electron 版本上会解析不到; 拆成普通目录最稳.
   */
  asar: false,
  prune: true,
  ignore: [/\.map$/],
  win32metadata: {
    CompanyName: '曲率启动',
    FileDescription: '曲率启动',
    ProductName: '曲率启动',
    InternalName: 'curvature',
    OriginalFilename: '曲率启动.exe',
  },
});

for (const p of paths) {
  const exe = path.join(p, '曲率启动.exe');
  if (fs.existsSync(exe)) {
    console.log('');
    console.log(`  打包完成: ${exe}`);
    console.log(`  版本 ${version} · 整个目录一起发, 单个 exe 拿出去是跑不起来的`);
  }
}
