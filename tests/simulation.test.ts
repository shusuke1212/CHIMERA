import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  conditionsFile,
  createSimulation,
  parseSaved,
  runExperiment,
  verifyReproducibility,
  type ExperimentConfig,
} from '../src/experiment/runner';
import { SCENARIOS, getScenario } from '../src/experiment/scenarios';
import { Simulation } from '../src/sim/simulation';
import { circleOverlapsAABB } from '../src/world/geometry';

const cfg = (over: Partial<ExperimentConfig> = {}): ExperimentConfig => ({ ...DEFAULT_CONFIG, ...over });

describe('Simulation', () => {
  it('places exactly one test subject (initial scope)', () => {
    const sim = createSimulation(cfg(), 0);
    expect(sim.agents).toHaveLength(1);
    expect(sim.agents[0].species).toBe('monkey');
    expect(createSimulation(cfg({ species: 'cat' }), 0).agents[0].species).toBe('cat');
  });

  it('is deterministic for the same seed and initial conditions', () => {
    const run = () => {
      const s = createSimulation(cfg({ seed: 7 }), 0);
      const m = s.runToEnd();
      return { m, events: s.events, traj: [...s.trajectories] };
    };
    expect(run()).toEqual(run());
    expect(verifyReproducibility(cfg({ seed: 7 })).ok).toBe(true);
  });

  it('produces different runs for different seeds', () => {
    const a = createSimulation(cfg({ seed: 1 }), 0).runToEnd().fingerprint;
    const b = createSimulation(cfg({ seed: 2 }), 0).runToEnd().fingerprint;
    expect(a).not.toBe(b);
  });

  it.each(
    SCENARIOS.flatMap((s) =>
      (['monkey', 'cat'] as const).flatMap((sp) => (['v0.1', 'drives'] as const).map((m) => [s.id, sp, m] as const)),
    ),
  )(
    'keeps the subject inside the arena and out of obstacles (%s, %s, %s)',
    (id, species, mindModel) => {
      const sim = new Simulation(getScenario(id), { seed: 3, species, mode: 'rule-only', mindModel });
      while (!sim.done) {
        sim.step();
        const a = sim.agents[0];
        expect(sim.world.inBounds(a.body.pos, a.body.radius - 1e-6)).toBe(true);
        for (const o of sim.world.obstacles) expect(circleOverlapsAABB(a.body.pos, a.body.radius * 0.9, o)).toBe(false);
        expect(Number.isFinite(a.energy)).toBe(true);
      }
    },
  );

  it('the subject moves and reaches targets in the basic facility', () => {
    const sim = createSimulation(cfg(), 0);
    const m = sim.runToEnd();
    expect(m.agents[0].distance).toBeGreaterThan(10);
    expect(m.agents[0].foodEaten).toBeGreaterThan(0);
    expect(sim.trajectories.get('monkey-0')!.length).toBeGreaterThan(100);
  });

  it('logs sensor and action events', () => {
    const sim = createSimulation(cfg(), 0);
    sim.runToEnd();
    const types = new Set(sim.events.map((e) => e.type));
    for (const t of ['seen', 'lost', 'action', 'ate'] as const) expect(types).toContain(t);
  });

  it('round-trips saved conditions to an identical run', () => {
    const c = cfg({ scenarioId: 'occluded-rooms', species: 'cat', seed: 42 });
    const loaded = parseSaved(JSON.parse(JSON.stringify(conditionsFile(c)))).config;
    expect(loaded.scenario).toEqual(getScenario('occluded-rooms'));
    expect(createSimulation(loaded, 3).runToEnd().fingerprint).toBe(createSimulation(c, 3).runToEnd().fingerprint);
    expect(() => parseSaved({ kind: 'something-else' })).toThrow();
  });
});

describe('learning ON/OFF', () => {
  it('does not learn when OFF (default)', () => {
    const r = runExperiment(cfg({ trials: 2 }));
    expect(r.trials[1].agents[0].learnerUpdates).toBe(0);
  });

  it('accumulates experience across trials when ON, and the result can be reloaded', () => {
    const r = runExperiment(cfg({ scenarioId: 'fixed-patches', mode: 'hybrid', persistLongTerm: true, trials: 3 }));
    const updates = r.trials.map((t) => t.agents[0].learnerUpdates);
    expect(updates[2]).toBeGreaterThan(updates[0]);
    const loaded = parseSaved(JSON.parse(JSON.stringify(r)));
    expect(loaded.result?.minds['monkey-0'].learner.updates).toBe(updates[2]);
  });
});
