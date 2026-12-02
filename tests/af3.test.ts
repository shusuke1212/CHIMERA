import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, createSimulation, runExperiment, toCSV, type ExperimentConfig } from '../src/experiment/runner';
import { AF, AfBrain } from '../src/mind/afBrain';
import { RandomWalkBrain } from '../src/mind/randomWalkBrain';
import { PHYSIOLOGY_CONDITIONS } from '../src/species/profiles';

const P1 = PHYSIOLOGY_CONDITIONS.find((x) => x.id === 'P1')!;
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

describe('(AF-3) affordance-based research model', () => {
  it('does not query the true world: only ctx.rng is used, and hunger is not part of the evaluation', () => {
    const src = stripComments(readFileSync(join(__dirname, '..', 'src', 'mind', 'afBrain.ts'), 'utf8'));
    const ctxUses = [...src.matchAll(/ctx\.(\w+)/g)].map((m) => m[1]);
    expect(ctxUses.length).toBeGreaterThan(0);
    expect(new Set(ctxUses)).toEqual(new Set(['rng']));
    expect(src).not.toMatch(/isFree|canSee/);
    // 空腹は注意への入力で 0 にするだけ (AF-4 まで評価に入れない)
    expect([...src.matchAll(/hunger/g)].length).toBe(1);
    expect(src).toMatch(/hunger: 0/);
  });

  it('is reproducible and drives the body only with move / idle commands', () => {
    for (const sp of ['monkey', 'cat'] as const) {
      const cfg: ExperimentConfig = { ...DEFAULT_CONFIG, scenarioId: 'gap-room', species: sp, mindModel: 'af3', physiology: { ...P1 } };
      const sim = createSimulation(cfg, 1);
      const brain = sim.agents[0].brain as AfBrain;
      expect(brain).toBeInstanceOf(AfBrain);
      const kinds = new Set<string>();
      const decide = brain.decide.bind(brain);
      brain.decide = (p, ctx) => {
        const c = decide(p, ctx);
        kinds.add(c.kind);
        return c;
      };
      const a = sim.runToEnd();
      const b = createSimulation(cfg, 1).runToEnd();
      expect(b.fingerprint).toBe(a.fingerprint);
      expect([...kinds].every((k) => k === 'move' || k === 'idle')).toBe(true);
      expect(kinds.has('move')).toBe(true);
    }
  });

  it('keeps every candidate kind in every evaluation, and records why each change happened', () => {
    const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour-nofood', mindModel: 'af3', physiology: { ...P1 } }, 0);
    const brain = sim.agents[0].brain as AfBrain;
    for (let i = 0; i < 600; i++) {
      sim.step();
      const c = brain.lastCandidates;
      if (!c.length) continue;
      // 候補は身体的な可能性だけで決まり、状況で出し入れしない: 向き × 速さ 3 段階 + 下がる + 向きを変える 2 + 止まって見る + 休む
      expect(c.length).toBe(AF.directions * 3 + 1 + 2 + 2);
      for (const x of c) {
        expect(x.feasibility).toBeGreaterThanOrEqual(0);
        expect(x.feasibility).toBeLessThanOrEqual(1);
        expect(x.infoNovel).toBeGreaterThanOrEqual(0);
        expect(x.infoKnown).toBeGreaterThanOrEqual(0);
        expect(x.value).toBeCloseTo(Object.values(x.terms).reduce((s, v) => s + v, 0), 9);
      }
    }
    expect(brain.lastAf).not.toBeNull();
    const s = brain.summary();
    expect(s.changes.start).toBe(1);
    expect(s.evaluations).toBeGreaterThan(100);
    expect(s.infoGainNovel).toBeGreaterThan(0);
  });

  it('fills the AF and time-course columns; other models leave the AF columns empty', () => {
    const r = runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'empty-field', mindModel: 'af3', trials: 1, physiology: { ...P1 } });
    const a = r.trials[0].agents[0];
    expect(a.af).toBeDefined();
    const total = Object.values(a.af!.time).reduce((s, v) => s + v, 0);
    expect(total).toBeCloseTo(a.survivalTime, 0);
    expect(a.survey!.bins!.length).toBe(6);
    expect(a.survey!.bins!.reduce((s, b) => s + b.newCells, 0)).toBe(a.survey!.newCells);
    const csv = toCSV(r).split('\n');
    const cols = csv[0].split(',');
    const row = csv[1].split(',');
    expect(row.length).toBe(cols.length);
    expect(row[cols.indexOf('mind_model')]).toBe('af3');
    expect(Number(row[cols.indexOf('af_stand_s')]) + Number(row[cols.indexOf('af_rest_s')])).toBeGreaterThan(0);

    const rw = runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'empty-field', mindModel: 'random', trials: 1, physiology: { ...P1 } });
    expect(rw.trials[0].agents[0].af).toBeUndefined();
    const rrow = toCSV(rw).split('\n')[1].split(',');
    expect(rrow[cols.indexOf('af_move_s')]).toBe('');
    expect(rrow[cols.indexOf('turn_rate')]).not.toBe('');
  });

  it('the random walk is reproducible and uses only move commands', () => {
    const cfg: ExperimentConfig = { ...DEFAULT_CONFIG, scenarioId: 'empty-field', species: 'cat', mindModel: 'random', physiology: { ...P1 } };
    const sim = createSimulation(cfg, 3);
    expect(sim.agents[0].brain).toBeInstanceOf(RandomWalkBrain);
    const a = sim.runToEnd();
    expect(createSimulation(cfg, 3).runToEnd().fingerprint).toBe(a.fingerprint);
    expect(a.agents[0].distance).toBeGreaterThan(10);
  });

  it('rejects comparison conditions (ablation) for AF-3 and the random walk', () => {
    for (const mindModel of ['af3', 'random'] as const) {
      expect(() => createSimulation({ ...DEFAULT_CONFIG, mindModel, ablation: { head: false } }, 0)).toThrow();
    }
  });
});
