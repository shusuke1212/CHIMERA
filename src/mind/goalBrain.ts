import { dist } from '../core/math';
import type { Vec2 } from '../core/types';
import type { MotorCommand } from '../body/body';
import type { SpeciesProfile } from '../species/profiles';
import { BeliefStore, type ObjectBelief } from './beliefs';
import { MotorEpisodeMonitor } from './motorEpisodes';
import { SpaceBelief } from './spaceBelief';
import type { BrainContext } from './brain';
import {
  DRIVE_SELECTION,
  DRIVE_TIMEOUT,
  DriveBrain,
  bin,
  mainMotive,
  type ActiveOption,
  type Candidate,
  type DecisionReason,
  type DriveBrainOptions,
  type DriveEvaluation,
  type Motive,
} from './driveBrain';
import type { QLearner } from './learner';
import type { OptionId } from './options';
import type { Percept } from './perception';

/**
 * (C1) 目的の保持と、変更・放棄の判断 (docs/DESIGN_COORDINATION.md §3)。
 *
 * B1 との違いは「対象に近づく」目的だけ:
 * - 目的は信念の対象を参照する (今見えている最寄りの物体ではない)。運動の目標は対象の信念上の推定位置。
 * - 目的と運動を分ける。行き詰まり・時間切れ・推定位置への到着は「運動の終了」で、目的は残る。
 *   運動が終わると評価し直し、目的を維持するか、変える・諦めるかを評価で決める。
 * - 対象が見えなくなっても目的は終わらない (信念が更新されるだけ)。
 * - 別の獲物が見えると候補に加わり、評価で上回ったときだけ目的を変える。
 * - 信念が消える (予測した場所に無かった・長く見ていない) と、目的は「信念の変化による放棄」で終わる。
 * 探索・休息・見回しなどの目的は B1 と同じく、行動 (選択肢) と一緒に始まり終わる。
 * 回り込みや新しい運動は無い。運動のやり直しは今ある運動 (推定位置へ向かう) で行う。
 */
export type GoalKind = 'approach' | Exclude<OptionId, 'eat_visible' | 'recall_food'>;

/** 目的の終わり方 (観察用。放棄の理由は評価の内訳からの推定) */
export type GoalOutcome =
  | 'achieved' // 達成 (対象を食べた・探索の目的地に着いた・休息で回復した など)
  | 'changed' // 別の対象に近づく目的へ変えた
  | 'abandoned-belief' // 信念の変化 (対象が無い・不確か) で諦めた
  | 'abandoned-drive' // 内部状態の変化・他の候補が上回って諦めた
  | 'abandoned-motor' // 運動の失敗の経験が主な理由で諦めた
  | 'reflex' // 反射で中断した
  | 'ended' // 近づく以外の目的が、行動と一緒に終わった
  | 'trial-end'; // 試行の終わり

export const GOAL_OUTCOMES: GoalOutcome[] = ['achieved', 'changed', 'abandoned-belief', 'abandoned-drive', 'abandoned-motor', 'reflex', 'ended', 'trial-end'];

export const GOAL_OUTCOME_LABELS: Record<GoalOutcome, string> = {
  achieved: '達成',
  changed: '別の対象へ変更',
  'abandoned-belief': '放棄 (推定: 信念の変化)',
  'abandoned-drive': '放棄 (推定: 内部状態・他の候補)',
  'abandoned-motor': '放棄 (推定: 運動の失敗の経験)',
  reflex: '反射で中断',
  ended: '行動とともに終了',
  'trial-end': '試行の終わり',
};

export const GOAL_KIND_LABELS: Record<GoalKind, string> = {
  approach: '対象に近づく',
  forage_site: '見つけたことのある区域へ',
  follow_scent: '匂いを追う',
  explore: '探索',
  scan: '見回す',
  rest: '休む',
};

export interface Goal {
  kind: GoalKind;
  /** 近づく対象 (信念の番号) */
  objectId: string | null;
  start: number;
  motive: Motive;
  /** この目的のために行った運動が終わった回数 (目的は維持) */
  motorEnds: number;
  /** そのうち行き詰まり・時間切れ */
  failures: number;
  /** 目的を選んだときの、空腹・基礎の寄与 (放棄の理由の推定に使う) */
  startDrive: number;
}

