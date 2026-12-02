import { add, angleTo, clamp, dist, fromAngle, scale, wrapAngle } from '../core/math';
import type { Vec2 } from '../core/types';
import type { BodyParams } from '../species/profiles';
import { pushOutCircle } from '../world/geometry';
import type { World } from '../world/world';
import { reflexSpeedLimit, type BodySense } from './reflex';

export type Gait = 'walk' | 'run';

/**
 * 心 (Mind) が身体に出せる命令。運動制御の中身 (旋回・加減速・障害物回避・衝突) は
 * このモジュールで事前実装されており、学習対象には含めない。
 * (B1) look: 見る方向 (世界座標の角度)。頭はこの方向へ、回せる範囲の中で回る。
 * 省略すると頭は正面 (体の向き) に戻る。v0.1・v0.2・R1 の知能は省略するので、頭は常に正面のまま。
 * (AF-1) move: 向き・速さ・運動方法の命令 (docs/DESIGN_AFFORDANCE.md §4.2)。座標の目標・到着・行き詰まりの判定を持たない。
 *   direction は体を向けたい向き (世界座標の角度)。speed はその向きに沿った速さ (m/s)。負なら後退 (後退の速さまで)。
 *   gait は速さの上限 (歩く・走る) を決める。回避反射 (avoid) は使わず、感覚にもとづく速さの制限反射だけが働く。
 */
export type MotorCommand =
  | { kind: 'idle'; look?: number }
  | { kind: 'goto'; target: Vec2; gait: Gait; look?: number }
  | { kind: 'turn'; direction: 1 | -1; look?: number }
  | { kind: 'move'; direction: number; speed: number; gait: Gait; look?: number };

const ARRIVE_DIST = 0.45;
const STUCK_SECONDS = 2.5;
const AVOID_OFFSETS = [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.6, -1.6];

export class Body {
  pos: Vec2;
  heading: number;
  speed = 0;
  /** 累積移動距離 */
  distance = 0;
  /** 直近ステップで動いた距離 */
  lastStepDistance = 0;
  arrived = false;
  stuck = false;
  blockedAhead = false;
  /**
   * (B0) このステップで障害物・外壁に触れた方向 (世界座標の角度)。触れていなければ null。
   * 記録するだけで、動きは変えない。
   */
  contactAngle: number | null = null;
  /**
   * (B1) 頭の向き (体の向きに対する相対角、rad)。知覚の視野はこの向き (視線) で判定する。
   * 命令に見る方向が無いときは正面 (0) に戻る。正面のままなら値は厳密に 0 で、既存の挙動は変わらない。
   */
  headAngle = 0;
  cmd: MotorCommand = { kind: 'idle' };
  /**
   * (AF-1) 速さの制限反射が使う感覚 (視覚の奥行き)。move の命令のときだけ、行動主体が知覚と同じ源から渡す。
   * 身体はこれと自分の接触の感覚だけで減速を決め、真の地形を問い合わせない。
   */
  sense: BodySense | null = null;
  /** (AF-1) 直近ステップで反射が許した速さの上限 (move 以外・証拠なしは Infinity)。観察用 */
  reflexLimit = Infinity;
  /** (AF-1) 直近ステップで、反射が命令された速さを制限したか。観察用 */
  reflexLimited = false;

  private bestDist = Infinity;
  private sinceImprove = 0;

  constructor(
    readonly params: BodyParams,
    pos: Vec2,
    heading: number,
  ) {
    this.pos = pos;
    this.heading = heading;
  }

  get radius(): number {
    return this.params.radius;
  }

  /** (B1) 視線の向き (世界座標の角度) = 体の向き + 頭の向き */
  get gaze(): number {
    return this.headAngle === 0 ? this.heading : wrapAngle(this.heading + this.headAngle);
  }

  get gait(): Gait | null {
    return this.cmd.kind === 'goto' || this.cmd.kind === 'move' ? this.cmd.gait : null;
  }

  command(cmd: MotorCommand): void {
    const prev = this.cmd;
    const same =
      prev.kind === cmd.kind &&
      (cmd.kind !== 'goto' || (prev.kind === 'goto' && dist(prev.target, cmd.target) < 0.3));
    this.cmd = cmd;
    if (!same) {
      this.arrived = false;
      this.stuck = false;
      this.bestDist = Infinity;
      this.sinceImprove = 0;
    }
  }

