/* @file src/events.js | 物理到表现的事件队列 | 见 .agents/MAP.md */
/*
 * 事件队列.
 *
 * 物理层只负责记录 发生了什么, 表现层在每帧末尾一次性取走.
 * 这样物理层不需要知道有没有渲染器, 也就能在 Node 里无渲染跑数值仿真.
 *
 * 单独成一个模块是因为 炮弹命中 与 木桶被打烂 是两条独立的来源,
 * 让障碍模块去 import 武器模块只为了拿一个 push 函数, 依赖方向就乱了.
 */
export function pushEvent(physics, ev) {
  physics.pendingHits.push(ev);
  /* 没人消费时也要有界, 否则长时间空跑会一直涨 */
  if (physics.pendingHits.length > 240) physics.pendingHits.shift();
}
