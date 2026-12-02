import { add, dist, fromAngle, scale } from '../core/math';
import type { Rng } from '../core/rng';
import type { Vec2 } from '../core/types';
import type { MotorCommand } from '../body/body';
import type { SpeciesProfile } from '../species/profiles';
import type { BrainContext } from './brain';
import { Drives, type DriveInput, type DriveLevels } from './drives';
import type { QLearner } from './learner';
import { Attention } from './attention';
import { Memory } from './memory';
import { SpatialKnowledge } from './spatialKnowledge';
import type { Mind } from './mind';
import { OPTION_IDS, type OptionId } from './options';
import type { Percept } from './perception';

/** 行動を選んだ主な動機 */
export type Motive = 'hunger' | 'fatigue' | 'curiosity' | 'base';

export const MOTIVE_LABELS: Record<Motive, string> = {
  hunger: '空腹',
  fatigue: '疲労',
  curiosity: '好奇心',
  base: '基礎',
};

/** 1 つの行動候補の評価。点数 = 各項の合計 */
export interface Candidate {
  id: OptionId;
  available: boolean;
  /**
   * 各内部状態からの寄与 (負はコスト)。base は内部状態によらない定数、persistence は継続ボーナス。
   * (C1) motor: 目的のために行った運動が行き詰まった・時間切れになった経験 (負)
   */
  terms: { hunger: number; fatigue: number; curiosity: number; base: number; persistence: number; motor?: number };
  score: number;
  /** ソフトマックスでの選択確率 (選べない候補は 0) */
  prob: number;
  motive: Motive;
  /** (C1) 「対象に近づく」候補が参照する信念の対象 */
  objectId?: string;
}

/** (C1) retained: 運動が終わったが、評価の結果、目的を維持して運動をやり直した */
export type DecisionReason = 'start' | 'end' | 'interrupt' | 'forced' | 'retained';

export const REASON_LABELS: Record<DecisionReason, string> = {
  start: '開始',
  end: '前の行動が終了',
  interrupt: '中断して切替',
  forced: '反射',
  retained: '運動は終了・目的を維持',
};

export interface DriveEvaluation {
  time: number;
  drives: DriveLevels;
  candidates: Candidate[];
  current: OptionId | null;
}

export interface DriveDecision extends DriveEvaluation {
  chosen: OptionId;
  /** (C1) 選ばれた「対象に近づく」候補の対象 */
  objectId?: string;
  motive: Motive;
  reason: DecisionReason;
  stateKey: string;
  forced: boolean;
  explored: false;
}

export interface ActiveOption {
  id: OptionId;
  start: number;
  target: Vec2 | null;
  targetId: string | null;
  scanDir: 1 | -1;
  motive: Motive;
}

/** 行動選択の定数 (仮置き。E1 の比較実験で調整する) */
export const DRIVE_SELECTION = {
  /** ソフトマックスの温度。小さいほど最高点の行動に集中する */
  temperature: 0.12,
  /** 今の行動を続ける場合のボーナス。これを超える差が付かないと中断しない */
  persistence: 0.3,
  /** 行動を始めてから中断を検討するまでの最低時間 (秒) */
  minDuration: 1.5,
  /** 実行中の行動を評価し直す間隔 (秒) */
  reevaluateEvery: 1.0,
  /** 休息は疲労がここまで下がったら終える */
  restUntilFatigue: 0.1,
  /** 休息の最低時間 (秒)。始めてすぐ終わる細切れの休息を防ぐ */
  minRest: 3,
};

/**
 * 研究用モデル (R 系) の設定。既定値 (V02_OPTIONS) では v0.2 と完全に同じ動作になる (指紋で検査)。
 * v0.2 そのもの (mindModel 'drives') は常に既定値で動く。
 */
export interface DriveBrainOptions {
  /** 探索の到着判定の不整合を直す (R1)。v0.1・v0.2 には不整合がある (docs/KNOWN_ISSUES.md) */
  fixExploreArrival: boolean;
  /** 比較条件: 探索の行き先選びに探索履歴 (新規性) を使う */
  spatialHistory: boolean;
  /** 比較条件: 目撃の記憶 (最後に確認したターゲット位置) を判断に使う */
  sightingMemory: boolean;
  /** 比較条件: 食べた場所の記憶を判断に使う */
  siteMemory: boolean;
  /** 比較条件: 継続ボーナスを使う */
  persistence: boolean;
  /** (B1) 空間の知識 (区画・物体ごとの最後に見た時刻と確かさ) を持つ。記録するだけで、行動選択には使わない */
  spatialKnowledge: boolean;
  /** (B1) 注意で見る方向を選び、頭を回す。false なら頭は正面のまま (比較条件「頭を正面に固定」) */
  headAttention: boolean;
  /** (C1) 目的を運動とは別に保持し、変更・放棄を評価で決める (GoalBrain)。false なら B1 と同じ */
  goalRetention: boolean;
  /** (C1) 運動の失敗 (行き詰まり・時間切れ) の経験を目的の評価に入れる */
  motorFailure: boolean;
  /** (C2a) 空間の特徴の信念を持ち、身体と空間の関係を評価する (観察・表示だけで、判断には使わない) */
  spaceBelief: boolean;
  /** (C2b-1) 運動の単位ごとに、意図・期待・結果・3 つの成果を記録する (観察だけで、判断には使わない) */
  motorEpisodes: boolean;
}

