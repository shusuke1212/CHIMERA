import { clamp, v } from '../core/math';
import type { Rng } from '../core/rng';
import type { AABB, FoodItem, Landmark, Vec2 } from '../core/types';
import { circleOverlapsAABB, segmentIntersectsAABB } from './geometry';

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

  /** a から b が見通せるか。v0.1 では障害物はすべて視線を遮る。 */
  lineOfSight(a: Vec2, b: Vec2): boolean {
    return !this.cfg.obstacles.some((o) => segmentIntersectsAABB(a, b, o));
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
