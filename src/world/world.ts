import { clamp, v } from '../core/math';
import type { Rng } from '../core/rng';
import type { AABB, FoodItem, Landmark, Vec2 } from '../core/types';
import { circleOverlapsAABB, segmentAABBInterval, segmentIntersectsAABB } from './geometry';

/** (B0) 視線の判定で物体を置く高さ (m)。ターゲット (半径 0.18m の球) の中心付近 */
export const TARGET_HEIGHT = 0.2;

export interface FoodPatch {
  center: Vec2;
  radius: number;
}

export interface FoodConfig {
  count: number;
  energy: number;
  /** 食べられてから再出現するまでの秒数 */
  respawnDelay: number;
  /** 指定すると餌はこのパッチ内にのみ出現する。未指定なら空いている場所にランダム。 */
  patches?: FoodPatch[];
}

export interface WorldConfig {
  width: number;
  depth: number;
  obstacles: AABB[];
  landmarks: Landmark[];
  food: FoodConfig;
}

/** 実験施設 (アリーナ)。座標は中心原点、x ∈ [-width/2, width/2], z ∈ [-depth/2, depth/2]。 */
export class World {
  readonly halfW: number;
  readonly halfD: number;
  time = 0;
  readonly food: FoodItem[] = [];

  constructor(
    readonly cfg: WorldConfig,
    private readonly rng: Rng,
  ) {
    this.halfW = cfg.width / 2;
    this.halfD = cfg.depth / 2;
    for (let i = 0; i < cfg.food.count; i++) {
      this.food.push({ id: i, pos: this.spawnFoodPos(), energy: cfg.food.energy, active: true, respawnAt: 0 });
    }
  }

  get obstacles(): readonly AABB[] {
    return this.cfg.obstacles;
  }

  get landmarks(): readonly Landmark[] {
    return this.cfg.landmarks;
  }

  inBounds(p: Vec2, r = 0): boolean {
    return p.x - r >= -this.halfW && p.x + r <= this.halfW && p.z - r >= -this.halfD && p.z + r <= this.halfD;
  }

  clampToBounds(p: Vec2, r: number): Vec2 {
    return v(clamp(p.x, -this.halfW + r, this.halfW - r), clamp(p.z, -this.halfD + r, this.halfD - r));
  }

  isFree(p: Vec2, r: number): boolean {
    return this.inBounds(p, r) && !this.cfg.obstacles.some((o) => circleOverlapsAABB(p, r, o));
  }

  /**
   * a から b へ障害物に当たらずに一直線に行けるか (高さによらず、すべての障害物が遮る)。
   * 身体の移動・回避が使う。v0.1 では視線の判定もこれだった。
   */
  lineOfSight(a: Vec2, b: Vec2): boolean {
    return !this.cfg.obstacles.some((o) => segmentIntersectsAABB(a, b, o));
  }

  /**
   * (B0) 目の高さ eyeHeight から、点 b (高さ targetHeight) が見えるか。
   * 目から b への視線が障害物の上を越えるなら遮られない。障害物の手前・奥で視線の高さが変わるので、
   * 低い壁の真後ろには死角ができ、近づくと見えるようになる。
   * 物体はすべて高さ targetHeight の 1 点として扱う (既定 0.2m = ターゲットの中心付近。物体ごとの高さはまだ扱わない)。
   * 今ある障害物 (1.5m 以上) はどの種の目の高さよりも高いので、既存の施設では lineOfSight と同じ結果になる。
   */
  visibleFrom(a: Vec2, eyeHeight: number, b: Vec2, targetHeight = TARGET_HEIGHT): boolean {
    for (const o of this.cfg.obstacles) {
      const iv = segmentAABBInterval(a, b, o);
      if (!iv) continue;
      // 視線の高さ h(t) = eye + (target − eye) × t。障害物の区間の中で最も低い所で比べる
      const hIn = eyeHeight + (targetHeight - eyeHeight) * iv[0];
      const hOut = eyeHeight + (targetHeight - eyeHeight) * iv[1];
      if (o.height > Math.min(hIn, hOut)) return false;
    }
    return true;
  }

  /**
   * (B0) origin から angle 方向に、最初に当たる障害物の面 (または外壁) までの距離と、その面の高さ (外壁は null)。
   * 知覚の「奥行き」に使う。高さによらず、最初に当たる面を返す。
   */
  firstSurface(origin: Vec2, angle: number, maxDist: number): { distance: number; height: number | null } {
    const end = v(origin.x + Math.cos(angle) * maxDist, origin.z + Math.sin(angle) * maxDist);
    let best = 1;
    let height: number | null = null;
    let hitWall = false;
    for (const o of this.cfg.obstacles) {
      const iv = segmentAABBInterval(origin, end, o);
      if (iv && iv[0] < best) {
        best = iv[0];
        height = o.height;
      }
    }
    // 外壁
    const dx = end.x - origin.x;
    const dz = end.z - origin.z;
    for (const [o, d, lo, hi] of [
      [origin.x, dx, -this.halfW, this.halfW],
      [origin.z, dz, -this.halfD, this.halfD],
    ] as const) {
      if (Math.abs(d) < 1e-12) continue;
      const t = d > 0 ? (hi - o) / d : (lo - o) / d;
      if (t >= 0 && t < best) {
        best = t;
        hitWall = true;
      }
    }
    if (hitWall && best < 1) height = null;
    return { distance: best * maxDist, height: best < 1 ? height : null };
  }