export const V02_OPTIONS: Readonly<DriveBrainOptions> = Object.freeze({
  fixExploreArrival: false,
  spatialHistory: true,
  sightingMemory: true,
  siteMemory: true,
  persistence: true,
  spatialKnowledge: false,
  headAttention: false,
  goalRetention: false,
  motorFailure: false,
  spaceBelief: false,
  motorEpisodes: false,
});

/** 探索の到着とみなす距離 (R1)。行動の実行で停止を命じる距離と同じにする */
const EXPLORE_ARRIVE = 0.5;

export const DRIVE_TIMEOUT: Record<OptionId, number> = {
  eat_visible: 8,
  recall_food: 12,
  forage_site: 15,
  follow_scent: 2.5,
  explore: 10,
  scan: 1.8,
  rest: 30,
};

const HISTORY_INTERVAL = 0.5;
const MAX_HISTORY = 2400;

/** 内部状態の時系列の 1 点 [時刻, エネルギー, 空腹度, 疲労度, 好奇心] */
export type DriveSample = [number, number, number, number, number];

/**
 * v0.2 (E1) の知能: 複数の内部状態から行動候補を評価し、確率的に選ぶ。
 * 実行中の行動は継続ボーナス付きで評価し直し、他の候補がそれを上回ったときだけ中断する。
 * 学習は行わない (learner は共通インタフェースのために持つだけ)。
 */
export class DriveBrain implements Mind {
  readonly memory: Memory;
  readonly drives: Drives;
  current: ActiveOption | null = null;
  lastDecision: DriveDecision | null = null;
  /** 直近の評価 (選択しなかった再評価も含む)。画面表示用 */
  lastEvaluation: DriveEvaluation | null = null;
  lastPercept: Percept | null = null;
  readonly history: DriveSample[] = [];
  readonly optionCounts = Object.fromEntries(OPTION_IDS.map((id) => [id, 0])) as Record<OptionId, number>;
  /** 試行中の内部状態の時間平均 */
  private sum: DriveLevels = { energy: 0, hunger: 0, fatigue: 0, curiosity: 0 };
  private sumTime = 0;
  private lastPos: Vec2 | null = null;
  private lastCell = -1;
  protected lastGait: 'walk' | 'run' | null = null;
  protected nextReevaluate = 0;
  /** (B1) 空間の知識。B1 のときだけ持つ */
  readonly knowledge: SpatialKnowledge | null = null;
  /** (B1) 注意 (どこを見るか)。頭を正面に固定したときは null */
  readonly attention: Attention | null = null;

  constructor(
    readonly profile: SpeciesProfile,
    readonly learner: QLearner,
    world: { width: number; depth: number },
    energy01: number,
    readonly options: Readonly<DriveBrainOptions> = V02_OPTIONS,
  ) {
    this.memory = new Memory(world.width, world.depth, profile.mind.workingMemorySeconds);
    this.drives = new Drives(profile.drives, energy01);
    if (options.spatialKnowledge) {
      const s = profile.senses;
      this.knowledge = new SpatialKnowledge(world.width, world.depth, s.visionRange, s.noise);
      if (options.headAttention) {
        this.attention = new Attention(
          { fov: (s.fovDeg * Math.PI) / 180, range: s.visionRange, headRange: profile.body.headRange },
          this.knowledge,
        );
      }
    }
  }

  /** (B1) 知覚に視線の先の地面の区画を入れてほしいか */
  get wantsGround(): boolean {
    return this.knowledge !== null;
  }

  /** 実行中の行動に付く継続ボーナス */
  get persistenceBonus(): number {
    return this.options.persistence ? DRIVE_SELECTION.persistence : 0;
  }

  meanDrives(): DriveLevels | null {
    if (this.sumTime <= 0) return null;
    const t = this.sumTime;
    return { energy: this.sum.energy / t, hunger: this.sum.hunger / t, fatigue: this.sum.fatigue / t, curiosity: this.sum.curiosity / t };
  }

