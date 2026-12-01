import { defineConfig } from 'vite';
import { versionDefine } from './version.js';

export default defineConfig({
  base: './',
  define: versionDefine(),
  server: { host: '127.0.0.1', port: 5173, open: false },
  build: { target: 'esnext', outDir: 'dist' },
});
