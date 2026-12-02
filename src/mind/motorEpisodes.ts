import type { MotorCommand } from '../body/body';
import type { Vec2 } from '../core/types';
import type { SpeciesProfile } from '../species/profiles';
import type { OptionId } from './options';
import type { Percept } from './perception';
import type { SpaceBelief } from './spaceBelief';
import { assessCell, bodyCapabilities, type MotionMode, type Passability } from './traversal';

/**
 * (C2b-1) 運動の単位の観察 (docs/DESIGN_COORDINATION.md §4.11.4〜§4.11.6)。
 *
 * 1 つの手段を実行する区間 (今の行動の選択肢 1 つ分) ごとに、
 * 意図 (手段)・開始時の認識・期待とその確かさ・実際の結果・期待との比較・3 つの成果 (運動・目的への寄与・情報) を記録する。
 * **記録するだけで、行動選択・運動・注意には使わない** (挙動は C2a と同一)。
 *
 * C2b-1 の限界: 知能が身体に出しているのは「目標座標への goto」と運動方法だけで、進む向きは身体の回避反射が決める (KI-2)。
 * したがって、ここで記録する「意図」は目標と運動方法だけで、反射が選んだ向きは「意図と実際の差」「反射の介入」として記録する。
 * 予測の質は C2a の推定の質 (壁の厚み・区画化) に縛られる。
 */

/** 区画の推定の写し (開始時の認識) */
interface Snapshot {
  cells: Int32Array;
  cls: Uint8Array;
  conf: Float32Array;
  cost: Float32Array;
  index: Map<number, number>;
  /** 期待が対象にしていた区画: 意図した向きの直線から 1m 以内 (開始時の写しの中) */
  corridor: Set<number>;
}

/** 開始時の期待 (書き換えない) */
export interface EpisodeExpectation {
  /** 運動方法での速さ (m/s)。止まる・回る運動では 0 */
  speed: number;
  /** 目標までの距離 (m)。目標が無ければ null */
  targetDistance: number | null;
  /** 目標へ向かう直線上の区画の推定 (区分ごとの数と、その確かさの平均) */
  path: Record<Passability, number>;
  pathConfidence: number;
  /** 直線上で最初に通過不能と推定した区画までの距離 (無ければ null) */
  firstBlockedAt: number | null;
  /** 直線上の「判断できない」区画の数 (この運動で新しく分かるかもしれない情報) */
  unknownAhead: number;
  /** 目的 (目標) までの推定コスト */
  costToGoal: number | null;
}

/** 実際の結果と、期待との比較 */
export interface EpisodeResult {
  duration: number;
  /** 実際の移動 (m) と、意図した向き (開始時の目標の方向) への移動 (m) */
  distance: number;
  progress: number;
  /** 運動の成果: 実行率 (意図した向きへの移動 ÷ 期待した移動、−1〜1)・向きの一致 (−1〜1)・反射の介入の割合 */
  execution: number | null;
  alignment: number | null;
  reflexShare: number;
  /** 目的への寄与: 目的までの推定コストの減少 (正 = 近づいた) と、その原因ごとの近似 */
  goal: { total: number; move: number; info: number; target: number } | null;
  /** 情報の成果: 新しく証拠が付いた区画、判断できなかったが分かった区画、推定の誤りが分かった区画 */
  info: { newCells: number; newlyKnown: number; corrected: number };
  /** 期待が対象にしていた区画 (意図した向きの通り道と、終わった位置の周り) で、事前の確かさごとの内訳 (確認・新しい情報・認識の誤り) */
  surprise: { confirm: number; newInfo: number; errorLow: number; errorMid: number; errorHigh: number };
}

export interface MotorEpisode {
  id: number;
  start: number;
  end: number | null;
  goal: { kind: string; objectId: string | null } | null;
  option: OptionId;
  /** 意図 (手段)。C2b-1 では目標座標と運動方法だけ */
  intent: { kind: MotorCommand['kind']; target: Vec2 | null; mode: MotionMode | null; dir: number | null };
  startState: { pos: Vec2; heading: number; speed: number };
  expect: EpisodeExpectation;
  result: EpisodeResult | null;
}

/** 通過不能と推定した区画を通るときの、評価上のコスト (1m あたり。コストを有限にするため) */
const BLOCKED_COST = 20;
/** 開始時の推定を写す範囲 (m) */
const SNAPSHOT_RADIUS = 8;
const CLS: Passability[] = ['passable', 'costly', 'blocked', 'unknown'];

