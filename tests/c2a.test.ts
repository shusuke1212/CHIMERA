import { describe, expect, it } from 'vitest';
import { Rng } from '../src/core/rng';
import { DEFAULT_CONFIG, createSimulation, runExperiment, toCSV } from '../src/experiment/runner';
import { getScenario } from '../src/experiment/scenarios';
import { GoalBrain } from '../src/mind/goalBrain';
import { driveOptions } from '../src/mind/mind';
import type { Percept } from '../src/mind/perception';
import { surfaceScan } from '../src/mind/perception';
import { SpaceBelief } from '../src/mind/spaceBelief';
import { assessCell, bodyCapabilities } from '../src/mind/traversal';
import { PROFILES } from '../src/species/profiles';
import { World } from '../src/world/world';

const SCENARIOS = ['open-field', 'fixed-patches', 'occluded-rooms', 'sight-detour'];
const SPECIES = ['monkey', 'cat'] as const;

describe('C2a: estimation only, behaviour identical to C1', () => {
  it.each(SCENARIOS.flatMap((sc) => SPECIES.map((sp) => [sc, sp] as const)))('C2a = C1 (%s / %s)', (scenarioId, species) => {
    const c1 = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'c1' }, 0).runToEnd();
    const c2a = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'c2a' }, 0).runToEnd();
    expect(c2a.fingerprint).toBe(c1.fingerprint);
  });

  it('C2a options are only for C2a; without goal retention it is B1', () => {
    expect(() => driveOptions('c1', { spaceBelief: false })).toThrow();
    expect(driveOptions('c2a').spaceBelief).toBe(true);
    expect(driveOptions('c2a', { spaceBelief: false }).spaceBelief).toBe(false);
    const b1 = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel: 'b1' }, 0).runToEnd();
    const off = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel: 'c2a', ablation: { goalRetention: false } }, 0).runToEnd();
    expect(off.fingerprint).toBe(b1.fingerprint);
  });

  it('only C2a asks for the dense depth scan and the fine floor view', () => {
    const c2a = createSimulation({ ...DEFAULT_CONFIG, mindModel: 'c2a' }, 0);
    const c1 = createSimulation({ ...DEFAULT_CONFIG, mindModel: 'c1' }, 0);
    for (let i = 0; i < 4; i++) {
      c2a.step();
      c1.step();
    }
    expect(c2a.agents[0].brain.lastPercept?.surfaces?.rays.length).toBeGreaterThan(7);
    expect(c1.agents[0].brain.lastPercept?.surfaces).toBeUndefined();
    expect((c1.agents[0].brain as GoalBrain).space).toBeNull();
  });
});

// ---------- 証拠と評価 (知覚を直接与える) ----------

const monkey = PROFILES.monkey;
const walk = bodyCapabilities(monkey, 'walk');
const base = (time: number, extra: Partial<Percept> = {}): Percept => ({
  time,
  dt: 0.05,
  pos: { x: 0, z: 0 },
  heading: 0,
  energy01: 1,
  visible: [],
  smell: { intensity: 0, bearing: null },
  blocked: false,
  stuck: false,
  arrived: false,
  ...extra,
});

