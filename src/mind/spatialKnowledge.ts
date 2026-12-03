import type { Vec2 } from '../core/types';
import type { GroundView, Percept, SeenKind } from './perception';

/**
 * (B1) 空間の知識 (研究用モデルのみ。docs/DESIGN_BODY.md §2.3)。
 *
 * 「現在見えているか」(その瞬間の知覚。保存しない) と、ここで保存する
 * 「最後に見た時刻」「情報の確かさ」を区別する。
 * - 区画ごと: 最後に見た時刻・確かさ・見た回数
 * - 物体ごと: 最後に見た時刻・推定位置・推定の誤差
 *
 * 確かさは当面の単純な式 (見た距離と経過時間)。視線の価値が使う「不確かさ」は
 * uncertainty() の 1 つの関数にまとめてあり、確かさのモデルを差し替えても視線の仕組みはそのまま使える。
 *
 * 物体の区別は、今の作業記憶と同じく知覚に渡される番号 (世界側の ID) を使う。
 * 個体が特徴・位置・観察の連続性から同一性を推定する仕組みは未実装 (将来の検討事項、§2.3 の注意)。
 */
export interface ObjectRecord {
  id: string;
  kind: SeenKind;
  lastSeen: number;
  pos: Vec2;
  /** 推定位置の誤差の見込み (m)。見た距離から決まる */
  error: number;
}

/** 視線の先にあったが手前の面に遮られた区画の確かさ (「ここからは見えない」ことは分かる) */
export const HIDDEN_CERTAINTY = 0.5;
/** 確かさが薄れる時定数 (秒)。仮置き */
export const CERTAINTY_TAU = 30;

export class SpatialKnowledge {
  readonly cols: number;
  readonly rows: number;
  readonly lastSeen: Float64Array;
  readonly certainty: Float32Array;
  readonly count: Uint16Array;
  readonly objects = new Map<string, ObjectRecord>();
  private readonly ox: number;
  private readonly oz: number;

  constructor(
    width: number,
    depth: number,
    private readonly visionRange: number,
    private readonly noise: number,
    readonly cellSize = 1,
  ) {
    this.cols = Math.ceil(width / cellSize);
    this.rows = Math.ceil(depth / cellSize);
    this.ox = -width / 2;
    this.oz = -depth / 2;
    const n = this.cols * this.rows;
    this.lastSeen = new Float64Array(n).fill(-Infinity);
    this.certainty = new Float32Array(n);
    this.count = new Uint16Array(n);
  }

  /** (dev.20) 使っているメモリ (バイト。観察用) */
  memoryBytes(): number {
    return this.lastSeen.byteLength + this.certainty.byteLength + this.count.byteLength;
  }

  cellCenter(i: number): Vec2 {
    const c = i % this.cols;
    const r = Math.floor(i / this.cols);
    return { x: this.ox + (c + 0.5) * this.cellSize, z: this.oz + (r + 0.5) * this.cellSize };
  }

  /** 知覚から更新する。keep: 作業記憶に残っている物体 (忘れた物体の記録は消す) */
  observe(p: Percept, keep: (id: string) => boolean): void {
    if (p.ground) this.observeGround(p.ground, p.time);
    for (const o of p.visible) {
      this.objects.set(o.id, { id: o.id, kind: o.kind, lastSeen: p.time, pos: o.pos, error: this.noise * (0.3 + o.distance / this.visionRange) });
    }
    for (const id of this.objects.keys()) if (!keep(id)) this.objects.delete(id);
  }

  private observeGround(g: GroundView, time: number): void {
    for (let k = 0; k < g.cells.length; k++) {
      const i = g.cells[k];
      // 近くで見たほど確かさが高い (視認距離の端で 0.5)
      const c = g.visible[k] ? 1 - (0.5 * g.distances[k]) / this.visionRange : HIDDEN_CERTAINTY;
      const now = this.currentCertainty(i, time);
      if (c >= now) {
        this.certainty[i] = c;
        this.lastSeen[i] = time;
      }
      if (g.visible[k] && this.count[i] < 65535) this.count[i]++;
    }
  }

  /** 経過時間で薄れた今の確かさ (0〜1) */
  currentCertainty(i: number, time: number): number {
    const t = this.lastSeen[i];
    if (t === -Infinity) return 0;
    return this.certainty[i] * Math.exp(-(time - t) / CERTAINTY_TAU);
  }

  /** 視線の価値が使う不確かさ (0〜1)。見たことのない区画は 1 */
  uncertainty(i: number, time: number): number {
    return 1 - this.currentCertainty(i, time);
  }

  /** 一度でも見た区画の割合 */
  seenShare(): number {
    let n = 0;
    for (const c of this.count) if (c > 0) n++;
    return n / this.count.length;
  }
}