export interface EpisodeTotals {
  episodes: number;
  moving: number;
  executionSum: number;
  executionN: number;
  alignmentSum: number;
  alignmentN: number;
  reflexSteps: number;
  moveSteps: number;
  motionOkGoalNo: number;
  goalOkMotionNo: number;
  goalN: number;
  infoEpisodes: number;
  goalMove: number;
  goalInfo: number;
  goalTarget: number;
  confirm: number;
  newInfo: number;
  errorLow: number;
  errorMid: number;
  errorHigh: number;
  recognizedFailures: number;
}

export class MotorEpisodeMonitor {
  current: MotorEpisode | null = null;
  readonly history: MotorEpisode[] = [];
  readonly totals: EpisodeTotals = {
    episodes: 0, moving: 0, executionSum: 0, executionN: 0, alignmentSum: 0, alignmentN: 0, reflexSteps: 0, moveSteps: 0,
    motionOkGoalNo: 0, goalOkMotionNo: 0, goalN: 0, infoEpisodes: 0, goalMove: 0, goalInfo: 0, goalTarget: 0,
    confirm: 0, newInfo: 0, errorLow: 0, errorMid: 0, errorHigh: 0, recognizedFailures: 0,
  };
  private ref: unknown = null;
  private snap: Snapshot | null = null;
  private touched0 = 0;
  private reflexSteps = 0;
  private moveSteps = 0;
  private nextId = 1;
  private lastTarget: Vec2 | null = null;
  /** 開始時の目的の対象 (または運動の目標) の位置 */
  private startTgt: Vec2 | null = null;
  private lastPercept: Percept | null = null;

  constructor(
    private readonly space: SpaceBelief,
    private readonly profile: SpeciesProfile,
  ) {}

  /**
   * 判断の後に毎ステップ呼ぶ。option: 今の行動 (運動の単位の境目は、行動の切り替え)。motor: 身体への命令。
   * goal: 保持している目的。goalTarget: 目的の対象の推定位置 (無ければ運動の目標)
   */
  observe(p: Percept, optionRef: unknown, option: OptionId | null, motor: MotorCommand, goal: { kind: string; objectId: string | null } | null, goalTarget: Vec2 | null): void {
    if (optionRef !== this.ref) {
      if (this.current) this.close(p);
      this.ref = optionRef;
      if (option) this.open(p, option, motor, goal, goalTarget);
    }
    const e = this.current;
    if (e) {
      // 反射の介入: 身体が向きをずらしている (前方の障害物を避けている) ステップ。身体の感覚 (p.blocked) から分かる
      if (motor.kind === 'goto' && (p.speed ?? 0) > 0.3) {
        this.moveSteps++;
        if (p.blocked) this.reflexSteps++;
      }
      if (goalTarget) this.lastTarget = goalTarget;
    }
    this.lastPercept = p;
  }

  /** 試行の終わり */
  finish(): void {
    if (this.current && this.lastPercept) this.close(this.lastPercept);
  }

