import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, createSimulation, runExperiment, toCSV, type ExperimentConfig } from '../src/experiment/runner';
import { AFR, AfrBrain } from '../src/mind/afrBrain';
import { assessCell } from '../src/mind/traversal';
import { PHYSIOLOGY_CONDITIONS } from '../src/species/profiles';

const P1 = PHYSIOLOGY_CONDITIONS.find((x) => x.id === 'P1')!;
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

describe('(afr) research model: internal-state deviation with perception-bounded motions', () => {
  it('does not query the true world: only ctx.rng is used', () => {
    const src = stripComments(readFileSync(join(__dirname, '..', 'src', 'mind', 'afrBrain.ts'), 'utf8'));
    const ctxUses = [...src.matchAll(/ctx\.(\w+)/g)].map((m) => m[1]);
    expect(new Set(ctxUses)).toEqual(new Set(['rng']));
    expect(src).not.toMatch(/isFree|canSee|Math\.random|Date\.now|from '\.\.\/sim|from '\.\.\/world/);
  });

  it('is reproducible, drives the body only with move / idle, and never executes an infeasible move', () => {
    for (const sp of ['monkey', 'cat'] as const) {
      const cfg: ExperimentConfig = { ...DEFAULT_CONFIG, scenarioId: 'sight-detour', species: sp, mindModel: 'afr', physiology: { ...P1 } };
      const sim = createSimulation(cfg, 1);
      const brain = sim.agents[0].brain as AfrBrain;
      expect(brain).toBeInstanceOf(AfrBrain);
      const kinds = new Set<string>();
      const decide = brain.decide.bind(brain);
      let last: unknown = null;
      brain.decide = (p, ctx) => {
        const c = decide(p, ctx);
        kinds.add(c.kind);
        const d = brain.lastAf;
        if (d && d !== last) {
          last = d;
          // 選んだ行動は身体的に成り立つ (確かに通れる範囲が足りない移動は選ばない)
          expect(d.chosen.feasibility).toBeGreaterThan(0);
          // 候補の数は状況で変わらない
          expect(d.candidates.length).toBe(16 * 3 + 1 + 2 + 2);
        }
        return c;
      };
      const a = sim.runToEnd();
      expect(createSimulation(cfg, 1).runToEnd().fingerprint).toBe(a.fingerprint);
      expect([...kinds].every((k) => k === 'move' || k === 'idle')).toBe(true);
    }
  });

  it('separates existence from reachability: an expected meal needs a believed-passable straight route, and the food position is never a motor target', () => {
    const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel: 'afr' }, 0);
    const brain = sim.agents[0].brain as AfrBrain;
    const decide = brain.decide.bind(brain);
    let checked = 0;
    let pending = 0;
    brain.decide = (p, ctx) => {
      const ev = brain.summary().evaluations;
      const cmd = decide(p, ctx);
      const evaluated = brain.summary().evaluations > ev;
      // 移動の向きは身体的な候補 (16 方向) か今の向き (下がる・止まる) だけ。餌の方向は使わない
      if (cmd.kind === 'move' && cmd.speed > 0) {
        const k = (cmd.direction * 16) / (2 * Math.PI);
        expect(Math.abs(k - Math.round(k))).toBeLessThan(1e-6);
      }
      for (const c of brain.lastCandidates) {
        const d = c.afr!;
        if (!d.eat) continue;
        const f = brain.foods.get(d.eat.id)!;
        expect(f.gone).toBe(false);
        if (!evaluated || c.kind !== 'move' || d.eat.via !== 'next' || checked > 200) continue;
        // 次の移動で届く見込みは、終えた位置から餌まで確かに通れる区画だけの直線があるときだけ
        const E = { x: p.pos.x + Math.cos(c.direction) * c.reach, z: p.pos.z + Math.sin(c.direction) * c.reach };
        const dx = f.pos.x - E.x;
        const dz = f.pos.z - E.z;
        const dist = Math.hypot(dx, dz);
        const upTo = dist - (brain.profile.body.radius + AFR.eatReach);
        const self = brain.space.cellOf(E);
        for (let u = 0.25; u <= upTo; u += 0.25) {
          const i = brain.space.cellOf({ x: E.x + (dx * u) / dist, z: E.z + (dz * u) / dist });
          if (i === self) continue;
          expect(['passable', 'costly']).toContain(assessCell(brain.space, i, p.time, { radius: brain.profile.body.radius, stepHeight: brain.profile.body.stepHeight, eyeHeight: brain.profile.senses.eyeHeight, speed: brain.profile.body.walkSpeed, riskScale: 1 }).passability);
        }
        checked++;
      }
      if ([...brain.foods.values()].some((f) => !f.gone) && !brain.lastCandidates.some((c) => c.afr!.eat)) pending++;
      return cmd;
    };
    sim.runToEnd();
    // 餌が見えていても届く見込みが付かない (届くか判断できない) 時間がある (存在と到達可能性は別)
    expect(pending).toBeGreaterThan(0);
  });

  it('keeps memory content, satisfies curiosity only by new knowledge, and feeds prediction errors back into later predictions', () => {
    const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'gap-room', mindModel: 'afr', physiology: { ...P1 } }, 2);
    const brain = sim.agents[0].brain as AfrBrain;
    let satisfied = 0;
    const override = (brain as unknown as { driveInputOverride: () => { informationSatisfied?: number } }).driveInputOverride.bind(brain);
    (brain as unknown as { driveInputOverride: () => unknown }).driveInputOverride = () => {
      const x = override();
      satisfied += x.informationSatisfied ?? 0;
      return x;
    };
    // 評価したステップで、そのときの補正の値が見込みに使われたことを確かめる (行動が終わって補正が更新されたステップは除く)
    let usedRatio = 0;
    const decide = brain.decide.bind(brain);
    brain.decide = (p, ctx) => {
      const ratio = brain.cellRatio('move');
      const ev = brain.summary().evaluations;
      const n = brain.records.filter((r) => r.end).length;
      const cmd = decide(p, ctx);
      if (brain.summary().evaluations > ev && brain.records.filter((r) => r.end).length === n) {
        const c = brain.lastCandidates.find((x) => x.kind === 'move' && x.feasibility > 0);
        if (c) {
          expect(c.afr!.expected).toBeCloseTo(ratio * (c.afr!.cells + c.afr!.recheck), 9);
          if (Math.abs(ratio - 1) > 0.05) usedRatio++;
        }
      }
      return cmd;
    };
    sim.runToEnd();
    const s = brain.afrSummary();
    expect(usedRatio).toBeGreaterThan(0);
    const perCell = (brain.space.cellSize * brain.space.cellSize) / (Math.PI * AFR.floorRange * AFR.floorRange);
    // 好奇心が満たされた量 = 新しく分かったこと (判断できるようになった区画・変化・消失) の数 × 1 区画あたりの量 (見直しだけでは満たされない)
    // (最後のステップで分かった分は、次の内部状態の更新で使われる前に試行が終わるので、未使用の分として足す)
    const unused = (brain as unknown as { learnedPending: number }).learnedPending * perCell;
    expect(satisfied + unused).toBeCloseTo((s.determined + s.structureChanges + s.foodGone) * perCell, 6);
    // 静止した施設: 再確認で変わっていないので、構造の変わりやすさの推定は事前の値より下がる
    expect(s.volatility.structure).toBeLessThan(AFR.volatilityPrior.structure.events / AFR.volatilityPrior.structure.time);
    // 予測と結果の差が補正に入り、次の判断の見込みに使われる
    expect(s.cellRatio.move).not.toBeCloseTo(1, 3);
    // 生理条件 P1 の消費の軽さは内受容感覚で補正される (個体は倍率を知らない)
    expect(s.energyScale).toBeGreaterThan(0.2);
    expect(s.energyScale).toBeLessThan(0.35);
  });

  it('values = deviation reduction per time against doing nothing, with additive breakdown', () => {
    const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'open-field', mindModel: 'afr' }, 1);
    const brain = sim.agents[0].brain as AfrBrain;
    for (let i = 0; i < 400; i++) sim.step();
    for (const c of brain.lastCandidates) {
      const d = c.afr!;
      const sum = d.gains.cost + d.gains.rest + d.gains.info + d.gains.eat + d.gains.inst;
      expect(sum).toBeCloseTo(d.total, 12);
      expect(c.value).toBeCloseTo(d.total / Math.max(d.T, 1e-3), 12);
      if (c.kind === 'move' && c.feasibility > 0) expect(d.gains.cost).toBeLessThan(0);
    }
  });

  it('fills the afr columns only for afr, and rejects comparison conditions (ablation)', () => {
    const r = runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'empty-field', mindModel: 'afr', trials: 1, physiology: { ...P1 } });
    const csv = toCSV(r).split('\n');
    const cols = csv[0].split(',');
    const row = csv[1].split(',');
    expect(row.length).toBe(cols.length);
    expect(cols.at(-1)).toBe('afr_held_seen');
    expect(row[cols.indexOf('afr_determined')]).not.toBe('');
    const af3 = toCSV(runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'empty-field', mindModel: 'af3', trials: 1, physiology: { ...P1 } })).split('\n')[1].split(',');
    expect(af3[cols.indexOf('afr_determined')]).toBe('');
    expect(() => createSimulation({ ...DEFAULT_CONFIG, mindModel: 'afr', ablation: { head: false } }, 0)).toThrow();
  });
});

