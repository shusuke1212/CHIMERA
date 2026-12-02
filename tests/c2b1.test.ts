import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, createSimulation, runExperiment, toCSV } from '../src/experiment/runner';
import { GoalBrain } from '../src/mind/goalBrain';
import { driveOptions } from '../src/mind/mind';

const SCENARIOS = ['open-field', 'fixed-patches', 'occluded-rooms', 'sight-detour'];
const SPECIES = ['monkey', 'cat'] as const;

describe('C2b-1: observation only, behaviour identical to C2a', () => {
  it.each(SCENARIOS.flatMap((sc) => SPECIES.map((sp) => [sc, sp] as const)))('C2b-1 = C2a (%s / %s)', (scenarioId, species) => {
    const c2a = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'c2a' }, 0).runToEnd();
    const c2b1 = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'c2b1' }, 0).runToEnd();
    expect(c2b1.fingerprint).toBe(c2a.fingerprint);
  });

  it('options: only C2b-1 records episodes; the comparison condition removes it', () => {
    expect(() => driveOptions('c2a', { motorEpisodes: false })).toThrow();
    expect(driveOptions('c2b1').motorEpisodes).toBe(true);
    expect(driveOptions('c2b1', { motorEpisodes: false }).motorEpisodes).toBe(false);
    const off = createSimulation({ ...DEFAULT_CONFIG, mindModel: 'c2b1', ablation: { motorEpisodes: false } }, 0);
    expect((off.agents[0].brain as GoalBrain).episodes).toBeNull();
  });
});

describe('C2b-1: motor episodes', () => {
  const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel: 'c2b1' }, 0);
  const brain = sim.agents[0].brain as GoalBrain;
  const opened: { id: number; expect: string }[] = [];
  let lastId = -1;
  while (!sim.done) {
    sim.step();
    const e = brain.episodes!.current;
    if (e && e.id !== lastId) {
      opened.push({ id: e.id, expect: JSON.stringify(e.expect) });
      lastId = e.id;
    }
  }
  const metrics = sim.finalize();
  const hist = brain.episodes!.history;

  it('the expectation recorded at the start is never rewritten', () => {
    expect(hist.length).toBeGreaterThan(5);
    for (const h of hist) {
      const o = opened.find((x) => x.id === h.id);
      if (o) expect(JSON.stringify(h.expect)).toBe(o.expect);
      expect(Object.isFrozen(h.expect)).toBe(true);
    }
  });

  it('the three outcomes are recorded separately, and the goal contribution splits into movement / information / target', () => {
    const withGoal = hist.filter((h) => h.result?.goal);
    expect(withGoal.length).toBeGreaterThan(0);
    for (const h of withGoal) {
      const g = h.result!.goal!;
      expect(g.move + g.info + g.target).toBeCloseTo(g.total, 6);
      expect(h.result!.info).toBeDefined();
      expect(h.result!.reflexShare).toBeGreaterThanOrEqual(0);
    }
    // 移動しない運動 (休む・見回す) には運動の成果 (実行率) を付けない
    for (const h of hist.filter((x) => x.intent.kind !== 'goto')) expect(h.result!.execution).toBeNull();
  });

  it('the intent in C2b-1 is only the target and the motion mode (the direction is chosen by the body reflex)', () => {
    for (const h of hist.filter((x) => x.intent.kind === 'goto')) {
      expect(h.intent.target).not.toBeNull();
      expect(['walk', 'run']).toContain(h.intent.mode);
    }
  });

  it('summaries, the three kinds of failure and CSV columns are filled', () => {
    const ep = metrics.agents[0].observation!.episodes!;
    expect(ep.episodes).toBeGreaterThan(0);
    expect(ep.physicalBlocks).toBeGreaterThanOrEqual(0);
    expect(ep.recognizedFailures).toBeGreaterThanOrEqual(0);
    expect(metrics.agents[0].observation!.bodyStuckEvents).toBeDefined();
    const r = runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel: 'c2b1', trials: 1 });
    const [head, row] = toCSV(r).split('\n');
    expect(row.split(',').length).toBe(head.split(',').length);
    expect(row.split(',')[head.split(',').indexOf('ep_count')]).not.toBe('');
  });
});
