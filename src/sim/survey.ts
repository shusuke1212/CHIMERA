import type { Vec2 } from '../core/types';
import { wrapAngle } from '../core/math';
import { AfBrain } from '../mind/afBrain';
import { DriveBrain } from '../mind/driveBrain';
import type { Mind } from '../mind/mind';
import { groundView } from '../mind/perception';
import type { SenseParams } from '../species/profiles';
import type { World } from '../world/world';

/**
 * (AF) 周囲の認識・情報の獲得と、停止・休息の状況の観察 (docs/DESIGN_AFFORDANCE.md §9.5)。
 *
 * 2 つの立場を区別して記録する:
 * - 観察者 (真の世界): 施設のどの区画が個体の視野に入ったか (視線が届いたか)。施設全体の大きさ・地形を使うので、
 *   **観察者側の指標であり、個体の判断には使わない** (このクラスの値は知能に渡さない)。
 * - 個体の信念: 個体自身の空間の知識 (B1 以降の SpatialKnowledge) が、周囲をどれだけ不確かだと思っているか。
 *   空間の知識を持たない知能 (v0.1・v0.2・R0・R1) では記録しない (null)。
 *
 * 判断・乱数・身体には影響しない (知能・身体の状態を読むだけ)。
 */

/** 区画の大きさ (m) */
const CELL = 1;
/** 記録の間隔 (秒)。0.25 秒 = 5 ステップに 1 回 */
const SAMPLE = 0.25;
/** これより長く見ていなかった区画を再び見たら「既知の情報の確認・更新」と数える (秒)。仮置き */
export const REVISIT_AFTER = 10;
/** 止まっているとみなす速さ (m/s) と、停止と数える長さ (秒) */
const HALT_SPEED = 0.05;
const HALT_MIN = 1;
/** 周囲の未確認割合の区分の境目 (仮置き)。[0, 0.1) 把握済み / [0.1, 0.3) / [0.3, 1] 未確認が多い */
export const LOCAL_BINS = [0.1, 0.3] as const;
export const LOCAL_BIN_LABELS = ['周囲の未確認 10% 未満', '10〜30%', '30% 以上'] as const;
/** (AF-3) 時間経過の区切り (秒) と、記録する区切りの数 (180 秒の試行で 6 つ) */
export const TIME_BIN = 30;
export const TIME_BINS = 6;
/** (AF-3) 左右の揺れ: この角度 (rad) 以上の向きの変化の後に、逆向きの同じ大きさの変化が続いたら 1 回と数える。仮置き */
export const SWAY_LOBE = (15 * Math.PI) / 180;
/** (AF-3) 同じ場所への再訪: 体の中心が入った 1m の区画に、この時間 (秒) 以上たってから再び入ったら数える。仮置き */
export const PLACE_REVISIT_AFTER = 20;

export interface OnsetSummary {
  /** 回数 */
  count: number;
  /** 始めた時点の、周囲 (視認距離内) の通れる区画のうち一度も視野に入っていない割合の平均 (観察者) */
  meanLocalUnseen: number | null;
  /** 始めた時点で、最後に新しい区画を見てからの時間の平均 (秒、観察者) */
  meanSinceNew: number | null;
  /** 始めた時点の、個体の空間の知識による周囲の不確かさの平均 (0〜1。個体の信念。B1 以降のみ) */
  meanBeliefUncertainty: number | null;
  /** 始めた時点の疲労度の平均 (v0.2 系の知能のみ) */
  meanFatigue: number | null;
  /** 周囲の未確認割合が 10% 未満で始めた回数 (周囲を把握した上での停止・休息の候補。観察上の分類) */
  lowUnknown: number;
}

