/**
 * ヘッドレス実験ランナー (描画なしで試行を回す)。
 *   npm run experiment -- --scenario open-field --species monkey --trials 10 --seed 1
 *   npm run experiment -- --learning on            (学習 ON。既定は OFF)
 *   npm run experiment -- --conditions saved.json  (保存した条件ファイル・実験データから再現)
 *   npm run experiment -- --verify                 (再現性の確認のみ)
 *   npm run experiment -- --mind v0.2              (v0.2 の知能。既定は v0.1)
 *   npm run experiment -- --mind r0 --ablate site  (研究用モデル + 比較条件。spatial,sighting,site,persistence)
 *   npm run experiment -- --mind b1 --ablate head  (B1 で頭を正面に固定した比較条件)
 *   npm run experiment -- --mind afr --afr-stage dev18 (アフォーダンス系 af3・afr・random。afr は段階の設定を選べる。既定は現行)
 *   npm run experiment -- --mind c1 --ablate goal  (C1 で目的の保持を外した比較条件 = B1。motorfail: 運動の失敗を評価に入れない)
 * 結果は results/ に JSON と CSV で保存される。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Species } from '../src/core/types';
import type { Ablation, MindModel } from '../src/mind/mind';
import { MIND_MODES, type MindMode } from '../src/mind/brain';
import {
  DEFAULT_CONFIG,
  parseSaved,
  runExperiment,
  toCSV,
  verifyReproducibility,
  type ExperimentConfig,
} from '../src/experiment/runner';
import { SCENARIOS } from '../src/experiment/scenarios';
import { PHYSIOLOGY_CONDITIONS } from '../src/species/profiles';
import { AFR_STAGES, setAfrStage, type AfrStage } from '../src/mind/afrBrain';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const flag = (name: string) => argv.includes(`--${name}`);

let cfg: ExperimentConfig = { ...DEFAULT_CONFIG };
const condPath = arg('conditions');
if (condPath) cfg = parseSaved(JSON.parse(readFileSync(condPath, 'utf8'))).config;
if (arg('scenario')) cfg = { ...cfg, scenarioId: arg('scenario')!, scenario: undefined };
if (arg('species')) cfg.species = arg('species') as Species;
if (arg('trials')) cfg.trials = Number(arg('trials'));
if (arg('seed')) cfg.seed = Number(arg('seed'));
if (arg('learning')) cfg.mode = arg('learning') === 'on' ? 'hybrid' : 'rule-only';
if (arg('mode')) cfg.mode = arg('mode') as MindMode;
if (arg('smell')) cfg.smell = arg('smell') === 'on';
// (AF) 研究用の生理条件: --physiology P0|P1 (省略時は条件ファイルの値、無ければ P0 = 現行)
if (arg('physiology')) {
  const ph = PHYSIOLOGY_CONDITIONS.find((x) => x.id === arg('physiology'));
  if (!ph) throw new Error(`--physiology must be one of ${PHYSIOLOGY_CONDITIONS.map((x) => x.id).join(', ')}`);
  cfg.physiology = ph.id === 'P0' ? undefined : { ...ph };
}
if (arg('mind')) {
  const m = arg('mind')!;
  const known: Record<string, MindModel> = { 'v0.1': 'v0.1', 'v0.2': 'drives', drives: 'drives', r0: 'r0', r1: 'r1', b1: 'b1', c1: 'c1', c2a: 'c2a', c2b1: 'c2b1', 'c2b-1': 'c2b1', af3: 'af3', afr: 'afr', random: 'random' };
  if (!known[m]) throw new Error(`--mind must be one of ${Object.keys(known).join(', ')}`);
  cfg.mindModel = known[m];
}
// (dev.19) afr の段階の設定: --afr-stage dev15|dev16|dev17|dev18 (比較・検証用。条件ファイルには保存されない)
if (arg('afr-stage')) {
  const st = arg('afr-stage') as AfrStage;
  if (!AFR_STAGES[st]) throw new Error(`--afr-stage must be one of ${Object.keys(AFR_STAGES).join(', ')}`);
  setAfrStage(st);
  console.log(`afr stage: ${st}`);
}
// 研究用モデルの比較条件: --ablate spatial,sighting,site,persistence,head,goal,motorfail (研究用モデルのみ。head は B1・C1、goal・motorfail は C1 のみ)
if (arg('ablate')) {
  const map: Record<string, keyof Ablation> = { spatial: 'spatialHistory', sighting: 'sightingMemory', site: 'siteMemory', persistence: 'persistence', head: 'head', goal: 'goalRetention', motorfail: 'motorFailure', space: 'spaceBelief', episodes: 'motorEpisodes' };
  cfg.ablation = {};
  for (const k of arg('ablate')!.split(',')) {
    if (!map[k]) throw new Error(`--ablate must be a comma list of ${Object.keys(map).join(', ')}`);
    cfg.ablation[map[k]] = false;
  }
}
cfg.persistLongTerm = cfg.mode !== 'rule-only';

if (!MIND_MODES.includes(cfg.mode)) throw new Error(`--mode must be one of ${MIND_MODES.join(', ')}`);
if (cfg.species !== 'monkey' && cfg.species !== 'cat') throw new Error('--species must be monkey or cat');
if (!cfg.scenario && !SCENARIOS.some((s) => s.id === cfg.scenarioId)) {
  throw new Error(`--scenario must be one of ${SCENARIOS.map((s) => s.id).join(', ')}`);
}

const { scenario: _embedded, ...shown } = cfg;
console.log(`CHIMERA experiment: ${JSON.stringify(shown)}`);

const v = verifyReproducibility(cfg);
console.log(`reproducibility (trial 0 twice): ${v.ok ? 'OK' : 'MISMATCH'}  ${v.a} / ${v.b}`);
if (!v.ok) process.exitCode = 1;
if (flag('verify')) process.exit();

const t0 = Date.now();
const result = runExperiment(cfg, (t) => {
  const line = t.agents
    .map((a) => `${a.agentId}: targets=${a.foodEaten} ${a.survived ? 'alive' : 'exhausted'}`)
    .join('  ');
  console.log(`trial ${String(t.trial).padStart(3)}  ${line}  fp=${t.fingerprint}`);
});
console.log(`\ndone in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.table(
  result.summary.map((s) => ({
    agent: s.agentId,
    'targets (1st half)': s.meanFoodFirstHalf.toFixed(2),
    'targets (2nd half)': s.meanFoodSecondHalf.toFixed(2),
    'first target (s)': s.meanTimeToFirstFood?.toFixed(1) ?? '-',
    survival: `${(s.survivalRate * 100).toFixed(0)}%`,
  })),
);

const dir = arg('out') ?? 'results';
mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const base = join(dir, `${stamp}_${cfg.scenarioId}_${cfg.species}_${cfg.mode}`);
writeFileSync(`${base}.json`, JSON.stringify(result, null, 2));
writeFileSync(`${base}.csv`, toCSV(result));
console.log(`saved ${base}.json / .csv`);
