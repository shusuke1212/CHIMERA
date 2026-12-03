import { wrapAngle } from '../core/math';
import type { Vec2 } from '../core/types';
import type { SpatialKnowledge } from './spatialKnowledge';

/**
 * (B1) 注意: どこを見るか (研究用モデルのみ。docs/DESIGN_BODY.md §2.2)。
 *
 * 頭の回せる範囲を十数方向に区切り、方向ごとに 1 つの式で比べる。
 *   見る価値(方向) = 好奇心 × 不確かさ(方向)
 *                  + 空腹 × 食べ物の期待(方向)        … 記憶 (目撃した位置・食べた場所の価値) から
 *                  + 移動の速さ × 進行方向であること
 *   合計 = 見る価値 − 向きを変える負担(角度)
 * 頭の範囲を超える方向は候補に入れない (体ごと回る負担は、ここでは「選べない」として扱う。
 * 体ごと回って見るのは、行動選択の「見回す」が担う)。
 *
 * - 継続性: 視線を移してから最低注視時間は切り替えない。その後は、他の方向の合計が
 *   今の方向を一定の幅以上上回ったときだけ切り替える。
 * - 離れる理由: 見ている方向は不確かさが下がるので価値が自然に落ち、別の方向へ移る (規則ではない)。
 * - 乱数を使わない。種による違いはパラメータ (視野角・視認距離・頭の範囲) からだけ生じる。
 */
export const ATTENTION = {
  /** 候補の方向の数 (頭の範囲を等分) */
  directions: 13,
  /** 最低注視時間 (秒) */
  minDwell: 0.4,
  /** 切り替えに必要な差 */
  switchMargin: 0.08,
  /** 向きを変える負担 (π rad 回すときの値) */
  turnCost: 0.25,
  /** 評価する間隔 (秒) */
  evaluateEvery: 0.1,
};

/** 1 方向の評価。値はすべて表示・記録用 */
export interface GazeCandidate {
  /** 体の向きに対する相対角 (rad) */
  rel: number;
  uncertainty: number;
  food: number;
  motion: number;
  turn: number;
  total: number;
}

export interface AttentionInput {
  time: number;
  pos: Vec2;
  /** 体の向き */
  heading: number;
  /** 今の頭の向き (相対角) */
  head: number;
  curiosity: number;
  hunger: number;
  /** 0〜1。体の速さ ÷ 走る速さ */
  speed01: number;
  /** 食べ物が期待できる場所と重み (記憶から) */
  foodCues: { pos: Vec2; weight: number }[];
}

export interface AttentionParams {
  fov: number;
  range: number;
  headRange: number;
}

/**
 * 視野の中心ほど重く数える (周辺は粗く見える)。視野の外は 0。
 * cosRel: 視線方向との角度の余弦、cosHalf: 視野角の半分の余弦。中心で 1、視野の端で 0
 */
function weight(cosRel: number, cosHalf: number): number {
  return cosRel <= cosHalf ? 0 : (cosRel - cosHalf) / (1 - cosHalf);
}

export class Attention {
  /** 見ている方向 (世界座標) */
  target: number | null = null;
  /** 見ている方向を決めた時刻 */
  since = 0;
  /** 視線を切り替えた回数 */
  switches = 0;
  last: GazeCandidate[] = [];
  private nextEval = 0;
  /**
   * (afr dev.21) 不確かさの源を差し替える。指定があれば、空間の知識 (1m) の代わりに、この関数が返す区画の方向と値を使う
   * (afr は自分の情報の予測と同じ記憶・同じ見込みを渡す。docs/DESIGN_AFR.md §18)。他のモデルでは null で、挙動は変わらない
   */
  fieldSource: ((x: AttentionInput) => AttentionField) | null = null;

  constructor(
    private readonly params: AttentionParams,
    private readonly knowledge: SpatialKnowledge,
  ) {}