export interface GoalRecord {
  goal: Goal;
  end: number;
  outcome: GoalOutcome;
}

/** 運動の失敗 1 回あたりの評価の減点 (仮置き) */
const MOTOR_FAILURE_COST = 0.15;
/** 近づく目的の運動のうち、推定位置に着いたとみなす距離 */
const APPROACH_ARRIVE = 0.5;
/** 体が対象に届く距離のうち、口の届く分 (src/agent/agent.ts の摂食反射と同じ値) */
const EAT_REACH = 0.4;

const isApproach = (id: OptionId) => id === 'eat_visible' || id === 'recall_food';

export class GoalBrain extends DriveBrain {
  readonly beliefs: BeliefStore;
  /** (C2a) 空間の特徴の信念。C2a のときだけ持つ。行動選択・運動には使わない */
  readonly space: SpaceBelief | null = null;
  /** (C2b-1) 運動の単位の観察。C2b-1 のときだけ持つ。判断には使わない */
  readonly episodes: MotorEpisodeMonitor | null = null;
  goal: Goal | null = null;
  /** 終わった目的 (観察用。直近のみ) */
  readonly goalHistory: GoalRecord[] = [];
  /** 目的が終わった・運動をやり直したときに呼ぶ (観察用。判断には影響しない) */
  readonly goalEndListeners: ((r: GoalRecord) => void)[] = [];
  readonly motorRestartListeners: ((g: Goal) => void)[] = [];
  private ateGoal = false;
  /** 運動をやり直すとき、1 ステップ止まってから動き直す (身体の「行き詰まり」「到着」の状態を解く) */
  private pauseNext = false;

  constructor(profile: SpeciesProfile, learner: QLearner, world: { width: number; depth: number }, energy01: number, options: Readonly<DriveBrainOptions>) {
    super(profile, learner, world, energy01, options);
    this.beliefs = new BeliefStore(profile.mind.workingMemorySeconds, profile.senses.noise, profile.senses.visionRange, profile.body.radius + EAT_REACH);
    if (options.spaceBelief) this.space = new SpaceBelief(world.width, world.depth, profile.body.radius);
    if (options.motorEpisodes && this.space) this.episodes = new MotorEpisodeMonitor(this.space, profile);
  }

  /** (C2a) 知覚に、細かい奥行きと足元の区画を入れてほしいか */
  get wantsSpace(): boolean {
    return this.space !== null;
  }

  override onAte(pos: Vec2, foodId: string, time: number): void {
    super.onAte(pos, foodId, time);
    this.beliefs.remove(foodId);
    if (this.goal?.kind === 'approach' && this.goal.objectId === foodId) this.ateGoal = true;
  }

  override finish(): void {
    this.episodes?.finish();
    if (this.goal && this.lastPercept) this.endGoal(this.lastPercept.time, 'trial-end');
    super.finish();
  }

