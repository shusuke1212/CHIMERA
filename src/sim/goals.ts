import { DriveBrain } from '../mind/driveBrain';
import { GOAL_OUTCOMES, GoalBrain, type GoalOutcome, type GoalRecord } from '../mind/goalBrain';
import type { Mind } from '../mind/mind';
import type { Percept } from '../mind/perception';

/**
 * (C1) 目的と接近の観察。知能の外側から記録するだけで、判断・乱数・身体には影響しない。
 * - 接近の連続性: v0.2 系の知能 (v0.2・R1・B1・C1) すべてで記録する (同じ尺度で比べるため)
 * - 目的の記録: C1 (目的を運動とは別に持つ知能) のときだけ
 */
export interface GoalSummary {
  /** 接近を続けている間に、向かう対象が別の物体に替わった回数 */
  targetSwitches: number;
  /** そのうち 1 秒以内に元の物体へ戻った (往復) 回数 */
  targetFlipBacks: number;
  /** 接近中の対象が視野から消えた回数 */
  lostTargets: number;
  /** そのうち 15 秒以内に同じ物体を食べた回数 */
  lostThenEaten: number;
  /** (C1 のみ) 目的の記録 */
  goals?: {
    /** 「対象に近づく」目的の数 */
    approachGoals: number;
    /** 「対象に近づく」目的の終わり方 */
    outcomes: Record<GoalOutcome, number>;
    /** 運動が終わったが目的を維持して運動をやり直した回数 */
    motorRestarts: number;
    /** 「対象に近づく」目的の平均の長さ (秒) */
    meanApproachSec: number | null;
    /** 「対象に近づく」目的の間で、対象が見えていなかった時間の割合 */
    unseenShare: number | null;
  };
}

const APPROACH_IDS = ['eat_visible', 'recall_food'];
const FLIP_WINDOW = 1;
const EATEN_WINDOW = 15;

export class GoalObserver {
  readonly active: boolean;
  private targetSwitches = 0;
  private targetFlipBacks = 0;
  private lostTargets = 0;
  private lostThenEaten = 0;
  private lastTarget: string | null = null;
  private prevTarget: { id: string; at: number } | null = null;
  private lastCurrent: unknown = null;
  private visibleIds = new Set<string>();
  private pendingLost: { id: string; until: number }[] = [];
  private readonly justAte = new Set<string>();
  // C1
  private readonly goalBrain: GoalBrain | null;
  private readonly outcomes = Object.fromEntries(GOAL_OUTCOMES.map((o) => [o, 0])) as Record<GoalOutcome, number>;
  private approachGoals = 0;
  private approachTime = 0;
  private unseenTime = 0;
  private motorRestarts = 0;

  constructor(private readonly brain: Mind) {
    this.active = brain instanceof DriveBrain;
    this.goalBrain = brain instanceof GoalBrain ? brain : null;
    this.goalBrain?.goalEndListeners.push((r) => this.onGoalEnd(r));
    this.goalBrain?.motorRestartListeners.push(() => this.motorRestarts++);
  }

  /** decide() の直後 */
  afterDecide(p: Percept): void {
    if (!this.active) return;
    const now = new Set<string>();
    for (const o of p.visible) if (o.kind === 'food') now.add(o.id);
    const cur = this.brain.current as { id: string; targetId?: string | null } | null;
    const approaching = !!cur && APPROACH_IDS.includes(cur.id);
    // 接近の対象の切替と往復 (同じ接近が続いている間、または C1 で同じ目的が続いている間)
    const target = approaching ? cur!.targetId ?? null : null;
    const continuing = approaching && (cur === this.lastCurrent || (this.goalBrain !== null && this.goalBrain.goal?.kind === 'approach'));
    if (continuing && target && this.lastTarget && target !== this.lastTarget) {
      this.targetSwitches++;
      if (this.prevTarget && this.prevTarget.id === target && p.time - this.prevTarget.at <= FLIP_WINDOW) this.targetFlipBacks++;
      this.prevTarget = { id: this.lastTarget, at: p.time };
    }
    if (!continuing) this.prevTarget = null;
    // 直前まで接近していた対象が視野から消えた (食べて消えた場合は除く)
    const last = this.lastTarget;
    if (last && this.visibleIds.has(last) && !now.has(last) && !this.justAte.has(last)) {
      this.lostTargets++;
      this.pendingLost.push({ id: last, until: p.time + EATEN_WINDOW });
    }
    this.justAte.clear();
    this.pendingLost = this.pendingLost.filter((x) => x.until >= p.time);
    this.lastTarget = target;
    this.lastCurrent = cur;
    this.visibleIds = now;
    // C1: 目的の間に対象が見えていなかった時間
    const g = this.goalBrain?.goal;
    if (g?.kind === 'approach') {
      this.approachTime += p.dt;
      if (!g.objectId || !now.has(g.objectId)) this.unseenTime += p.dt;
    }
  }

  /** 食べたとき (摂食の反射の後) */
  onAte(id: string): void {
    this.justAte.add(id);
    const i = this.pendingLost.findIndex((x) => x.id === id);
    if (i >= 0) {
      this.lostThenEaten++;
      this.pendingLost.splice(i, 1);
    }
  }

  private onGoalEnd(r: GoalRecord): void {
    if (r.goal.kind !== 'approach') return;
    this.approachGoals++;
    this.outcomes[r.outcome]++;
    this.approachSecSum += r.end - r.goal.start;
  }
  private approachSecSum = 0;

  summary(): GoalSummary {
    return {
      targetSwitches: this.targetSwitches,
      targetFlipBacks: this.targetFlipBacks,
      lostTargets: this.lostTargets,
      lostThenEaten: this.lostThenEaten,
      ...(this.goalBrain
        ? {
            goals: {
              approachGoals: this.approachGoals,
              outcomes: { ...this.outcomes },
              motorRestarts: this.motorRestarts,
              meanApproachSec: this.approachGoals > 0 ? this.approachSecSum / this.approachGoals : null,
              unseenShare: this.approachTime > 0 ? this.unseenTime / this.approachTime : null,
            },
          }
        : {}),
    };
  }
}
