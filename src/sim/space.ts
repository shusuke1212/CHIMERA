import { GoalBrain } from '../mind/goalBrain';
import type { Mind } from '../mind/mind';
import { PASSABILITIES, assessCell, bodyCapabilities, type Passability } from '../mind/traversal';
import type { SpeciesProfile } from '../species/profiles';
import type { World } from '../world/world';

/**
 * (C2a) 空間の推定の観察 (真の世界を使う観察側。知能には渡さない。判断・乱数・身体には影響しない)。
 * 個体の推定 (4 つの区分) を、真の地形 (体の半径で通れるか) と比べる。推定の誤りも観察対象とする。
 */
export interface SpaceSummary {
  /** 最後に数えたときの、推定の区分ごとの区画数 */
  counts: Record<Passability, number>;
  /** 通過不能と推定したが、真の地形では通れる区画 (過去の観察で一度でも) の割合 */
  falseBlockedShare: number | null;
  /** 通過可能・負荷ありと推定したが、真の地形では通れない区画の割合 */
  falsePassableShare: number | null;
  /**
   * 低い面 (目の高さより低い障害物) の長さのうち、通過不能と推定している割合 (見えるが通れない、を推定できているか)。
   * 壁の長さ方向に 0.25m ごとに、壁に重なる区画のどれかが「通過不能」なら推定できているとみなす
   */
  lowObstacleBlockedShare: number | null;
  /** 低い面の長さのうち、重なる区画がすべて「判断できない」割合 */
  lowObstacleUnknownShare: number | null;
  /** 一度でも何かの証拠が付いた区画の割合 */
  coveredShare: number;
}

export class SpaceObserver {
  readonly active: boolean;
  private readonly brain: GoalBrain | null;
  private last: SpaceSummary | null = null;
  private lastAt = -Infinity;
  private truthFree: Uint8Array | null = null;
  /** 低い面の長さ方向の標本ごとの、重なる区画 */
  private lowSamples: number[][] = [];

  constructor(
    brain: Mind,
    private readonly profile: SpeciesProfile,
  ) {
    this.brain = brain instanceof GoalBrain && brain.space ? brain : null;
    this.active = this.brain !== null;
  }

  /** 体の半径で、区画の中心に体を置けるか (真の地形) */
  private truth(world: World): Uint8Array {
    if (this.truthFree) return this.truthFree;
    const sb = this.brain!.space!;
    const f = new Uint8Array(sb.size);
    const r = this.profile.body.radius;
    for (let i = 0; i < sb.size; i++) {
      const c = sb.cellCenter(i);
      f[i] = world.inBounds(c, r) && world.isFree(c, r) ? 1 : 0;
    }
    const cs = sb.cellSize;
    for (const o of world.obstacles) {
      if (o.height >= this.profile.senses.eyeHeight) continue;
      const alongX = o.maxX - o.minX >= o.maxZ - o.minZ;
      const len = alongX ? o.maxX - o.minX : o.maxZ - o.minZ;
      for (let s = 0.125; s < len; s += 0.25) {
        const cells: number[] = [];
        for (let i = 0; i < sb.size; i++) {
          const c = sb.cellCenter(i);
          const px = alongX ? o.minX + s : c.x;
          const pz = alongX ? c.z : o.minZ + s;
          const insideLong = alongX ? Math.abs(c.x - px) < cs / 2 : Math.abs(c.z - pz) < cs / 2;
          const overlapShort = alongX ? c.z + cs / 2 > o.minZ && c.z - cs / 2 < o.maxZ : c.x + cs / 2 > o.minX && c.x - cs / 2 < o.maxX;
          if (insideLong && overlapShort) cells.push(i);
        }
        if (cells.length) this.lowSamples.push(cells);
      }
    }
    return (this.truthFree = f);
  }

  /** 数える (負荷を抑えるため、同じ時刻なら前の結果を返す。試行の終わりと画面の表示のときだけ呼ばれる) */
  measure(world: World, time: number): SpaceSummary {
    if (this.last && time === this.lastAt) return this.last;
    const sb = this.brain!.space!;
    const truth = this.truth(world);
    const cap = bodyCapabilities(this.profile, 'walk');
    const counts = Object.fromEntries(PASSABILITIES.map((p) => [p, 0])) as Record<Passability, number>;
    let blocked = 0;
    let falseBlocked = 0;
    let passable = 0;
    let falsePassable = 0;
    let covered = 0;
    const cls: Passability[] = new Array(sb.size);
    // 近くに証拠の無い区画は評価を省く (「判断できない」になり、結果は同じ)
    const near = new Uint8Array(sb.size);
    for (let i = 0; i < sb.size; i++) {
      if (!sb.touched(i)) continue;
      for (const j of sb.cellsWithin(sb.cellCenter(i), cap.radius + 0.4 + sb.cellSize)) near[j] = 1;
    }
    for (let i = 0; i < sb.size; i++) {
      if (!near[i]) {
        cls[i] = 'unknown';
        counts.unknown++;
        continue;
      }
      const a = assessCell(sb, i, time, cap);
      cls[i] = a.passability;
      counts[a.passability]++;
      if (a.reasons.length > 0) covered++;
      if (a.passability === 'blocked') {
        blocked++;
        if (truth[i]) falseBlocked++;
      } else if (a.passability === 'passable' || a.passability === 'costly') {
        passable++;
        if (!truth[i]) falsePassable++;
      }
    }
    const low = this.lowSamples;
    this.lastAt = time;
    return (this.last = {
      counts,
      falseBlockedShare: blocked > 0 ? falseBlocked / blocked : null,
      falsePassableShare: passable > 0 ? falsePassable / passable : null,
      lowObstacleBlockedShare: low.length ? low.filter((cells) => cells.some((i) => cls[i] === 'blocked')).length / low.length : null,
      lowObstacleUnknownShare: low.length ? low.filter((cells) => cells.every((i) => cls[i] === 'unknown')).length / low.length : null,
      coveredShare: covered / sb.size,
    });
  }

  summary(world: World, time: number): SpaceSummary | null {
    if (!this.active) return null;
    return this.measure(world, time);
  }

  get latest(): SpaceSummary | null {
    return this.last;
  }

  /** 画面用: 実験時間 time の値 (同じ時刻なら計算し直さない) */
  at(world: World, time: number): SpaceSummary | null {
    return this.active ? this.measure(world, time) : null;
  }
}
