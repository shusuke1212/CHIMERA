import { describe, expect, it } from 'vitest';
import { bodySense } from '../src/agent/agent';
import { Body } from '../src/body/body';
import { Rng } from '../src/core/rng';
import type { Species } from '../src/core/types';
import { DEFAULT_CONFIG, createSimulation } from '../src/experiment/runner';
import { getScenario } from '../src/experiment/scenarios';
import { PROFILES } from '../src/species/profiles';
import { World } from '../src/world/world';

const FOODLESS = ['empty-field', 'sight-detour-nofood', 'gap-room'];

describe('AF-2: facilities without targets', () => {
  it.each(FOODLESS)('%s has no food at any time and the same arena size as the others', (id) => {
    const sc = getScenario(id);
    expect(sc.world.food.count).toBe(0);
    expect([sc.world.width, sc.world.depth, sc.duration]).toEqual([30, 30, 180]);
    const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId: id, mindModel: 'c2b1' }, 0);
    while (!sim.done) {
      sim.step();
      expect(sim.world.food.filter((f) => f.active)).toHaveLength(0);
    }
    expect(sim.finalize().agents[0].foodEaten).toBe(0);
  });

  it('the no-food detour facility keeps the obstacle layout of 見通しと回り込み', () => {
    expect(getScenario('sight-detour-nofood').world.obstacles).toEqual(getScenario('sight-detour').world.obstacles);
    expect(getScenario('sight-detour-nofood').spawn).toEqual(getScenario('sight-detour').spawn);
  });

  // 施設の検証: 隙間を通れるかは体の幅で決まる (物理と AF-1 の move で、真っすぐ北へ進ませて確かめる。知能は使わない)
  const passes = (species: Species, gapX: number): boolean => {
    const w = new World(getScenario('gap-room').world, new Rng(1));
    const b = new Body(PROFILES[species].body, { x: gapX, z: -1 }, Math.PI / 2);
    for (let i = 0; i < 200; i++) {
      b.command({ kind: 'move', direction: Math.PI / 2, speed: 1.2, gait: 'walk' });
      b.sense = bodySense({ pos: b.pos, heading: b.heading, gaze: b.gaze }, PROFILES[species].senses, w);
      b.step(0.05, w);
    }
    return b.pos.z > 3;
  };

  it.each([
    [-10, 2.0, true, true],
    [-5, 1.2, true, true],
    [0, 0.8, true, true],
    [5, 0.65, false, true],
    [10, 0.5, false, false],
  ] as const)('gap at x=%d (width %dm): monkey passes=%s, cat passes=%s', (x, _w, monkey, cat) => {
    expect(passes('monkey', x)).toBe(monkey);
    expect(passes('cat', x)).toBe(cat);
  });

  it('low walls: both species see over the 0.25m wall; only the monkey sees over the 0.5m wall from nearby', () => {
    const w = new World(getScenario('gap-room').world, new Rng(1));
    const { monkey, cat } = { monkey: PROFILES.monkey.senses.eyeHeight, cat: PROFILES.cat.senses.eyeHeight };
    // 壁のすぐ手前 (0.4m。体の半径より少し外) から、壁の向こう 1m の地面近く (目標の高さ 0.2m) が見えるか
    const look = (x: number, eye: number) => w.visibleFrom({ x, z: -5.6 }, eye, { x, z: -3.8 });
    expect(look(-6, monkey)).toBe(true);
    expect(look(-6, cat)).toBe(true);
    expect(look(6, monkey)).toBe(true);
    expect(look(6, cat)).toBe(false);
  });

  it('existing models run unchanged in the new facilities (reproducible)', () => {
    for (const mindModel of ['v0.1', 'drives', 'b1', 'c2b1'] as const) {
      for (const scenarioId of FOODLESS) {
        const a = createSimulation({ ...DEFAULT_CONFIG, scenarioId, mindModel }, 1).runToEnd().fingerprint;
        const b = createSimulation({ ...DEFAULT_CONFIG, scenarioId, mindModel }, 1).runToEnd().fingerprint;
        expect(a).toBe(b);
      }
    }
  });
});
