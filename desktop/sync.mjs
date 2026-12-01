/*
 * 曲率启动 · 把最新产物灌进已装好的桌面版.
 *
 * 为什么不用每次 npm run exe 重打整个目录:
 * electron 本体 (188 MB 的 exe 加一堆 dll) 只在 electron 升级时才变,
 * 每次改代码真正需要替换的只有 resources/app 里的这几个文件.
 * 所以日常更新走这里, 只覆盖 3 MB 出头; 换 electron 版本或换机器才重打包.
 *
 * 用法:
 *   npm run sync            先 build:single 再灌进桌面版
 *   node desktop/sync.mjs   只灌, 用现成的 release/index.html
 *   node desktop/sync.mjs --to "D:/某处/曲率启动-桌面版"
 *
 * 前提: 目标目录已经有一份能跑的桌面版 (npm run exe 过一次).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const DEFAULT_TARGET = 'C:/Users/one/Desktop/曲率启动-桌面版';

const argv = process.argv.slice(2);
const toFlag = argv.indexOf('--to');
const TARGET = toFlag >= 0 && argv[toFlag + 1] ? argv[toFlag + 1] : DEFAULT_TARGET;

const APP = path.join(TARGET, 'resources', 'app');
const GAME = path.join(ROOT, 'release', 'index.html');
const version = fs.readFileSync(path.join(ROOT, 'src', 'VERSION'), 'utf8').trim();

/* ---------------- 前置检查 ---------------- */

if (!fs.existsSync(path.join(TARGET, '曲率启动.exe'))) {
  console.error(`目标不是桌面版目录 (找不到 曲率启动.exe): ${TARGET}`);
  console.error('先跑一次 npm run exe 生成一份完整桌面版, 之后就可以一直用 npm run sync 了.');
  process.exit(1);
}

if (!fs.existsSync(GAME)) {
  console.error('缺少 release/index.html, 先跑 npm run build:single (或用 npm run sync 一并构建).');
  process.exit(1);
}

/*
 * 产物是不是比源码旧: 忘了构建就同步, 玩家看到的是上一版,
 * 这种错很难从界面上看出来, 所以在同步这一步直接拦掉.
 */
const builtAt = fs.statSync(GAME).mtimeMs;
const watch = [path.join(ROOT, 'index.html'), ...fs
  .readdirSync(path.join(ROOT, 'src'))
  .filter((f) => f.endsWith('.js') || f === 'VERSION')
  .map((f) => path.join(ROOT, 'src', f))];
const newer = watch.filter((f) => fs.existsSync(f) && fs.statSync(f).mtimeMs > builtAt);
if (newer.length) {
  console.error('release/index.html 比这些源码旧, 先 npm run build:single:');
  for (const f of newer) console.error(`  ${path.relative(ROOT, f)}`);
  process.exit(1);
}

const oldVersion = (() => {
  try {
    return fs.readFileSync(path.join(APP, 'VERSION'), 'utf8').trim();
  } catch (err) {
    return '(未知)';
  }
})();

/* ---------------- 复制 ---------------- */

/*
 * 顺序与 desktop/build.mjs 的 copies 保持一致:
 * 那一步生成的是 出厂内容, 这一步只是把同样的内容刷新一遍.
 */
const copies = [
  [GAME, 'index.html'],
  [path.join(ROOT, 'server', 'lan-server.mjs'), 'lan-server.mjs'],
  [path.join(HERE, 'main.cjs'), 'main.cjs'],
  [path.join(HERE, 'preload.cjs'), 'preload.cjs'],
];

try {
  for (const [from, name] of copies) {
    fs.copyFileSync(from, path.join(APP, name));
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
} catch (err) {
  console.error('写不进桌面版, 先关掉正在运行的 曲率启动.exe 再试:', err.message);
  process.exit(1);
}

const size = (fs.statSync(path.join(APP, 'index.html')).size / 1024 / 1024).toFixed(2);
console.log('');
console.log(`  已同步: ${APP}`);
console.log(`  版本 ${oldVersion} -> ${version} · index.html ${size} MB`);
console.log('  桌面版还开着的话先关掉再重开, 页面是启动时读进来的.');