  /** 見る方向 (世界座標) を返す */
  update(x: AttentionInput): number {
    if (this.target === null) {
      this.target = x.heading;
      this.since = x.time;
    }
    if (x.time + 1e-9 >= this.nextEval) {
      this.nextEval = x.time + ATTENTION.evaluateEvery;
      const field = this.field(x);
      const cands = this.evaluate(x, field);
      this.last = cands;
      if (x.time - this.since >= ATTENTION.minDwell - 1e-9) {
        const curRel = clampRel(wrapAngle(this.target - x.heading), this.params.headRange);
        const cur = this.score(x, field, curRel, curRel);
        let best = cands[0];
        for (const c of cands) if (c.total > best.total) best = c;
        if (best.total > cur.total + ATTENTION.switchMargin && Math.abs(wrapAngle(best.rel - curRel)) > 1e-6) {
          this.target = wrapAngle(x.heading + best.rel);
          this.since = x.time;
          this.switches++;
        }
      }
    }
    return this.target;
  }

  /** 候補の方向ごとの評価 (向きを変える負担は今の頭の向きから) */
  evaluate(x: AttentionInput, field = this.field(x)): GazeCandidate[] {
    const n = ATTENTION.directions;
    const out: GazeCandidate[] = [];
    for (let i = 0; i < n; i++) {
      const rel = -this.params.headRange + (2 * this.params.headRange * i) / (n - 1);
      out.push(this.score(x, field, rel, x.head));
    }
    return out;
  }

  /** 視認距離の中の区画の方向 (単位ベクトル) と不確かさ (評価 1 回につき 1 度だけ求める) */
  private field(x: AttentionInput): Field {
    if (this.fieldSource) return this.fieldSource(x);
    const k = this.knowledge;
    const R = this.params.range;
    const cs = k.cellSize;
    const o = k.cellCenter(0);
    const c0 = Math.max(0, Math.floor((x.pos.x - R - o.x) / cs));
    const c1 = Math.min(k.cols - 1, Math.ceil((x.pos.x + R - o.x) / cs));
    const r0 = Math.max(0, Math.floor((x.pos.z - R - o.z) / cs));
    const r1 = Math.min(k.rows - 1, Math.ceil((x.pos.z + R - o.z) / cs));
    const ux: number[] = [];
    const uz: number[] = [];
    const u: number[] = [];
    for (let r = r0; r <= r1; r++) {
      const pz = o.z + r * cs;
      for (let c = c0; c <= c1; c++) {
        const dx = o.x + c * cs - x.pos.x;
        const dz = pz - x.pos.z;
        const d = Math.hypot(dx, dz);
        if (d > R || d < cs * 0.5) continue;
        ux.push(dx / d);
        uz.push(dz / d);
        u.push(k.uncertainty(r * k.cols + c, x.time));
      }
    }
    return { ux, uz, u };
  }

  /** 相対角 rel の方向を見る価値。from: 今の頭の向き (向きを変える負担の基準) */
  private score(x: AttentionInput, field: Field, rel: number, from: number): GazeCandidate {
    const cosHalf = Math.cos(this.params.fov / 2);
    const dir = x.heading + rel;
    const dx = Math.cos(dir);
    const dz = Math.sin(dir);
    // 不確かさ: 視野に入る区画の不確かさの重み付き平均 (視野の中心ほど重い)
    let us = 0;
    let uw = 0;
    for (let j = 0; j < field.u.length; j++) {
      const w = weight(field.ux[j] * dx + field.uz[j] * dz, cosHalf);
      if (w <= 0) continue;
      us += w * field.u[j];
      uw += w;
    }
    const uncertainty = uw > 0 ? us / uw : 0;
    // 食べ物の期待: 視野に入る、記憶上の食べ物の手がかり
    let e = 0;
    for (const f of x.foodCues) {
      const fx = f.pos.x - x.pos.x;
      const fz = f.pos.z - x.pos.z;
      const d = Math.hypot(fx, fz);
      if (d > this.params.range) continue;
      e += f.weight * (d < 1e-6 ? 1 : weight((fx * dx + fz * dz) / d, cosHalf));
    }
    const food = 1 - Math.exp(-e);
    const motion = x.speed01 * Math.max(0, Math.cos(rel));
    const turn = (ATTENTION.turnCost * Math.abs(wrapAngle(rel - from))) / Math.PI;
    const total = x.curiosity * uncertainty + x.hunger * food + motion - turn;
    return { rel, uncertainty, food, motion, turn, total };
  }
}

/** 視線の候補を評価するための区画の方向 (単位ベクトル) と不確かさ (0〜1) */
export interface AttentionField {
  ux: number[];
  uz: number[];
  u: number[];
}
type Field = AttentionField;

function clampRel(a: number, lim: number): number {
  return a < -lim ? -lim : a > lim ? lim : a;
}
