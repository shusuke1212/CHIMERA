import type { Species } from '../core/types';
import { MIND_MODES, type MindMode } from '../mind/brain';
import { QLearner, type LearnerSnapshot } from '../mind/learner';
import type { LongTermSnapshot } from '../mind/memory';
import { ABLATION_KEYS, MIND_MODELS, driveOptions, type Ablation, type MindModel } from '../mind/mind';
import { OPTION_IDS } from '../mind/options';
import { END_REASONS } from '../sim/observer';
import { GOAL_OUTCOMES } from '../mind/goalBrain';
import { PASSABILITIES } from '../mind/traversal';
import { APPROACH_OUTCOMES } from '../sim/relations';
import { Simulation, type AgentTrialMetrics, type MindStore, type TrialMetrics } from '../sim/simulation';
import { APP_VERSION, BUILD_INFO, type BuildInfo, type Channel } from './buildInfo';
import { getScenario, type Scenario } from './scenarios';
import { DEFAULT_PHYSIOLOGY, type PhysiologyCondition } from '../species/profiles';
import { TIME_BINS, type OnsetSummary } from '../sim/survey';
import type { AfSummary } from '../mind/afBrain';
import { AFR_ENDS, AFR_STOPS, type AfrSummary } from '../mind/afrBrain';

/** 保存ファイルの形式バージョン (アプリのバージョンと同じ値を書く。読込時は参照しない) */
export const CHIMERA_VERSION = APP_VERSION;

/**
 * 実験条件。保存すると「同じ初期条件・同じ乱数シード」を後から再現できる。
 * scenario を埋め込んでおくと、コード側の施設定義が変わっても同じ配置で再現できる。
 */
export interface ExperimentConfig {
  scenarioId: string;
  species: Species;
  /** rule-only = 学習 OFF (既定)。hybrid = ルール + 経験学習。learn-only は実験用。v0.2 の知能では学習しない */
  mode: MindMode;
  /** 知能のモデル (v0.2 で追加。省略時・古いファイルは v0.1) */
  mindModel?: MindModel;
  /** 研究用モデルの比較条件 (v0.2.0-dev.3 で追加) */
  ablation?: Ablation;
  smell: boolean;
  trials: number;
  seed: number;
  persistLongTerm: boolean;
  scenario?: Scenario;
  /** v0.2.0-dev.13 で追加: 研究用の生理条件 (省略時・古いファイルは P0 = 現行) */
  physiology?: PhysiologyCondition;
}

export const DEFAULT_CONFIG: ExperimentConfig = {
  scenarioId: 'open-field',
  species: 'monkey',
  mode: 'rule-only',
  mindModel: 'v0.1',
  smell: false,
  trials: 10,
  seed: 1,
  persistLongTerm: false,
};

export type TrialRecord = TrialMetrics & {
  trial: number;
  /** 試行を記録した日時 (ISO 8601)。v0.1.1 で追加。画面から実行した場合のみ */
  recordedAt?: string;
};

/**
 * 実験の記録情報 (v0.1.1 で追加)。古いファイルには無いので、読込側では必ず任意項目として扱う。
 * 実験条件の全体 (施設定義を含む) は config にある。ここの seed / conditions は確認しやすさのための要約。
 */
export interface ExperimentMeta {
  app: BuildInfo;
  /** 実験 (この結果のまとまり) を開始した日時 */
  startedAt: string | null;
  /** ファイルに保存した日時 */
  savedAt: string | null;
  /** v0.2.0-dev.2 で追加: 実験に使った実験場の URL (クエリ・ハッシュを除く)。Node での実行では null */
  site?: string | null;
  /** v0.2.0-dev.2 で追加: 実験場の種類 (stable / main / preview / dev) */
  channel?: Channel | null;
  /** 基本の乱数シード (各試行のシードは trials[].seed) */
  seed: number;
  /** 実験条件の要約 */
  conditions: {
    scenarioId: string;
    scenarioName: string;
    species: string;
    /** v0.2 で追加 */
    mindModel?: MindModel;
    /** v0.2.0-dev.3 で追加: 無効にした機能 (研究用モデルのみ) */
    ablated?: string[];
    learning: boolean;
    mode: string;
    smell: boolean;
    /** v0.2.0-dev.13 で追加: 生理条件 (P0 = 現行) とエネルギー消費の倍率 */
    physiology?: string;
    energyCostScale?: number;
  };
}

