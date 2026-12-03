import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_VERSION, BUILD_INFO, channelFromPath } from '../src/experiment/buildInfo';
import {
  DEFAULT_CONFIG,
  buildResult,
  conditionsFile,
  createSimulation,
  parseSaved,
  restoreMinds,
  runExperiment,
  toCSV,
} from '../src/experiment/runner';

const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'));

describe('build info and experiment metadata', () => {
  it('app version matches package.json', () => {
    expect(APP_VERSION).toBe(pkg.version);
    expect(BUILD_INFO.version).toBe(pkg.version);
  });

  it('records version, commit, dates, seed and conditions', () => {
    const cfg = { ...DEFAULT_CONFIG, seed: 9, scenarioId: 'occluded-rooms', species: 'cat' as const, trials: 1 };
    const r = runExperiment(cfg);
    const withTimes = buildResult(cfg, r.trials, new Map(), { startedAt: '2026-11-29T00:00:00.000Z', savedAt: '2026-11-29T00:05:00.000Z' });
    expect(withTimes.meta).toMatchObject({
      app: { name: 'CHIMERA', version: pkg.version },
      startedAt: '2026-11-29T00:00:00.000Z',
      savedAt: '2026-11-29T00:05:00.000Z',
      seed: 9,
      conditions: { scenarioId: 'occluded-rooms', species: 'cat', learning: false, mode: 'rule-only', smell: false },
    });
    expect(typeof withTimes.meta!.app.commit).toBe('string');
    expect(conditionsFile(cfg).meta?.seed).toBe(9);
    // v0.2.0-dev.2: 実験場の URL とチャンネル
    const withSite = buildResult(cfg, r.trials, new Map(), { site: 'https://example.test/CHIMERA/stable/' });
    expect(withSite.meta?.site).toBe('https://example.test/CHIMERA/stable/');
    expect(withSite.meta?.channel).toBeNull();
    expect(buildResult(cfg, r.trials, new Map(), { channel: 'stable' }).meta?.channel).toBe('stable');
  });

  it('appends new CSV columns after the existing ones', () => {
    const r = runExperiment({ ...DEFAULT_CONFIG, trials: 1 });
    const [head, row] = toCSV({ ...r, trials: [{ ...r.trials[0], recordedAt: '2026-11-29T00:00:00.000Z' }] }).split('\n');
    const cols = head.split(',');
    expect(cols.slice(0, 14)).toEqual([
      'trial', 'seed', 'scenario', 'mode', 'agent', 'species', 'targets_reached', 'time_to_first_target',
      'distance', 'coverage', 'final_energy', 'survived', 'survival_time', 'fingerprint',
    ]);
    expect(cols.slice(14, 17)).toEqual(['recorded_at', 'app_version', 'git_commit']);
    // v0.2.0 で末尾に追加
    expect(cols[17]).toBe('mind_model');
    expect(cols.indexOf('mean_curiosity')).toBeGreaterThan(17);
    // v0.2.0-dev.3 で末尾に追加 (行動の観察)
    expect(cols.indexOf('ablated')).toBe(cols.indexOf('mean_curiosity') + 1);
    expect(cols.indexOf('persistence_holds')).toBe(cols.indexOf('contacts') - 1);
    // v0.2.0-dev.5 で末尾に追加 (B0)
    expect(cols.indexOf('detour_ratio')).toBe(cols.indexOf('gaze_switches_per_min') - 1);
    // v0.2.0-dev.7 で末尾に追加 (B1 頭部と視線)
    expect(cols.indexOf('lost_other')).toBe(cols.indexOf('approach_target_switches') - 1);
    // v0.2.0-dev.8 で末尾に追加 (C1 目的と接近)
    expect(cols.indexOf('approach_goal_unseen_share')).toBe(cols.indexOf('body_stuck_events') - 1);
    // v0.2.0-dev.9 で末尾に追加 (身体の行き詰まり判定の回数・C2a の空間の推定)
    expect(cols.indexOf('space_covered')).toBe(cols.indexOf('ep_count') - 1);
    // v0.2.0-dev.10 で末尾に追加 (C2b-1 運動の単位の観察)
    expect(cols.indexOf('phys_blocks')).toBe(cols.indexOf('physiology') - 1);
    // v0.2.0-dev.13 で末尾に追加 (AF 研究用の生理条件と、周囲の認識・停止・休息の観察)
    expect(cols.indexOf('turn_rate')).toBe(cols.indexOf('belief_mean_unc') + 1);
    // v0.2.0-dev.14 で末尾に追加 (AF-3 の観察)
    expect(cols.indexOf('af_rest_info_known')).toBe(cols.indexOf('afr_reason_info') - 1);
    // v0.2.0-dev.15 で末尾に追加 (afr の観察)
    expect(cols.at(-1)).toBe('afr_reach_model');
    expect(row.split(',').length).toBe(cols.length);
    expect(row.split(',')[14]).toBe('2026-11-29T00:00:00.000Z');
  });
});

describe('compatibility with v0.1.0 files', () => {
  const old = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'experiment-v0.1.0.json'), 'utf8'));

  it('loads experiment data saved by v0.1.0 (no meta)', () => {
    expect(old.meta).toBeUndefined();
    const { config, result } = parseSaved(old);
    expect(result?.trials).toHaveLength(2);
    expect(restoreMinds(result!.minds).size).toBe(1);
    // 読み込んだ条件で再実行すると、当時と同じ指紋になる
    const fp = createSimulation(config, 0).runToEnd().fingerprint;
    expect(fp).toBe(old.trials[0].fingerprint);
  });

  it('writes CSV for old data without failing', () => {
    const row = toCSV(old).split('\n')[1].split(',');
    const head = toCSV(old).split('\n')[0].split(',');
    expect(row).toHaveLength(head.length);
    expect(row.slice(14).every((x) => x === '')).toBe(true);
  });
});

describe('channel from URL', () => {
  it('detects which lab the page is served from', () => {
    expect(channelFromPath('/CHIMERA/stable/')).toBe('stable');
    expect(channelFromPath('/CHIMERA/versions/v0.2.0/index.html')).toBe('stable');
    expect(channelFromPath('/CHIMERA/main/')).toBe('main');
    expect(channelFromPath('/CHIMERA/preview/pr-12/')).toBe('preview');
    expect(channelFromPath('/')).toBe('dev');
  });
});
