import { Agent, type AgentEvent } from '../agent/agent';
import { Rng } from '../core/rng';
import type { Species } from '../core/types';
import { Brain, type MindMode } from '../mind/brain';
import type { QLearner } from '../mind/learner';
import { DriveBrain } from '../mind/driveBrain';
import type { DriveLevels } from '../mind/drives';
import type { LongTermSnapshot } from '../mind/memory';
import type { Ablation, MindModel } from '../mind/mind';
import { OPTION_IDS, type OptionId } from '../mind/options';
import type { ObservationSummary } from './observer';
import { DEFAULT_PHYSIOLOGY, PROFILES, type PhysiologyCondition } from '../species/profiles';
import type { SurveySummary } from './survey';
import { AfBrain, type AfSummary } from '../mind/afBrain';
import { AfrBrain, type AfrSummary } from '../mind/afrBrain';
import type { Scenario } from '../experiment/scenarios';
import { World } from '../world/world';

/** 試行をまたいで個体が持ち越す「経験」 (学習 ON のときだけ使われる) */
export interface MindStore {
  learner: QLearner;
  longTerm?: LongTermSnapshot;
}

export interface SimOptions {
  seed: number;
  species: Species;
  /** rule-only = 学習 OFF */
  mode: MindMode;
  /** 知能のモデル (省略時は v0.1) */
  mindModel?: MindModel;
  /** 研究用モデルの比較条件 */
  ablation?: Ablation;
  /** 嗅覚を使うか (初回範囲では OFF) */
  smell?: boolean;
  /** agentId → 経験。渡すと学習が試行をまたいで蓄積する (中身は破壊的に更新される) */
  minds?: Map<string, MindStore>;
  /** 長期空間記憶も持ち越すか */
  persistLongTerm?: boolean;
  /** (AF) 研究用の生理条件。省略時は P0 (現行) */
  physiology?: PhysiologyCondition;
}

export type SimEvent = AgentEvent & { t: number };

/** 軌跡の1点 [時刻, x, z] (真の位置) */
export type TrajectoryPoint = [number, number, number];

export interface AgentTrialMetrics {
  agentId: string;
  species: string;
  foodEaten: number;
  timeToFirstFood: number | null;
  distance: number;
  coverage: number;
  finalEnergy: number;
  survived: boolean;
  survivalTime: number;
  optionCounts: Record<OptionId, number>;
  learnerStates: number;
  learnerUpdates: number;
  /** v0.2 で追加: 知能のモデル */
  mindModel?: MindModel;
  /** v0.2 で追加: 行動ごとの時間の割合 (0〜1) */
  timeShare?: Record<OptionId, number>;
  /** v0.2 で追加: 内部状態の時間平均 (v0.2 の知能のみ) */
  meanDrives?: DriveLevels;
  /** v0.2.0-dev.3 で追加: 行動の観察 (終了理由・移動状態・選択の根拠) */
  observation?: ObservationSummary;
  /** v0.2.0-dev.13 で追加: 生理条件 (P0 = 現行) */
  physiology?: PhysiologyCondition;
  /** v0.2.0-dev.13 で追加: エネルギー消費の内訳。load* は倍率を掛ける前の活動負担、spent は実際の消費 */
  energyUse?: { loadAwake: number; loadRest: number; loadMove: number; spent: number };
  /** v0.2.0-dev.13 で追加: 周囲の認識・情報の獲得と、停止・休息の状況 (観察者と個体の信念を区別) */
  survey?: SurveySummary;
  /** v0.2.0-dev.14 で追加: (AF-3) 行動の区分ごとの時間・変更の理由・得た情報 (AF-3 のみ) */
  af?: AfSummary;
  /** (afr) 選んだ理由・止まった理由・行動の終わり方・予測と結果・補正の値 */
  afr?: AfrSummary;
}

export interface TrialMetrics {
  scenarioId: string;
  mode: MindMode;
  seed: number;
  duration: number;
  /** 同じ初期条件・シードなら必ず一致する値 (再現性の確認用) */
  fingerprint: string;
  agents: AgentTrialMetrics[];
}

const MAX_EVENTS = 5000;

function share(t: Record<OptionId, number>): Record<OptionId, number> {
  const total = OPTION_IDS.reduce((s, id) => s + t[id], 0);
  return Object.fromEntries(OPTION_IDS.map((id) => [id, total > 0 ? t[id] / total : 0])) as Record<OptionId, number>;
}
const TRAJECTORY_INTERVAL = 0.5;

/** 固定刻みで進む決定論的シミュレーション。描画とは独立しており Node でも動く。 */
export class Simulation {
  static readonly DT = 0.05;
  time = 0;
  stepCount = 0;
  readonly world: World;
  readonly agents: Agent[];
  readonly events: SimEvent[] = [];
  readonly trajectories = new Map<string, TrajectoryPoint[]>();
  private readonly rng: Rng;
  private hash = 0x811c9dc5;