/** 日時はシミュレーションの外 (画面側) から渡す。シミュレーション内では時計を使わない */
export interface MetaTimes {
  startedAt?: string | null;
  savedAt?: string | null;
  /** 実験場の URL (画面側で渡す) */
  site?: string | null;
  channel?: Channel | null;
}

export function buildMeta(cfg: ExperimentConfig, times: MetaTimes = {}): ExperimentMeta {
  const scenario = resolveScenario(cfg);
  return {
    app: { ...BUILD_INFO },
    startedAt: times.startedAt ?? null,
    savedAt: times.savedAt ?? null,
    site: times.site ?? null,
    channel: times.channel ?? null,
    seed: cfg.seed,
    conditions: {
      scenarioId: cfg.scenarioId,
      scenarioName: scenario.name,
      species: cfg.species,
      mindModel: cfg.mindModel ?? 'v0.1',
      ablated: ABLATION_KEYS.filter((k) => cfg.ablation?.[k] === false),
      learning: cfg.mode !== 'rule-only' && (cfg.mindModel ?? 'v0.1') === 'v0.1',
      mode: cfg.mode,
      smell: cfg.smell,
      physiology: (cfg.physiology ?? DEFAULT_PHYSIOLOGY).id,
      energyCostScale: (cfg.physiology ?? DEFAULT_PHYSIOLOGY).energyCostScale,
    },
  };
}

export interface ExperimentResult {
  kind: 'chimera-experiment';
  version: string;
  config: ExperimentConfig;
  trials: TrialRecord[];
  summary: AgentSummary[];
  minds: Record<string, { learner: LearnerSnapshot; longTerm?: LongTermSnapshot }>;
  /** v0.1.1 で追加 */
  meta?: ExperimentMeta;
}

export interface ConditionsFile {
  kind: 'chimera-conditions';
  version: string;
  config: ExperimentConfig;
  /** v0.1.1 で追加 */
  meta?: ExperimentMeta;
}

export interface AgentSummary {
  agentId: string;
  species: string;
  meanFoodFirstHalf: number;
  meanFoodSecondHalf: number;
  meanTimeToFirstFood: number | null;
  survivalRate: number;
}

export function trialSeed(base: number, trial: number): number {
  return (base * 1000003 + trial * 7919) >>> 0;
}

export function resolveScenario(cfg: ExperimentConfig): Scenario {
  return cfg.scenario ?? getScenario(cfg.scenarioId);
}

/** 保存用: 施設定義を埋め込んだ完全な初期条件 */
export function withEmbeddedScenario(cfg: ExperimentConfig): ExperimentConfig {
  return { ...cfg, scenario: structuredClone(resolveScenario(cfg)) };
}

export function createSimulation(cfg: ExperimentConfig, trial: number, minds?: Map<string, MindStore>): Simulation {
  return new Simulation(resolveScenario(cfg), {
    seed: trialSeed(cfg.seed, trial),
    species: cfg.species,
    mode: cfg.mode,
    mindModel: cfg.mindModel ?? 'v0.1',
    ablation: cfg.ablation,
    smell: cfg.smell,
    minds,
    persistLongTerm: cfg.persistLongTerm,
    physiology: cfg.physiology,
  });
}

export function runTrial(cfg: ExperimentConfig, trial: number, minds: Map<string, MindStore>): TrialRecord {
  return { trial, ...createSimulation(cfg, trial, minds).runToEnd() };
}

/** 同じ個体 (の経験) で試行を繰り返す。学習 ON なら試行をまたいで蓄積する。 */
export function runExperiment(cfg: ExperimentConfig, onTrial?: (t: TrialRecord) => void): ExperimentResult {
  const minds = new Map<string, MindStore>();
  const trials: TrialRecord[] = [];
  for (let i = 0; i < cfg.trials; i++) {
    const t = runTrial(cfg, i, minds);
    trials.push(t);
    onTrial?.(t);
  }
  return buildResult(cfg, trials, minds);
}

/**
 * 再現性の確認: 同じ条件・同じ試行番号で2回走らせ、指紋が一致するかを見る。
 * 学習状態の影響を除くため、それぞれ空の経験から始める。
 */
