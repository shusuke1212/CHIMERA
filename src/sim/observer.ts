import { dist } from '../core/math';
import type { Vec2 } from '../core/types';
import { Brain } from '../mind/brain';
import { DRIVE_SELECTION, DRIVE_TIMEOUT, DriveBrain, type DriveEvaluation } from '../mind/driveBrain';
import { AfBrain } from '../mind/afBrain';
import { RandomWalkBrain } from '../mind/randomWalkBrain';
import type { Mind } from '../mind/mind';
import { OPTION_IDS, OPTION_TIMEOUT, type OptionId } from '../mind/options';
import type { Percept } from '../mind/perception';
import type { GazeSummary } from './gaze';
import type { GoalSummary } from './goals';
import type { SpaceSummary } from './space';
import type { EpisodeSummary } from './episodes';
import type { RelationSummary } from './relations';


/**
 * 行動の観察 (R0)。知能の外側から見て記録するだけで、判断・乱数・身体には一切影響しない。
 * 1. 行動の終了理由   2. 実際の移動状態   3. 行動選択の根拠
 */

/** 行動が終わった理由 */
export type EndReason =
  | 'arrived' // 目標に到着
  | 'timeout' // 時間切れ
  | 'interrupt' // より高い候補に切り替え (v0.2 系)
  | 'reflex' // 反射で切り替え
  | 'stuck' // 進めなくなった
  | 'ate' // ターゲットを食べた
  | 'recovered' // 休息で疲労が回復した (v0.2 系)
  | 'situation' // 状況の変化 (ターゲットが見えた・見失った・記憶が消えた など)
  | 'exhausted'; // 力尽きた

export const END_REASONS: EndReason[] = ['arrived', 'timeout', 'interrupt', 'reflex', 'stuck', 'ate', 'recovered', 'situation', 'exhausted'];

export const END_REASON_LABELS: Record<EndReason, string> = {
  arrived: '到着',
  timeout: '時間切れ',
  interrupt: '中断 (より高い候補)',
  reflex: '反射',
  stuck: '行き詰まり',
  ate: '食べた',
  recovered: '回復した',
  situation: '状況の変化',
  exhausted: '力尽きた',
};

/** この速さ (m/s) 以上なら「移動中」とみなす */
export const MOVING_SPEED = 0.3;

export interface ActionRecord {
  action: OptionId;
  motive?: string;
  start: number;
  duration: number;
  /** 実際に移動していた時間 (秒) */
  moving: number;
  reason: EndReason;
}

export interface ObservationSummary {
  endReasons: Record<EndReason, number>;
  /** 生存時間のうち実際に移動していた割合 */
  movingShare: number;
  /** 行動ごとの、止まっていた時間 (秒) */
  stationaryByAction: Record<OptionId, number>;
  /** 行動選択の回数 */
  decisions: number;
  /** 点数が最も高い候補が選ばれた割合 */
  argmaxRate: number;
  /** v0.2 系: 選ばれた候補の選択確率の平均 */
  meanChosenProb: number | null;
  /** v0.2 系: 記憶を使う候補 (記憶したターゲットへ・見つけたことのある区域へ) の選択確率の平均 */
  memoryOptionProb: number | null;
  /** v0.2 系: 実行中の再評価の回数 */
  reevaluations: number;
  /** v0.2 系: 継続ボーナスがなければ切り替わっていた再評価の回数 */
  persistenceHolds: number;
  /**
   * 身体の「行き詰まり」判定が新たに立った回数 (docs/KNOWN_ISSUES.md KI-3)。
   * endReasons.stuck (行き詰まりで終わった行動の数) は、判定が立ったまま同じ命令が出し直されると重複して数えられる。
   * なお、この判定自体が「2.5 秒間、目標までの直線距離が 0.2m 以上縮まらない」という基準で、物理的に動けないことを必ずしも意味しない (KI-4)
   */
  bodyStuckEvents?: number;
  /** (B0) 個体と環境の物理的な関係 (真の世界を使う観察側の記録) */
  relations?: RelationSummary;
  /** (B1) 頭部と視線 (B1 の知能のみ) */
  gaze?: GazeSummary;
  /** (C1) 接近の連続性 (v0.2 系の知能) と目的の記録 (C1 のみ) */
  goals?: GoalSummary;
  /** (C2a) 空間の推定と真の地形の比較 (C2a のみ。観察側) */
  space?: SpaceSummary;
  /** (C2b-1) 運動の単位の期待・結果・3 つの成果のまとめと、物理的な運動不能 (C2b-1 のみ) */
  episodes?: EpisodeSummary;
}

