import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../src/core/types';
import { Rng } from '../src/core/rng';
import { DEFAULT_CONFIG, createSimulation, runExperiment, toCSV } from '../src/experiment/runner';
import { Brain } from '../src/mind/brain';
import { GoalBrain } from '../src/mind/goalBrain';
import { driveOptions } from '../src/mind/mind';
import type { Percept } from '../src/mind/perception';
import { PROFILES } from '../src/species/profiles';

const SCENARIOS = ['open-field', 'fixed-patches', 'occluded-rooms', 'sight-detour'];
const SPECIES = ['monkey', 'cat'] as const;

describe('C1: removing goal retention gives B1 exactly', () => {
  it.each(SCENARIOS.flatMap((sc) => SPECIES.map((sp) => [sc, sp] as const)))('C1 without goal retention = B1 (%s / %s)', (scenarioId, species) => {
    const b1 = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'b1' }, 0).runToEnd();
    const off = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'c1', ablation: { goalRetention: false } }, 0).runToEnd();
    expect(off.fingerprint).toBe(b1.fingerprint);
  });

  it('C1 without goal retention and with the head fixed = R1', () => {
    const r1 = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel: 'r1' }, 0).runToEnd();
    const off = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel: 'c1', ablation: { goalRetention: false, head: false } }, 0).runToEnd();
    expect(off.fingerprint).toBe(r1.fingerprint);
  });

  it('C1 is reproducible, differs from B1, and its fingerprints are recorded', () => {
    const cfg = { ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel: 'c1' as const };
    const a = createSimulation(cfg, 0).runToEnd();
    expect(createSimulation(cfg, 0).runToEnd().fingerprint).toBe(a.fingerprint);
    expect(a.fingerprint).not.toBe(createSimulation({ ...cfg, mindModel: 'b1' }, 0).runToEnd().fingerprint);
    expect(createSimulation({ ...DEFAULT_CONFIG, mindModel: 'c1' }, 0).runToEnd().fingerprint).toBe('f97aad5b-3600');
    expect(a.fingerprint).toBe('178906ba-3600');
  });

  it('C1 options are only for C1, and the head can still be fixed on C1', () => {
    expect(() => driveOptions('b1', { goalRetention: false })).toThrow();
    expect(() => driveOptions('r1', { motorFailure: false })).toThrow();
    expect(driveOptions('c1').goalRetention).toBe(true);
    expect(driveOptions('c1').motorFailure).toBe(true);
    expect(driveOptions('c1', { motorFailure: false }).motorFailure).toBe(false);
    expect(driveOptions('c1', { head: false }).headAttention).toBe(false);
  });
});

// ---------- 目的の維持・変更・放棄が評価で起こることを、知覚を直接与えて確かめる ----------

const profile = PROFILES.monkey;
const opts = driveOptions('c1', { head: false });

function setup(energy01 = 0.2) {
  const brain = new GoalBrain(profile, Brain.createLearner(profile), { width: 30, depth: 30 }, energy01, opts);
  const rng = new Rng(3);
  let time = 0;
  const step = (o: { food?: { id: string; pos: Vec2 }[]; canSee?: boolean; stuck?: boolean; energy01?: number; pos?: Vec2 } = {}) => {
    const pos = o.pos ?? { x: 0, z: 0 };
    const p: Percept = {
      time,
      dt: 0.05,
      pos,
      heading: 0,
      energy01: o.energy01 ?? energy01,
      visible: (o.food ?? []).map((f) => ({
        kind: 'food' as const,
        id: f.id,
        pos: f.pos,
        distance: Math.hypot(f.pos.x - pos.x, f.pos.z - pos.z),
        bearing: Math.atan2(f.pos.z - pos.z, f.pos.x - pos.x),
      })),
      smell: { intensity: 0, bearing: null },
      blocked: false,
      stuck: o.stuck ?? false,
      arrived: false,
    };
    brain.decide(p, { canSee: () => o.canSee ?? false, isFree: () => true, rng });
    time += 0.05;
  };
  return { brain, step };
}

const FOOD = { id: 'food:0', pos: { x: 6, z: 0 } };

/** 空腹で、見えている獲物に近づく目的を持った状態にする */
function approaching() {
  const s = setup();
  for (let i = 0; i < 200 && s.brain.goal?.objectId !== FOOD.id; i++) s.step({ food: [FOOD] });
  expect(s.brain.goal?.kind).toBe('approach');
  expect(s.brain.goal?.objectId).toBe(FOOD.id);
  return s;
}

