import { add, dist, fromAngle, scale } from '../core/math';
import type { Rng } from '../core/rng';
import type { Vec2 } from '../core/types';
import type { Percept, SeenKind } from './perception';

export interface WorkingMemoryEntry {
  id: string;
  kind: SeenKind;
  pos: Vec2;
  lastSeen: number;
}

export type EpisodeType = 'ate' | 'food-missing' | 'site-empty';

export interface Episode {
  time: number;
  type: EpisodeType;
  pos: Vec2;
}

/** 試行をまたいで持ち越せる長期記憶 */
export interface LongTermSnapshot {
  cellSize: number;
  cols: number;
  rows: number;
  foodValue: number[];
}

const FOOD_VALUE_TAU = 600;
const MAX_EPISODES = 500;

/**
 * 記憶モジュール。
 * - 作業記憶: 最近見た物体の位置。一定時間で忘れる。「あるはずの場所に無い」と消す。
 * - 空間記憶 (グリッド): 滞在時間 (新規性の計算用) と餌を得た場所の価値。
 * - エピソード: 研究用ログ。
 */
export class Memory {
  readonly working = new Map<string, WorkingMemoryEntry>();
  readonly cols: number;
  readonly rows: number;
  readonly visits: Float32Array;
  readonly foodValue: Float32Array;
  readonly episodes: Episode[] = [];
  /** これまでに記録したエピソードの総数 (episodes は古いものから捨てられる) */
  episodeTotal = 0;
  private readonly ox: number;
  private readonly oz: number;

  constructor(
    width: number,
    depth: number,
    private readonly retention: number,
    readonly cellSize = 1,
  ) {
    this.cols = Math.ceil(width / cellSize);
    this.rows = Math.ceil(depth / cellSize);
    this.ox = -width / 2;
    this.oz = -depth / 2;
    this.visits = new Float32Array(this.cols * this.rows);
    this.foodValue = new Float32Array(this.cols * this.rows);
  }

  cellIndex(p: Vec2): number {
    const c = Math.min(this.cols - 1, Math.max(0, Math.floor((p.x - this.ox) / this.cellSize)));
    const r = Math.min(this.rows - 1, Math.max(0, Math.floor((p.z - this.oz) / this.cellSize)));
    return r * this.cols + c;
  }

  cellCenter(i: number): Vec2 {
    const c = i % this.cols;
    const r = Math.floor(i / this.cols);
    return { x: this.ox + (c + 0.5) * this.cellSize, z: this.oz + (r + 0.5) * this.cellSize };
  }

  /** @param canSee 位置が今まさに視野内にあるか (予測と観測の照合用) */
  observe(percept: Percept, canSee: (p: Vec2) => boolean): void {
    const seen = new Set<string>();
    for (const o of percept.visible) {
      seen.add(o.id);
      this.working.set(o.id, { id: o.id, kind: o.kind, pos: o.pos, lastSeen: percept.time });
    }
    for (const [id, e] of this.working) {
      if (percept.time - e.lastSeen > this.retention) {
        this.working.delete(id);
      } else if (e.kind === 'food' && !seen.has(id) && canSee(e.pos)) {
        // 予測誤差: 覚えていた餌が見えるはずの場所に無い
        this.working.delete(id);
        this.addEpisode({ time: percept.time, type: 'food-missing', pos: e.pos });
      }
    }
    this.visits[this.cellIndex(percept.pos)] += percept.dt;
    const k = Math.exp(-percept.dt / FOOD_VALUE_TAU);
    for (let i = 0; i < this.foodValue.length; i++) this.foodValue[i] *= k;
  }

  recordFood(pos: Vec2, time: number): void {
    this.foodValue[this.cellIndex(pos)] += 1;
    this.addEpisode({ time, type: 'ate', pos });
  }

  /** 行ってみたが何も無かった場所の価値を下げる */
  devalueSite(pos: Vec2, time: number): void {
    this.foodValue[this.cellIndex(pos)] *= 0.4;
    this.addEpisode({ time, type: 'site-empty', pos });
  }

  forget(id: string): void {
    this.working.delete(id);
  }

  nearestRememberedFood(pos: Vec2): WorkingMemoryEntry | null {
    let best: WorkingMemoryEntry | null = null;
    let bd = Infinity;
    for (const e of this.working.values()) {
      if (e.kind !== 'food') continue;
      const d = dist(pos, e.pos);
      if (d < bd) {
        bd = d;
        best = e;
      }
    }
    return best;
  }

  /** 餌を得た実績のある場所のうち、価値と近さのバランスが最も良いもの */
  bestFoodSite(pos: Vec2, minValue = 0.3): { pos: Vec2; value: number } | null {
    let best = -1;
    let score = 0;
    for (let i = 0; i < this.foodValue.length; i++) {
      const val = this.foodValue[i];
      if (val < minValue) continue;
      const c = this.cellCenter(i);
      if (dist(c, pos) < 1.5) continue;
      const s = val / (1 + 0.05 * dist(c, pos));
      if (s > score) {
        score = s;
        best = i;
      }
    }
    return best < 0 ? null : { pos: this.cellCenter(best), value: this.foodValue[best] };
  }

  novelty(p: Vec2): number {
    return 1 / (1 + this.visits[this.cellIndex(p)]);
  }

  /**
   * 新規性が高い移動先を候補からサンプリングして選ぶ (好奇心駆動の探索)
   * @param useNovelty 研究用の比較条件。false なら探索履歴 (新規性) を使わない。乱数の消費は同じ
   */
  novelTarget(pos: Vec2, heading: number, rng: Rng, isFree: (p: Vec2) => boolean, radius = 8, useNovelty = true): Vec2 {
    let best = add(pos, scale(fromAngle(heading), 2));
    let bestScore = -Infinity;
    for (let i = 0; i < 16; i++) {
      const a = heading + rng.range(-Math.PI, Math.PI);
      const p = add(pos, scale(fromAngle(a), rng.range(2.5, radius)));
      if (!isFree(p)) continue;
      const forward = Math.cos(a - heading);
      const s = (useNovelty ? this.novelty(p) : 0) + 0.15 * forward + rng.range(0, 0.05);
      if (s > bestScore) {
        bestScore = s;
        best = p;
      }
    }
    return best;
  }

  coverage(): number {
    let n = 0;
    for (const x of this.visits) if (x > 0) n++;
    return n / this.visits.length;
  }

  exportLongTerm(): LongTermSnapshot {
    return { cellSize: this.cellSize, cols: this.cols, rows: this.rows, foodValue: Array.from(this.foodValue) };
  }

  importLongTerm(s: LongTermSnapshot): void {
    if (s.cols !== this.cols || s.rows !== this.rows || s.cellSize !== this.cellSize) return;
    this.foodValue.set(s.foodValue);
  }

  private addEpisode(e: Episode): void {
    this.episodes.push(e);
    this.episodeTotal++;
    if (this.episodes.length > MAX_EPISODES) this.episodes.shift();
  }
}
