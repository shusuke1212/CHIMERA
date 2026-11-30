import { describe, expect, it } from 'vitest';
import { Rng } from '../src/core/rng';
import { DEFAULT_CONFIG, createSimulation, runExperiment } from '../src/experiment/runner';
import { SCENARIOS, getScenario } from '../src/experiment/scenarios';
import { gridPath, straightPassable, APPROACH_OUTCOMES } from '../src/sim/relations';
import { PROFILES } from '../src/species/profiles';
import { World } from '../src/world/world';

const detour = () => new World(getScenario('sight-detour').world, new Rng(1));
const EYE = { monkey: PROFILES.monkey.senses.eyeHeight, cat: PROFILES.cat.senses.eyeHeight };

describe('B0: sight depends on eye height and obstacle height', () => {
  it('in existing scenarios, vision is identical to the old line of sight (all obstacles are taller than eyes)', () => {
    const rng = new Rng(9);
    for (const id of ['open-field', 'fixed-patches', 'occluded-rooms']) {
      const w = new World(getScenario(id).world, new Rng(1));
      for (const o of w.obstacles) expect(o.height).toBeGreaterThan(Math.max(EYE.monkey, EYE.cat));
      for (let i = 0; i < 2000; i++) {
        const a = { x: rng.range(-w.halfW, w.halfW), z: rng.range(-w.halfD, w.halfD) };
        const b = { x: rng.range(-w.halfW, w.halfW), z: rng.range(-w.halfD, w.halfD) };
        for (const e of [EYE.monkey, EYE.cat]) expect(w.visibleFrom(a, e, b)).toBe(w.lineOfSight(a, b));
      }
    }
  });

  it('a low wall can be seen over but not walked through', () => {
    const w = detour();
    const from = { x: 0, z: -10 };
    const behind = { x: 0, z: 0.5 };
    expect(w.visibleFrom(from, EYE.monkey, behind)).toBe(true);
    expect(w.visibleFrom(from, EYE.cat, behind)).toBe(true);
    expect(w.lineOfSight(from, behind)).toBe(false);
    expect(straightPassable(w, from, behind, 0.35)).toBe(false);
  });

  it('the medium wall: only the monkey sees over it, and only when close (approach changes perception)', () => {
    const w = detour();
    const target = { x: -10.5, z: 6 };
    expect(w.visibleFrom({ x: -7.3, z: 6 }, EYE.monkey, target)).toBe(true);
    expect(w.visibleFrom({ x: -5, z: 6 }, EYE.monkey, target)).toBe(false);
    expect(w.visibleFrom({ x: -7.3, z: 6 }, EYE.cat, target)).toBe(false);
  });

  it('a tall pillar blocks sight for both', () => {
    const w = detour();
    for (const e of [EYE.monkey, EYE.cat]) expect(w.visibleFrom({ x: 7, z: 2 }, e, { x: 8.5, z: 7.6 })).toBe(false);
  });

  it('depth: distance to the first surface, and whether it is low enough to see over', () => {
    const w = detour();
    const low = w.firstSurface({ x: 0, z: -10 }, Math.PI / 2, 12);
    expect(low.distance).toBeCloseTo(6.8, 1);
    expect(low.height).toBe(0.25);
    const wall = w.firstSurface({ x: 0, z: -10 }, -Math.PI / 2, 12);
    expect(wall.distance).toBeCloseTo(5, 1);
    expect(wall.height).toBeNull();
  });
});

describe('B0: percepts and observation', () => {
  it('provides depth rays and touch in the percept', () => {
    const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel: 'r1' }, 0);
    let touched = false;
    while (!sim.done) {
      sim.step();
      const p = sim.agents[0].brain.lastPercept!;
      expect(p.depth).toHaveLength(7);
      if (p.touch?.contact) {
        touched = true;
        expect(p.touch.bearing).not.toBeNull();
      }
    }
    expect(touched).toBe(true);
  });

  it('a route exists through the narrow gap, but not straight through the tall wall', () => {
    const w = detour();
    const a = { x: 4.5, z: 9 };
    const b = { x: 4.5, z: 14 };
    expect(straightPassable(w, a, b, 0.35)).toBe(true); // 隙間の正面
    const c = { x: 0, z: 9 };
    expect(straightPassable(w, c, { x: 0, z: 14 }, 0.35)).toBe(false);
    expect(gridPath(w, c, { x: 0, z: 14 }, 0.35)).not.toBeNull();
  });

  it('records physical relations and approach outcomes (observational estimates)', () => {
    const r = runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel: 'r1', trials: 3 });
    const rel = r.trials.map((t) => t.agents[0].observation!.relations!);
    const total = rel.reduce((s, x) => s + APPROACH_OUTCOMES.reduce((y, o) => y + x.approaches[o], 0), 0);
    expect(total).toBeGreaterThan(5);
    expect(rel.some((x) => x.visibleBlocked > 0)).toBe(true);
    // 遠いほど位置の推定が粗い
    const near = rel.map((x) => x.estimateError.near).filter((x): x is number => x !== null);
    const far = rel.map((x) => x.estimateError.far).filter((x): x is number => x !== null);
    expect(Math.max(...near)).toBeLessThan(Math.min(...far));
  });

  it('the new facility is listed and keeps the subject inside (boundary test runs for all scenarios)', () => {
    expect(SCENARIOS.some((s) => s.id === 'sight-detour')).toBe(true);
  });
});