  private open(p: Percept, option: OptionId, motor: MotorCommand, goal: MotorEpisode['goal'], goalTarget: Vec2 | null): void {
    const sb = this.space;
    const t = p.time;
    const mode: MotionMode | null = motor.kind === 'goto' ? (motor.gait === 'run' ? 'run' : 'walk') : null;
    const cap = bodyCapabilities(this.profile, mode ?? 'walk');
    // 開始時の認識の写し: 周り (8m) の区画の推定
    const cells = sb.cellsWithin(p.pos, SNAPSHOT_RADIUS);
    const snap: Snapshot = {
      cells: Int32Array.from(cells),
      cls: new Uint8Array(cells.length),
      conf: new Float32Array(cells.length),
      cost: new Float32Array(cells.length),
      index: new Map(),
      corridor: new Set(),
    };
    cells.forEach((i, k) => {
      const a = assessCell(sb, i, t, cap);
      snap.cls[k] = CLS.indexOf(a.passability);
      snap.conf[k] = a.confidence;
      snap.cost[k] = Number.isFinite(a.cost) ? a.cost : BLOCKED_COST;
      snap.index.set(i, k);
    });
    this.snap = snap;
    const target = motor.kind === 'goto' ? motor.target : null;
    const dir = target ? Math.atan2(target.z - p.pos.z, target.x - p.pos.x) : null;
    // 直線上の期待
    const path: Record<Passability, number> = { passable: 0, costly: 0, blocked: 0, unknown: 0 };
    let confSum = 0;
    let firstBlockedAt: number | null = null;
    if (target) {
      const d = Math.hypot(target.x - p.pos.x, target.z - p.pos.z);
      let last = -1;
      for (let s = 0.25; s < Math.min(d, SNAPSHOT_RADIUS); s += 0.25) {
        const i = sb.cellOf({ x: p.pos.x + Math.cos(dir!) * s, z: p.pos.z + Math.sin(dir!) * s });
        if (i < 0 || i === last) continue;
        last = i;
        const k = snap.index.get(i);
        const c = k === undefined ? 'unknown' : CLS[snap.cls[k]];
        path[c]++;
        confSum += k === undefined ? 0 : snap.conf[k];
        if (c === 'blocked' && firstBlockedAt === null) firstBlockedAt = s;
      }
    }
    if (target) {
      const d = Math.min(Math.hypot(target.x - p.pos.x, target.z - p.pos.z), SNAPSHOT_RADIUS);
      for (let s = 0; s <= d; s += 0.5) {
        for (const i of sb.cellsWithin({ x: p.pos.x + Math.cos(dir!) * s, z: p.pos.z + Math.sin(dir!) * s }, 1)) if (snap.index.has(i)) snap.corridor.add(i);
      }
    } else for (const i of sb.cellsWithin(p.pos, 1.5)) if (snap.index.has(i)) snap.corridor.add(i);
    const nPath = path.passable + path.costly + path.blocked + path.unknown;
    const tgt = goalTarget ?? target;
    const expect: EpisodeExpectation = {
      speed: mode ? cap.speed : 0,
      targetDistance: target ? Math.hypot(target.x - p.pos.x, target.z - p.pos.z) : null,
      path,
      pathConfidence: nPath > 0 ? confSum / nPath : 0,
      firstBlockedAt,
      unknownAhead: path.unknown,
      costToGoal: tgt ? this.costLine(p.pos, tgt, 'old', t) : null,
    };
    this.current = {
      id: this.nextId++,
      start: t,
      end: null,
      goal,
      option,
      intent: { kind: motor.kind, target: target ? { ...target } : null, mode, dir },
      startState: { pos: { ...p.pos }, heading: p.heading, speed: p.speed ?? 0 },
      // 開始時の期待は書き換えない
      expect: Object.freeze({ ...expect, path: Object.freeze({ ...path }) }) as EpisodeExpectation,
      result: null,
    };
    this.lastTarget = tgt ? { ...tgt } : null;
    this.startTgt = tgt ? { ...tgt } : null;
    this.touched0 = sb.touchedCount;
    this.reflexSteps = 0;
    this.moveSteps = 0;
  }

