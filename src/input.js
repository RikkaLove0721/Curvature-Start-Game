/* @file src/input.js | 输入采集 | 见 .agents/MAP.md */
/* 引擎键位表与建造器共用一份, 见 power.js */
import { engineKeyCodes } from './power.js';

export class Input {
  constructor() {
    this.keys = new Set();
    this._lookDX = 0;
    this._lookDY = 0;
    this._lookHeld = false;

    addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));

    addEventListener('blur', () => {
      this.keys.clear();
      this._lookHeld = false;
    });

    /*
     * 鼠标只做一件事: 右键拖动环视.
     *
     * 环视用拖动而不是指针锁定: 指针锁定会弹浏览器提示, 在本地文件下还容易被拦,
     * 而拖动不需要任何权限.
     *
     * 左键开火 已经取消. 它原本等价于 引擎1 的 Shift, 于是同一个键位有两份来源,
     * 玩家在车库里看到的接线图 (只有 Shift/数字) 与实际能开火的方式对不上;
     * 更麻烦的是 左键在建造界面上是 选中/放置, 两个模式里同一个键的意思相反.
     * 现在开火只有一条路: 按这门炮挂的那台引擎的键.
     */
    addEventListener('contextmenu', (e) => e.preventDefault());
    addEventListener('mousedown', (e) => {
      if (e.button === 2) {
        this._lookHeld = true;
        e.preventDefault();
      }
    });
    addEventListener('mouseup', (e) => {
      if (e.button === 2) this._lookHeld = false;
    });
    addEventListener('mousemove', (e) => {
      if (!this._lookHeld) return;
      this._lookDX += e.movementX || 0;
      this._lookDY += e.movementY || 0;
    });
  }

  /* 建造模式时 R 归建造器旋转零件 */
  setBuildMode(on) {
    this._buildMode = !!on;
  }

  has(...codes) {
    return codes.some((c) => this.keys.has(c));
  }

  /*
   * 清空所有按下的键.
   *
   * 临时菜单打开时必须调一次: 玩家按着 W 的时候按 Esc, 物理停了,
   * 但 keys 里那个 W 还在 —— 继续游戏的第一帧车就自己冲出去.
   * 松手事件是收不到的 (焦点在菜单按钮上), 所以只能主动清.
   */
  forgetKeys() {
    this.keys.clear();
    this._lookHeld = false;
  }

  /* steer 为正表示车头向屏幕右转, throttle 为正表示前进 */
  state() {
    const right = this.has('KeyD', 'ArrowRight');
    const left = this.has('KeyA', 'ArrowLeft');
    const fwd = this.has('KeyW', 'ArrowUp');
    const back = this.has('KeyS', 'ArrowDown');
    /*
     * 引擎键组.
     *
     * 下标就是引擎在车上的顺序: 0 = Shift, 1 = 1, 2 = 2 … 9 = 9.
     * 按 哪个键 由 power.engineKeyCodes 决定, 这里只负责把 按没按 采下来 ——
     * 键位表与引擎表必须来自同一处, 否则 改了按键映射 会出现
     * "面板上写着 3, 实际要按 4" 这种没人查得出来的错.
     */
    const engineKeys = engineKeyCodes().map((code) => this.has(code));
    return {
      steer: (right ? 1 : 0) - (left ? 1 : 0),
      throttle: (fwd ? 1 : 0) - (back ? 1 : 0),
      brake: this.has('Space'),
      /*
       * 开火不再是一个 整车共用 的布尔.
       *
       * 每一门炮问自己的引擎键 (见 weapons.js 的 triggered),
       * 于是 引擎1 (Shift) 到底管哪几门炮, 由车库里的接线图说了算,
       * 不再有 鼠标左键 这条暗线.
       */
      engines: engineKeys,
      /*
       * 曲率启动. 用的是 按住才维持 的语义, 所以这里只是一个布尔.
       * 选 Q 的理由: 它离 WASD 足够近, 又不在左手的常用位上 ——
       * 曲率态里炮闩会锁死, 两个键位重叠的话玩家会一边按 Q 一边扣扳机,
       * 然后把 我的炮怎么不响 当成 BUG.
       */
      curve: this.has('KeyQ'),
    };
  }

  /*
   * 弹种不再是切出来的, 而是装出来的: 车库里装哪种炮, 场上就打哪种弹.
   * 于是这里没有任何切换状态需要维护.
   */

  /*
   * 取出这一帧累积的鼠标位移并清零.
   * active 为真表示右键仍按着, 松手后由渲染层把视角拉回正前方.
   */
  look() {
    const out = { x: this._lookDX, y: this._lookDY, active: this._lookHeld };
    this._lookDX = 0;
    this._lookDY = 0;
    return out;
  }
}