  addReward(): void {}

  onAte(pos: Vec2, foodId: string, time: number): void {
    this.memory.recordFood(pos, time);
    this.memory.forget(foodId);
    this.drives.onAte();
  }

  finish(): void {
    this.current = null;
  }

  decide(p: Percept, ctx: BrainContext): MotorCommand {
    this.lastPercept = p;
    this.updateDrives(p);
    this.memory.observe(p, ctx.canSee);

    const cur = this.current;
    if (cur && this.shouldTerminate(cur, p)) {
      this.current = null;
      this.select(p, ctx, 'end');
    } else if (!cur) {
      this.select(p, ctx, 'start');
    } else if (this.reflex(p) && this.reflex(p) !== cur.id) {
      this.select(p, ctx, 'forced');
    } else if (p.time >= this.nextReevaluate && p.time - cur.start >= DRIVE_SELECTION.minDuration) {
      // 継続ボーナス付きで評価し直し、他の候補が上回ったときだけ中断する (ヒステリシス)
      const ev = this.evaluate(p, cur.id);
      this.lastEvaluation = ev;
      this.nextReevaluate = p.time + DRIVE_SELECTION.reevaluateEvery;
      const curScore = ev.candidates.find((c) => c.id === cur.id)!.score;
      const better = ev.candidates.filter((c) => c.available && c.id !== cur.id && c.score > curScore);
      if (better.length > 0) {
        this.current = null;
        this.select(p, ctx, 'interrupt', cur.id);
      }
    }
    return this.finishMotor(this.act(this.current!, p), p);
  }

  /** 運動の命令を仕上げる: 歩様の記録と、(B1) 空間の知識・注意による見る方向 */
  protected finishMotor(motor: MotorCommand, p: Percept): MotorCommand {
    this.lastGait = motor.kind === 'goto' ? motor.gait : null;
    // (B1) 空間の知識と注意。乱数を使わず、行動選択には影響しない (頭の向きを通じて次の知覚を変える)
    this.knowledge?.observe(p, (id) => this.memory.working.has(id));
    if (this.attention) return { ...motor, look: this.attention.update(this.attentionInput(p)) };
    return motor;
  }

  /** (B1) 注意への入力: 内部状態・固有感覚・記憶 (目撃した位置・食べた場所の価値) */
  attentionInput(p: Percept) {
    const cues: { pos: Vec2; weight: number }[] = [];
    if (this.options.sightingMemory) {
      for (const e of this.memory.working.values()) if (e.kind === 'food') cues.push({ pos: e.pos, weight: 1 });
    }
    if (this.options.siteMemory) {
      const fv = this.memory.foodValue;
      for (let i = 0; i < fv.length; i++) if (fv[i] >= 0.05) cues.push({ pos: this.memory.cellCenter(i), weight: Math.min(1, fv[i]) });
    }
    return {
      time: p.time,
      pos: p.pos,
      heading: p.heading,
      head: p.head ?? 0,
      curiosity: this.drives.curiosity,
      hunger: this.drives.hunger,
      speed01: Math.min(1, (p.speed ?? 0) / this.profile.body.runSpeed),
      foodCues: cues,
    };
  }

  // ---------- 内部状態 ----------

  protected updateDrives(p: Percept): void {
    const moved = this.lastPos ? dist(this.lastPos, p.pos) : 0;
    this.lastPos = p.pos;
    const cell = this.memory.cellIndex(p.pos);
    // 区画の新規性は、その区画での滞在が加算される前に読む
    const novelPlace = cell !== this.lastCell ? this.memory.novelty(p.pos) : 0;
    this.lastCell = cell;
    let newObjects = 0;
    for (const o of p.visible) if (o.kind !== 'agent' && !this.memory.working.has(o.id)) newObjects++;

    this.drives.update({
      dt: p.dt,
      energy01: p.energy01,
      moved,
      running: this.lastGait === 'run',
      resting: this.current?.id === 'rest',
      scanning: this.current?.id === 'scan',
      novelPlace,
      newObjects,
      ...this.driveInputOverride(),
    });

    const d = this.drives;
    this.sum.energy += d.energy * p.dt;
    this.sum.hunger += d.hunger * p.dt;
    this.sum.fatigue += d.fatigue * p.dt;
    this.sum.curiosity += d.curiosity * p.dt;
    this.sumTime += p.dt;
    const last = this.history.at(-1);
    if (!last || p.time - last[0] >= HISTORY_INTERVAL - 1e-9) {
      this.history.push([+p.time.toFixed(2), d.energy, d.hunger, d.fatigue, d.curiosity]);
      if (this.history.length > MAX_HISTORY) this.history.shift();
    }
  }

