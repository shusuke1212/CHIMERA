import type { Body } from '../body/body';
import { GoalBrain } from '../mind/goalBrain';
import type { Mind } from '../mind/mind';

/**
 * (C2b-1) 運動の単位の観察のまとめ。個体自身の記録 (知能の側) と、真の世界の側の「物理的な運動不能」を合わせる。
 * 判断・乱数・身体には影響しない。
 *
 * 失敗の 3 つの区別 (docs/DESIGN_COORDINATION.md §4.11.10):
 * - 計測上の失敗: 身体の直線距離の行き詰まり判定 (observation.bodyStuckEvents) と時間切れ
 * - 物理的な運動不能: 真の世界で、進もうとしたのに障害物に押し戻されてほとんど動けなかった (ここで数える)
 * - 個体が認識した失敗: 個体の運動の単位で、意図した向きへの実行率が低かった (recognizedFailures)
 */
export interface EpisodeSummary {
  episodes: number;
  /** 移動の運動 (goto) の単位の数 */
  motionEpisodes: number;
  /** 運動の成果: 実行率 (意図した向きへの移動 ÷ 期待した移動) と向きの一致の平均 */
  meanExecution: number | null;
  meanAlignment: number | null;
  /** 移動中に身体の反射が向きをずらしていた時間の割合 */
  reflexShare: number | null;
  /** 運動の成果は高い (実行率 0.6 以上) が目的への寄与が無い (推定コストが下がらない) 運動の割合 */
  motionOkGoalNo: number | null;
  /** 運動の成果は低い (実行率 0.3 未満) が目的への寄与がある運動の割合 */
  goalOkMotionNo: number | null;
  /** 情報の成果 (判断できなかった区画が分かった・推定の誤りが分かった区画が 3 つ以上) がある運動の割合 */
  infoShare: number | null;
  /** 目的までの推定コストの減少の、原因ごとの平均 (移動の運動 1 回あたり) */
  goalByMove: number | null;
  goalByInfo: number | null;
  goalByTarget: number | null;
  /** 期待が対象にしていた区画の内訳: 確認・新しい情報・認識の誤り (事前の確かさが低い / 中 / 高) */
  surprise: { confirm: number; newInfo: number; errorLow: number; errorMid: number; errorHigh: number };
  /** 個体が認識した失敗 (実行率 0.3 未満で 1 秒以上続いた移動の運動) */
  recognizedFailures: number;
  /** 物理的な運動不能 (真の世界: 進もうとして押し戻され、ほとんど動けなかった) が始まった回数 */
  physicalBlocks: number;
}

export class EpisodeObserver {
  readonly active: boolean;
  private readonly brain: GoalBrain | null;
  private physicalBlocks = 0;
  private wasBlocked = false;

  constructor(brain: Mind) {
    this.brain = brain instanceof GoalBrain && brain.episodes ? brain : null;
    this.active = this.brain !== null;
  }

  /** 身体が動いた後 (真の世界の側) */
  afterMove(body: Body, dt: number): void {
    if (!this.active) return;
    const blocked = body.contactAngle !== null && body.speed > 0.3 && body.lastStepDistance < 0.35 * body.speed * dt;
    if (blocked && !this.wasBlocked) this.physicalBlocks++;
    this.wasBlocked = blocked;
  }

  summary(): EpisodeSummary | null {
    if (!this.brain?.episodes) return null;
    const T = this.brain.episodes.totals;
    const div = (a: number, b: number) => (b > 0 ? a / b : null);
    return {
      episodes: T.episodes,
      motionEpisodes: T.moving,
      meanExecution: div(T.executionSum, T.executionN),
      meanAlignment: div(T.alignmentSum, T.alignmentN),
      reflexShare: div(T.reflexSteps, T.moveSteps),
      motionOkGoalNo: div(T.motionOkGoalNo, T.goalN),
      goalOkMotionNo: div(T.goalOkMotionNo, T.goalN),
      infoShare: div(T.infoEpisodes, T.episodes),
      goalByMove: div(T.goalMove, T.goalN),
      goalByInfo: div(T.goalInfo, T.goalN),
      goalByTarget: div(T.goalTarget, T.goalN),
      surprise: { confirm: T.confirm, newInfo: T.newInfo, errorLow: T.errorLow, errorMid: T.errorMid, errorHigh: T.errorHigh },
      recognizedFailures: T.recognizedFailures,
      physicalBlocks: this.physicalBlocks,
    };
  }
}
