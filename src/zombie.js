/* @file src/zombie.js | 丧尸的人物模型与走路 / 撕咬姿态 | 见 .agents/MAP.md */
/*
 * 丧尸模型.
 *
 * 用与驾驶员同一个 createCharacter 造, 只换三处的颜色与姿态 ——
 * 这样它的身高 / 关节 / 手臂比例与人类完全一致, 于是 趴在车上咬 的时候
 * 不会出现一只比例怪异的怪物挂在车顶.
 *
 * 与人类的差别是三样:
 * - 皮肤灰绿, 衣服暗褐且都带补丁布纹;
 * - 驼背: 上半身前倾, 头再往前探, 读起来是 只顾着往前扑;
 * - 双臂前伸, 两眼是两块自发光的红方块.
 *
 * 这一层只管 造 与 摆姿势, 不知道场上发生了什么: 位置 / 朝向 / 该跑还是
 * 该咬 都由 scene 每帧喂进来.
 */
import * as THREE from 'three';
import { createCharacter, applySegmentSkin, CHARACTER_SIZE } from './character.js';

const SKINS = [
  { head: 0x96a577, upper: 0x4a4c3a, lower: 0x33342b },
  { head: 0x8c9d74, upper: 0x3f4436, lower: 0x2e302a },
  { head: 0xa0ab7d, upper: 0x53483a, lower: 0x38322a },
  { head: 0x87957f, upper: 0x44483c, lower: 0x35352c },
];

/* 驼背的角度: 上身 12 度, 头再往回抬 14 度, 于是眼睛仍然朝前 */
const HUNCH = 0.22;
const HEAD_LIFT = -0.26;

/*
 * 一只丧尸.
 *
 * 返回的 Group 原点是脚底, 与驾驶员完全一样, 于是 y 直接给地面高度就行.
 * userData 里留着手臂与腿的关节, 供 pose 每帧转角度.
 */
export function createZombieModel(variant = 0) {
  const root = new THREE.Group();
  root.name = 'zombie';

  const skin = SKINS[Math.abs(variant | 0) % SKINS.length];
  const body = createCharacter('enemy', {});
  applySegmentSkin(body, 'head', { color: skin.head, map: 'fabric' });
  applySegmentSkin(body, 'upper', { color: skin.upper, map: 'work' });
  applySegmentSkin(body, 'lower', { color: skin.lower, map: 'work' });

  const seg = body.userData.segments;
  seg.upper.node.rotation.x = HUNCH;
  seg.head.node.rotation.x = HEAD_LIFT;
  /* 头往前探一点, 驼背才是 扑 而不是 鞠躬 */
  seg.head.node.position.z = 0.03;

  const arms = seg.upper.arms || [];
  for (const arm of arms) arm.rotation.x = 1.42;

  /*
   * 眼睛.
   *
   * 用 MeshBasic, 不吃光: 夜里 / 阴影里也亮着两点红, 一群丧尸从暗处走过来
   * 时, 最先看见的就是这两点. 几何尺寸按头宽取, 换肤色也不会浮在脸外.
   */
  const headSize = CHARACTER_SIZE.head;
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0xff5a3c });
  const eyeGeo = new THREE.BoxGeometry(headSize.w * 0.22, headSize.h * 0.12, 0.012);
  for (const sx of [-1, 1]) {
    const eye = new THREE.Mesh(eyeGeo, eyeMat);
    eye.position.set(sx * headSize.w * 0.24, headSize.h * 0.58, headSize.d / 2 + 0.004);
    seg.head.node.add(eye);
  }

  root.add(body);
  root.userData = {
    body,
    upper: seg.upper.node,
    arms,
    legs: seg.lower.legs || [],
    head: seg.head.node,
  };
  return root;
}

/*
 * 摆姿势.
 *
 * 三段:
 * - run: 手臂前伸不摆, 腿交替迈步, 身体随步频上下颠;
 * - ride: 整个身子压低, 手臂大幅度上下抓 (撕咬), 腿夹住车顶;
 * - 其余 (含 dead): 保持站立, 只让手臂轻微晃.
 *
 * phase 由 horde 推进: 它不知道渲染, 只知道 这只丧尸走了多久.
 */
export function poseZombie(view, phase, state) {
  const u = view && view.userData;
  if (!u) return;
  const swing = Math.sin(phase);

  if (state === 'ride') {
    /*
     * 趴在车上时弯腰压下去, 但不是整个人倒下去.
     *
     * 折的是腰 (upper), 腿留在原位. 早先那版转的是整个人 (body):
     * 转动原点在脚底, 一压就变成 一个人横着浮在车顶上 的超人姿势.
     */
    u.body.position.y = -0.01;
    u.body.rotation.x = 0;
    if (u.upper) u.upper.rotation.x = 0.95 + swing * 0.05;
    if (u.arms[0]) u.arms[0].rotation.x = 1.15 + swing * 0.35;
    if (u.arms[1]) u.arms[1].rotation.x = 1.15 - swing * 0.35;
    if (u.legs[0]) u.legs[0].rotation.x = 0.22;
    if (u.legs[1]) u.legs[1].rotation.x = -0.18;
    return;
  }

  u.body.position.y = Math.abs(swing) * 0.035;
  u.body.rotation.x = 0;
  if (u.upper) u.upper.rotation.x = HUNCH;
  if (u.arms[0]) u.arms[0].rotation.x = 1.35 + swing * 0.28;
  if (u.arms[1]) u.arms[1].rotation.x = 1.35 - swing * 0.28;
  if (u.legs[0]) u.legs[0].rotation.x = swing * 0.5;
  if (u.legs[1]) u.legs[1].rotation.x = -swing * 0.5;
}