export interface SurveySummary {
  /** 施設の区画のうち、中心が障害物の外にある区画の数 (観察者だけが知る分母) */
  cells: number;
  /** 試行の終わりまでに一度でも視野に入った区画の割合 (観察者) */
  seenShare: number;
  /** 初めて視野に入った区画の数 (情報の獲得) */
  newCells: number;
  /** REVISIT_AFTER 秒以上見ていなかった区画を再び見た回数 (既知の情報の確認・更新) */
  revisits: number;
  /** 視野に入った区画の割合が 50%・80% に達した時刻 (秒)。達しなければ null */
  timeTo50: number | null;
  timeTo80: number | null;
  /** 周囲の未確認割合の区分ごとの、時間 (秒) と平均の速さ (m/s) */
  local: { time: number; meanSpeed: number | null }[];
  /** 休息の行動を始めたとき */
  rest: OnsetSummary;
  /** 休息・見回し以外で、1 秒以上止まったとき */
  halt: OnsetSummary;
  /** 個体の空間の知識で、一度でも見たことのある区画の数 (個体の信念。B1 以降のみ) */
  beliefCellsKnown: number | null;
  /** 個体の空間の知識による、周囲の不確かさの時間平均 (B1 以降のみ) */
  meanBeliefUncertainty: number | null;
  /** (AF-3 で追加。全モデル) 体の向きの変化の速さの平均 (rad/s) */
  turnRate?: number;
  /** (同) 左右の揺れの回数 (SWAY_LOBE 以上の向きの変化が逆向きに続いた回数) */
  swayReversals?: number;
  /** (同) 同じ場所への再訪の回数 (PLACE_REVISIT_AFTER 秒以上たってから同じ 1m の区画に入った回数) */
  placeRevisits?: number;
  /** (同) TIME_BIN 秒ごとの、新しく視野に入った区画・再び見た区画・移動距離 (m)・休息の時間 (秒) */
  bins?: { newCells: number; revisits: number; distance: number; rest: number }[];
}

class Onsets {
  count = 0;
  private sums = { local: 0, since: 0, belief: 0, fatigue: 0 };
  private ns = { belief: 0, fatigue: 0 };
  lowUnknown = 0;

  add(local: number, since: number, belief: number | null, fatigue: number | null): void {
    this.count++;
    this.sums.local += local;
    this.sums.since += since;
    if (local < LOCAL_BINS[0]) this.lowUnknown++;
    if (belief !== null) {
      this.sums.belief += belief;
      this.ns.belief++;
    }
    if (fatigue !== null) {
      this.sums.fatigue += fatigue;
      this.ns.fatigue++;
    }
  }

  summary(): OnsetSummary {
    const n = this.count;
    return {
      count: n,
      meanLocalUnseen: n ? this.sums.local / n : null,
      meanSinceNew: n ? this.sums.since / n : null,
      meanBeliefUncertainty: this.ns.belief ? this.sums.belief / this.ns.belief : null,
      meanFatigue: this.ns.fatigue ? this.sums.fatigue / this.ns.fatigue : null,
      lowUnknown: this.lowUnknown,
    };
  }
}

export class SurveyObserver {
  private cols = 0;
  private rows = 0;
  private free: Uint8Array | null = null;
  private freeCount = 0;
  private lastSeen: Float64Array | null = null;
  private seenCount = 0;
  private newCells = 0;
  private revisits = 0;
  private lastNewTime = 0;
  private timeTo50: number | null = null;
  private timeTo80: number | null = null;
  private localTime = [0, 0, 0];
  private localDist = [0, 0, 0];
  private local = 1;
  private belief: number | null = null;
  private beliefSum = 0;
  private beliefTime = 0;
  private sinceSample = Infinity;
  private prevAction: string | null = null;
  private stillSince: number | null = null;
  private stillRecorded = false;
  private stillCtx: [number, number, number | null, number | null] | null = null;
  private turnSum = 0;
  private time = 0;
  private prevHeading: number | null = null;
  private lobe = 0;
  private lastLobeSign = 0;
  private sway = 0;
  private placeVisit: Float64Array | null = null;
  private placeCell = -1;
  private placeRevisits = 0;
  private readonly bins = Array.from({ length: TIME_BINS }, () => ({ newCells: 0, revisits: 0, distance: 0, rest: 0 }));
  private readonly rests = new Onsets();
  private readonly halts = new Onsets();
  /** 視認距離内の区画の相対位置 (列・行のずれ) */
  private readonly offsets: [number, number][] = [];