export function verifyReproducibility(cfg: ExperimentConfig, trial = 0): { ok: boolean; a: string; b: string } {
  const a = createSimulation(cfg, trial, new Map()).runToEnd().fingerprint;
  const b = createSimulation(cfg, trial, new Map()).runToEnd().fingerprint;
  return { ok: a === b, a, b };
}

export function buildResult(
  cfg: ExperimentConfig,
  trials: TrialRecord[],
  minds: Map<string, MindStore>,
  times: MetaTimes = {},
): ExperimentResult {
  return {
    kind: 'chimera-experiment',
    version: CHIMERA_VERSION,
    config: withEmbeddedScenario(cfg),
    trials,
    summary: summarize(trials),
    minds: Object.fromEntries([...minds].map(([id, m]) => [id, { learner: m.learner.toJSON(), longTerm: m.longTerm }])),
    meta: buildMeta(cfg, times),
  };
}

export function conditionsFile(cfg: ExperimentConfig, times: MetaTimes = {}): ConditionsFile {
  return { kind: 'chimera-conditions', version: CHIMERA_VERSION, config: withEmbeddedScenario(cfg), meta: buildMeta(cfg, times) };
}

/** 条件ファイル・実験データファイルのどちらでも読み込める */
export function parseSaved(json: unknown): { config: ExperimentConfig; result?: ExperimentResult } {
  const o = json as Partial<ExperimentResult | ConditionsFile>;
  if (!o || (o.kind !== 'chimera-experiment' && o.kind !== 'chimera-conditions') || !o.config) {
    throw new Error('CHIMERA の条件ファイルまたは実験データではありません');
  }
  const config = { ...DEFAULT_CONFIG, ...o.config };
  config.mindModel ??= 'v0.1';
  if (!MIND_MODES.includes(config.mode)) throw new Error(`不明なモード: ${config.mode}`);
  if (config.species !== 'monkey' && config.species !== 'cat') throw new Error(`不明な種: ${config.species}`);
  if (!MIND_MODELS.includes(config.mindModel ?? 'v0.1')) throw new Error(`不明な知能モデル: ${config.mindModel}`);
  driveOptions(config.mindModel ?? 'v0.1', config.ablation); // 研究用モデル以外に比較条件があれば例外
  if (config.physiology !== undefined) {
    const s = config.physiology?.energyCostScale;
    if (typeof config.physiology?.id !== 'string' || typeof s !== 'number' || !Number.isFinite(s) || s <= 0) throw new Error('生理条件の形式が正しくありません');
  }
  return { config, result: o.kind === 'chimera-experiment' ? (o as ExperimentResult) : undefined };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function summarize(trials: TrialMetrics[]): AgentSummary[] {
  if (trials.length === 0) return [];
  const half = Math.max(1, Math.floor(trials.length / 2));
  return trials[0].agents.map((a0, idx) => {
    const series = trials.map((t) => t.agents[idx]);
    const firsts = series.map((s) => s.timeToFirstFood).filter((x): x is number => x !== null);
    return {
      agentId: a0.agentId,
      species: a0.species,
      meanFoodFirstHalf: mean(series.slice(0, half).map((s) => s.foodEaten)),
      meanFoodSecondHalf: mean(series.slice(half).map((s) => s.foodEaten)),
      meanTimeToFirstFood: firsts.length ? mean(firsts) : null,
      survivalRate: mean(series.map((s) => (s.survived ? 1 : 0))),
    };
  });
}

export function restoreMinds(snap: ExperimentResult['minds']): Map<string, MindStore> {
  return new Map(
    Object.entries(snap).map(([id, m]) => [id, { learner: QLearner.fromJSON(m.learner), longTerm: m.longTerm }]),
  );
}

const ONSET_COLUMNS = ['onsets', 'local_unseen', 'since_new', 'belief_unc', 'fatigue', 'low_unknown'];

function surveyCells(a: AgentTrialMetrics): string[] {
  const n = (x: number | null | undefined, d = 4) => (x === null || x === undefined ? '' : x.toFixed(d));
  // 生理条件の無い古い記録では空欄 (当時は P0 と同じ条件だが、記録には無かった)
  const ph = a.physiology;
  const e = a.energyUse;
  const s = a.survey;
  const total = e ? e.loadAwake + e.loadRest + e.loadMove : null;
  const onset = (o: OnsetSummary | undefined) =>
    o ? [String(o.count), n(o.meanLocalUnseen), n(o.meanSinceNew, 2), n(o.meanBeliefUncertainty), n(o.meanFatigue), String(o.lowUnknown)] : Array(ONSET_COLUMNS.length).fill('');
  return [
    ph?.id ?? '', ph ? String(ph.energyCostScale) : '', n(e?.spent, 3), n(e?.loadAwake, 3), n(e?.loadRest, 3), n(e?.loadMove, 3), n(total, 3),
    n(s?.seenShare), s ? String(s.newCells) : '', s ? String(s.revisits) : '', n(s?.timeTo50, 2), n(s?.timeTo80, 2),
    s && total ? n(s.newCells / total, 3) : '',
    ...(s ? s.local.map((b) => n(b.time, 2)) : ['', '', '']), ...(s ? s.local.map((b) => n(b.meanSpeed, 3)) : ['', '', '']),
    ...onset(s?.rest), ...onset(s?.halt),
    s?.beliefCellsKnown === null || s?.beliefCellsKnown === undefined ? '' : String(s.beliefCellsKnown), n(s?.meanBeliefUncertainty),
    n(s?.turnRate), s?.swayReversals === undefined ? '' : String(s.swayReversals), s?.placeRevisits === undefined ? '' : String(s.placeRevisits),
    ...(s?.bins ? s.bins.flatMap((b) => [String(b.newCells), String(b.revisits), n(b.distance, 2), n(b.rest, 2)]) : Array(TIME_BIN_COLUMNS.length).fill('')),
    ...afCells(a.af),
    ...afrCells(a.afr),
  ];
}

const TIME_BIN_COLUMNS = Array.from({ length: TIME_BINS }, (_, i) => [`bin${i + 1}_new`, `bin${i + 1}_revisit`, `bin${i + 1}_dist`, `bin${i + 1}_rest`]).flat();
const AF_KINDS = ['move', 'back', 'turn', 'stand', 'rest'] as const;
const AF_CHANGES = ['start', 'better', 'infeasible', 'finished'] as const;

function afCells(af: AfSummary | undefined): string[] {
  if (!af) return Array(AF_KINDS.length + AF_CHANGES.length + 5).fill('');
  const n = (x: number | null, d = 4) => (x === null ? '' : x.toFixed(d));
  return [
    ...AF_KINDS.map((k) => af.time[k].toFixed(2)),
    ...AF_CHANGES.map((r) => String(af.changes[r])),
    String(af.adjustments),
    af.infoGainNovel.toFixed(2),
    af.infoGainKnown.toFixed(2),
    n(af.restInfoNovel),
    n(af.restInfoKnown),
  ];
}

const AFR_REASONS = ['info', 'eat', 'inst', 'rest', 'none'] as const;
const AFR_COLUMNS = [
  ...AFR_REASONS.map((k) => `afr_reason_${k}`),
  ...AFR_STOPS.map((k) => `afr_stop_${k}`),
  ...AFR_ENDS.map((k) => `afr_end_${k}`),
  'afr_pred_cells', 'afr_real_cells', 'afr_pred_dist', 'afr_real_dist',
  'afr_cell_ratio_move', 'afr_cell_ratio_stand', 'afr_energy_scale',
  'afr_determined', 'afr_structure_changes', 'afr_food_gone', 'afr_foods_found', 'afr_ate',
  'afr_vol_structure', 'afr_vol_food', 'afr_food_find', 'afr_food_gain', 'afr_mean_t_move', 'afr_mean_t_rest',
  // (v0.2.0-dev.16) 情報の予測と発見の見込みの方式、発見の経験 (識別できる条件で見た区画・確認できなかった区画・届いた数・届く見込み)
  'afr_info_model', 'afr_find_model', 'afr_searched', 'afr_unconfirmed', 'afr_reached', 'afr_reach_rate',
  'afr_body_sense', 'afr_held', 'afr_held_seen',
  // (v0.2.0-dev.18) 移動の予測の方式 (body = 体の幅を考慮、v1 = dev.17)
  'afr_reach_model',
];

function afrCells(s: AfrSummary | undefined): string[] {
  if (!s) return Array(AFR_COLUMNS.length).fill('');
  const n = (x: number | null, d = 4) => (x === null ? '' : x.toFixed(d));
  return [
    ...AFR_REASONS.map((k) => String(s.reasons[k])),
    ...AFR_STOPS.map((k) => String(s.stops[k])),
    ...AFR_ENDS.map((k) => String(s.ends[k])),
    s.predCells.toFixed(1), s.realCells.toFixed(1), s.predDist.toFixed(2), s.realDist.toFixed(2),
    n(s.cellRatio.move, 3), n(s.cellRatio.stand, 3), n(s.energyScale, 3),
    String(s.determined), String(s.structureChanges), String(s.foodGone), String(s.foodsFound), String(s.ate),
    s.volatility.structure.toExponential(3), s.volatility.food.toExponential(3), s.foodFind.toExponential(3), n(s.foodGain, 3),
    n(s.meanT.move, 2), n(s.meanT.rest, 2),
    s.infoModel, s.findModel, String(s.searched), String(s.unconfirmed), String(s.reached), n(s.reachRate, 3),
    s.bodySense, String(s.held), String(s.heldSeen),
    s.reachModel,
  ];
}

function observationCells(o: AgentTrialMetrics['observation']): string[] {
  if (!o) return Array(2 + END_REASONS.length + 6).fill('');
  const n = (x: number | null) => (x === null ? '' : x.toFixed(4));
  return [
    o.movingShare.toFixed(4),
    o.stationaryByAction.explore.toFixed(2),
    ...END_REASONS.map((r) => String(o.endReasons[r])),
    String(o.decisions),
    o.argmaxRate.toFixed(4),
    n(o.meanChosenProb),
    n(o.memoryOptionProb),
    String(o.reevaluations),
    String(o.persistenceHolds),
  ];
}

function episodeCells(e: NonNullable<AgentTrialMetrics['observation']>['episodes']): string[] {
  if (!e) return Array(18).fill('');
  const n = (x: number | null) => (x === null ? '' : x.toFixed(4));
  return [
    String(e.episodes), String(e.motionEpisodes), n(e.meanExecution), n(e.meanAlignment), n(e.reflexShare), n(e.motionOkGoalNo), n(e.goalOkMotionNo), n(e.infoShare),
    n(e.goalByMove), n(e.goalByInfo), n(e.goalByTarget),
    ...[e.surprise.confirm, e.surprise.newInfo, e.surprise.errorLow, e.surprise.errorMid, e.surprise.errorHigh].map(String),
    String(e.recognizedFailures), String(e.physicalBlocks),
  ];
}

function spaceCells(s: NonNullable<AgentTrialMetrics['observation']>['space']): string[] {
  if (!s) return Array(PASSABILITIES.length + 5).fill('');
  const n = (x: number | null) => (x === null ? '' : x.toFixed(4));
  return [...PASSABILITIES.map((p) => String(s.counts[p])), n(s.falseBlockedShare), n(s.falsePassableShare), n(s.lowObstacleBlockedShare), n(s.lowObstacleUnknownShare), s.coveredShare.toFixed(4)];
}

function goalCells(g: NonNullable<AgentTrialMetrics['observation']>['goals']): string[] {
  const n = (x: number | null) => (x === null ? '' : x.toFixed(4));
  const head = g ? [g.targetSwitches, g.targetFlipBacks, g.lostTargets, g.lostThenEaten].map(String) : ['', '', '', ''];
  const c = g?.goals;
  if (!c) return [...head, ...Array(4 + GOAL_OUTCOMES.length).fill('')];
  return [...head, String(c.approachGoals), ...GOAL_OUTCOMES.map((o) => String(c.outcomes[o])), String(c.motorRestarts), n(c.meanApproachSec), n(c.unseenShare)];
}

const FIXATION_COLUMNS = ['fix_lt0_5', 'fix_0_5_1', 'fix_1_2', 'fix_2_4', 'fix_ge4'];

function gazeCells(g: NonNullable<AgentTrialMetrics['observation']>['gaze']): string[] {
  if (!g) return Array(13 + FIXATION_COLUMNS.length).fill('');
  const n = (x: number | null) => (x === null ? '' : x.toFixed(4));
  return [
    g.switchesPerMin.toFixed(3),
    n(g.fixationMedian),
    ...g.fixationBins.map(String),
    g.headTurnedShare.toFixed(4),
    g.meanHeadDeg.toFixed(2),
    g.bodyScansPerMin.toFixed(3),
    String(g.cellsSeen),
    g.cellsPerMeter.toFixed(3),
    n(g.firstSight),
    g.sightingsPerMin.toFixed(3),
    String(g.approachChoices),
    n(g.offFrontShare),
    String(g.lostByLookingAway),
    String(g.lostOther),
  ];
}

function relationCells(r: NonNullable<AgentTrialMetrics['observation']>['relations']): string[] {
  if (!r) return Array(7 + APPROACH_OUTCOMES.length).fill('');
  const n = (x: number | null) => (x === null ? '' : x.toFixed(4));
  return [
    String(r.contacts),
    r.visibleBlocked.toFixed(2),
    n(r.sightToReach),
    n(r.estimateError.near),
    n(r.estimateError.mid),
    n(r.estimateError.far),
    ...APPROACH_OUTCOMES.map((o) => String(r.approaches[o])),
    n(r.detourRatio),
  ];
}

/** 1行 = 1試行 × 1個体 の CSV */
export function toCSV(result: ExperimentResult): string {
  const head = [
    'trial', 'seed', 'scenario', 'mode', 'agent', 'species', 'targets_reached', 'time_to_first_target',
    'distance', 'coverage', 'final_energy', 'survived', 'survival_time', 'fingerprint',
    // v0.1.1 で末尾に追加 (既存の列の位置は変えない)
    'recorded_at', 'app_version', 'git_commit',
    // v0.2.0 で末尾に追加
    'mind_model', ...OPTION_IDS.map((id) => `share_${id}`), 'mean_hunger', 'mean_fatigue', 'mean_curiosity',
    // v0.2.0-dev.3 で末尾に追加 (行動の観察)
    'ablated', 'moving_share', 'explore_stationary_s', ...END_REASONS.map((r) => `end_${r}`),
    'decisions', 'argmax_rate', 'mean_chosen_prob', 'memory_option_prob', 'reevaluations', 'persistence_holds',
    // v0.2.0-dev.5 で末尾に追加 (B0 物理的な関係。接近の失敗の分類は観察上の推定)
    'contacts', 'visible_blocked_s', 'sight_to_reach_s', 'est_err_near', 'est_err_mid', 'est_err_far',
    ...APPROACH_OUTCOMES.map((o) => `approach_${o}`), 'detour_ratio',
    // v0.2.0-dev.7 で末尾に追加 (B1 頭部と視線。B1 の知能のみ値が入る)
    'gaze_switches_per_min', 'fixation_median_s', ...FIXATION_COLUMNS, 'head_turned_share', 'mean_head_deg',
    'body_scans_per_min', 'cells_seen', 'cells_per_m', 'first_sight_s', 'sightings_per_min',
    'approach_choices', 'off_front_share', 'lost_looking_away', 'lost_other',
    // v0.2.0-dev.8 で末尾に追加 (C1 目的と接近の観察。接近の連続性は v0.2 系の知能、目的の列は C1 のみ値が入る)
    'approach_target_switches', 'approach_target_flipbacks', 'approach_lost', 'approach_lost_then_eaten',
    'approach_goals', ...GOAL_OUTCOMES.map((o) => `goal_${o.replace('-', '_')}`), 'motor_restarts', 'approach_goal_mean_s', 'approach_goal_unseen_share',
    // v0.2.0-dev.9 で末尾に追加。body_stuck_events: 身体の行き詰まり判定が新たに立った回数 (end_stuck は重複を含む。KI-3)。
    // space_*: C2a の空間の推定 (試行の終わりの区分ごとの区画数と、真の地形との比較)。C2a のみ値が入る
    'body_stuck_events', ...PASSABILITIES.map((p) => `space_${p}`), 'space_false_blocked', 'space_false_passable',
    'space_low_wall_blocked', 'space_low_wall_unknown', 'space_covered',
    // v0.2.0-dev.10 で末尾に追加 (C2b-1 運動の単位の観察。C2b-1 のみ値が入る)
    'ep_count', 'ep_motion', 'ep_execution', 'ep_alignment', 'ep_reflex_share', 'ep_motion_ok_goal_no', 'ep_goal_ok_motion_no', 'ep_info_share',
    'ep_goal_by_move', 'ep_goal_by_info', 'ep_goal_by_target', 'ep_confirm', 'ep_new_info', 'ep_error_low', 'ep_error_mid', 'ep_error_high',
    'ep_recognized_failures', 'phys_blocks',
    // v0.2.0-dev.13 で末尾に追加 (AF 研究用の生理条件と、周囲の認識・停止・休息の観察)。
    // load_*: 倍率を掛ける前の活動負担、energy_spent: 実際の消費。survey_* と local_*・*_local_unseen・*_since_new は観察者 (真の世界) の値、
    // *_belief_unc・belief_*: 個体の空間の知識の値 (B1 以降のみ)
    'physiology', 'energy_cost_scale', 'energy_spent', 'load_awake', 'load_rest', 'load_move', 'load_total',
    'survey_seen_share', 'survey_new_cells', 'survey_revisits', 'survey_t50', 'survey_t80', 'new_cells_per_load',
    'local_low_s', 'local_mid_s', 'local_high_s', 'local_low_speed', 'local_mid_speed', 'local_high_speed',
    ...ONSET_COLUMNS.map((c) => `rest_${c}`), ...ONSET_COLUMNS.map((c) => `halt_${c}`),
    'belief_cells_known', 'belief_mean_unc',
    // v0.2.0-dev.14 で末尾に追加 (AF-3)。turn_rate・sway・place_revisits・bin* は全モデルの観察者の値 (bin は 30 秒ごと)。
    // af_*: AF-3 のみ (行動の区分ごとの時間、変更の理由、個体の空間の知識で得た情報 = 確かさの増加の合計、休息を選んだ時点の止まって見る候補の情報の見込み)
    'turn_rate', 'sway_reversals', 'place_revisits',
    ...TIME_BIN_COLUMNS,
    ...AF_KINDS.map((k) => `af_${k}_s`), ...AF_CHANGES.map((r) => `af_change_${r}`), 'af_adjustments',
    'af_info_novel', 'af_info_known', 'af_rest_info_novel', 'af_rest_info_known',
    // v0.2.0-dev.15 で末尾に追加 (afr のみ)。af_* も afr で埋まる (af_info_* は B1 の空間の知識の値で、afr の判断には使わない)。
    // afr_reason_*: 選んだ時点の主な理由、afr_stop_*: 止まる・休むを選んだ理由、afr_end_*: 実際の終わり方、pred/real: 予測と結果 (分かった区画・距離)、
    // 補正の値・変化の検出・変わりやすさの推定 (1/秒)・食べ物を見つける見込み (区画あたり)・食べ物 1 個のエネルギーの見込み・選んだ行動の見込み時間の平均
    ...AFR_COLUMNS,
  ];
  const app = result.meta?.app;
  const rows = result.trials.flatMap((t) =>
    t.agents.map((a) =>
      [
        t.trial, t.seed, t.scenarioId, t.mode, a.agentId, a.species, a.foodEaten,
        a.timeToFirstFood?.toFixed(2) ?? '', a.distance.toFixed(2), a.coverage.toFixed(4),
        a.finalEnergy.toFixed(2), a.survived ? 1 : 0, a.survivalTime.toFixed(2), t.fingerprint,
        t.recordedAt ?? '', app?.version ?? '', app?.commit ?? '',
        a.mindModel ?? '', ...OPTION_IDS.map((id) => a.timeShare?.[id]?.toFixed(4) ?? ''),
        a.meanDrives?.hunger.toFixed(4) ?? '', a.meanDrives?.fatigue.toFixed(4) ?? '', a.meanDrives?.curiosity.toFixed(4) ?? '',
        (result.meta?.conditions.ablated ?? []).join('|'),
        ...observationCells(a.observation),
        ...relationCells(a.observation?.relations),
        ...gazeCells(a.observation?.gaze),
        ...goalCells(a.observation?.goals),
        a.observation?.bodyStuckEvents === undefined ? '' : String(a.observation.bodyStuckEvents),
        ...spaceCells(a.observation?.space),
        ...episodeCells(a.observation?.episodes),
        ...surveyCells(a),
      ].join(','),
    ),
  );
  return [head.join(','), ...rows].join('\n') + '\n';
}
