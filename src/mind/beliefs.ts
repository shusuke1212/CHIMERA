import type { Vec2 } from '../core/types';
import type { Percept } from './perception';

/**
 * (C1) 信念: 対象の存在・位置について個体が持っている推定 (docs/DESIGN_COORDINATION.md §2・§3.1)。
 *
 * 目的は信念を参照するが、信念ではない。信念は知覚で更新されるだけで、目的を直接変えない。
 * - 見えている間: 推定位置を知覚で更新し、位置の不確かさを観測の誤差の見込みまで下げる。存在の確からしさは 1。
 * - 見ていない間: 位置の不確かさが時間とともに増える (増える速さは対象ごとの drift。当面すべて同じ。§4.3)。
 * - 推定位置が視野に入っているのに見えない (予測が外れた): 存在の確からしさが下がる。
 *   位置が不確かなほど、推定位置に見えないことの証拠は弱い (下がり方がゆっくり)。
 * - 推定位置まで体が届いたのに食べられない (身体で確かめた): 同じく存在の確からしさが下がる。
 * - 存在の確からしさが十分低くなるか、長く見ていないと、信念は消える。
 *
 * 物体の区別は、今の作業記憶と同じく知覚の番号 (世界側の ID) を使う。同一性の推定は未実装 (制約)。
 */
export interface ObjectBelief {
  id: string;
  /** 推定位置 */
  pos: Vec2;
  /** 位置の不確かさ (m、標準偏差の見込み) */
  sd: number;
  /** 存在の確からしさ (0〜1) */
  existence: number;
  /** 最後に見た時刻 */
  lastSeen: number;
  /** 今見えているか (その瞬間の知覚。記録ではない) */
  visible: boolean;
  /** 見ていない間に位置の不確かさが増える速さ (m/s)。将来、対象の動きやすさで変える (§4.3) */
  drift: number;
}

export const BELIEF = {
  /** 見ていない間の位置の不確かさの増え方 (m/s)。静止物を想定した仮置き */
  drift: 0.02,
  /** 予測が外れたときに存在の確からしさが下がる時定数 (秒)。位置の不確かさ 1m ごとに長くなる */
  existenceTau: 0.3,
  /** これより存在の確からしさが低い信念は消す */
  minExistence: 0.1,
};

export class BeliefStore {
  readonly objects = new Map<string, ObjectBelief>();

  constructor(
    /** これより長く見ていない信念は消す (作業記憶の保持時間と同じ) */
    private readonly retention: number,
    private readonly noise: number,
    private readonly visionRange: number,
    /** 体が対象に届く距離 (体の半径 + 口の届く距離)。ここまで来て食べられなければ、そこには無い */
    private readonly reach: number,
  ) {}

  /** 知覚から更新する。食べ物だけを扱う。canSee: 位置が今まさに視野に入っているか */
  observe(p: Percept, canSee: (pos: Vec2) => boolean): void {
    const seen = new Set<string>();
    for (const o of p.visible) {
      if (o.kind !== 'food') continue;
      seen.add(o.id);
      const prev = this.objects.get(o.id);
      this.objects.set(o.id, {
        id: o.id,
        pos: o.pos,
        sd: this.noise * (0.3 + o.distance / this.visionRange),
        existence: 1,
        lastSeen: p.time,
        visible: true,
        drift: prev?.drift ?? BELIEF.drift,
      });
    }
    for (const [id, b] of this.objects) {
      if (seen.has(id)) continue;
      b.visible = false;
      b.sd += b.drift * p.dt;
      const dx = b.pos.x - p.pos.x;
      const dz = b.pos.z - p.pos.z;
      if (canSee(b.pos) || dx * dx + dz * dz < this.reach * this.reach) b.existence *= Math.exp(-p.dt / (BELIEF.existenceTau * (1 + b.sd)));
      if (b.existence < BELIEF.minExistence || p.time - b.lastSeen > this.retention) this.objects.delete(id);
    }
  }

  get(id: string | null | undefined): ObjectBelief | undefined {
    return id ? this.objects.get(id) : undefined;
  }

  /** 食べた (対象が無くなったことを身体で確かめた) */
  remove(id: string): void {
    this.objects.delete(id);
  }
}