  constructor(
    readonly scenario: Scenario,
    readonly opts: SimOptions,
  ) {
    this.rng = new Rng(opts.seed);
    this.world = new World(scenario.world, this.rng);
    const profile = PROFILES[opts.species];
    const id = `${opts.species}-0`;
    let store = opts.minds?.get(id);
    if (!store) {
      store = { learner: Brain.createLearner(profile) };
      opts.minds?.set(id, store);
    }
    const agent = new Agent(
      id,
      profile,
      { ...scenario.spawn.pos },
      scenario.spawn.heading,
      opts.mode,
      store.learner,
      this.world,
      opts.mindModel ?? 'v0.1',
      opts.ablation,
    );
    agent.smell = opts.smell ?? false;
    agent.energyCostScale = (opts.physiology ?? DEFAULT_PHYSIOLOGY).energyCostScale;
    if (opts.persistLongTerm && store.longTerm) agent.brain.memory.importLongTerm(store.longTerm);
    // v0.1 の初回範囲は実験体1体。複数個体は将来の拡張 (Agent 配列のまま保持する)
    this.agents = [agent];
    this.recordTrajectory();
  }

  get done(): boolean {
    return this.time >= this.scenario.duration || this.agents.every((a) => !a.alive);
  }

  step(): void {
    const dt = Simulation.DT;
    this.world.step(dt);
    const views = this.agents.filter((a) => a.alive).map((a) => a.view());
    for (const a of this.agents) {
      a.step(dt, this.time, this.world, views.filter((v) => v.id !== a.id), this.rng, (e) => {
        this.events.push({ ...e, t: this.time });
        if (this.events.length > MAX_EVENTS) this.events.shift();
      });
      this.mix(a.body.pos.x, a.body.pos.z, a.body.heading, a.energy);
      // (B1) 頭を動かしたときだけ頭の向きも混ぜる (正面のままなら既存の指紋と同じ)
      if (a.body.headAngle !== 0) this.mix(a.body.headAngle);
    }
    this.time += dt;
    this.stepCount++;
    if (this.stepCount % Math.round(TRAJECTORY_INTERVAL / dt) === 0) this.recordTrajectory();
  }

  runToEnd(): TrialMetrics {
    while (!this.done) this.step();
    return this.finalize();
  }

  /** 試行終了処理: 実行中の選択肢を学習に反映し、長期記憶を保存してメトリクスを返す */
  finalize(): TrialMetrics {
    for (const a of this.agents) {
      const p = a.brain.lastPercept;
      if (a.alive && p) a.brain.finish({ ...p, time: this.time });
      const store = this.opts.minds?.get(a.id);
      if (store && this.opts.persistLongTerm) store.longTerm = a.brain.memory.exportLongTerm();
    }
    return this.metrics();
  }

  /** 全ステップの位置・向き・エネルギーから作る指紋。1ビットでも挙動が違えば変わる。 */
  fingerprint(): string {
    return (this.hash >>> 0).toString(16).padStart(8, '0') + '-' + this.stepCount;
  }

  metrics(): TrialMetrics {
    return {
      scenarioId: this.scenario.id,
      mode: this.opts.mode,
      seed: this.opts.seed,
      duration: this.time,
      fingerprint: this.fingerprint(),
      agents: this.agents.map((a) => ({
        agentId: a.id,
        species: a.species,
        foodEaten: a.stats.foodEaten,
        timeToFirstFood: a.stats.firstFoodTime,
        distance: a.body.distance,
        coverage: a.brain.memory.coverage(),
        finalEnergy: a.energy,
        survived: a.alive,
        survivalTime: a.stats.deathTime ?? this.time,
        optionCounts: { ...a.brain.optionCounts },
        learnerStates: a.brain.learner.q.size,
        learnerUpdates: a.brain.learner.updates,
        mindModel: a.mindModel,
        timeShare: share(a.timeByOption),
        observation: { ...a.observer.summary(), relations: a.relations.summary(), ...(a.gaze.active ? { gaze: a.gaze.summary() } : {}), ...(a.goals.active ? { goals: a.goals.summary() } : {}), ...(a.space.active ? { space: a.space.summary(this.world, this.time)! } : {}), ...(a.episodes.active ? { episodes: a.episodes.summary()! } : {}) },
        ...(a.brain instanceof DriveBrain && a.brain.meanDrives() ? { meanDrives: a.brain.meanDrives()! } : {}),
        physiology: { ...(this.opts.physiology ?? DEFAULT_PHYSIOLOGY) },
        energyUse: { ...a.energyUse },
        survey: a.survey.summary(),
        ...(a.brain instanceof AfBrain ? { af: a.brain.summary() } : {}),
        ...(a.brain instanceof AfrBrain ? { afr: a.brain.afrSummary() } : {}),
      })),
    };
  }

  private recordTrajectory(): void {
    for (const a of this.agents) {
      let tr = this.trajectories.get(a.id);
      if (!tr) this.trajectories.set(a.id, (tr = []));
      if (a.alive || tr.length === 0) tr.push([+this.time.toFixed(2), +a.body.pos.x.toFixed(3), +a.body.pos.z.toFixed(3)]);
    }
  }

  /** FNV-1a 風に数値を混ぜる */
  private mix(...xs: number[]): void {
    const buf = new Float64Array(xs);
    const bytes = new Uint8Array(buf.buffer);
    let h = this.hash;
    for (const b of bytes) {
      h ^= b;
      h = Math.imul(h, 0x01000193);
    }
    this.hash = h >>> 0;
  }
}