  override decide(p: Percept, ctx: BrainContext): MotorCommand {
    this.lastPercept = p;
    this.updateDrives(p);
    this.memory.observe(p, ctx.canSee);
    this.beliefs.observe(p, ctx.canSee);
    // (C2a) 空間の特徴の信念を更新する (乱数を使わず、判断には使わない)
    this.space?.observe(p);

    const cur = this.current;
    const g = this.goal;
    if (cur && g?.kind === 'approach') {
      const belief = this.beliefs.get(g.objectId);
      if (this.ateGoal) {
        this.ateGoal = false;
        this.endAndSelect(p, ctx, 'achieved', 'end');
      } else if (!belief) {
        this.endAndSelect(p, ctx, 'abandoned-belief', 'end');
      } else if (this.motorEnded(cur, p, belief)) {
        // 運動の終了。目的は消さず、評価し直して維持・変更・放棄を決める
        g.motorEnds++;
        if (p.stuck || p.time - cur.start >= DRIVE_TIMEOUT[cur.id] - 1e-9) g.failures++;
        this.current = null;
        this.reconsider(p, ctx);
      } else if (this.reflex(p) === 'rest') {
        // 反射 (B1 と同じ優先順: 空腹の反射で近づいている間は、疲労の反射より近づくことが優先)
        this.endAndSelect(p, ctx, 'reflex', 'forced');
      } else if (p.time >= this.nextReevaluate && p.time - cur.start >= DRIVE_SELECTION.minDuration) {
        this.reevaluate(p, ctx);
      }
    } else if (cur && this.shouldTerminate(cur, p)) {
      this.endAndSelect(p, ctx, 'ended', 'end');
    } else if (!cur) {
      this.select(p, ctx, 'start');
    } else if (this.reflex(p) && this.reflex(p) !== cur.id) {
      this.endAndSelect(p, ctx, 'reflex', 'forced');
    } else if (p.time >= this.nextReevaluate && p.time - cur.start >= DRIVE_SELECTION.minDuration) {
      this.reevaluate(p, ctx);
    }
    const motor = this.finishMotor(this.actC1(this.current!, p), p);
    // (C2b-1) 運動の単位を記録する (乱数を使わず、判断には使わない)
    if (this.episodes) {
      const g = this.goal;
      const tgt = g?.kind === 'approach' ? this.beliefs.get(g.objectId)?.pos ?? null : this.current?.target ?? null;
      this.episodes.observe(p, this.current, this.current?.id ?? null, motor, g ? { kind: g.kind, objectId: g.objectId } : null, tgt);
    }
    return motor;
  }

  // ---------- 評価 ----------

  /**
   * 候補 = 信念を持つ対象ごとの「近づく」(見えているかどうかに関わらない) + 探索・休息など (B1 と同じ式)。
   * 近づく点数 = 1.5 × 空腹 × 近さ × 存在の確からしさ × 位置の確かさ + 0.2 × 存在 × 確かさ − 0.2 × 疲労
   *            − 運動の失敗の経験 (+ 継続ボーナス)
   */
  evaluateGoals(p: Percept, withPersistence: boolean, excludeObject?: string, excludeOption?: OptionId): DriveEvaluation {
    const g = this.goal;
    const curOption = withPersistence && g && g.kind !== 'approach' ? (g.kind as OptionId) : null;
    const base = super.evaluate(p, curOption, excludeOption);
    const others = base.candidates.filter((c) => !isApproach(c.id));
    const { hunger: h, fatigue: f } = this.drives;
    const approach: Candidate[] = [];
    for (const b of this.beliefs.objects.values()) {
      if (b.id === excludeObject) continue;
      if (!b.visible && !this.options.sightingMemory) continue;
      const d = dist(p.pos, b.pos);
      const prox = 1 / (1 + 0.08 * d);
      const sure = b.existence / (1 + b.sd);
      const mine = withPersistence && g?.kind === 'approach' && g.objectId === b.id;
      const terms = {
        hunger: 1.5 * h * prox * sure,
        fatigue: -0.2 * f,
        curiosity: 0,
        base: 0.2 * sure,
        persistence: mine ? this.persistenceBonus : 0,
        motor: mine && this.options.motorFailure ? -MOTOR_FAILURE_COST * g!.failures : 0,
      };
      const score = terms.hunger + terms.fatigue + terms.base + terms.persistence + terms.motor;
      approach.push({ id: b.visible ? 'eat_visible' : 'recall_food', available: true, terms, score, prob: 0, motive: mainMotive(terms), objectId: b.id });
    }
    approach.sort((x, y) => (x.objectId! < y.objectId! ? -1 : 1));
    const candidates = [...approach, ...others];
    const usable = candidates.filter((c) => c.available);
    const top = Math.max(...usable.map((c) => c.score));
    let z = 0;
    for (const c of candidates) c.prob = 0;
    for (const c of usable) z += Math.exp((c.score - top) / DRIVE_SELECTION.temperature);
    for (const c of usable) c.prob = Math.exp((c.score - top) / DRIVE_SELECTION.temperature) / z;
    return { time: p.time, drives: this.drives.levels(), candidates, current: withPersistence && g ? goalOption(g, this.beliefs) : null };
  }

  /** 今の目的に当たる候補 */
  private currentCandidate(ev: DriveEvaluation): Candidate | undefined {
    const g = this.goal;
    if (!g) return undefined;
    return g.kind === 'approach' ? ev.candidates.find((c) => c.objectId === g.objectId) : ev.candidates.find((c) => c.id === g.kind);
  }