  step(dt: number, world: World): void {
    const before = this.pos;
    const p = this.params;
    this.blockedAhead = false;
    this.reflexLimit = Infinity;
    this.reflexLimited = false;

    switch (this.cmd.kind) {
      case 'idle':
        this.speed = this.slowDown(dt);
        break;
      case 'turn':
        this.heading = wrapAngle(this.heading + this.cmd.direction * p.turnRate * dt);
        this.speed = this.slowDown(dt);
        break;
      case 'move':
        this.stepMove(dt);
        break;
      case 'goto': {
        const d = dist(this.pos, this.cmd.target);
        if (d < ARRIVE_DIST) {
          this.arrived = true;
          this.speed = Math.max(0, this.speed - p.accel * dt);
          break;
        }
        const desired = this.avoid(angleTo(this.pos, this.cmd.target), world, Math.min(d, 2));
        const dh = wrapAngle(desired - this.heading);
        this.heading = wrapAngle(this.heading + clamp(dh, -p.turnRate * dt, p.turnRate * dt));
        const max = this.cmd.gait === 'run' ? p.runSpeed : p.walkSpeed;
        const facing = Math.cos(dh);
        const target = max * (facing > 0 ? Math.max(0.15, facing) : 0.1);
        const ds = clamp(target - this.speed, -p.accel * dt, p.accel * dt);
        this.speed += ds;

        // 進捗が止まったら stuck を立てる (行動選択側が選択肢を打ち切る手がかり)
        if (d < this.bestDist - 0.2) {
          this.bestDist = d;
          this.sinceImprove = 0;
        } else {
          this.sinceImprove += dt;
          if (this.sinceImprove > STUCK_SECONDS) this.stuck = true;
        }
        break;
      }
    }

    this.contactAngle = null;
    if (this.speed !== 0) {
      const wanted = add(this.pos, scale(fromAngle(this.heading), this.speed * dt));
      let next = wanted;
      for (const o of world.obstacles) {
        const pushed = pushOutCircle(next, this.radius, o);
        if (pushed) next = pushed;
      }
      this.pos = world.clampToBounds(next, this.radius);
      // 押し戻された方向の逆が、触れた面の方向
      const dx = wanted.x - this.pos.x;
      const dz = wanted.z - this.pos.z;
      if (dx * dx + dz * dz > 1e-10) this.contactAngle = Math.atan2(dz, dx);
    }
    this.lastStepDistance = dist(before, this.pos);
    this.distance += this.lastStepDistance;
    this.stepHead(dt);
  }

  /** 止まる向きへ減速する (後退中なら 0 へ向けて増やす)。前進だけの既存の命令では従来の式と同じ値になる */
  private slowDown(dt: number): number {
    const a = this.params.accel * dt;
    return this.speed >= 0 ? Math.max(0, this.speed - a) : Math.min(0, this.speed + a);
  }

  /**
   * (AF-1) move の実行。体を命令の向きへ旋回の速さの範囲で回し、命令の速さへ加速度の範囲で近づける。
   * - 向きが大きくずれているうちは、ずれの cos に比例して速さを抑える (横や後ろへ進まない。真後ろなら止まって回る)
   * - 速さの上限は運動方法 (歩く・走る) と後退の速さ
   * - 反射は、動く向きの感覚 (奥行き・接触) から止まりきれない速さを減らすだけで、向きは変えない
   */
  private stepMove(dt: number): void {
    const c = this.cmd as Extract<MotorCommand, { kind: 'move' }>;
    const p = this.params;
    const dh = wrapAngle(c.direction - this.heading);
    this.heading = wrapAngle(this.heading + clamp(dh, -p.turnRate * dt, p.turnRate * dt));
    const max = c.gait === 'run' ? p.runSpeed : p.walkSpeed;
    let target = clamp(c.speed, -p.backSpeed, max) * Math.max(0, Math.cos(wrapAngle(c.direction - this.heading)));
    if (target !== 0) {
      const limit = reflexSpeedLimit({
        motionAngle: target > 0 ? this.heading : this.heading + Math.PI,
        radius: this.radius,
        accel: p.accel,
        latency: dt,
        stepHeight: p.stepHeight,
        sense: this.sense,
        contactAngle: this.contactAngle,
      });
      this.reflexLimit = limit;
      if (Math.abs(target) > limit) {
        target = Math.sign(target) * limit;
        this.reflexLimited = true;
      }
    }
    this.speed += clamp(target - this.speed, -p.accel * dt, p.accel * dt);
  }

  /**
   * (B1) 頭を見る方向へ回す。回せる範囲を超える方向は範囲の端まで (体ごと回るかは心が決める)。
   * 体が回っても頭の相対角はそのままなので、視線は体と一緒に動き、次のステップで見る方向へ戻される。
   * 頭を回すことにエネルギーの消費は無い (体のその場での旋回も同じく消費しない)。
   */
  private stepHead(dt: number): void {
    const p = this.params;
    const look = this.cmd.look;
    const want = look === undefined ? 0 : clamp(wrapAngle(look - this.heading), -p.headRange, p.headRange);
    if (want === this.headAngle) return;
    const d = want - this.headAngle;
    const max = p.headTurnRate * dt;
    this.headAngle = Math.abs(d) <= max ? want : this.headAngle + Math.sign(d) * max;
  }

  /** 目標方向が塞がっていれば、近い角度で通れる方向を探す (ひげセンサー式の回避)。 */
  private avoid(desired: number, world: World, look: number): number {
    for (const off of AVOID_OFFSETS) {
      const a = desired + off;
      if (this.clear(a, world, look)) {
        if (off !== 0) this.blockedAhead = true;
        return a;
      }
    }
    this.blockedAhead = true;
    return desired;
  }

  private clear(angle: number, world: World, look: number): boolean {
    const f = fromAngle(angle);
    const side = scale(fromAngle(angle + Math.PI / 2), this.radius);
    const end = add(this.pos, scale(f, look + this.radius));
    if (!world.inBounds(end, this.radius * 0.5)) return false;
    return (
      world.lineOfSight(add(this.pos, side), add(end, side)) &&
      world.lineOfSight(add(this.pos, scale(side, -1)), add(end, scale(side, -1)))
    );
  }
}