  private close(p: Percept): void {
    const e = this.current!;
    const sb = this.space;
    const t = p.time;
    const duration = Math.max(0, t - e.start);
    const dx = p.pos.x - e.startState.pos.x;
    const dz = p.pos.z - e.startState.pos.z;
    const distance = Math.hypot(dx, dz);
    const progress = e.intent.dir === null ? 0 : dx * Math.cos(e.intent.dir) + dz * Math.sin(e.intent.dir);
    // 運動の成果
    let execution: number | null = null;
    let alignment: number | null = null;
    if (e.intent.kind === 'goto' && duration >= 0.5) {
      const expected = Math.max(0.2, Math.min(e.expect.speed * duration, e.expect.targetDistance ?? Infinity));
      execution = Math.max(-1, Math.min(1, progress / expected));
      if (distance > 0.2 && e.intent.dir !== null) alignment = Math.cos(Math.atan2(dz, dx) - e.intent.dir);
    }
    const reflexShare = this.moveSteps > 0 ? this.reflexSteps / this.moveSteps : 0;
    // 目的への寄与と、その原因ごとの近似 (§4.11.6)
    let goal: EpisodeResult['goal'] = null;
    const startTarget = this.startTgt;
    const endTarget = this.lastTarget ?? startTarget;
    if (startTarget && endTarget && e.expect.costToGoal !== null) {
      const cStart = e.expect.costToGoal;
      const cMove = this.costLine(p.pos, startTarget, 'old', t);
      const cInfo = this.costLine(p.pos, startTarget, 'new', t);
      const cEnd = this.costLine(p.pos, endTarget, 'new', t);
      goal = { total: cStart - cEnd, move: cStart - cMove, info: cMove - cInfo, target: cInfo - cEnd };
    }
    // 情報の成果と驚き: 期待が対象にしていた区画 (意図した向きの通り道と、終わった位置の周り) のうち、
    // この運動の間に新しい証拠が加わった区画について、開始時の推定と今の推定を比べる
    const snap = this.snap!;
    const focus = new Set(snap.corridor);
    for (const i of sb.cellsWithin(p.pos, 1)) if (snap.index.has(i)) focus.add(i);
    const info = { newCells: sb.touchedCount - this.touched0, newlyKnown: 0, corrected: 0 };
    const surprise = { confirm: 0, newInfo: 0, errorLow: 0, errorMid: 0, errorHigh: 0 };
    const cap = bodyCapabilities(this.profile, e.intent.mode ?? 'walk');
    for (const i of focus) {
      const k = snap.index.get(i)!;
      if (!sb.updatedSince(i, e.start)) continue;
      const before = CLS[snap.cls[k]];
      const now = assessCell(sb, i, t, cap).passability;
      if (before === 'unknown') {
        if (now !== 'unknown') {
          info.newlyKnown++;
          surprise.newInfo++;
        }
        continue;
      }
      const wasOpen = before === 'passable' || before === 'costly';
      const isOpen = now === 'passable' || now === 'costly';
      if (now === 'unknown' || wasOpen === isOpen) {
        surprise.confirm++;
        continue;
      }
      // 認識の誤り (通れると思っていたが通れない / 通れないと思っていたが通れた)。事前の確かさで分ける
      info.corrected++;
      const c = snap.conf[k];
      if (c < 0.4) surprise.errorLow++;
      else if (c < 0.7) surprise.errorMid++;
      else surprise.errorHigh++;
    }
    e.end = t;
    e.result = { duration, distance, progress, execution, alignment, reflexShare, goal, info, surprise };
    this.history.push(e);
    if (this.history.length > 30) this.history.shift();
    this.accumulate(e.result);
    this.current = null;
    this.snap = null;
  }

  private accumulate(r: EpisodeResult): void {
    const T = this.totals;
    T.episodes++;
    if (r.execution !== null) {
      T.moving++;
      T.executionSum += r.execution;
      T.executionN++;
      if (r.execution < 0.3 && r.duration >= 1) T.recognizedFailures++;
    }
    if (r.alignment !== null) {
      T.alignmentSum += r.alignment;
      T.alignmentN++;
    }
    T.reflexSteps += this.reflexSteps;
    T.moveSteps += this.moveSteps;
    if (r.goal && r.execution !== null) {
      T.goalN++;
      T.goalMove += r.goal.move;
      T.goalInfo += r.goal.info;
      T.goalTarget += r.goal.target;
      if (r.execution >= 0.6 && r.goal.total <= 0) T.motionOkGoalNo++;
      if (r.execution < 0.3 && r.goal.total > 0.5) T.goalOkMotionNo++;
    }
    if (r.info.newlyKnown + r.info.corrected >= 3) T.infoEpisodes++;
    T.confirm += r.surprise.confirm;
    T.newInfo += r.surprise.newInfo;
    T.errorLow += r.surprise.errorLow;
    T.errorMid += r.surprise.errorMid;
    T.errorHigh += r.surprise.errorHigh;
  }

  /**
   * 点 from から目標 to までの、直線上の推定コスト。beliefs: 'old' = 開始時の推定の写し (写しの外は判断できない区画とみなす)、
   * 'new' = 今の推定。通過不能と推定した区画は 1m あたり BLOCKED_COST とする (局所的な近似。§4.6 の 5 の限界がある)
   */
  private costLine(from: Vec2, to: Vec2, beliefs: 'old' | 'new', time: number): number {
    const sb = this.space;
    const d = Math.hypot(to.x - from.x, to.z - from.z);
    const a = Math.atan2(to.z - from.z, to.x - from.x);
    const cap = bodyCapabilities(this.profile, 'walk');
    const unknownCost = 3;
    let c = 0;
    for (let s = 0.125; s < d; s += 0.25) {
      const i = sb.cellOf({ x: from.x + Math.cos(a) * s, z: from.z + Math.sin(a) * s });
      let per = unknownCost;
      if (i >= 0) {
        if (beliefs === 'old') {
          const k = this.snap?.index.get(i);
          if (k !== undefined) per = this.snap!.cost[k];
        } else {
          const r = assessCell(sb, i, time, cap);
          per = Number.isFinite(r.cost) ? r.cost : BLOCKED_COST;
        }
      }
      c += per * 0.25;
    }
    return c;
  }
}