const FOOD_ACTIONS: OptionId[] = ['eat_visible', 'recall_food', 'forage_site', 'follow_scent'];
const HISTORY = 40;

interface Running {
  ref: unknown;
  id: OptionId;
  motive?: string;
  start: number;
  moving: number;
  ateAt: number | null;
  target: Vec2 | null;
}

export class ActionObserver {
  readonly endReasons = Object.fromEntries(END_REASONS.map((r) => [r, 0])) as Record<EndReason, number>;
  readonly stationaryByAction = Object.fromEntries(OPTION_IDS.map((id) => [id, 0])) as Record<OptionId, number>;
  readonly history: ActionRecord[] = [];
  private running: Running | null = null;
  private time = 0;
  private movingTime = 0;
  private decisions = 0;
  private argmax = 0;
  private chosenProbSum = 0;
  private memProbSum = 0;
  private probDecisions = 0;
  private reevaluations = 0;
  private persistenceHolds = 0;
  private lastDecision: unknown = null;
  private lastEvaluation: unknown = null;
  private bodyStuckEvents = 0;
  private wasStuck = false;

  constructor(private readonly brain: Mind) {}

  /** decide() の直後に呼ぶ。行動が変わっていれば、前の行動を終了理由付きで記録する */
  afterDecide(p: Percept, ateBefore: boolean, emit: (r: ActionRecord) => void): void {
    const cur = this.brain.current;
    const d = this.brain.lastDecision;
    const newDecision = d !== null && d !== this.lastDecision;
    if (this.running && cur !== this.running.ref) {
      const reason = this.classify(this.running, p, newDecision ? d?.reason : undefined, ateBefore);
      this.close(p.time, reason, emit);
    }
    if (cur && (!this.running || cur !== this.running.ref)) {
      this.running = { ref: cur, id: cur.id, motive: d?.motive, start: p.time, moving: 0, ateAt: null, target: cur.target };
    }
    if (newDecision) this.recordDecision();
    this.recordReevaluation();
    this.lastDecision = d;
  }

  /** 身体が動いた後に呼ぶ。bodyStuck: 身体の「行き詰まり」判定 */
  afterMove(dt: number, stepDistance: number, bodyStuck = false): void {
    if (bodyStuck && !this.wasStuck) this.bodyStuckEvents++;
    this.wasStuck = bodyStuck;
    this.time += dt;
    const moving = stepDistance / dt >= MOVING_SPEED;
    if (moving) this.movingTime += dt;
    if (this.running) {
      if (moving) this.running.moving += dt;
      else this.stationaryByAction[this.running.id] += dt;
      this.running.target = this.brain.current?.target ?? this.running.target;
    }
  }

  onAte(time: number): void {
    if (this.running) this.running.ateAt = time;
  }

  /** 力尽きたとき・試行の終わり */
  end(time: number, reason: EndReason, emit: (r: ActionRecord) => void): void {
    if (this.running) this.close(time, reason, emit);
  }

  summary(): ObservationSummary {
    const isDrive = this.brain instanceof DriveBrain;
    return {
      endReasons: { ...this.endReasons },
      movingShare: this.time > 0 ? this.movingTime / this.time : 0,
      stationaryByAction: { ...this.stationaryByAction },
      decisions: this.decisions,
      argmaxRate: this.decisions > 0 ? this.argmax / this.decisions : 0,
      meanChosenProb: isDrive && this.probDecisions > 0 ? this.chosenProbSum / this.probDecisions : null,
      memoryOptionProb: isDrive && this.probDecisions > 0 ? this.memProbSum / this.probDecisions : null,
      reevaluations: this.reevaluations,
      persistenceHolds: this.persistenceHolds,
      bodyStuckEvents: this.bodyStuckEvents,
    };
  }

