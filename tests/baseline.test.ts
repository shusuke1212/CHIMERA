import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, createSimulation, runExperiment, parseSaved } from '../src/experiment/runner';

/**
 * v0.1.1 の知能は比較基準として変更しない。
 * これらの指紋は v0.1.1 (main 11313f0) で記録した値。1 ビットでも挙動が変わると失敗する。
 * 意図して v0.1 の挙動を変える場合は、必ず事前に確認を取ること。
 */
const V011_FINGERPRINTS: Record<string, string> = {
  'open-field/monkey': 'ea9430bf-3600',
  'open-field/cat': 'a53c13b9-3600',
  'fixed-patches/monkey': 'd628705d-3600',
  'fixed-patches/cat': '6a5cc89d-3600',
  'occluded-rooms/monkey': 'b63f927e-3600',
  'occluded-rooms/cat': '69c1880c-3600',
};

/** v0.2.0-dev.1 (E1) の知能の指紋。v0.2 も比較基準として凍結する (シード 1・試行 0) */
const V02_FINGERPRINTS: Record<string, string> = {
  'open-field/monkey': '1ad9c74f-3600',
  'open-field/cat': 'db304fcd-3600',
  'fixed-patches/monkey': '614dfd6e-3600',
  'fixed-patches/cat': 'eab5a3fe-3314',
  'occluded-rooms/monkey': '705e4916-3600',
  'occluded-rooms/cat': '90719fcb-3600',
};

describe('v0.2 (E1) baseline is preserved, and R0 (default) is identical to it', () => {
  it.each(Object.entries(V02_FINGERPRINTS))('%s', (key, fp) => {
    const [scenarioId, species] = key.split('/') as [string, 'monkey' | 'cat'];
    expect(createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'drives' }, 0).runToEnd().fingerprint).toBe(fp);
    expect(createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'r0' }, 0).runToEnd().fingerprint).toBe(fp);
  });
});

describe('v0.1.1 baseline is preserved', () => {
  it.each(Object.entries(V011_FINGERPRINTS))('%s (seed 1, trial 0)', (key, fp) => {
    const [scenarioId, species] = key.split('/') as [string, 'monkey' | 'cat'];
    expect(createSimulation({ ...DEFAULT_CONFIG, scenarioId, species }, 0).runToEnd().fingerprint).toBe(fp);
  });

  it('v0.1 with learning ON (hybrid) is unchanged', () => {
    const r = runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'fixed-patches', mode: 'hybrid', persistLongTerm: true, trials: 3 });
    expect(r.trials.map((t) => t.fingerprint)).toEqual(['acf66613-3600', '21438003-3600', '21d6ea85-3600']);
  });

  it('the default mind is v0.1, and files without mindModel load as v0.1', () => {
    expect(DEFAULT_CONFIG.mindModel).toBe('v0.1');
    const { config } = parseSaved({ kind: 'chimera-conditions', version: '0.1.1', config: { ...DEFAULT_CONFIG, mindModel: undefined } });
    expect(config.mindModel).toBe('v0.1');
  });
});
