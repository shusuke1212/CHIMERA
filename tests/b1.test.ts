import { describe, expect, it } from 'vitest';
import { Body } from '../src/body/body';
import { Rng } from '../src/core/rng';
import { DEFAULT_CONFIG, createSimulation, runExperiment, toCSV } from '../src/experiment/runner';
import { getScenario } from '../src/experiment/scenarios';
import { ATTENTION, Attention } from '../src/mind/attention';
import { DriveBrain } from '../src/mind/driveBrain';
import { driveOptions } from '../src/mind/mind';
import { inView } from '../src/mind/perception';
import { HIDDEN_CERTAINTY, SpatialKnowledge } from '../src/mind/spatialKnowledge';
import { PROFILES } from '../src/species/profiles';
import { World } from '../src/world/world';

const SCENARIOS = ['open-field', 'fixed-patches', 'occluded-rooms', 'sight-detour'];
const SPECIES = ['monkey', 'cat'] as const;
const open = () => new World(getScenario('open-field').world, new Rng(1));

describe('B1: the head (body)', () => {
  it('turns toward the look direction at a limited speed, within the head range, and returns to the front without a look', () => {
    for (const sp of SPECIES) {
      const p = PROFILES[sp].body;
      const b = new Body(p, { x: 0, z: 0 }, 0);
      const w = open();
      b.command({ kind: 'idle', look: Math.PI * 0.99 });
      b.step(0.05, w);
      expect(b.headAngle).toBeCloseTo(p.headTurnRate * 0.05, 6);
      for (let i = 0; i < 100; i++) b.step(0.05, w);
      expect(b.headAngle).toBeCloseTo(p.headRange, 6); // 範囲の端で止まる
      expect(b.gaze).toBeCloseTo(p.headRange, 6);
      b.command({ kind: 'idle' });
      for (let i = 0; i < 100; i++) b.step(0.05, w);
      expect(b.headAngle).toBe(0);
      expect(b.gaze).toBe(b.heading);
    }
  });

  it('turning the head is faster than turning the body', () => {
    for (const sp of SPECIES) expect(PROFILES[sp].body.headTurnRate).toBeGreaterThan(PROFILES[sp].body.turnRate);
  });

  it('frozen models never move the head and never ask for ground cells', () => {
    for (const mindModel of ['v0.1', 'drives', 'r1'] as const) {
      const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel }, 0);
      for (let i = 0; i < 600; i++) {
        sim.step();
        expect(sim.agents[0].body.headAngle).toBe(0);
      }
      expect(sim.agents[0].brain.lastPercept?.ground).toBeUndefined();
      expect(sim.metrics().agents[0].observation?.gaze).toBeUndefined();
    }
  });
});

describe('B1: perception follows the gaze', () => {
  it('a point behind the body front is seen when the head is turned toward it', () => {
    const w = open();
    const s = PROFILES.monkey.senses; // 視野角 160°
    const self = { pos: { x: 0, z: 0 }, heading: 0 };
    const p = { x: 0, z: 5 }; // 体の正面から 90°
    const q = { x: -3, z: 3 }; // 135°
    expect(inView(self, s, w, p)).toBe(false);
    expect(inView({ ...self, gaze: Math.PI / 2 }, s, w, p)).toBe(true);
    expect(inView({ ...self, gaze: Math.PI / 2 }, s, w, q)).toBe(true);
    // 頭を回すと反対側は見えなくなる
    expect(inView({ ...self, gaze: Math.PI / 2 }, s, w, { x: 5, z: -2 })).toBe(false);
    expect(inView(self, s, w, { x: 5, z: -2 })).toBe(true);
  });
});

describe('B1: head-fixed comparison and reproducibility', () => {
  it.each(SCENARIOS.flatMap((sc) => SPECIES.map((sp) => [sc, sp] as const)))(
    'B1 with the head fixed to the front is identical to R1 (%s / %s)',
    (scenarioId, species) => {
      const r1 = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'r1' }, 0).runToEnd();
      const fixed = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'b1', ablation: { head: false } }, 0).runToEnd();
      expect(fixed.fingerprint).toBe(r1.fingerprint);
      expect(fixed.agents[0].observation?.gaze?.switchesPerMin).toBe(0);
    },
  );

  it('B1 moves the head, is reproducible, and differs from R1', () => {
    const cfg = { ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel: 'b1' as const };
    const a = createSimulation(cfg, 0).runToEnd();
    const b = createSimulation(cfg, 0).runToEnd();
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.fingerprint).not.toBe(createSimulation({ ...cfg, mindModel: 'r1' }, 0).runToEnd().fingerprint);
    const g = a.agents[0].observation!.gaze!;
    expect(g.switchesPerMin).toBeGreaterThan(0);
    expect(g.headTurnedShare).toBeGreaterThan(0);
    expect(g.cellsSeen).toBeGreaterThan(0);
  });

  it('B1 fingerprints are recorded (detects unintended changes to the head, attention or knowledge)', () => {
    const fp = (scenarioId: string, species: 'monkey' | 'cat') =>
      createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'b1' }, 0).runToEnd().fingerprint;
    expect(fp('open-field', 'monkey')).toBe('6dfa143d-3600');
    expect(fp('sight-detour', 'cat')).toBe('98a69022-3600');
  });

  it('the gaze stays at least the minimum dwell time before switching', () => {
    for (const species of SPECIES) {
      const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', species, mindModel: 'b1' }, 1);
      let last: number | undefined;
      let since = 0;
      let switches = 0;
      while (!sim.done) {
        sim.step();
        const look = sim.agents[0].body.cmd.look;
        if (look !== last) {
          if (last !== undefined) {
            expect(sim.time - since).toBeGreaterThanOrEqual(ATTENTION.minDwell - 1e-6);
            switches++;
          }
          last = look;
          since = sim.time;
        }
      }
      expect(switches).toBeGreaterThan(5);
    }
  });

  it('the head-fixed option is only for B1', () => {
    expect(() => driveOptions('r1', { head: false })).toThrow();
    expect(driveOptions('b1').headAttention).toBe(true);
    expect(driveOptions('b1', { head: false }).headAttention).toBe(false);
    expect(driveOptions('b1', { head: false }).spatialKnowledge).toBe(true);
  });

  it('CSV rows of B1 have the gaze columns filled', () => {
    const r = runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel: 'b1', trials: 1 });
    const [head, row] = toCSV(r).split('\n');
    const cols = head.split(',');
    const cells = row.split(',');
    expect(cells.length).toBe(cols.length);
    expect(cells[cols.indexOf('gaze_switches_per_min')]).not.toBe('');
    expect(r.meta?.conditions.mindModel).toBe('b1');
  });
});

