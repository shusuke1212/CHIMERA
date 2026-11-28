import { describe, expect, it } from 'vitest';
import { runExperiment } from '../src/experiment/runner';
import { SCENARIOS, getScenario } from '../src/experiment/scenarios';
import { Simulation } from '../src/sim/simulation';
import { circleOverlapsAABB } from '../src/world/geometry';

describe('Simulation', () => {
  it('is deterministic for the same seed', () => {
    const run = () => new Simulation(getScenario('open-field'), { seed: 7, mode: 'hybrid' }).runToEnd();
    expect(run()).toEqual(run());
  });

  it.each(SCENARIOS.map((s) => s.id))('keeps agents inside the arena and out of obstacles (%s)', (id) => {
    const sim = new Simulation(getScenario(id), { seed: 3, mode: 'hybrid' });
    while (!sim.done) {
      sim.step();
      for (const a of sim.agents) {
        expect(sim.world.inBounds(a.body.pos, a.body.radius - 1e-6)).toBe(true);
        for (const o of sim.world.obstacles) {
          expect(circleOverlapsAABB(a.body.pos, a.body.radius * 0.9, o)).toBe(false);
        }
        expect(Number.isFinite(a.energy)).toBe(true);
      }
    }
  });

  it('agents find food in the open field', () => {
    const m = new Simulation(getScenario('open-field'), { seed: 1, mode: 'rule-only' }).runToEnd();
    for (const a of m.agents) expect(a.foodEaten).toBeGreaterThan(0);
  });

  it('accumulates learning across trials', () => {
    const r = runExperiment({ scenarioId: 'fixed-patches', mode: 'hybrid', trials: 3, seed: 1, persistLongTerm: true });
    expect(r.trials).toHaveLength(3);
    const updates = r.trials.map((t) => t.agents[0].learnerUpdates);
    expect(updates[2]).toBeGreaterThan(updates[0]);
    expect(r.minds['monkey-0'].learner.updates).toBe(updates[2]);
  });

  it('rule-only mode does not learn', () => {
    const r = runExperiment({ scenarioId: 'open-field', mode: 'rule-only', trials: 2, seed: 1, persistLongTerm: false });
    expect(r.trials[1].agents[0].learnerUpdates).toBe(0);
  });
});
