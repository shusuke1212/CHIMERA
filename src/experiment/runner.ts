import type { MindMode } from '../mind/brain';
import { QLearner, type LearnerSnapshot } from '../mind/learner';
import type { LongTermSnapshot } from '../mind/memory';
import { Simulation, type MindStore, type TrialMetrics } from '../sim/simulation';
import { getScenario } from './scenarios';

export interface ExperimentConfig {
  scenarioId: string;
  mode: MindMode;
  trials: number;
  seed: number;
  persistLongTerm: boolean;
}

export interface AgentSummary {
  agentId: string;
  species: string;
  meanFoodFirstHalf: number;
  meanFoodSecondHalf: number;
  meanTimeToFirstFood: number | null;
  survivalRate: number;
}

export interface ExperimentResult {
  version: string;
  config: ExperimentConfig;
  trials: (TrialMetrics & { trial: number })[];
  summary: AgentSummary[];
  minds: Record<string, { learner: LearnerSnapshot; longTerm?: LongTermSnapshot }>;
}

export const CHIMERA_VERSION = '0.1.0';

export function trialSeed(base: number, trial: number): number {
  return (base * 1000003 + trial * 7919) >>> 0;
}

export function runTrial(cfg: ExperimentConfig, trial: number, minds: Map<string, MindStore>): TrialMetrics & { trial: number } {
  const sim = new Simulation(getScenario(cfg.scenarioId), {
    seed: trialSeed(cfg.seed, trial),
    mode: cfg.mode,
    minds,
    persistLongTerm: cfg.persistLongTerm,
  });
  return { trial, ...sim.runToEnd() };
}

/** 同じ個体 (の経験) で試行を繰り返す。学習は試行をまたいで蓄積する。 */
export function runExperiment(
  cfg: ExperimentConfig,
  onTrial?: (t: TrialMetrics & { trial: number }) => void,
): ExperimentResult {
  const minds = new Map<string, MindStore>();
  const trials: (TrialMetrics & { trial: number })[] = [];
  for (let i = 0; i < cfg.trials; i++) {
    const t = runTrial(cfg, i, minds);
    trials.push(t);
    onTrial?.(t);
  }
  return buildResult(cfg, trials, minds);
}

export function buildResult(
  cfg: ExperimentConfig,
  trials: (TrialMetrics & { trial: number })[],
  minds: Map<string, MindStore>,
): ExperimentResult {
  return {
    version: CHIMERA_VERSION,
    config: cfg,
    trials,
    summary: summarize(trials),
    minds: Object.fromEntries(
      [...minds].map(([id, m]) => [id, { learner: m.learner.toJSON(), longTerm: m.longTerm }]),
    ),
  };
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

/** 1行 = 1試行 × 1個体 の CSV */
export function toCSV(result: ExperimentResult): string {
  const head = [
    'trial', 'seed', 'scenario', 'mode', 'agent', 'species', 'food_eaten', 'time_to_first_food',
    'distance', 'coverage', 'final_energy', 'survived', 'survival_time',
  ];
  const rows = result.trials.flatMap((t) =>
    t.agents.map((a) =>
      [
        t.trial, t.seed, t.scenarioId, t.mode, a.agentId, a.species, a.foodEaten,
        a.timeToFirstFood?.toFixed(2) ?? '', a.distance.toFixed(2), a.coverage.toFixed(4),
        a.finalEnergy.toFixed(2), a.survived ? 1 : 0, a.survivalTime.toFixed(2),
      ].join(','),
    ),
  );
  return [head.join(','), ...rows].join('\n') + '\n';
}