  /** 実行中の再評価 (B1 と同じ間隔とヒステリシス)。他の候補が上回ったときだけ目的を変える */
  private reevaluate(p: Percept, ctx: BrainContext): void {
    const ev = this.evaluateGoals(p, true);
    this.lastEvaluation = ev;
    this.nextReevaluate = p.time + DRIVE_SELECTION.reevaluateEvery;
    const cur = this.currentCandidate(ev);
    const curScore = cur?.score ?? -Infinity;
    const better = ev.candidates.filter((c) => c.available && c !== cur && c.score > curScore);
    if (better.length === 0) return;
    const g = this.goal!;
    const excludeObject = g.kind === 'approach' ? g.objectId ?? undefined : undefined;
    const excludeOption = g.kind !== 'approach' ? (g.kind as OptionId) : undefined;
    const next = this.choose(p, ctx, this.evaluateGoals(p, false, excludeObject, excludeOption), null);
    this.endGoal(p.time, this.classifyEnd(ev, next));
    this.start(p, ctx, next.cand, next.ev, 'interrupt', next.forced);
  }

  /** 運動が終わった後: 目的を継続ボーナス付きで評価に入れ、維持・変更・放棄を決める */
  private reconsider(p: Percept, ctx: BrainContext): void {
    const ev = this.evaluateGoals(p, true);
    const pick = this.choose(p, ctx, ev, null);
    const g = this.goal!;
    if (pick.cand.objectId !== undefined && pick.cand.objectId === g.objectId) {
      this.startMotor(p, ctx, pick.cand, ev, 'retained');
      this.pauseNext = true;
      for (const f of this.motorRestartListeners) f(g);
      return;
    }
    this.endGoal(p.time, this.classifyEnd(ev, pick));
    this.start(p, ctx, pick.cand, pick.ev, 'end', pick.forced);
  }

  /** 目的を終えて、新しく選ぶ */
  private endAndSelect(p: Percept, ctx: BrainContext, outcome: GoalOutcome, reason: DecisionReason): void {
    if (this.goal) this.endGoal(p.time, outcome);
    this.current = null;
    this.select(p, ctx, reason);
  }

  /** 新しく選ぶ (継続ボーナスなし。B1 の select と同じく確率で選ぶ) */
  protected override select(p: Percept, ctx: BrainContext, reason: DecisionReason): void {
    const ev = this.evaluateGoals(p, false);
    const pick = this.choose(p, ctx, ev, reason === 'forced' ? this.reflex(p) : null);
    this.start(p, ctx, pick.cand, pick.ev, reason, pick.forced);
  }

  /** 候補から 1 つ選ぶ。反射のときは、反射の行動に当たる最も高い候補 */
  private choose(p: Percept, ctx: BrainContext, ev: DriveEvaluation, forced: OptionId | null): { cand: Candidate; ev: DriveEvaluation; forced: boolean } {
    void p;
    const usable = ev.candidates.filter((c) => c.available);
    if (forced) {
      const match = usable.filter((c) => (forced === 'eat_visible' ? c.id === 'eat_visible' : c.id === forced));
      if (match.length > 0) return { cand: match.reduce((a, b) => (b.score > a.score ? b : a)), ev, forced: true };
    }
    let r = ctx.rng.next();
    for (const c of usable) {
      r -= c.prob;
      if (r <= 0) return { cand: c, ev, forced: false };
    }
    return { cand: usable[usable.length - 1], ev, forced: false };
  }

  /** 新しい目的を始める */
  private start(p: Percept, ctx: BrainContext, cand: Candidate, ev: DriveEvaluation, reason: DecisionReason, forced: boolean): void {
    const motive: Motive = forced && cand.id === 'rest' ? 'fatigue' : forced ? 'hunger' : cand.motive;
    this.goal = {
      kind: isApproach(cand.id) ? 'approach' : (cand.id as GoalKind),
      objectId: cand.objectId ?? null,
      start: p.time,
      motive,
      motorEnds: 0,
      failures: 0,
      startDrive: cand.terms.hunger + cand.terms.base,
    };
    this.startMotor(p, ctx, cand, ev, reason, forced);
  }