describe('B1: spatial knowledge and attention (mind)', () => {
  it('uncertainty: unseen = 1, falls when seen (more when near), rises again with time; hidden cells are partly known', () => {
    const k = new SpatialKnowledge(10, 10, 10, 0.2);
    expect(k.uncertainty(0, 0)).toBe(1);
    const base = { dt: 0.05, pos: { x: 0, z: 0 }, heading: 0, energy01: 1, visible: [], smell: { intensity: 0, bearing: null }, blocked: false, stuck: false, arrived: false };
    k.observe({ ...base, time: 0, ground: { cellSize: 1, cells: [0, 1, 2], distances: [1, 8, 3], visible: [true, true, false], xs: [], zs: [] } }, () => true);
    expect(k.uncertainty(0, 0)).toBeCloseTo(0.05, 6);
    expect(k.uncertainty(1, 0)).toBeCloseTo(0.4, 6);
    expect(k.uncertainty(2, 0)).toBeCloseTo(1 - HIDDEN_CERTAINTY, 6);
    expect(k.uncertainty(0, 60)).toBeGreaterThan(k.uncertainty(0, 0));
    expect(k.count[2]).toBe(0);
  });

  it('attention prefers the direction it has not seen, and the switch needs a margin', () => {
    const k = new SpatialKnowledge(30, 30, 12, 0.2);
    // 左側 (z > 0) はよく見た、右側 (z < 0) は見ていない
    const cells: number[] = [];
    for (let i = 0; i < k.cols * k.rows; i++) if (k.cellCenter(i).z > 0) cells.push(i);
    const base = { dt: 0.05, pos: { x: 0, z: 0 }, heading: 0, energy01: 1, visible: [], smell: { intensity: 0, bearing: null }, blocked: false, stuck: false, arrived: false };
    k.observe({ ...base, time: 0, ground: { cellSize: 1, cells, distances: cells.map(() => 1), visible: cells.map(() => true), xs: [], zs: [] } }, () => true);
    const att = new Attention({ fov: (160 * Math.PI) / 180, range: 12, headRange: (110 * Math.PI) / 180 }, k);
    const x = { time: 0, pos: { x: 0, z: 0 }, heading: 0, head: 0, curiosity: 1, hunger: 0, speed01: 0, foodCues: [] };
    const best = att.evaluate(x).reduce((a, b) => (b.total > a.total ? b : a));
    expect(best.rel).toBeLessThan(0); // 見ていない側 (右) を見る
    att.update(x);
    expect(att.target).toBe(0); // 最初は正面。最低注視時間の前は切り替えない
    att.update({ ...x, time: ATTENTION.minDwell });
    expect(att.target!).toBeLessThan(0);
  });

  it('a moving body looks ahead more', () => {
    const k = new SpatialKnowledge(30, 30, 12, 0.2);
    const att = new Attention({ fov: (160 * Math.PI) / 180, range: 12, headRange: (110 * Math.PI) / 180 }, k);
    const x = { time: 0, pos: { x: 0, z: 0 }, heading: 0, head: 0, curiosity: 0, hunger: 0, speed01: 1, foodCues: [] };
    const best = att.evaluate(x).reduce((a, b) => (b.total > a.total ? b : a));
    expect(best.rel).toBeCloseTo(0, 6);
  });

  it('B1 brains are the only ones with knowledge and attention', () => {
    const b1 = createSimulation({ ...DEFAULT_CONFIG, mindModel: 'b1' }, 0).agents[0].brain as DriveBrain;
    const r1 = createSimulation({ ...DEFAULT_CONFIG, mindModel: 'r1' }, 0).agents[0].brain as DriveBrain;
    expect(b1.knowledge).not.toBeNull();
    expect(b1.attention).not.toBeNull();
    expect(r1.knowledge).toBeNull();
    expect(r1.attention).toBeNull();
  });
});