describe('(afr dev.16) information prediction from sight lines and discovery expectation from search experience', () => {
  const run = (cfg: Partial<ExperimentConfig>, trial: number) => createSimulation({ ...DEFAULT_CONFIG, mindModel: 'afr', ...cfg } as ExperimentConfig, trial);
  const withAfr = <T>(patch: Partial<typeof AFR>, f: () => T): T => {
    const saved = { infoModel: AFR.infoModel, findModel: AFR.findModel, keepViews: AFR.keepViews, bodySense: AFR.bodySense };
    Object.assign(AFR, patch);
    try {
      return f();
    } finally {
      Object.assign(AFR, saved);
    }
  };

  it('reproduces dev.15 exactly with infoModel / findModel = v1 (the pre-fix afr is kept for comparison)', () => {
    withAfr({ infoModel: 'v1', findModel: 'v1', bodySense: 'v1' }, () => {
      expect(run({ scenarioId: 'sight-detour', species: 'monkey' }, 0).runToEnd().fingerprint).toBe('eb854fac-3600');
      expect(run({ scenarioId: 'empty-field', species: 'monkey' }, 0).runToEnd().fingerprint).toBe('b060860e-2692');
      expect(run({ scenarioId: 'open-field', species: 'cat', physiology: { ...P1 } }, 0).runToEnd().fingerprint).toBe('23f13515-3600');
    });
  });

  it('in front of a medium wall, tiny moves expect no floor behind the wall; every predicted cell is really visible (checked by the observer)', () => {
    const scenario = {
      id: 'afr-wall-check',
      name: '検証用の壁',
      purpose: 'test',
      duration: 5,
      world: {
        width: 20,
        depth: 20,
        obstacles: [{ minX: -0.2, maxX: 0.2, minZ: -3, maxZ: 3, height: 0.5 }],
        landmarks: [],
        food: { count: 1, energy: 25, respawnDelay: 999, patches: [{ center: { x: -2.6, z: 0 }, radius: 0.05 }] },
      },
      spawn: { pos: { x: 0.9, z: 0 }, heading: Math.PI },
    };
    withAfr({ keepViews: true }, () => {
      const sim = run({ scenario, scenarioId: scenario.id, species: 'monkey' }, 1);
      const b = sim.agents[0].brain as AfrBrain;
      while ((b.lastPercept?.time ?? 0) < 1) sim.step();
      // 壁越しに食べ物は見えている (存在の認識) が、壁のすぐ裏の足元は見えていない
      expect(b.foods.size).toBe(1);
      const eye = b.profile.senses.eyeHeight;
      let tiny = 0;
      for (const [key, d] of b.lastDetail) {
        if (!key.startsWith('m') || d.L === 0 || !d.views) continue;
        for (const i of d.views.cells) {
          const q = b.space.cellCenter(i);
          // 見る位置は計算の再利用のため 0.25m 単位で丸めているので、足元の知覚の距離の境目だけその分の余裕を取る
          expect(d.views.points.some((pt) => Math.hypot(q.x - pt.x, q.z - pt.z) <= AFR.floorRange + 0.2 && sim.world.visibleFrom(pt, eye, q))).toBe(true);
        }
        if (d.L < 0.3) {
          tiny++;
          expect(d.views.cells.filter((i) => b.space.cellCenter(i).x < -0.2 && Math.abs(b.space.cellCenter(i).z) < 3).length).toBe(0);
        }
        expect(d.basis!.clear + d.basis!.frontier).toBe(d.cells);
      }
      expect(tiny).toBeGreaterThan(0);
    });
  });

  it('discovery expectation: only cells seen under identifiable conditions count as searched; hunger changes the motive, not the chance', () => {
    const sim = run({ scenarioId: 'occluded-rooms', species: 'monkey' }, 1);
    const b = sim.agents[0].brain as AfrBrain;
    let checked = 0;
    let last: unknown = null;
    while (!sim.done) {
      sim.step();
      const x = b.findExperience();
      // 同じ区画は 1 回だけ数える
      expect(x.searched + x.unconfirmed).toBeLessThanOrEqual(b.space.size);
      expect(b.foodFindRate()).toBeCloseTo((AFR.foodFindPrior.found + x.found) / (AFR.foodFindPrior.cells + x.searched), 12);
      expect(b.reachRate()).toBeCloseTo((AFR.reachPrior.reached + x.reached) / (AFR.reachPrior.found + x.found), 12);
      if (b.lastAf === last) continue;
      last = b.lastAf;
      for (const d of b.lastDetail.values()) {
        if (!d.find) continue;
        checked++;
        // 見つかる見込みは、存在の見込みと新しく見る区画だけで決まる (空腹は入らない)
        expect(d.find.pFind).toBeCloseTo(b.findChance(d.find.n), 12);
        expect(d.find.pReach).toBeGreaterThan(0);
        expect(d.find.pReach).toBeLessThanOrEqual(1);
      }
    }
    expect(checked).toBeGreaterThan(0);
    const x = b.findExperience();
    expect(x.searched).toBeGreaterThan(0);
    expect(x.found).toBeGreaterThan(0);
  });
});