  private close(time: number, reason: EndReason, emit: (r: ActionRecord) => void): void {
    const r = this.running!;
    const rec: ActionRecord = { action: r.id, motive: r.motive, start: r.start, duration: time - r.start, moving: r.moving, reason };
    this.endReasons[reason]++;
    this.history.push(rec);
    if (this.history.length > HISTORY) this.history.shift();
    this.running = null;
    emit(rec);
  }

  private classify(r: Running, p: Percept, decisionReason: string | undefined, ateBefore: boolean): EndReason {
    // (AF-3) 時間切れ・到着の判定を持たない。変更の理由 (AF の区分) は AF の観察に別に記録する
    if (this.brain instanceof AfBrain) return this.brain.lastChange === 'better' ? 'interrupt' : p.stuck ? 'stuck' : 'situation';
    if (this.brain instanceof RandomWalkBrain) return 'situation';
    if (decisionReason === 'interrupt') return 'interrupt';
    if (decisionReason === 'forced') return 'reflex';
    const timeout = this.brain instanceof DriveBrain ? DRIVE_TIMEOUT[r.id] : OPTION_TIMEOUT[r.id];
    if (p.time - r.start >= timeout - 1e-6) return 'timeout';
    if (p.stuck) return 'stuck';
    if ((r.ateAt !== null || ateBefore) && FOOD_ACTIONS.includes(r.id)) return 'ate';
    if (p.arrived) return 'arrived';
    if (r.id === 'explore' && r.target && dist(p.pos, r.target) < 0.5) return 'arrived';
    if (r.id === 'rest' && this.brain instanceof DriveBrain && this.brain.drives.fatigue <= DRIVE_SELECTION.restUntilFatigue) return 'recovered';
    return 'situation';
  }

  private recordDecision(): void {
    const b = this.brain;
    this.decisions++;
    if (b instanceof DriveBrain && b.lastDecision) {
      const d = b.lastDecision;
      const usable = d.candidates.filter((c) => c.available);
      const best = usable.reduce((x, y) => (y.score > x.score ? y : x));
      // (C1) 「対象に近づく」候補は対象ごとにあるので、対象も合わせて比べる (それ以外の知能では objectId は無い)
      const isChosen = (c: { id: OptionId; objectId?: string }) => c.id === d.chosen && c.objectId === d.objectId;
      if (isChosen(best)) this.argmax++;
      if (d.reason !== 'forced') {
        this.probDecisions++;
        this.chosenProbSum += (d.candidates.find(isChosen) ?? d.candidates.find((c) => c.id === d.chosen))!.prob;
        this.memProbSum += d.candidates.filter((c) => c.id === 'recall_food' || c.id === 'forage_site').reduce((s, c) => s + c.prob, 0);
      }
    } else if (b instanceof Brain && b.lastDecision) {
      const d = b.lastDecision;
      let best = -1;
      for (let i = 0; i < d.scores.length; i++) if (d.mask[i] && (best < 0 || d.scores[i] > d.scores[best])) best = i;
      if (OPTION_IDS[best] === d.chosen || d.forced) this.argmax++;
    }
  }

  /** v0.2 系: 継続ボーナスが切替を止めたかどうか */
  private recordReevaluation(): void {
    const b = this.brain;
    if (!(b instanceof DriveBrain)) return;
    const ev = b.lastEvaluation as DriveEvaluation | null;
    if (!ev || ev === this.lastEvaluation) return;
    this.lastEvaluation = ev;
    if (ev.current === null) return;
    this.reevaluations++;
    const cur = ev.candidates.find((c) => c.id === ev.current);
    if (!cur) return;
    const raw = cur.score - b.persistenceBonus;
    const others = ev.candidates.filter((c) => c.available && c.id !== ev.current);
    if (!others.some((c) => c.score > cur.score) && others.some((c) => c.score > raw)) this.persistenceHolds++;
  }
}
