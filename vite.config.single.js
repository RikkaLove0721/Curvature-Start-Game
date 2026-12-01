/*
 * 单文件发布构建配置.
 *
 * 把 JS 与 CSS 全部内联进一个 index.html, 产物双击即可在浏览器打开,
 * 不需要 Node, 不需要本地服务, 也不需要跨域权限.
 *
 * 物理引擎的 wasm 已由 rapier3d-compat 以 base64 内联, 因此没有外部资源.
 */
import { defineConfig } from 'vite';
import { versionDefine } from './version.js';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig({
  base: './',
  define: versionDefine(),
  plugins: [viteSingleFile()],
  build: {
    target: 'esnext',
    assetsInlineLimit: 100000000,
    chunkSizeWarningLimit: 100000,
    cssCodeSplit: false,
    outDir: 'release',
    /*
     * 不自动清空输出目录.
     *
     * vite 的 emptyOutDir 会在构建开始时递归删除 release/, 而这个环境里
     * 递归删除会被安全策略拦成 ETIMEDOUT —— 表现是 构建卡了两分钟然后失败,
     * 看起来像代码有问题, 其实是清理那一步超时.
     *
     * 产物只有一个 index.html, 被完全覆盖写, 所以不清空也不会留下陈旧文件.
     */
    emptyOutDir: false,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