describe('(afr dev.17) the body sense: commanded vs actual speed is a perception of the present situation, used in prediction', () => {
  const run = (cfg: Partial<ExperimentConfig>, trial: number) => createSimulation({ ...DEFAULT_CONFIG, mindModel: 'afr', ...cfg } as ExperimentConfig, trial);

  it('reproduces dev.16 exactly with bodySense = v1 (the pre-fix afr is kept for comparison)', () => {
    const saved = AFR.bodySense;
    AFR.bodySense = 'v1';
    try {
      expect(run({ scenarioId: 'sight-detour', species: 'monkey' }, 0).runToEnd().fingerprint).toBe('24970d6c-3600');
      expect(run({ scenarioId: 'empty-field', species: 'monkey' }, 0).runToEnd().fingerprint).toBe('92ad6d87-2834');
      expect(run({ scenarioId: 'open-field', species: 'cat', physiology: { ...P1 } }, 0).runToEnd().fingerprint).toBe('c9a5c581-3600');
    } finally {
      AFR.bodySense = saved;
    }
  });

  it('feels being held only from its own command and speed, keeps it only near the body, and never chooses a move the held percept rules out', () => {
    const sim = run({ scenarioId: 'sight-detour', species: 'monkey' }, 1);
    const b = sim.agents[0].brain as AfrBrain;
    const r = b.profile.body.radius;
    let last: unknown = null;
    let checked = 0;
    while (!sim.done) {
      sim.step();
      const p = b.lastPercept!;
      // 体の感覚は今の状況の知覚: 体から離れた所の知覚は残らない
      for (const h of b.held) expect(Math.hypot(h.pos.x - p.pos.x, h.pos.z - p.pos.z)).toBeLessThanOrEqual(r + AFR.heldRange + 1e-9);
      if (b.lastAf === last) continue;
      last = b.lastAf;
      const c = b.lastAf!.chosen;
      if (c.kind !== 'move' && c.kind !== 'back') continue;
      const motion = c.kind === 'back' ? p.heading + Math.PI : c.direction;
      // 進めないと感じている向きの移動は、成り立つ運動として選ばれない (評価値の減点ではなく、確かに進める距離の予測による)
      expect(b.heldFree(p.pos, motion)).toBeGreaterThan(AFR.minMove);
      if (b.held.length) checked++;
    }
    expect(b.afrSummary().held).toBeGreaterThan(0);
    expect(checked).toBeGreaterThan(0);
  });
});
