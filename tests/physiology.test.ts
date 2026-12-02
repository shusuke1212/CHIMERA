import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, buildMeta, createSimulation, parseSaved, conditionsFile, toCSV, runExperiment, type ExperimentConfig } from '../src/experiment/runner';
import { Drives } from '../src/mind/drives';
import { PHYSIOLOGY_CONDITIONS, PROFILES } from '../src/species/profiles';

const P1 = PHYSIOLOGY_CONDITIONS.find((x) => x.id === 'P1')!;
const P0 = PHYSIOLOGY_CONDITIONS.find((x) => x.id === 'P0')!;

describe('(AF) research physiology conditions', () => {
  it('P0 is the current physiology: omitted and explicit P0 give the same fingerprint', () => {
    for (const mindModel of ['v0.1', 'drives', 'c2b1'] as const) {
      const base: ExperimentConfig = { ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel };
      const a = createSimulation(base, 2).runToEnd();
      const b = createSimulation({ ...base, physiology: { ...P0 } }, 2).runToEnd();
      expect(b.fingerprint).toBe(a.fingerprint);
      expect(a.agents[0].physiology).toEqual(P0);
    }
  });

  it('P1 keeps the start energy and scales every energy cost by 0.25 (metabolism, rest and movement alike)', () => {
    expect(P1.energyCostScale).toBe(0.25);
    for (const sp of ['monkey', 'cat'] as const) {
      const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'empty-field', species: sp, mindModel: 'c2b1', physiology: { ...P1 } }, 0);
      const ag = sim.agents[0];
      expect(ag.energy).toBe(PROFILES[sp].physiology.startEnergy);
      for (let i = 0; i < 2000; i++) {
        const before = ag.energy;
        const load0 = ag.energyUse.loadAwake + ag.energyUse.loadRest + ag.energyUse.loadMove;
        sim.step();
        const load = ag.energyUse.loadAwake + ag.energyUse.loadRest + ag.energyUse.loadMove - load0;
        expect(before - ag.energy).toBeCloseTo(load * 0.25, 12); // 餌のない施設なので、減少はすべて消費
      }
      const u = ag.energyUse;
      expect(u.spent).toBeCloseTo((u.loadAwake + u.loadRest + u.loadMove) * 0.25, 9);
      expect(u.loadRest).toBeGreaterThan(0); // 休息中の代謝も同じ倍率で数えられている
    }
  });

  it('in P0 the spent energy equals the activity load until exhaustion', () => {
    const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'empty-field', mindModel: 'drives' }, 0);
    const ag = sim.agents[0];
    for (let i = 0; i < 1000; i++) sim.step();
    const u = ag.energyUse;
    expect(u.spent).toBeCloseTo(u.loadAwake + u.loadRest + u.loadMove, 9);
    expect(70 - ag.energy).toBeCloseTo(u.spent, 9);
  });

  it('the drive equations are unchanged: fatigue and curiosity do not depend on energy, hunger depends only on the energy level', () => {
    const p = PROFILES.monkey.drives;
    const input = { dt: 0.05, moved: 0.08, running: false, resting: false, scanning: false, novelPlace: 0, newObjects: 0 };
    const a = new Drives(p, 0.7);
    const b = new Drives(p, 0.7);
    for (let i = 0; i < 600; i++) {
      // 同じ活動で、エネルギーの減り方だけが 4 倍違う
      a.update({ ...input, energy01: 0.7 - i * 0.0004 });
      b.update({ ...input, energy01: 0.7 - i * 0.0001 });
      expect(b.fatigue).toBe(a.fatigue);
      expect(b.curiosity).toBe(a.curiosity);
    }
    // 空腹度は同じエネルギーの水準なら同じ値 (変化の速さはエネルギーの減り方に従う)
    const c = new Drives(p, 0.5);
    const d = new Drives(p, 0.5);
    c.update({ ...input, energy01: 0.46 });
    d.update({ ...input, energy01: 0.46 });
    expect(d.hunger).toBe(c.hunger);
  });

  it('the condition is recorded in meta, saved in condition files and read back; old files read as P0', () => {
    const cfg: ExperimentConfig = { ...DEFAULT_CONFIG, scenarioId: 'empty-field', physiology: { ...P1 } };
    expect(buildMeta(cfg).conditions.physiology).toBe('P1');
    expect(buildMeta(cfg).conditions.energyCostScale).toBe(0.25);
    expect(buildMeta(DEFAULT_CONFIG).conditions.physiology).toBe('P0');
    const back = parseSaved(JSON.parse(JSON.stringify(conditionsFile(cfg)))).config;
    expect(back.physiology).toEqual(P1);
    expect(parseSaved(JSON.parse(JSON.stringify(conditionsFile(DEFAULT_CONFIG)))).config.physiology).toBeUndefined();
    expect(() => parseSaved({ kind: 'chimera-conditions', version: 'x', config: { ...DEFAULT_CONFIG, physiology: { id: 'P9', energyCostScale: -1 } } })).toThrow();
  });
});

describe('(AF) survey observation: observer-side and belief-side values are kept apart', () => {
  it('records information gain, revisits, local unseen bins and rest/halt onsets without affecting behaviour', () => {
    const r = runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'gap-room', mindModel: 'c2b1', trials: 1, physiology: { ...P1 } });
    const a = r.trials[0].agents[0];
    const s = a.survey!;
    expect(s.cells).toBeGreaterThan(800);
    expect(s.newCells).toBe(Math.round(s.seenShare * s.cells));
    expect(s.revisits).toBeGreaterThan(0);
    expect(s.local.reduce((t, b) => t + b.time, 0)).toBeCloseTo(a.survivalTime, 1);
    expect(s.rest.count).toBeGreaterThan(0);
    expect(s.rest.count).toBeLessThanOrEqual(a.optionCounts.rest);
    expect(s.rest.meanBeliefUncertainty).not.toBeNull(); // C2b-1 は空間の知識を持つ
    expect(s.beliefCellsKnown).toBeGreaterThan(0);
    const csv = toCSV(r).split('\n');
    const cols = csv[0].split(',');
    const row = csv[1].split(',');
    expect(row[cols.indexOf('physiology')]).toBe('P1');
    expect(Number(row[cols.indexOf('load_total')])).toBeGreaterThan(Number(row[cols.indexOf('energy_spent')]));
  });

  it('models without spatial knowledge leave the belief columns empty', () => {
    const r = runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'empty-field', mindModel: 'drives', trials: 1 });
    const s = r.trials[0].agents[0].survey!;
    expect(s.beliefCellsKnown).toBeNull();
    expect(s.meanBeliefUncertainty).toBeNull();
    expect(s.rest.meanBeliefUncertainty).toBeNull();
    expect(s.seenShare).toBeGreaterThan(0);
  });
});