  constructor(
    private readonly brain: Mind,
    private readonly senses: SenseParams,
  ) {
    const R = Math.ceil(senses.visionRange / CELL);
    for (let dr = -R; dr <= R; dr++) for (let dc = -R; dc <= R; dc++) if (Math.hypot(dc, dr) * CELL <= senses.visionRange) this.offsets.push([dc, dr]);
  }

  private init(world: World): void {
    this.cols = Math.ceil(world.cfg.width / CELL);
    this.rows = Math.ceil(world.cfg.depth / CELL);
    this.free = new Uint8Array(this.cols * this.rows);
    this.lastSeen = new Float64Array(this.cols * this.rows).fill(-Infinity);
    this.placeVisit = new Float64Array(this.cols * this.rows).fill(-Infinity);
    for (let r = 0; r < this.rows; r++)
      for (let c = 0; c < this.cols; c++) {
        const p = { x: -world.cfg.width / 2 + (c + 0.5) * CELL, z: -world.cfg.depth / 2 + (r + 0.5) * CELL };
        if (world.isFree(p, 0)) {
          this.free[r * this.cols + c] = 1;
          this.freeCount++;
        }
      }
  }

  /** 身体が動いた後に呼ぶ (観察者が真の世界で、今の視野に入った区画を数える) */
  afterStep(world: World, time: number, dt: number, self: { pos: Vec2; heading: number; gaze: number }, speed: number, moved: number): void {
    if (!this.free) this.init(world);
    const free = this.free!;
    const lastSeen = this.lastSeen!;
    const t = time + dt;
    const bin = this.bins[Math.min(TIME_BINS - 1, Math.floor(time / TIME_BIN))];
    this.body(world, t, dt, self, moved, bin);
    this.sinceSample += dt;
    if (this.sinceSample >= SAMPLE - 1e-9) {
      this.sinceSample = 0;
      const g = groundView(self, this.senses, world, CELL);
      for (let k = 0; k < g.cells.length; k++) {
        const i = g.cells[k];
        if (!g.visible[k] || !free[i]) continue;
        if (lastSeen[i] === -Infinity) {
          this.newCells++;
          this.seenCount++;
          this.lastNewTime = t;
          bin.newCells++;
        } else if (t - lastSeen[i] >= REVISIT_AFTER) {
          this.revisits++;
          bin.revisits++;
        }
        lastSeen[i] = t;
      }
      const share = this.seenCount / Math.max(1, this.freeCount);
      if (this.timeTo50 === null && share >= 0.5) this.timeTo50 = t;
      if (this.timeTo80 === null && share >= 0.8) this.timeTo80 = t;
      this.local = this.localUnseen(world, self.pos);
      this.belief = this.beliefUncertainty(self.pos, t);
    }
    const lb = this.local < LOCAL_BINS[0] ? 0 : this.local < LOCAL_BINS[1] ? 1 : 2;
    this.localTime[lb] += dt;
    this.localDist[lb] += moved;
    if (this.belief !== null) {
      this.beliefSum += this.belief * dt;
      this.beliefTime += dt;
    }

    // 停止・休息を始めた時点の状況 (AF-3 は自分の行動の区分で数える: 止まって見るは停止、その場で向きを変えるは見回しと同じく除く)
    const action: string | null = this.brain instanceof AfBrain ? this.brain.kind : (this.brain.current?.id ?? null);
    if (action === 'rest') bin.rest += dt;
    const fatigue = this.brain instanceof DriveBrain ? this.brain.drives.fatigue : null;
    const since = t - this.lastNewTime;
    if (action === 'rest' && this.prevAction !== 'rest') this.rests.add(this.local, since, this.belief, fatigue);
    this.prevAction = action;
    const still = speed < HALT_SPEED && action !== 'rest' && action !== 'scan' && action !== 'turn';
    if (!still) {
      this.stillSince = null;
      this.stillRecorded = false;
    } else if (this.stillSince === null) {
      this.stillSince = t;
      this.stillCtx = [this.local, since, this.belief, fatigue];
    } else if (!this.stillRecorded && t - this.stillSince >= HALT_MIN - 1e-9) {
      this.stillRecorded = true;
      const [l, s, b, f] = this.stillCtx!;
      this.halts.add(l, s, b, f);
    }
  }

