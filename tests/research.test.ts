import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, createSimulation, parseSaved, runExperiment, toCSV, type ExperimentConfig } from '../src/experiment/runner';
import { driveOptions } from '../src/mind/mind';
import { END_REASONS } from '../src/sim/observer';

const cfg = (over: Partial<ExperimentConfig> = {}): ExperimentConfig => ({ ...DEFAULT_CONFIG, ...over });
const sumCounts = (r: ReturnType<typeof runExperiment>, id: 'forage_site' | 'recall_food') =>
  r.trials.reduce((s, t) => s + t.agents[0].optionCounts[id], 0);

describe('research model R0 and ablations', () => {
  it('ablations are only accepted for research models', () => {
    expect(() => driveOptions('drives', { siteMemory: false })).toThrow();
    expect(() => driveOptions('v0.1', { persistence: false })).toThrow();
    expect(driveOptions('r0', { siteMemory: false }).siteMemory).toBe(false);
    expect(() => parseSaved({ kind: 'chimera-conditions', version: 'x', config: cfg({ mindModel: 'drives', ablation: { siteMemory: false } }) })).toThrow();
  });

  it('each ablation removes exactly what it names from decisions', () => {
    const base = runExperiment(cfg({ mindModel: 'r0', trials: 3 }));
    expect(sumCounts(base, 'forage_site')).toBeGreaterThan(0);
    const noSite = runExperiment(cfg({ mindModel: 'r0', trials: 3, ablation: { siteMemory: false } }));
    expect(sumCounts(noSite, 'forage_site')).toBe(0);
    const noSight = runExperiment(cfg({ mindModel: 'r0', trials: 3, ablation: { sightingMemory: false } }));
    expect(sumCounts(noSight, 'recall_food')).toBe(0);
    const noPersist = runExperiment(cfg({ mindModel: 'r0', trials: 2, ablation: { persistence: false } }));
    const o = noPersist.trials[0].agents[0].observation!;
    expect(o.reevaluations).toBeGreaterThan(0);
    expect(o.persistenceHolds).toBe(0);
    expect(base.trials[0].agents[0].observation!.persistenceHolds).toBeGreaterThan(0);
  });

  it('records ablations in the experiment conditions', () => {
    const r = runExperiment(cfg({ mindModel: 'r0', trials: 1, ablation: { spatialHistory: false, persistence: false } }));
    expect(r.meta?.conditions.ablated).toEqual(['spatialHistory', 'persistence']);
    expect(toCSV(r)).toContain('spatialHistory|persistence');
  });
});

describe('action observer (R0)', () => {
  it('records end reasons, movement and decision basis without affecting the run', () => {
    const sim = createSimulation(cfg({ mindModel: 'drives' }), 0);
    const m = sim.runToEnd().agents[0];
    const o = m.observation!;
    const ends = END_REASONS.reduce((s, r) => s + o.endReasons[r], 0);
    expect(ends).toBeGreaterThan(10);
    expect(o.movingShare).toBeGreaterThan(0);
    expect(o.movingShare).toBeLessThan(1);
    expect(o.decisions).toBeGreaterThan(10);
    expect(o.argmaxRate).toBeGreaterThan(0);
    expect(o.meanChosenProb).not.toBeNull();
    expect(sim.events.some((e) => e.type === 'action-end')).toBe(true);
  });

  it('documents the known issue in v0.1 and v0.2: exploration never ends by arrival (docs/KNOWN_ISSUES.md)', () => {
    for (const mindModel of ['v0.1', 'drives'] as const) {
      const r = runExperiment(cfg({ mindModel, trials: 3 }));
      const explores = r.trials.flatMap((t) => t.agents);
      const stationary = explores.reduce((s, a) => s + a.observation!.stationaryByAction.explore, 0);
      const exploreTime = explores.reduce((s, a) => s + a.timeShare!.explore * a.survivalTime, 0);
      // 探索の時間の半分以上が、目標地点での立ち止まり
      expect(stationary / exploreTime).toBeGreaterThan(0.5);
    }
  });

  it('works for the v0.1 mind too (argmax / end reasons)', () => {
    const m = createSimulation(cfg(), 0).runToEnd().agents[0].observation!;
    expect(m.decisions).toBeGreaterThan(5);
    expect(m.argmaxRate).toBeGreaterThan(0.9); // v0.1 は学習 OFF なら常に最高点
    expect(m.meanChosenProb).toBeNull();
  });
});

/** R1 の指紋 (シード 1・試行 0)。承認後は R2 以降の比較基準として凍結する */
const R1_FINGERPRINTS: Record<string, string> = {
  'open-field/monkey': '7986a848-3600',
  'open-field/cat': '659e1a4b-3600',
  'fixed-patches/monkey': '823cea37-3600',
  'fixed-patches/cat': '9de9715a-3600',
  'occluded-rooms/monkey': '598281da-3600',
  'occluded-rooms/cat': 'f58800a0-3600',
};

describe('R1 (v0.2 + exploration arrival fix only)', () => {
  it.each(Object.entries(R1_FINGERPRINTS))('fingerprint %s', (key, fp) => {
    const [scenarioId, species] = key.split('/') as [string, 'monkey' | 'cat'];
    expect(createSimulation(cfg({ scenarioId, species, mindModel: 'r1' }), 0).runToEnd().fingerprint).toBe(fp);
  });

  it('fixes KI-1: exploration ends by arrival and no longer stands still until timeout', () => {
    const r = runExperiment(cfg({ mindModel: 'r1', trials: 3 }));
    const agents = r.trials.map((t) => t.agents[0]);
    const stationary = agents.reduce((s, a) => s + a.observation!.stationaryByAction.explore, 0);
    const exploreTime = agents.reduce((s, a) => s + a.timeShare!.explore * a.survivalTime, 0);
    expect(stationary / exploreTime).toBeLessThan(0.1);
    expect(agents.reduce((s, a) => s + a.observation!.endReasons.arrived, 0)).toBeGreaterThan(10);
  });

  it('differs from v0.2 only by the fix (same options otherwise)', () => {
    expect(driveOptions('r1')).toEqual({ ...driveOptions('r0'), fixExploreArrival: true });
    expect(driveOptions('r1', { persistence: false }).fixExploreArrival).toBe(true);
  });
});
