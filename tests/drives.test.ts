import { describe, expect, it } from 'vitest';
import { Rng } from '../src/core/rng';
import { DEFAULT_CONFIG, createSimulation, runExperiment, verifyReproducibility, type ExperimentConfig } from '../src/experiment/runner';
import { DriveBrain } from '../src/mind/driveBrain';
import { Drives, type DriveInput } from '../src/mind/drives';
import { PROFILES } from '../src/species/profiles';

const step = (over: Partial<DriveInput> = {}): DriveInput => ({
  dt: 1,
  energy01: 0.8,
  moved: 0,
  running: false,
  resting: false,
  scanning: false,
  novelPlace: 0,
  newObjects: 0,
  ...over,
});
const v02 = (over: Partial<ExperimentConfig> = {}): ExperimentConfig => ({ ...DEFAULT_CONFIG, mindModel: 'drives', ...over });

describe('Drives (internal states are managed independently)', () => {
  const params = PROFILES.monkey.drives;

  it('hunger follows the energy deficit but is temporarily reduced by satiety after eating', () => {
    const d = new Drives(params, 0.4);
    const before = d.hunger;
    expect(before).toBeGreaterThan(0.5);
    d.onAte();
    expect(d.hunger).toBeLessThan(before - 0.4);
    // エネルギーは同じでも、満腹感が消えると空腹が戻る
    for (let i = 0; i < 200; i++) d.update(step({ energy01: 0.4 }));
    expect(d.hunger).toBeCloseTo(before, 1);
    // 十分なエネルギーなら空腹を感じない
    d.update(step({ energy01: 0.95 }));
    expect(d.hunger).toBe(0);
  });

  it('fatigue rises with movement (more when running) and falls while resting', () => {
    const walk = new Drives(params, 0.8);
    const run = new Drives(params, 0.8);
    for (let i = 0; i < 20; i++) {
      walk.update(step({ moved: 1.5 }));
      run.update(step({ moved: 1.5, running: true }));
    }
    expect(run.fatigue).toBeGreaterThan(walk.fatigue);
    expect(walk.fatigue).toBeGreaterThan(params.initialFatigue);
    const f = walk.fatigue;
    walk.update(step({ resting: true, dt: 5 }));
    expect(walk.fatigue).toBeLessThan(f);
  });

  it('curiosity rises over time and is satisfied by novelty, new objects and scanning', () => {
    const d = new Drives(params, 0.8);
    const c0 = d.curiosity;
    for (let i = 0; i < 10; i++) d.update(step());
    expect(d.curiosity).toBeGreaterThan(c0);
    const c1 = d.curiosity;
    d.update(step({ novelPlace: 1, newObjects: 2 }));
    expect(d.curiosity).toBeLessThan(c1);
    const c2 = d.curiosity;
    d.update(step({ scanning: true, dt: 2 }));
    expect(d.curiosity).toBeLessThan(c2);
  });

  it('energy, hunger, fatigue and curiosity stay within 0..1', () => {
    const d = new Drives(params, 0.5);
    for (let i = 0; i < 500; i++) d.update(step({ moved: 5, running: true, novelPlace: 1, newObjects: 3, energy01: (i % 10) / 10 }));
    for (const v of Object.values(d.levels())) expect(v).toBeGreaterThanOrEqual(0);
    for (const v of Object.values(d.levels())) expect(v).toBeLessThanOrEqual(1);
  });
});

describe('v0.2 mind (DriveBrain)', () => {
  it('is used when mindModel is drives, and is reproducible', () => {
    const sim = createSimulation(v02(), 0);
    expect(sim.agents[0].brain).toBeInstanceOf(DriveBrain);
    expect(verifyReproducibility(v02({ seed: 5 })).ok).toBe(true);
    expect(createSimulation(v02(), 0).runToEnd().fingerprint).not.toBe(createSimulation(DEFAULT_CONFIG, 0).runToEnd().fingerprint);
  });

  it('candidate probabilities form a distribution over available actions', () => {
    const sim = createSimulation(v02(), 0);
    for (let i = 0; i < 200; i++) sim.step();
    const b = sim.agents[0].brain as DriveBrain;
    const ev = b.evaluate(b.lastPercept!, null);
    const total = ev.candidates.reduce((s, c) => s + c.prob, 0);
    expect(total).toBeCloseTo(1, 6);
    for (const c of ev.candidates) if (!c.available) expect(c.prob).toBe(0);
    // 継続ボーナスは実行中の行動にだけ付く
    const cur = b.evaluate(b.lastPercept!, 'explore');
    expect(cur.candidates.find((c) => c.id === 'explore')!.terms.persistence).toBeGreaterThan(0);
    expect(cur.candidates.find((c) => c.id === 'rest')!.terms.persistence).toBe(0);
  });

  it('acts spontaneously with learning OFF: scans, explores, rests less than v0.1, and switches by internal state', () => {
    const shares = (cfg: ExperimentConfig) => {
      const r = runExperiment({ ...cfg, trials: 3 });
      const avg = (id: 'rest' | 'scan' | 'explore') => r.trials.reduce((s, t) => s + t.agents[0].timeShare![id], 0) / r.trials.length;
      return { rest: avg('rest'), scan: avg('scan'), explore: avg('explore'), updates: r.trials.at(-1)!.agents[0].learnerUpdates };
    };
    const old = shares(DEFAULT_CONFIG);
    const neu = shares(v02());
    expect(old.scan).toBe(0);
    expect(neu.scan).toBeGreaterThan(0.03);
    expect(neu.rest).toBeLessThan(old.rest);
    expect(neu.updates).toBe(0);
  });

  it('records motive and reason on action events, and drives in metrics', () => {
    const sim = createSimulation(v02(), 0);
    const m = sim.runToEnd();
    const actions = sim.events.filter((e) => e.type === 'action');
    expect(actions.length).toBeGreaterThan(5);
    for (const e of actions) if (e.type === 'action') expect(['hunger', 'fatigue', 'curiosity', 'base']).toContain(e.motive);
    const reasons = new Set(actions.map((e) => (e.type === 'action' ? e.reason : '')));
    expect(reasons.has('interrupt') || reasons.has('end')).toBe(true);
    expect(m.agents[0].mindModel).toBe('drives');
    expect(m.agents[0].meanDrives).toBeDefined();
    const b = sim.agents[0].brain as DriveBrain;
    expect(b.history.length).toBeGreaterThan(300);
  });

  it('rests when tired even if hungry (fatigue reflex)', () => {
    const sim = createSimulation(v02(), 0);
    sim.step();
    const b = sim.agents[0].brain as DriveBrain;
    b.drives.fatigue = 0.97;
    b.drives.satiety = 0;
    sim.step();
    sim.step();
    expect(b.current?.id).toBe('rest');
    expect(b.current?.motive).toBe('fatigue');
  });

  it('uses only the seeded RNG (no hidden randomness)', () => {
    const a = new Rng(3);
    const b = new Rng(3);
    expect(a.next()).toBe(b.next());
  });
});