  /** (AF-3) 体の動き: 向きの変化・左右の揺れ・同じ場所への再訪・移動距離 (接触は関係の観察 relations が数える) */
  private body(world: World, t: number, dt: number, self: { pos: Vec2; heading: number }, moved: number, bin: { distance: number }): void {
    this.time += dt;
    bin.distance += moved;
    if (this.prevHeading !== null) {
      const dh = wrapAngle(self.heading - this.prevHeading);
      this.turnSum += Math.abs(dh);
      if (dh !== 0) {
        const sign = Math.sign(dh);
        if (this.lobe !== 0 && Math.sign(this.lobe) !== sign) this.endLobe();
        this.lobe += dh;
      }
    }
    this.prevHeading = self.heading;
    const c = Math.floor((self.pos.x + world.cfg.width / 2) / CELL);
    const r = Math.floor((self.pos.z + world.cfg.depth / 2) / CELL);
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return;
    const i = r * this.cols + c;
    const visit = this.placeVisit!;
    if (i !== this.placeCell && t - visit[i] >= PLACE_REVISIT_AFTER) this.placeRevisits++;
    this.placeCell = i;
    visit[i] = t;
  }

  private endLobe(): void {
    if (Math.abs(this.lobe) >= SWAY_LOBE) {
      const sign = Math.sign(this.lobe);
      if (this.lastLobeSign === -sign) this.sway++;
      this.lastLobeSign = sign;
    }
    this.lobe = 0;
  }

  /** 周囲 (視認距離内) の通れる区画のうち、一度も視野に入っていない割合 (観察者) */
  private localUnseen(world: World, pos: Vec2): number {
    const c0 = Math.floor((pos.x + world.cfg.width / 2) / CELL);
    const r0 = Math.floor((pos.z + world.cfg.depth / 2) / CELL);
    let n = 0;
    let unseen = 0;
    for (const [dc, dr] of this.offsets) {
      const c = c0 + dc;
      const r = r0 + dr;
      if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) continue;
      const i = r * this.cols + c;
      if (!this.free![i]) continue;
      n++;
      if (this.lastSeen![i] === -Infinity) unseen++;
    }
    return n ? unseen / n : 0;
  }

  /** 個体の空間の知識による、視認距離内の区画の不確かさの平均 (個体の信念。無ければ null) */
  private beliefUncertainty(pos: Vec2, time: number): number | null {
    const k = this.brain instanceof DriveBrain ? this.brain.knowledge : null;
    if (!k) return null;
    const c0 = Math.floor((pos.x - k.cellCenter(0).x + k.cellSize / 2) / k.cellSize);
    const r0 = Math.floor((pos.z - k.cellCenter(0).z + k.cellSize / 2) / k.cellSize);
    let n = 0;
    let sum = 0;
    for (const [dc, dr] of this.offsets) {
      const c = c0 + dc;
      const r = r0 + dr;
      if (c < 0 || r < 0 || c >= k.cols || r >= k.rows) continue;
      n++;
      sum += k.uncertainty(r * k.cols + c, time);
    }
    return n ? sum / n : null;
  }

  summary(): SurveySummary {
    const k = this.brain instanceof DriveBrain ? this.brain.knowledge : null;
    let known: number | null = null;
    if (k) {
      known = 0;
      for (const x of k.count) if (x > 0) known++;
    }
    return {
      cells: this.freeCount,
      seenShare: this.freeCount ? this.seenCount / this.freeCount : 0,
      newCells: this.newCells,
      revisits: this.revisits,
      timeTo50: this.timeTo50,
      timeTo80: this.timeTo80,
      local: this.localTime.map((tm, i) => ({ time: tm, meanSpeed: tm > 0 ? this.localDist[i] / tm : null })),
      rest: this.rests.summary(),
      halt: this.halts.summary(),
      beliefCellsKnown: known,
      meanBeliefUncertainty: this.beliefTime > 0 ? this.beliefSum / this.beliefTime : null,
      turnRate: this.time > 0 ? this.turnSum / this.time : 0,
      swayReversals: this.sway,
      placeRevisits: this.placeRevisits,
      bins: this.bins.map((b) => ({ ...b })),
    };
  }
}