  /**
   * (B0) 描画用: origin から angle 方向の光線上で、目の高さ eyeHeight から見える区間 [始まり, 終わり] の一覧 (m)。
   * 低い障害物の真後ろには死角があり、その先でまた見えるので、見える範囲は途切れることがある。
   * 見え方が切り替わりうる距離 (障害物の出入り口・死角の終わり・外壁) を計算で求め、
   * その間の区間ごとに知覚と同じ判定 (inBounds と visibleFrom) で見えるかを調べる。
   * したがって区間の境目を除き、知覚の判定と一致する。
   */
  visibleIntervals(origin: Vec2, angle: number, maxDist: number, eyeHeight: number): [number, number][] {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const at = (d: number) => v(origin.x + cos * d, origin.z + sin * d);
    const end = at(maxDist);
    const cuts = [0, maxDist];
    const dt = TARGET_HEIGHT - eyeHeight;
    for (const o of this.cfg.obstacles) {
      const iv = segmentAABBInterval(origin, end, o);
      if (!iv) continue;
      for (const t of iv) {
        const s = t * maxDist;
        cuts.push(s);
        // 視線の高さ eye + dt × s / L が障害物の高さに等しくなる距離 L (死角の始まり・終わり)
        const dh = o.height - eyeHeight;
        if (Math.abs(dh) > 1e-12) cuts.push((dt * s) / dh);
      }
    }
    // 外壁 (施設の外は描かない)
    for (const [o0, d, lo, hi] of [
      [origin.x, cos, -this.halfW, this.halfW],
      [origin.z, sin, -this.halfD, this.halfD],
    ] as const) {
      if (Math.abs(d) < 1e-12) continue;
      cuts.push((lo - o0) / d, (hi - o0) / d);
    }
    const ds = cuts.filter((c) => c >= 0 && c <= maxDist).sort((a, b) => a - b);
    const out: [number, number][] = [];
    for (let i = 0; i + 1 < ds.length; i++) {
      const a = ds[i];
      const b = ds[i + 1];
      if (b - a < 1e-9) continue;
      const m = at((a + b) / 2);
      if (!(this.inBounds(m) && this.visibleFrom(origin, eyeHeight, m))) continue;
      const last = out[out.length - 1];
      if (last && a - last[1] < 1e-9) last[1] = b;
      else out.push([a, b]);
    }
    return out;
  }

  /** origin から angle 方向に、障害物か壁に当たるまでの距離 (最大 maxDist)。描画用の補助。 */
  rayDistance(origin: Vec2, angle: number, maxDist: number): number {
    const at = (d: number) => v(origin.x + Math.cos(angle) * d, origin.z + Math.sin(angle) * d);
    const ok = (d: number) => this.inBounds(at(d)) && this.lineOfSight(origin, at(d));
    if (ok(maxDist)) return maxDist;
    let lo = 0;
    let hi = maxDist;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      if (ok(mid)) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  randomFreePoint(r: number): Vec2 {
    for (let i = 0; i < 500; i++) {
      const p = v(this.rng.range(-this.halfW + r, this.halfW - r), this.rng.range(-this.halfD + r, this.halfD - r));
      if (this.isFree(p, r)) return p;
    }
    return v(0, 0);
  }

  activeFood(): FoodItem[] {
    return this.food.filter((f) => f.active);
  }

  consume(f: FoodItem): number {
    if (!f.active) return 0;
    f.active = false;
    f.respawnAt = this.time + this.cfg.food.respawnDelay;
    return f.energy;
  }

  step(dt: number): void {
    this.time += dt;
    for (const f of this.food) {
      if (!f.active && this.time >= f.respawnAt) {
        f.pos = this.spawnFoodPos();
        f.active = true;
      }
    }
  }

  private spawnFoodPos(): Vec2 {
    const patches = this.cfg.food.patches;
    if (!patches || patches.length === 0) return this.randomFreePoint(0.4);
    for (let i = 0; i < 200; i++) {
      const patch = patches[this.rng.int(patches.length)];
      const a = this.rng.range(0, Math.PI * 2);
      const r = Math.sqrt(this.rng.next()) * patch.radius;
      const p = v(patch.center.x + Math.cos(a) * r, patch.center.z + Math.sin(a) * r);
      if (this.isFree(p, 0.4)) return p;
    }
    return this.randomFreePoint(0.4);
  }
}