  /** 目的のための運動 (行動の選択肢) を始める */
  private startMotor(p: Percept, ctx: BrainContext, cand: Candidate, ev: DriveEvaluation, reason: DecisionReason, forced = false): void {
    const chosen = cand.id;
    const motive = this.goal!.motive;
    this.optionCounts[chosen]++;
    const o: ActiveOption = { id: chosen, start: p.time, target: null, targetId: cand.objectId ?? null, scanDir: ctx.rng.chance(0.5) ? 1 : -1, motive };
    this.current = o;
    if (isApproach(chosen)) o.target = this.beliefs.get(o.targetId)?.pos ?? null;
    else this.initTarget(o, p, ctx);
    this.nextReevaluate = p.time + DRIVE_SELECTION.reevaluateEvery;
    this.lastEvaluation = ev;
    this.lastDecision = {
      ...ev,
      current: chosen,
      chosen,
      objectId: cand.objectId,
      motive,
      reason,
      stateKey: `空腹${bin(ev.drives.hunger)}|疲労${bin(ev.drives.fatigue)}|好奇心${bin(ev.drives.curiosity)}`,
      forced,
      explored: false,
    };
  }

  /** 「対象に近づく」運動の終わり: 時間切れ・行き詰まり・推定位置に着いたが見えない */
  private motorEnded(o: ActiveOption, p: Percept, b: ObjectBelief): boolean {
    if (p.time - o.start >= DRIVE_TIMEOUT[o.id] - 1e-9) return true;
    if (p.stuck) return true;
    // 推定位置に着いたが見えない (運動を始めてすぐの到着は数えない)
    return !b.visible && p.time - o.start >= DRIVE_SELECTION.minDuration && (p.arrived || dist(p.pos, b.pos) < APPROACH_ARRIVE);
  }

  /** 目的の終わり方の推定 (評価の内訳から) */
  private classifyEnd(ev: DriveEvaluation, next: { cand: Candidate; forced: boolean }): GoalOutcome {
    const g = this.goal!;
    if (next.forced) return 'reflex';
    if (g.kind !== 'approach') return 'ended';
    if (isApproach(next.cand.id) && next.cand.objectId !== g.objectId) return 'changed';
    const b = this.beliefs.get(g.objectId);
    if (!b || b.existence / (1 + b.sd) < 0.5) return 'abandoned-belief';
    const cur = this.currentCandidate(ev);
    const motorCost = -(cur?.terms.motor ?? 0);
    const driveDrop = g.startDrive - ((cur?.terms.hunger ?? 0) + (cur?.terms.base ?? 0));
    return motorCost > 0 && motorCost >= driveDrop ? 'abandoned-motor' : 'abandoned-drive';
  }

  private endGoal(time: number, outcome: GoalOutcome): void {
    const g = this.goal;
    if (!g) return;
    const r: GoalRecord = { goal: g, end: time, outcome };
    this.goalHistory.push(r);
    if (this.goalHistory.length > 40) this.goalHistory.shift();
    this.goal = null;
    for (const f of this.goalEndListeners) f(r);
  }

  // ---------- 運動 ----------

  /** 近づく目的の運動の目標は、対象の信念上の推定位置 (見えていれば知覚で更新された位置) */
  private actC1(o: ActiveOption, p: Percept): MotorCommand {
    if (this.pauseNext) {
      this.pauseNext = false;
      return { kind: 'idle' };
    }
    if (!isApproach(o.id)) return this.act(o, p);
    const b = this.beliefs.get(o.targetId);
    if (!b) return { kind: 'idle' };
    o.target = b.pos;
    const d = dist(p.pos, b.pos);
    return { kind: 'goto', target: b.pos, gait: this.drives.hunger > 0.6 || d > 5 ? 'run' : 'walk' };
  }
}

/** 目的に当たる行動の選択肢 (表示用) */
function goalOption(g: Goal, beliefs: BeliefStore): OptionId {
  if (g.kind !== 'approach') return g.kind as OptionId;
  return beliefs.get(g.objectId)?.visible ? 'eat_visible' : 'recall_food';
}