describe('C2a: evidence and assessment', () => {
  it('a low wall is "seen over but not passable"; vision passing over cells is not body passability', () => {
    const w = new World(getScenario('sight-detour').world, new Rng(1));
    const sb = new SpaceBelief(30, 30, monkey.body.radius);
    const self = { pos: { x: 0, z: -6 }, heading: Math.PI / 2 };
    for (let k = 0; k < 10; k++) sb.observe(base(k * 0.05, { ...self, surfaces: surfaceScan(self, monkey.senses, w) }));
    const wall = sb.cellOf({ x: 0, z: -3.15 });
    const a = assessCell(sb, wall, 0.5, walk);
    expect(a.passability).toBe('blocked');
    expect(sb.surfaceHeight[wall]).toBeCloseTo(0.25, 5);
    expect(sb.surfaceHeight[wall]).toBeLessThan(monkey.senses.eyeHeight); // 見通せる
    // 光線が通っただけの区画は「判断できない」(視線が通ったことは身体が通れる証拠ではない)
    const open = sb.cellOf({ x: 0, z: -4.75 });
    expect(sb.evidence('ray', open, 0.5)).toBeGreaterThan(0.5);
    expect(assessCell(sb, open, 0.5, walk).passability).toBe('unknown');
    expect(assessCell(sb, open, 0.5, walk).free).toBe(0);
  });

  it('the body having been somewhere is evidence that it can pass there; the floor being seen is weaker evidence', () => {
    const sb = new SpaceBelief(30, 30, monkey.body.radius);
    for (let k = 0; k < 6; k++) sb.observe(base(k * 0.05, { pos: { x: k * 0.1, z: 0 }, speed: 1 }));
    const here = sb.cellOf({ x: 0.3, z: 0 });
    expect(assessCell(sb, here, 0.3, walk).passability).toBe('passable');
    expect(assessCell(sb, here, 0.3, walk).free).toBeGreaterThan(0.8);
  });

  it('contact and stalling are evidence, not certainty: a single contact is not "impassable"; repeated ones are', () => {
    const sb = new SpaceBelief(30, 30, monkey.body.radius);
    sb.observe(base(0, { touch: { contact: true, bearing: 0 } }));
    const ahead = sb.cellOf({ x: monkey.body.radius + 0.1, z: 0 });
    expect(assessCell(sb, ahead, 0, walk).passability).not.toBe('blocked');
    for (let k = 1; k < 6; k++) sb.observe(base(k * 0.05, { touch: { contact: true, bearing: 0 } }));
    expect(assessCell(sb, ahead, 0.25, walk).passability).toBe('blocked');
    // 時間がたつと証拠は薄れ、通過不能の推定ではなくなる
    expect(assessCell(sb, ahead, 400, walk).passability).not.toBe('blocked');
  });

  it('assessment depends on the motion mode (running makes surfaces nearby riskier)', () => {
    const w = new World(getScenario('sight-detour').world, new Rng(1));
    const sb = new SpaceBelief(30, 30, monkey.body.radius);
    const self = { pos: { x: 0, z: -6 }, heading: Math.PI / 2 };
    for (let k = 0; k < 10; k++) sb.observe(base(k * 0.05, { ...self, surfaces: surfaceScan(self, monkey.senses, w) }));
    const nearWall = sb.cellOf({ x: 0, z: -3.75 });
    for (let k = 0; k < 4; k++) sb.observe(base(0.5 + k * 0.05, { pos: { x: 0, z: -3.75 }, speed: 1 }));
    const w1 = assessCell(sb, nearWall, 0.7, walk);
    const r1 = assessCell(sb, nearWall, 0.7, bodyCapabilities(monkey, 'run'));
    expect(r1.cost).toBeGreaterThan(w1.cost);
  });
});

describe('C2a: observation', () => {
  it('estimates are compared with the true ground (observation side) and the low wall is estimated as impassable', () => {
    const r = runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', species: 'cat', mindModel: 'c2a', trials: 1 });
    const s = r.trials[0].agents[0].observation!.space!;
    expect(s.counts.blocked).toBeGreaterThan(0);
    expect(s.falseBlockedShare).toBeLessThan(0.05);
    const [head, row] = toCSV(r).split('\n');
    expect(row.split(',').length).toBe(head.split(',').length);
    expect(row.split(',')[head.split(',').indexOf('space_blocked')]).not.toBe('');
  });

  it('body stuck events are counted without duplicates (recorded stuck ends can repeat; KI-3)', () => {
    const m = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel: 'b1' }, 7).runToEnd().agents[0].observation!;
    expect(m.bodyStuckEvents).toBeDefined();
    expect(m.endReasons.stuck).toBeGreaterThanOrEqual(m.bodyStuckEvents!);
  });
});
