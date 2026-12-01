/*
 * 版本号注入.
 *
 * src/VERSION 是版本的唯一事实源. 构建时把它读出来塞成编译期常量 __VERSION__,
 * 于是:
 * - 源码里不写死版本号 (写死了就要每次迭代改两处, 必然有一天忘掉一处);
 * - 网页能显示版本, 而不用另外维护一份 JSON;
 * - 单文件产物与开发态拿到的是同一个值.
 *
 * 读不到时退回 '0.0.0' 而不是抛错: 版本号显示错了不影响游戏能跑,
 * 但构建挂掉会让所有事都停.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
const here = dirname(fileURLToPath(import.meta.url));

export function versionDefine() {
  let v = '0.0.0';
  try {
    v = readFileSync(resolve(here, 'src/VERSION'), 'utf8').trim();
  } catch {
    /* 文件缺失时保持兜底值 */
  }
  return {
    __VERSION__: JSON.stringify(v),
  };
}
