/**
 * ヘッドレス実験ランナー (描画なしで高速に試行を回す)。
 *   npm run experiment -- --scenario fixed-patches --trials 20 --mode hybrid --seed 1
 * 結果は results/ に JSON と CSV で保存される。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MIND_MODES, type MindMode } from '../src/mind/brain';
import { runExperiment, toCSV, type ExperimentConfig } from '../src/experiment/runner';
import { SCENARIOS } from '../src/experiment/scenarios';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const cfg: ExperimentConfig = {
  scenarioId: arg('scenario', 'open-field'),
  mode: arg('mode', 'hybrid') as MindMode,
  trials: Number(arg('trials', '10')),
  seed: Number(arg('seed', '1')),
  persistLongTerm: arg('persist-long-term', 'true') !== 'false',
};
if (!MIND_MODES.includes(cfg.mode)) throw new Error(`--mode must be one of ${MIND_MODES.join(', ')}`);
if (!SCENARIOS.some((s) => s.id === cfg.scenarioId)) {
  throw new Error(`--scenario must be one of ${SCENARIOS.map((s) => s.id).join(', ')}`);
}

console.log(`CHIMERA experiment: ${JSON.stringify(cfg)}`);
const t0 = Date.now();
const result = runExperiment(cfg, (t) => {
  const line = t.agents.map((a) => `${a.agentId}: food=${a.foodEaten} ${a.survived ? 'alive' : 'exhausted'}`).join('  ');
  console.log(`trial ${String(t.trial).padStart(3)}  ${line}`);
});
console.log(`\ndone in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.table(
  result.summary.map((s) => ({
    agent: s.agentId,
    'food (1st half)': s.meanFoodFirstHalf.toFixed(2),
    'food (2nd half)': s.meanFoodSecondHalf.toFixed(2),
    'first food (s)': s.meanTimeToFirstFood?.toFixed(1) ?? '-',
    survival: `${(s.survivalRate * 100).toFixed(0)}%`,
  })),
);

const dir = arg('out', 'results');
mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const base = join(dir, `${stamp}_${cfg.scenarioId}_${cfg.mode}`);
writeFileSync(`${base}.json`, JSON.stringify(result, null, 2));
writeFileSync(`${base}.csv`, toCSV(result));
console.log(`saved ${base}.json / .csv`);