  /** (AF-3) 内部状態の入力を知能ごとに変える余地。既存の知能では何も変えない */
  protected driveInputOverride(): Partial<DriveInput> {
    return {};
  }

  // ---------- 評価と選択 ----------

  availability(p: Percept): Record<OptionId, boolean> {
    return {
      eat_visible: p.visible.some((o) => o.kind === 'food'),
      recall_food: this.options.sightingMemory && this.memory.nearestRememberedFood(p.pos) !== null,
      forage_site: this.options.siteMemory && this.memory.bestFoodSite(p.pos) !== null,
      follow_scent: p.smell.bearing !== null,
      explore: true,
      scan: true,
      rest: true,
    };
  }

  /**
   * 候補ごとの点数 = 内部状態 × 重み の和 (− コスト) + 基礎点 (+ 継続ボーナス)。
   * 数値は仮置き。docs/DESIGN_v0.2.md §3.2 の式を E1 の 4 状態に当てはめたもの。
   */
  evaluate(p: Percept, current: OptionId | null, exclude?: OptionId): DriveEvaluation {
    const { hunger: h, fatigue: f, curiosity: c } = this.drives;
    const m = this.profile.mind;
    const avail = this.availability(p);
    if (exclude) avail[exclude] = false;
    const nearest = p.visible.filter((o) => o.kind === 'food').reduce((a, o) => Math.min(a, o.distance), Infinity);
    const prox = Number.isFinite(nearest) ? 1 / (1 + 0.08 * nearest) : 0;

    const raw: Record<OptionId, Omit<Candidate['terms'], 'persistence'>> = {
      eat_visible: { hunger: 1.5 * h * prox, fatigue: -0.2 * f, curiosity: 0, base: 0.2 },
      recall_food: { hunger: 1.2 * h, fatigue: -0.3 * f, curiosity: 0, base: 0 },
      forage_site: { hunger: 1.1 * h, fatigue: -0.4 * f, curiosity: 0, base: 0 },
      follow_scent: { hunger: 0.9 * h * m.scentBias, fatigue: -0.3 * f, curiosity: 0, base: 0 },
      explore: { hunger: 0.45 * h, fatigue: -0.6 * f, curiosity: 0.75 * m.curiosity * c, base: 0.05 },
      scan: { hunger: 0.2 * h, fatigue: -0.1 * f, curiosity: 0.55 * m.scanBias * c, base: 0.05 },
      rest: { hunger: -0.4 * h, fatigue: 1.3 * f, curiosity: 0, base: 0.05 },
    };

    const candidates: Candidate[] = OPTION_IDS.map((id) => {
      const persistence = id === current ? this.persistenceBonus : 0;
      const terms = { ...raw[id], persistence };
      const score = terms.hunger + terms.fatigue + terms.curiosity + terms.base + terms.persistence;
      return { id, available: avail[id], terms, score, prob: 0, motive: mainMotive(terms) };
    });

    // ソフトマックス (選べる候補のみ)
    const usable = candidates.filter((x) => x.available);
    const top = Math.max(...usable.map((x) => x.score));
    let z = 0;
    for (const x of usable) z += Math.exp((x.score - top) / DRIVE_SELECTION.temperature);
    for (const x of usable) x.prob = Math.exp((x.score - top) / DRIVE_SELECTION.temperature) / z;

    return { time: p.time, drives: this.drives.levels(), candidates, current };
  }

  /** 反射: 極端な状態では評価より優先する */
  protected reflex(p: Percept): OptionId | null {
    if (this.drives.hunger > 0.9 && p.visible.some((o) => o.kind === 'food')) return 'eat_visible';
    if (this.drives.fatigue > 0.95) return 'rest';
    return null;
  }

  /** @param exclude 中断した行動。中断直後に同じ行動を選び直さないよう候補から外す */
  protected select(p: Percept, ctx: BrainContext, reason: DecisionReason, exclude?: OptionId): void {
    const forced = reason === 'forced' ? this.reflex(p) : null;
    const ev = this.evaluate(p, null, exclude);
    const chosen = forced ?? sample(ev.candidates, ctx.rng);
    const cand = ev.candidates.find((c) => c.id === chosen)!;
    const motive: Motive = forced === 'rest' ? 'fatigue' : forced === 'eat_visible' ? 'hunger' : cand.motive;

    this.optionCounts[chosen]++;
    this.current = {
      id: chosen,
      start: p.time,
      target: null,
      targetId: null,
      scanDir: ctx.rng.chance(0.5) ? 1 : -1,
      motive,
    };
    this.initTarget(this.current, p, ctx);
    this.nextReevaluate = p.time + DRIVE_SELECTION.reevaluateEvery;
    this.lastEvaluation = ev;
    this.lastDecision = {
      ...ev,
      current: chosen,
      chosen,
      motive,
      reason,
      stateKey: `空腹${bin(ev.drives.hunger)}|疲労${bin(ev.drives.fatigue)}|好奇心${bin(ev.drives.curiosity)}`,
      forced: forced !== null,
      explored: false,
    };
  }