describe('C1: goals are kept, changed and abandoned by evaluation', () => {
  it('losing sight of the target does not end the goal (the belief is updated instead)', () => {
    const { brain, step } = approaching();
    for (let i = 0; i < 40; i++) step({ canSee: false }); // 2 秒、対象は見えない (視野の外)
    expect(brain.goal?.objectId).toBe(FOOD.id);
    const b = brain.beliefs.get(FOOD.id)!;
    expect(b.visible).toBe(false);
    expect(b.sd).toBeGreaterThan(0.1);
    expect(b.existence).toBe(1);
  });

  it('a stuck body ends the motion, but the goal is kept by evaluation (and the failure is remembered)', () => {
    const { brain, step } = approaching();
    step({ food: [FOOD], stuck: true });
    expect(brain.goal?.objectId).toBe(FOOD.id);
    expect(brain.goal?.motorEnds).toBe(1);
    expect(brain.goal?.failures).toBe(1);
    expect(brain.lastDecision?.reason).toBe('retained');
    const cand = brain.lastDecision!.candidates.find((c) => c.objectId === FOOD.id)!;
    expect(cand.terms.motor).toBeCloseTo(-0.15, 6);
  });

  it('looking where the target should be and not seeing it lowers the belief, and the goal is abandoned (belief)', () => {
    const { brain, step } = approaching();
    for (let i = 0; i < 60 && brain.goal?.objectId === FOOD.id; i++) step({ canSee: true });
    expect(brain.beliefs.get(FOOD.id)).toBeUndefined();
    expect(brain.goalHistory.at(-1)?.outcome).toBe('abandoned-belief');
  });

  it('becoming sated lowers the goal score, and the goal is abandoned by evaluation (internal state)', () => {
    const { brain, step } = approaching();
    for (let i = 0; i < 200 && brain.goal?.objectId === FOOD.id; i++) step({ food: [FOOD], energy01: 1 });
    expect(brain.goal?.objectId).not.toBe(FOOD.id);
    expect(brain.goalHistory.at(-1)?.goal.objectId).toBe(FOOD.id);
    expect(brain.goalHistory.at(-1)?.outcome).toBe('abandoned-drive');
  });

  it('a much better prey appearing can change the goal, but only through evaluation (not immediately)', () => {
    const { brain, step } = approaching();
    const near = { id: 'food:1', pos: { x: 0.5, z: 1 } };
    step({ food: [FOOD, near] });
    expect(brain.goal?.objectId).toBe(FOOD.id); // 見えた瞬間には変わらない
    for (let i = 0; i < 60 && brain.goal?.objectId === FOOD.id; i++) step({ food: [FOOD, near] });
    expect(brain.goal?.objectId).toBe(near.id);
    expect(brain.goalHistory.at(-1)?.outcome).toBe('changed');
  });
});

describe('C1: observation', () => {
  it('the target no longer flips back and forth, and goal records are kept (B1 vs C1, sight-detour)', () => {
    const flips = (mindModel: 'b1' | 'c1') =>
      runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel, trials: 6 }).trials.reduce(
        (s, t) => s + (t.agents[0].observation?.goals?.targetFlipBacks ?? 0),
        0,
      );
    expect(flips('b1')).toBeGreaterThan(10);
    expect(flips('c1')).toBe(0);
    const r = runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel: 'c1', trials: 2 });
    const g = r.trials[0].agents[0].observation!.goals!.goals!;
    expect(g.approachGoals).toBeGreaterThan(0);
    const [head, row] = toCSV(r).split('\n');
    expect(row.split(',').length).toBe(head.split(',').length);
    expect(row.split(',')[head.split(',').indexOf('approach_goals')]).not.toBe('');
  });

  it('frozen models never get goal records (only approach continuity for the v0.2 family)', () => {
    const m = createSimulation({ ...DEFAULT_CONFIG, mindModel: 'b1' }, 0).runToEnd().agents[0].observation!;
    expect(m.goals?.goals).toBeUndefined();
    expect(createSimulation({ ...DEFAULT_CONFIG }, 0).runToEnd().agents[0].observation?.goals).toBeUndefined();
  });
});
