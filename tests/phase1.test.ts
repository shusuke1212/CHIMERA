import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, createSimulation, type ExperimentConfig } from '../src/experiment/runner';
import { AFR, AFR_STAGES } from '../src/mind/afrBrain';

/**
 * 第一期 (知能の形成) の固定モデル: afr の dev.24 の設定 (docs/PHASE1_REPORT.md §6)。
 * 第二期で身体や知能を変えても、この指紋が変わらないこと (= 第一期の比較基準を再現できること) を検査する。
 * 指紋は scripts/phase1-compare.ts (シード 1・試行 0) の値と同じ。docs/data/phase1-compare-seed1.md に全施設・全モデルの値がある。
 */
describe('phase 1: the afr of v0.2.0-dev.24 is fixed as the comparison baseline', () => {
  const fp = (cfg: Partial<ExperimentConfig>) =>
    createSimulation({ ...DEFAULT_CONFIG, mindModel: 'afr', ...cfg } as ExperimentConfig, 0).runToEnd().fingerprint;

  it('the default afr flags are the dev.24 stage', () => {
    const flags = Object.fromEntries(Object.keys(AFR_STAGES.dev24).map((k) => [k, AFR[k as keyof typeof AFR]]));
    expect(flags).toEqual(AFR_STAGES.dev24);
  });

  it(
    'fingerprints of the fixed afr (seed 1, trial 0): facilities with and without food, both species',
    () => {
      expect(fp({ scenarioId: 'open-field', species: 'monkey' })).toBe('2e7371a0-3600');
      expect(fp({ scenarioId: 'occluded-rooms', species: 'cat' })).toBe('762f5396-3600');
      expect(fp({ scenarioId: 'sight-detour', species: 'monkey' })).toBe('0c1242b2-3600');
      expect(fp({ scenarioId: 'empty-field', species: 'cat' })).toBe('b9af0517-3130');
      expect(fp({ scenarioId: 'gap-room', species: 'monkey' })).toBe('b902fd1c-3077');
    },
    180_000,
  );
});