  // ---------- 行動の実行と終了 (v0.1 と同じ身体命令を使う) ----------

  protected initTarget(o: ActiveOption, p: Percept, ctx: BrainContext): void {
    switch (o.id) {
      case 'recall_food': {
        const e = this.memory.nearestRememberedFood(p.pos);
        o.target = e?.pos ?? null;
        o.targetId = e?.id ?? null;
        break;
      }
      case 'forage_site':
        o.target = this.memory.bestFoodSite(p.pos)?.pos ?? null;
        break;
      case 'explore':
        o.target = this.memory.novelTarget(p.pos, p.heading, ctx.rng, ctx.isFree, 8, this.options.spatialHistory);
        break;
      default:
        break;
    }
  }

  protected shouldTerminate(o: ActiveOption, p: Percept): boolean {
    const elapsed = p.time - o.start;
    if (elapsed >= DRIVE_TIMEOUT[o.id]) return true;
    if (p.stuck) return true;
    const foodVisible = p.visible.some((x) => x.kind === 'food');
    switch (o.id) {
      case 'eat_visible':
        return !foodVisible;
      case 'recall_food':
        return foodVisible || p.arrived || o.targetId === null || !this.memory.working.has(o.targetId);
      case 'forage_site':
        if (p.arrived && !foodVisible && o.target) this.memory.devalueSite(o.target, p.time);
        return foodVisible || p.arrived || o.target === null;
      case 'follow_scent':
        return foodVisible || p.smell.bearing === null;
      case 'explore':
        // v0.1・v0.2: 0.5m 以内で停止を命じるが、終了は身体の到着 (0.45m) だけを見るため、停止するとタイムアウトまで終わらない
        return p.arrived || (this.options.fixExploreArrival && o.target !== null && dist(p.pos, o.target) < EXPLORE_ARRIVE);
      case 'scan':
        return false;
      case 'rest':
        return elapsed >= DRIVE_SELECTION.minRest && this.drives.fatigue <= DRIVE_SELECTION.restUntilFatigue;
    }
  }

  protected act(o: ActiveOption, p: Percept): MotorCommand {
    switch (o.id) {
      case 'eat_visible': {
        let best = null;
        for (const x of p.visible) if (x.kind === 'food' && (!best || x.distance < best.distance)) best = x;
        if (!best) return { kind: 'idle' };
        o.target = best.pos;
        o.targetId = best.id;
        return { kind: 'goto', target: best.pos, gait: this.drives.hunger > 0.6 || best.distance > 5 ? 'run' : 'walk' };
      }
      case 'follow_scent': {
        const b = p.smell.bearing ?? 0;
        o.target = add(p.pos, scale(fromAngle(p.heading + b), 2.5));
        return { kind: 'goto', target: o.target, gait: 'walk' };
      }
      case 'recall_food':
      case 'forage_site':
      case 'explore':
        if (!o.target) return { kind: 'idle' };
        if (o.id === 'explore' && dist(p.pos, o.target) < EXPLORE_ARRIVE) return { kind: 'idle' };
        return { kind: 'goto', target: o.target, gait: o.id === 'recall_food' && this.drives.hunger > 0.6 ? 'run' : 'walk' };
      case 'scan':
        return { kind: 'turn', direction: o.scanDir };
      case 'rest':
        return { kind: 'idle' };
    }
  }
}

export function mainMotive(t: Candidate['terms']): Motive {
  let best: Motive = 'base';
  let v = t.base;
  for (const k of ['hunger', 'fatigue', 'curiosity'] as const) {
    if (t[k] > v) {
      v = t[k];
      best = k;
    }
  }
  return best;
}

/** 確率に従って 1 つ選ぶ (シード付き乱数) */
export function sample(cands: Candidate[], rng: Rng): OptionId {
  const usable = cands.filter((c) => c.available);
  let r = rng.next();
  for (const c of usable) {
    r -= c.prob;
    if (r <= 0) return c.id;
  }
  return usable[usable.length - 1].id;
}

export const bin = (x: number) => (x < 0.33 ? '低' : x < 0.66 ? '中' : '高');
