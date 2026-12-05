/**
 * 段階 7 (第一期の総合比較): 全知能モデル × 全施設 × 2 種を、同じシード・同じ試行番号で回し、
 * 共通の観察指標と 1 ステップあたりの処理時間を Markdown の表で出す。シミュレーションのコードは変えない。
 *
 *   npx tsx scripts/phase1-compare.ts                       # 既定: 各 3 試行・シード 1
 *   npx tsx scripts/phase1-compare.ts --trials 5 --out results/phase1-compare.md
 *   npx tsx scripts/phase1-compare.ts --mind afr,c2b1 --scenario open-field
 *
 * 指標は優劣の判定に使わない (docs/PHASE1_REPORT.md §3)。食べた数・移動距離・見た範囲を最大化することは目的ではない。
 * 処理時間はこのスクリプトを動かした機械の値で、同じ機械での比較にだけ使う。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Species } from '../src/core/types';
import type { MindModel } from '../src/mind/mind';
import { DEFAULT_CONFIG, createSimulation, type ExperimentConfig } from '../src/experiment/runner';
import { SCENARIOS } from '../src/experiment/scenarios';
import type { AgentTrialMetrics } from '../src/sim/simulation';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const MODELS: MindModel[] = (arg('mind')?.split(',') as MindModel[] | undefined) ?? [
  'v0.1', 'drives', 'r1', 'b1', 'c1', 'c2a', 'c2b1', 'af3', 'random', 'afr',
];
const SCEN = arg('scenario')?.split(',') ?? SCENARIOS.map((s) => s.id);
const SPECIES: Species[] = (arg('species')?.split(',') as Species[] | undefined) ?? ['monkey', 'cat'];
const TRIALS = Number(arg('trials') ?? 3);
const SEED = Number(arg('seed') ?? 1);

interface Row {
  model: MindModel;
  scenario: string;
  species: Species;
  n: number;
  food: number;
  firstFood: number | null;
  survival: number;
  distance: number;
  moving: number;
  seen: number;
  turnRate: number;
  sway: number;
  contacts: number;
  halts: number;
  rest: number;
  msPerStep: number;
  fps: string[];
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);
const meanOrNull = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x != null);
  return v.length ? mean(v) : null;
};

function restShare(a: AgentTrialMetrics): number {
  const bins = a.survey?.bins;
  if (!bins?.length) return NaN;
  return bins.reduce((s, b) => s + b.rest, 0) / Math.max(1e-9, a.survivalTime);
}

const rows: Row[] = [];
for (const model of MODELS) {
  for (const scenarioId of SCEN) {
    for (const species of SPECIES) {
      const cfg: ExperimentConfig = { ...DEFAULT_CONFIG, scenarioId, species, mindModel: model, seed: SEED, trials: TRIALS };
      const ms: AgentTrialMetrics[] = [];
      const fps: string[] = [];
      let time = 0;
      let steps = 0;
      for (let t = 0; t < TRIALS; t++) {
        const sim = createSimulation(cfg, t, new Map());
        const t0 = performance.now();
        const r = sim.runToEnd();
        time += performance.now() - t0;
        steps += sim.stepCount;
        ms.push(r.agents[0]);
        fps.push(r.fingerprint);
      }
      const row: Row = {
        model, scenario: scenarioId, species, n: TRIALS,
        food: mean(ms.map((a) => a.foodEaten)),
        firstFood: meanOrNull(ms.map((a) => a.timeToFirstFood)),
        survival: mean(ms.map((a) => (a.survived ? 1 : 0))),
        distance: mean(ms.map((a) => a.distance)),
        moving: mean(ms.map((a) => a.observation?.movingShare ?? NaN)),
        seen: mean(ms.map((a) => a.survey?.seenShare ?? NaN)),
        turnRate: mean(ms.map((a) => a.survey?.turnRate ?? NaN)),
        sway: mean(ms.map((a) => a.survey?.swayReversals ?? NaN)),
        contacts: mean(ms.map((a) => a.observation?.relations?.contacts ?? NaN)),
        halts: mean(ms.map((a) => a.survey?.halt.count ?? NaN)),
        rest: mean(ms.map(restShare)),
        msPerStep: time / Math.max(1, steps),
        fps,
      };
      rows.push(row);
      console.error(`${model} ${scenarioId} ${species} done (${row.msPerStep.toFixed(3)} ms/step)`);
    }
  }
}

const f = (x: number | null, d = 2) => (x == null || Number.isNaN(x) ? '-' : x.toFixed(d));
const lines: string[] = [];
lines.push(`シード ${SEED}・試行 0〜${TRIALS - 1}・各条件 ${TRIALS} 試行の平均。処理時間はこの機械の値 (同じ機械での比較用)。`);
lines.push('');
lines.push('| 知能 | 施設 | 種 | 食べた数 | 最初に食べるまで (秒) | 生存 | 移動距離 (m) | 動いていた割合 | 見た区画の割合 | 向きの変化 (rad/s) | 左右の揺れ (回) | 接触 (回) | 1 秒以上の停止 (回) | 休息の割合 | ms/ステップ |');
lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
for (const r of rows) {
  lines.push(`| ${r.model} | ${r.scenario} | ${r.species} | ${f(r.food)} | ${f(r.firstFood, 1)} | ${f(r.survival * 100, 0)}% | ${f(r.distance, 0)} | ${f(r.moving)} | ${f(r.seen)} | ${f(r.turnRate)} | ${f(r.sway, 1)} | ${f(r.contacts, 1)} | ${f(r.halts, 1)} | ${f(r.rest)} | ${f(r.msPerStep, 3)} |`);
}
lines.push('');
lines.push('### 指紋 (試行 0 から順に)');
lines.push('');
for (const r of rows) lines.push(`- ${r.model} / ${r.scenario} / ${r.species}: ${r.fps.join(' ')}`);
const text = lines.join('\n') + '\n';
const out = arg('out');
if (out) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text);
  console.error(`saved ${out}`);
} else process.stdout.write(text);
