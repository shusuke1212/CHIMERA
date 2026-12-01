import { add, angleTo, clamp, dist, fromAngle, scale, wrapAngle } from '../core/math';
import type { Vec2 } from '../core/types';
import type { BodyParams } from '../species/profiles';
import { pushOutCircle } from '../world/geometry';
import type { World } from '../world/world';

export type Gait = 'walk' | 'run';

/**
 * 心 (Mind) が身体に出せる命令。運動制御の中身 (旋回・加減速・障害物回避・衝突) は
 * このモジュールで事前実装されており、学習対象には含めない。
 * (B1) look: 見る方向 (世界座標の角度)。頭はこの方向へ、回せる範囲の中で回る。
 * 省略すると頭は正面 (体の向き) に戻る。v0.1・v0.2・R1 の知能は省略するので、頭は常に正面のまま。
 */
export type MotorCommand =
  | { kind: 'idle'; look?: number }
  | { kind: 'goto'; target: Vec2; gait: Gait; look?: number }
  | { kind: 'turn'; direction: 1 | -1; look?: number };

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
    return this.cmd.kind === 'goto' ? this.cmd.gait : null;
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

    switch (this.cmd.kind) {
      case 'idle':
        this.speed = Math.max(0, this.speed - p.accel * dt);
        break;
      case 'turn':
        this.heading = wrapAngle(this.heading + this.cmd.direction * p.turnRate * dt);
        this.speed = Math.max(0, this.speed - p.accel * dt);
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
    if (this.speed > 0) {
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
