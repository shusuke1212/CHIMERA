import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, createSimulation, runExperiment, toCSV, type ExperimentConfig } from '../src/experiment/runner';
import { AFR, AFR_STAGES, AfrBrain, setAfrStage } from '../src/mind/afrBrain';
import { assessCell, bodyCapabilities } from '../src/mind/traversal';
import { PHYSIOLOGY_CONDITIONS } from '../src/species/profiles';
import { wrapAngle } from '../src/core/math';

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
      // (dev.24) inst (食べたときの改善の期待値) だけは、食べ物へ行く時間を足した時間で割る (KI-25)
      const T = Math.max(d.T, 1e-3);
      const rel = d.instRel ?? { value: 0, travel: 0 };
      expect(c.value).toBeCloseTo((d.total - d.gains.inst) / T + rel.value / (T + rel.travel) + (d.gains.inst - rel.value) / (T + (d.find?.travel ?? 0)), 12);
      if (d.gains.inst > 0) expect(c.value).toBeLessThan(d.total / T);
      if (c.kind === 'move' && c.feasibility > 0) expect(d.gains.cost).toBeLessThan(0);
    }
  });

  it('fills the afr columns only for afr, and rejects comparison conditions (ablation)', () => {
    const r = runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'empty-field', mindModel: 'afr', trials: 1, physiology: { ...P1 } });
    const csv = toCSV(r).split('\n');
    const cols = csv[0].split(',');
    const row = csv[1].split(',');
    expect(row.length).toBe(cols.length);
    expect(cols.at(-1)).toBe('afr_reach_model');
    expect(row[cols.indexOf('afr_determined')]).not.toBe('');
    const af3 = toCSV(runExperiment({ ...DEFAULT_CONFIG, scenarioId: 'empty-field', mindModel: 'af3', trials: 1, physiology: { ...P1 } })).split('\n')[1].split(',');
    expect(af3[cols.indexOf('afr_determined')]).toBe('');
    expect(() => createSimulation({ ...DEFAULT_CONFIG, mindModel: 'afr', ablation: { head: false } }, 0)).toThrow();
  });
});

describe('(afr dev.16) information prediction from sight lines and discovery expectation from search experience', () => {
  const run = (cfg: Partial<ExperimentConfig>, trial: number) => createSimulation({ ...DEFAULT_CONFIG, mindModel: 'afr', ...cfg } as ExperimentConfig, trial);
  const withAfr = <T>(patch: Partial<typeof AFR>, f: () => T): T => {
    const saved = { infoModel: AFR.infoModel, findModel: AFR.findModel, keepViews: AFR.keepViews, bodySense: AFR.bodySense, reachModel: AFR.reachModel, memoryModel: AFR.memoryModel, stallModel: AFR.stallModel, gazeModel: AFR.gazeModel, behindSurface: AFR.behindSurface, reachCount: AFR.reachCount, instTime: AFR.instTime };
    Object.assign(AFR, patch);
    try {
      return f();
    } finally {
      Object.assign(AFR, saved);
    }
  };

  it('reproduces dev.15 exactly with infoModel / findModel = v1 (the pre-fix afr is kept for comparison)', () => {
    withAfr({ ...AFR_STAGES.dev15 }, () => {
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
      // (dev.24) 目指した食べ物の結果 (届いた・届かなかった) だけを分母にする (KI-24)
      expect(b.reachRate()).toBeCloseTo((AFR.reachPrior.reached + x.reached) / (AFR.reachPrior.found + x.reached + x.failed), 12);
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
    const saved = setAfrStage('dev16');
    try {
      expect(run({ scenarioId: 'sight-detour', species: 'monkey' }, 0).runToEnd().fingerprint).toBe('24970d6c-3600');
      expect(run({ scenarioId: 'empty-field', species: 'monkey' }, 0).runToEnd().fingerprint).toBe('92ad6d87-2834');
      expect(run({ scenarioId: 'open-field', species: 'cat', physiology: { ...P1 } }, 0).runToEnd().fingerprint).toBe('c9a5c581-3600');
    } finally {
      Object.assign(AFR, saved);
    }
  });

  it('feels being held only from its own command and speed, keeps it only near the body, and never chooses a move the held percept rules out', () => {
    // (dev.21) 進めないと感じる場面のある試行 (dev.20 までは試行 1、dev.21 では試行 1 にその場面が無い)
    const sim = run({ scenarioId: 'sight-detour', species: 'monkey' }, 5);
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

describe('(afr dev.18) move prediction considers the body width, using only perceived surfaces and the space belief', () => {
  const run = (cfg: Partial<ExperimentConfig>, trial: number) => createSimulation({ ...DEFAULT_CONFIG, mindModel: 'afr', ...cfg } as ExperimentConfig, trial);

  it('reproduces dev.17 exactly with reachModel = v1 (the pre-fix afr is kept for comparison)', () => {
    const saved = setAfrStage('dev17');
    try {
      expect(run({ scenarioId: 'sight-detour', species: 'monkey' }, 0).runToEnd().fingerprint).toBe('d9365995-3600');
      expect(run({ scenarioId: 'empty-field', species: 'monkey' }, 0).runToEnd().fingerprint).toBe('92ad6d87-2834');
      expect(run({ scenarioId: 'open-field', species: 'cat', physiology: { ...P1 } }, 0).runToEnd().fingerprint).toBe('4380c90a-3600');
    } finally {
      Object.assign(AFR, saved);
    }
  });

  /** 空の施設で、知覚の面の点だけを差し替えた状況を作る (時刻は記憶の証拠が残らない遠い時刻) */
  const situation = (points: { x: number; z: number }[], time: number) => {
    const sim = run({ scenarioId: 'empty-field', species: 'monkey' }, 0);
    sim.step();
    const b = sim.agents[0].brain as AfrBrain;
    const p = b.lastPercept!;
    const pos = { x: 0, z: 0 };
    const rays = points.map((q) => ({ bearing: Math.atan2(q.z, q.x), distance: Math.hypot(q.x, q.z), height: 1.5 }));
    b.lastPercept = { ...p, time, pos, heading: 0, surfaces: { range: 12, rays } };
    return { b, pos, r: b.profile.body.radius };
  };

  it('limits the reach by a perceived surface inside the body width, with the same geometry as the body reflex', () => {
    const { b, pos, r } = situation([{ x: 2, z: 0.3 }], 1e6);
    expect(b.bodyFree(0, pos, 1e6, 8)).toBeCloseTo(2 - Math.sqrt(r * r - 0.09), 6);
    // 体の幅の外 (横に 0.5m) の面は、進む距離を制限しない (中心線の上だけを調べる dev.17 との違いは体の幅の中だけ)
    const side = situation([{ x: 2, z: 0.5 }], 2e6);
    expect(side.b.bodyFree(0, side.pos, 2e6, 8)).toBe(Infinity);
  });

  it('does not close a gap wider than the body because of the 0.5 m cells when the gap is in view', () => {
    // 幅 0.8m の隙間の両端 (体の幅 0.7m より広い)。記憶にも隙間の両側の区画に面の証拠があるが、今見えている区画は視覚の点で判断する
    const t = 3e6;
    const { b, pos, r } = situation([{ x: 2, z: 0.4 }, { x: 2, z: -0.4 }], t);
    expect(r * 2).toBeLessThan(0.8);
    const sb = b.space;
    for (const z of [0.25, -0.25]) {
      const i = sb.cellOf({ x: 2.1, z });
      (sb as unknown as { add(ch: string, i: number, t: number, g: number): void }).add('surface', i, t, 1);
      sb.surfaceHeight[i] = 1.5;
    }
    // 光線が隙間の区画を通るように、中心線の上の光線を足す (当たらない光線)
    b.lastPercept = { ...b.lastPercept!, surfaces: { range: 12, rays: [...b.lastPercept!.surfaces!.rays, { bearing: 0, distance: 12, height: null }] } };
    expect(b.bodyFree(0, pos, t, 8)).toBe(Infinity);
  });

  it('keeps a gap wider than the body open from memory too, using the perceived points in each cell rather than the whole cell', () => {
    const t = 5e6;
    const { b, pos, r } = situation([], t);
    const sb = b.space;
    const raw = sb as unknown as { add(ch: string, i: number, t: number, g: number): void; extendBox(i: number, q: { x: number; z: number }): void };
    // 幅 0.8m の隙間の両側の壁の端 (今は見えていない)。区画 (0.5m) の中で見た点は、隙間の端 (横に 0.4m) から外側だけ
    for (const side of [1, -1]) {
      const i = sb.cellOf({ x: 2.1, z: side * 0.45 });
      raw.add('surface', i, t, 1);
      sb.surfaceHeight[i] = 1.5;
      for (const z of [0.4, 0.45, 0.5]) raw.extendBox(i, { x: 2.0, z: side * z });
    }
    expect(r * 2).toBeLessThan(0.8);
    expect(b.bodyFree(0, pos, t, 8)).toBe(Infinity);
    // 体の幅に入る位置で見た点があれば、その点で制限される
    const j = sb.cellOf({ x: 3.1, z: 0.1 });
    raw.add('surface', j, t, 1);
    sb.surfaceHeight[j] = 1.5;
    raw.extendBox(j, { x: 3.0, z: 0.2 });
    // (同じ時刻の調べ方は、その時刻の記憶を使い回すので、記憶を変えた後は次の時刻で調べる)
    expect(b.bodyFree(0, pos, t + 0.01, 8)).toBeCloseTo(3.0 - Math.sqrt(r * r - 0.04), 6);
  });

  it('estimates a remembered obstacle with no perceived point position at the cell centre', () => {
    const t = 4e6;
    const { b, pos, r } = situation([], t);
    const sb = b.space;
    const i = sb.cellOf({ x: 2.1, z: 0.1 });
    (sb as unknown as { add(ch: string, i: number, t: number, g: number): void }).add('surface', i, t, 1);
    sb.surfaceHeight[i] = 1.5;
    const c = sb.cellCenter(i);
    expect(b.bodyFree(0, pos, t, 8)).toBeCloseTo(c.x - Math.sqrt(r * r - c.z * c.z), 6);
  });

  it('never predicts a longer reach than the centreline probe (dev.17) for its move candidates', () => {
    // (dev.23) 'located' は面の位置を知覚した区画を体の幅で判断するので、この性質は dev.18〜dev.22 の 'body' で確かめる
    const stage = setAfrStage('dev22');
    const sim = run({ scenarioId: 'gap-room', species: 'monkey' }, 1);
    const b = sim.agents[0].brain as AfrBrain;
    const probe = (b as unknown as { probe(a: number, f: { x: number; z: number }, t: number, m: 'walk' | 'run'): { knownFree: number } }).probe.bind(b);
    let last: unknown = null;
    let checked = 0;
    let narrower = 0;
    while (!sim.done && sim.time < 60) {
      sim.step();
      if (b.lastAf === last) continue;
      last = b.lastAf;
      const p = b.lastPercept!;
      for (const c of b.lastAf!.candidates) {
        if (c.kind !== 'move') continue;
        AFR.reachModel = 'v1';
        const centre = probe(c.direction, p.pos, p.time, c.speedLevel === 'run' ? 'run' : 'walk').knownFree;
        AFR.reachModel = 'body';
        expect(c.knownFree).toBeLessThanOrEqual(centre + 1e-9);
        if (c.knownFree < centre - 1e-9) narrower++;
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(narrower).toBeGreaterThan(0);
    Object.assign(AFR, stage);
  });
});

describe('(afr dev.19) the dev.18 afr is fixed as the baseline for the final adjustments', () => {
  const run = (cfg: Partial<ExperimentConfig>) => createSimulation({ ...DEFAULT_CONFIG, mindModel: 'afr', ...cfg } as ExperimentConfig, 0).runToEnd().fingerprint;

  it('the default is the newest stage (dev.24); dev.18 stays reproducible as the baseline', () => {
    expect({ infoModel: AFR.infoModel, findModel: AFR.findModel, bodySense: AFR.bodySense, reachModel: AFR.reachModel, memoryModel: AFR.memoryModel, stallModel: AFR.stallModel, gazeModel: AFR.gazeModel, behindSurface: AFR.behindSurface, reachCount: AFR.reachCount, instTime: AFR.instTime }).toEqual(AFR_STAGES.dev24);
  });

  it('setAfrStage("dev18") reproduces the dev.18 fingerprints (several facilities, species and physiology)', () => {
    const prev = setAfrStage('dev18');
    try {
      expect(run({ scenarioId: 'sight-detour', species: 'monkey' })).toBe('76e4a00c-3600');
      expect(run({ scenarioId: 'sight-detour', species: 'cat' })).toBe('806205cb-3600');
      expect(run({ scenarioId: 'empty-field', species: 'monkey' })).toBe('484bcb96-2673');
      expect(run({ scenarioId: 'open-field', species: 'cat', physiology: { ...P1 } })).toBe('805a1728-3600');
    } finally {
      Object.assign(AFR, prev);
    }
  });

  it('setAfrStage("dev17") reproduces dev.17 and restores the previous values', () => {
    const prev = setAfrStage('dev17');
    try {
      expect(run({ scenarioId: 'sight-detour', species: 'monkey' })).toBe('d9365995-3600');
    } finally {
      Object.assign(AFR, prev);
    }
    expect(AFR.reachModel).toBe('located');
  });
});

describe('(afr dev.20) spatial memory independent of the facility, and "could not advance" is not an obstacle position', () => {
  const sim = (cfg: Partial<ExperimentConfig>, trial = 0) => createSimulation({ ...DEFAULT_CONFIG, mindModel: 'afr', ...cfg } as ExperimentConfig, trial);

  it('places the memory grid at the first perceived position with its own capacity, not the facility size', () => {
    const s = sim({ scenarioId: 'sight-detour', species: 'monkey' });
    const b = s.agents[0].brain as AfrBrain;
    expect(b.space.extent()).toBeNull(); // 知覚する前は格子の位置が決まっていない
    s.step();
    const e = b.space.extent()!;
    const p = s.agents[0].body.pos;
    expect(e.maxX - e.minX).toBe(AFR.memoryExtent);
    expect(Math.abs((e.minX + e.maxX) / 2 - p.x)).toBeLessThanOrEqual(0.25);
    expect(Math.abs((e.minZ + e.maxZ) / 2 - p.z)).toBeLessThanOrEqual(0.25);
  });

  it('records the outer wall like any other surface (its evidence lies outside the facility and is no longer lost)', () => {
    const s2 = sim({ scenarioId: 'empty-field', species: 'monkey' }, 1);
    while (!s2.done) s2.step();
    const b = s2.agents[0].brain as AfrBrain;
    const sb = b.space;
    let outer = 0;
    for (let i = 0; i < sb.size; i++) {
      const c = sb.cellCenter(i);
      if (Math.max(Math.abs(c.x), Math.abs(c.z)) > 15 && sb.evidence('surface', i, s2.time) > 0.3) outer++;
    }
    expect(outer).toBeGreaterThan(0);
  });

  it('a stall alone does not make a cell blocked: it is "tried but unknown", distinct from unexplored', () => {
    const s = sim({ scenarioId: 'empty-field', species: 'monkey' });
    s.step();
    const b = s.agents[0].brain as AfrBrain;
    const sb = b.space;
    const raw = sb as unknown as { add(ch: string, i: number, t: number): void };
    const i = sb.cellOf({ x: s.agents[0].body.pos.x + 3, z: s.agents[0].body.pos.z });
    const t = 1e6;
    raw.add('floor', i, t);
    raw.add('floor', i, t);
    expect(assessCell(sb, i, t, bodyCapabilities(b.profile, 'walk')).passability).toBe('passable');
    // 1 回では判断は変わらない (dev.18 と同じ証拠の強さ)。繰り返し進めなかった
    for (let k = 0; k < 4; k++) raw.add('stall', i, t);
    const a = assessCell(sb, i, t, bodyCapabilities(b.profile, 'walk'));
    expect(a.passability).toBe('unknown');
    expect(a.obstacle).toBe(0);
    expect(sb.evidence('stall', i, t)).toBeGreaterThan(0); // 経験は記憶に残る
    // 比較基準 (dev.18) の信念では、同じ証拠で区画に障害物があるとみなす
    sb.stallAsObstacle = true;
    expect(assessCell(sb, i, t, bodyCapabilities(b.profile, 'walk')).obstacle).toBeGreaterThan(0);
  });

  it('the capacity edge is neither an obstacle nor a permanent stop (small capacity, larger facility)', () => {
    // 保証すること: 記憶の容量の境界で行動が成り立たなくならない。
    // 1. 容量の外は記録できない (分からない) で、障害物の証拠は置かれない。
    // 2. どの判断でも、成り立つ移動 (確かに進める範囲がある前進・後退) の候補が少なくとも 1 つある (境界で動けなくならない)。
    // 3. 移動の命令のまま動けない状態が 2 秒以上続かない。
    // (dev.22) 動いている時間の割合は判定に使わない。容量が小さいと周りがすぐ分かり、移動を選ばない理由ができるので、割合が低いことは異常ではない
    const saved = AFR.memoryExtent;
    AFR.memoryExtent = 6;
    try {
      // 試行 2: 判断のほとんどを容量の境界 (1m 以内) で行う試行 (dev.22)
      const s = sim({ scenarioId: 'empty-field', species: 'monkey' }, 2);
      const b = s.agents[0].brain as AfrBrain;
      let zeroRun = 0;
      let maxZeroRun = 0;
      let decisions = 0;
      let withoutMove = 0;
      let nearEdge = 0;
      let last: unknown = null;
      while (!s.done) {
        s.step();
        const a = b.afAction;
        const p = b.lastPercept!;
        if (a && (a.kind === 'move' || a.kind === 'back') && Math.abs(p.speed ?? 0) < 0.05) zeroRun += p.dt;
        else zeroRun = 0;
        maxZeroRun = Math.max(maxZeroRun, zeroRun);
        const d = b.lastAf;
        if (d && d !== last) {
          last = d;
          decisions++;
          if (!d.candidates.some((c) => (c.kind === 'move' || c.kind === 'back') && c.feasibility > 0)) withoutMove++;
          const e = b.space.extent()!;
          if (Math.min(p.pos.x - e.minX, e.maxX - p.pos.x, p.pos.z - e.minZ, e.maxZ - p.pos.z) < 1) nearEdge++;
        }
      }
      const sb = b.space;
      const e = sb.extent()!;
      expect(sb.cellOf({ x: e.maxX + 1, z: (e.minZ + e.maxZ) / 2 })).toBe(-1);
      expect(decisions).toBeGreaterThan(100);
      expect(withoutMove).toBe(0);
      expect(nearEdge).toBeGreaterThan(0); // 境界の近くでの判断も含まれている
      expect(maxZeroRun).toBeLessThan(2);
    } finally {
      AFR.memoryExtent = saved;
    }
  });
});

describe('(afr dev.21) the information prediction matches the actual gaze, observation and the time it takes', () => {
  const sim = (cfg: Partial<ExperimentConfig>, trial = 0) => createSimulation({ ...DEFAULT_CONFIG, mindModel: 'afr', ...cfg } as ExperimentConfig, trial);

  it('setAfrStage("dev20") reproduces the dev.20 fingerprints', () => {
    const prev = setAfrStage('dev20');
    try {
      expect(sim({ scenarioId: 'sight-detour', species: 'monkey' }).runToEnd().fingerprint).toBe('7dd2315d-3600');
      expect(sim({ scenarioId: 'sight-detour', species: 'cat' }).runToEnd().fingerprint).toBe('1e8252d4-3600');
      expect(sim({ scenarioId: 'empty-field', species: 'monkey' }).runToEnd().fingerprint).toBe('36dcb135-2695');
    } finally {
      Object.assign(AFR, prev);
    }
  });

  it('a move counts only what the forward field of view sees at each point (no head sweep is in its time); standing still keeps the sweep', () => {
    // (dev.22 で止まって見るの予測が変わったので、dev.21 の設定で確かめる)
    const prevStage = setAfrStage('dev21');
    const saved = AFR.keepViews;
    AFR.keepViews = true;
    try {
      const s = sim({ scenarioId: 'sight-detour', species: 'monkey' }, 1);
      const b = s.agents[0].brain as AfrBrain;
      const fovHalf = (b.profile.senses.fovDeg * Math.PI) / 360;
      let checked = 0;
      let wide = 0;
      let last: unknown = null;
      for (let k = 0; k < 600 && !s.done; k++) {
        s.step();
        const d = b.lastAf;
        if (!d || d === last) continue;
        last = d;
        for (const c of d.candidates) {
          const v = c.afr?.views;
          if (!v || !v.cells.length) continue;
          if (c.kind === 'move') {
            for (const i of v.cells) {
              const q = b.space.cellCenter(i);
              // 区画の中心と光線の点のずれ (区画の対角の半分) の分だけ角度に余裕を持たせる
              const inView = v.points.some((pt) => {
                const dist = Math.hypot(q.x - pt.x, q.z - pt.z);
                const slack = Math.asin(Math.min(1, 0.36 / Math.max(dist, 1e-6)));
                return Math.abs(wrapAngle(Math.atan2(q.z - pt.z, q.x - pt.x) - c.direction)) <= fovHalf + slack;
              });
              expect(inView).toBe(true);
              checked++;
            }
          }
          if (c.kind === 'stand') {
            // 止まって見るは頭を振って見回す: 体の向きの視野の外の区画も数える
            const p = b.lastPercept!;
            for (const i of v.cells) {
              const q = b.space.cellCenter(i);
              if (Math.abs(wrapAngle(Math.atan2(q.z - p.pos.z, q.x - p.pos.x) - p.heading)) > fovHalf + 0.5) wide++;
            }
          }
        }
      }
      expect(checked).toBeGreaterThan(0);
      expect(wide).toBeGreaterThan(0);
    } finally {
      AFR.keepViews = saved;
      Object.assign(AFR, prevStage);
    }
  });

  it("the head's attention uses afr's own memory and prediction (dev.20 keeps the separate 1m spatial knowledge)", () => {
    const a = sim({ scenarioId: 'empty-field', species: 'monkey' });
    expect((a.agents[0].brain as AfrBrain).attention!.fieldSource).not.toBeNull();
    const prev = setAfrStage('dev20');
    try {
      const b = sim({ scenarioId: 'empty-field', species: 'monkey' });
      expect((b.agents[0].brain as AfrBrain).attention!.fieldSource).toBeNull();
    } finally {
      Object.assign(AFR, prev);
    }
  });
});

describe('(afr dev.22) standing, resting and turning do not count a head sweep that never happens', () => {
  const sim = (cfg: Partial<ExperimentConfig>, trial = 0) => createSimulation({ ...DEFAULT_CONFIG, mindModel: 'afr', ...cfg } as ExperimentConfig, trial);

  it('setAfrStage("dev21") reproduces the dev.21 fingerprints', () => {
    const prev = setAfrStage('dev21');
    try {
      expect(sim({ scenarioId: 'sight-detour', species: 'monkey' }).runToEnd().fingerprint).toBe('3064b83f-3600');
      expect(sim({ scenarioId: 'empty-field', species: 'monkey' }).runToEnd().fingerprint).toBe('b2e9ee03-2780');
    } finally {
      Object.assign(AFR, prev);
    }
  });

  it('stand, rest and turn issue no gaze command: the head is left to attention (no explicit look-around)', () => {
    const s = sim({ scenarioId: 'empty-field', species: 'monkey' });
    const b = s.agents[0].brain as AfrBrain;
    const seen = new Set<string>();
    for (let k = 0; k < 1200 && !s.done; k++) {
      s.step();
      const a = b.afAction;
      if (!a || (a.kind !== 'stand' && a.kind !== 'rest' && a.kind !== 'turn')) continue;
      seen.add(a.kind);
      // 視線は注意の見る方向 (身体の命令の look は注意が決める。行動は視線の命令を持たない)
      const m = s.agents[0].body.cmd;
      expect(m.look).toBe(b.attention!.target);
      expect(m.kind === 'idle' || (m.kind === 'move' && m.speed === 0)).toBe(true);
    }
    expect(seen.size).toBeGreaterThan(0);
  });

  it('a cell next to a seen surface, with no evidence of its content, is not predicted identifiable (the surface may continue into it)', () => {
    const saved = AFR.keepViews;
    // (dev.23 で見る位置を考えるようにしたので、dev.22 の設定で確かめる)
    const stage = setAfrStage('dev22');
    AFR.keepViews = true;
    try {
      const s = sim({ scenarioId: 'sight-detour', species: 'monkey' }, 5);
      const b = s.agents[0].brain as AfrBrain;
      const sb = b.space;
      let checked = 0;
      let last: unknown = null;
      for (let k = 0; k < 1200 && !s.done; k++) {
        s.step();
        const d = b.lastAf;
        if (!d || d === last) continue;
        last = d;
        const t = s.time;
        for (const c of d.candidates) {
          for (const i of c.afr?.views?.cells ?? []) {
            const content = ['floor', 'surface', 'contact', 'passed'].some((ch) => sb.evidence(ch as 'floor', i, t) > 0.05);
            if (content) continue;
            const q = sb.cellCenter(i);
            let nextToSurface = false;
            for (let dx = -1; dx <= 1; dx++)
              for (let dz = -1; dz <= 1; dz++) {
                const j = sb.cellOf({ x: q.x + dx * sb.cellSize, z: q.z + dz * sb.cellSize });
                if ((dx || dz) && j >= 0 && sb.evidence('surface', j, t) > 0.05) nextToSurface = true;
              }
            expect(nextToSurface).toBe(false);
            checked++;
          }
        }
      }
      expect(checked).toBeGreaterThan(0);
    } finally {
      AFR.keepViews = saved;
      Object.assign(AFR, stage);
    }
  });

  it('the predicted cells of stand, rest and turn lie in the gaze range that attention actually produces', () => {
    const saved = AFR.keepViews;
    AFR.keepViews = true;
    try {
      const s = sim({ scenarioId: 'sight-detour', species: 'cat' }, 1);
      const b = s.agents[0].brain as AfrBrain;
      const hr = b.profile.body.headRange;
      const fovHalf = (b.profile.senses.fovDeg * Math.PI) / 360;
      let checked = 0;
      let last: unknown = null;
      for (let k = 0; k < 1600 && !s.done; k++) {
        // 判断のときの注意の見る方向 (このステップの注意の更新の前の値) と、判断に使った知覚の視線
        const tgt = b.attention!.target;
        s.step();
        const d = b.lastAf;
        const pp = b.lastPercept;
        if (!d || d === last || !pp || tgt === null) continue;
        const g0 = pp.heading + (pp.head ?? 0);
        last = d;
        for (const c of d.candidates) {
          if (c.kind !== 'stand' && c.kind !== 'rest' && c.kind !== 'turn') continue;
          const v = c.afr?.views;
          if (!v) continue;
          const facing = c.kind === 'turn' ? c.direction : pp.heading;
          const end = facing + Math.max(-hr, Math.min(hr, wrapAngle(tgt - facing)));
          const dd = wrapAngle(end - g0);
          const mid = g0 + dd / 2;
          for (const i of v.cells) {
            const q = b.space.cellCenter(i);
            const dist = Math.hypot(q.x - pp.pos.x, q.z - pp.pos.z);
            const slack = Math.asin(Math.min(1, 0.36 / Math.max(dist, 1e-6)));
            // 頭を振って見回す範囲ではなく、今の視線から注意の見る方向までの範囲 (の視野) の中
            expect(Math.abs(wrapAngle(Math.atan2(q.z - pp.pos.z, q.x - pp.pos.x) - mid))).toBeLessThanOrEqual(fovHalf + Math.abs(dd) / 2 + slack + 1e-6);
            checked++;
          }
        }
      }
      expect(checked).toBeGreaterThan(0);
    } finally {
      AFR.keepViews = saved;
    }
  });
});

describe('(afr dev.23) identifiability depends on where the sight line comes from, and a perceived surface position is judged with the body width', () => {
  const sim = (cfg: Partial<ExperimentConfig>, trial = 0) => createSimulation({ ...DEFAULT_CONFIG, mindModel: 'afr', ...cfg } as ExperimentConfig, trial);

  it('setAfrStage("dev22") reproduces the dev.22 fingerprints', () => {
    const prev = setAfrStage('dev22');
    try {
      expect(sim({ scenarioId: 'sight-detour', species: 'monkey' }).runToEnd().fingerprint).toBe('cf96cb1b-3600');
      expect(sim({ scenarioId: 'empty-field', species: 'monkey' }).runToEnd().fingerprint).toBe('30195414-2879');
      expect(sim({ scenarioId: 'gap-room', species: 'monkey' }).runToEnd().fingerprint).toBe('b84e25f3-2769');
    } finally {
      Object.assign(AFR, prev);
    }
  });

  /** 空の施設で、記憶だけに、x = 1.9 に面のある幅 0.8m の隙間 (中心 z0) を作る。足元は x ∈ [−0.5, 6] で見えたことにする */
  const gapMemory = (z0: number, time: number, floorTo = 6) => {
    const s = sim({ scenarioId: 'empty-field', species: 'monkey' });
    s.step();
    const b = s.agents[0].brain as AfrBrain;
    const sb = b.space;
    const raw = sb as unknown as { add(ch: string, i: number, t: number, g: number): void; extendBox(i: number, q: { x: number; z: number }): void };
    const pos = { x: 0, z: z0 };
    b.lastPercept = { ...b.lastPercept!, time, pos, heading: 0, surfaces: { range: 12, rays: [] } };
    for (let x = -0.25; x <= floorTo; x += 0.5) for (let z = z0 - 1.5; z <= z0 + 1.5; z += 0.25) raw.add('floor', sb.cellOf({ x, z }), time, 1);
    for (const side of [1, -1])
      for (const dz of [0.4, 0.5, 0.6, 0.7]) {
        const q = { x: 1.9, z: z0 + side * dz };
        const i = sb.cellOf(q);
        raw.add('surface', i, time, 1);
        sb.surfaceHeight[i] = 1.5;
        raw.extendBox(i, q);
      }
    const probe = (b as unknown as { probe(a: number, f: { x: number; z: number }, t: number, m: 'walk' | 'run'): { knownFree: number; blockedAt: number } }).probe.bind(b);
    return { b, sb, raw, pos, probe };
  };

  it('a gap wider than the body stays open whether its centre is on a 0.5 m cell boundary or inside a cell (same body, perception and geometry)', () => {
    const t = 7e6;
    for (const z0 of [0, 0.25]) {
      const { b, pos, probe } = gapMemory(z0, t + z0);
      expect(b.profile.body.radius * 2).toBeLessThan(0.8);
      expect(probe(0, pos, t + z0, 'walk').knownFree).toBeGreaterThan(3);
    }
    // dev.22 ('body') では、中心が区画の境界にあると中心線の区画の面の証拠で塞がっていた (KI-21)
    const stage = setAfrStage('dev22');
    try {
      const { pos, probe } = gapMemory(0, t + 1);
      expect(probe(0, pos, t + 1, 'walk').blockedAt).toBeLessThan(2);
    } finally {
      Object.assign(AFR, stage);
    }
  });

  it('still stops at contact evidence and at cells whose passability is unknown (only the located surface evidence is left to the body width)', () => {
    const t = 8e6;
    const c = gapMemory(0, t);
    // 中心線の区画に接触の証拠 (触れた点は体の幅の外) があれば、区画で塞がる
    const j = c.sb.cellOf({ x: 1.1, z: 0.1 });
    c.raw.add('contact', j, t, 1);
    c.raw.extendBox(j, { x: 1.0, z: 0.45 });
    expect(c.probe(0, c.pos, t, 'walk').blockedAt).toBeLessThan(1.25);
    // 足元を見ていない (通れるか分からない) 区画の手前で止まる
    const u = gapMemory(0, t + 1, 1.0);
    expect(u.probe(0, u.pos, t + 1, 'walk').knownFree).toBeLessThan(1.6);
  });

  it('the other models do not change: af3 uses the plain cell judgement (assessCell without the located option)', () => {
    const t = 9e6;
    const { sb } = gapMemory(0, t);
    const cap = bodyCapabilities((sim({ scenarioId: 'empty-field', species: 'monkey' }).agents[0].brain as AfrBrain).profile, 'walk');
    const i = sb.cellOf({ x: 1.9, z: 0.1 });
    expect(assessCell(sb, i, t, cap).passability).toBe('blocked');
    expect(assessCell(sb, i, t, cap, (j) => sb.obstacleRange(j) !== null).passability).not.toBe('blocked');
  });

  it('a content-unknown cell next to a surface is predicted identifiable only when its sight line does not come in from the surface side', () => {
    const saved = AFR.keepViews;
    AFR.keepViews = true;
    try {
      const s = sim({ scenarioId: 'sight-detour', species: 'monkey' }, 5);
      const b = s.agents[0].brain as AfrBrain;
      const sb = b.space;
      let checked = 0;
      let last: unknown = null;
      const surfaceNext = (i: number, t: number) => {
        const q = sb.cellCenter(i);
        for (let dx = -1; dx <= 1; dx++)
          for (let dz = -1; dz <= 1; dz++) {
            const j = sb.cellOf({ x: q.x + dx * sb.cellSize, z: q.z + dz * sb.cellSize });
            if ((dx || dz) && j >= 0 && sb.evidence('surface', j, t) > 0.05) return true;
          }
        return false;
      };
      const content = (i: number, t: number) => ['floor', 'surface', 'contact', 'passed'].some((ch) => sb.evidence(ch as 'floor', i, t) > 0.05);
      for (let k = 0; k < 1200 && !s.done; k++) {
        s.step();
        const d = b.lastAf;
        const p = b.lastPercept;
        if (!d || d === last || !p) continue;
        last = d;
        const t = p.time;
        for (const c of d.candidates) {
          // 止まって見る・休む・向きを変えるは、今の位置から見る
          if (c.kind !== 'stand' && c.kind !== 'rest' && c.kind !== 'turn') continue;
          for (const i of c.afr?.views?.cells ?? []) {
            if (content(i, t) || !surfaceNext(i, t)) continue;
            const q = sb.cellCenter(i);
            const L = Math.hypot(q.x - p.pos.x, q.z - p.pos.z);
            let e = i;
            for (let dd = 0.05; dd < L && e === i; dd += 0.05) e = sb.cellOf({ x: q.x + ((p.pos.x - q.x) * dd) / L, z: q.z + ((p.pos.z - q.z) * dd) / L });
            if (e < 0 || e === i || e === sb.cellOf(p.pos)) continue;
            // 入ってくる側の区画は、面でも、面が続いているかもしれない中身の分からない区画でもない
            expect(sb.evidence('surface', e, t) > 0.05).toBe(false);
            expect(!content(e, t) && !b.isDetermined(e) && surfaceNext(e, t)).toBe(false);
            checked++;
          }
        }
      }
      expect(checked).toBeGreaterThan(0);
    } finally {
      AFR.keepViews = saved;
    }
  });
});

describe('(afr dev.24) reach expectation from attempted foods only, and the time until the meal for unseen-food information', () => {
  const sim = (cfg: Partial<ExperimentConfig>, trial = 1) => createSimulation({ ...DEFAULT_CONFIG, mindModel: 'afr', ...cfg } as ExperimentConfig, trial);

  it('setAfrStage("dev23") reproduces the dev.23 fingerprints', () => {
    const prev = setAfrStage('dev23');
    try {
      expect(sim({ scenarioId: 'sight-detour', species: 'monkey' }).runToEnd().fingerprint).toBe('990c0e2a-3600');
      expect(sim({ scenarioId: 'empty-field', species: 'monkey' }).runToEnd().fingerprint).toBe('9afc12de-2835');
      expect(sim({ scenarioId: 'open-field', species: 'cat' }).runToEnd().fingerprint).toBe('a8b5053d-3600');
    } finally {
      Object.assign(AFR, prev);
    }
  });

  it('(dev.24、entry) a surface in the own cell can block the sight line to the cell behind it: no endless turning against the low box (occluded-rooms, trial 1)', () => {
    // dev.23 の判定に KI-24 だけを足すと、低い箱に体を寄せた位置で、自分の区画の面の向こうの区画を識別できると予測し続け、
    // 向きを変えるを 118 回続けて選んだ。自分の区画も入る側として調べれば、予測と観察が一致し、繰り返さない
    const prev = setAfrStage('dev23');
    try {
      AFR.reachCount = 'attempted';
      AFR.behindSurface = 'entry';
      const s = sim({ scenarioId: 'occluded-rooms', species: 'monkey' });
      const b = s.agents[0].brain as AfrBrain;
      let last: unknown = null;
      let run = 0;
      let maxRun = 0;
      while (!s.done) {
        s.step();
        const d = b.lastAf;
        if (!d || d === last) continue;
        last = d;
        run = d.chosen.kind === 'turn' ? run + 1 : 0;
        maxRun = Math.max(maxRun, run);
      }
      expect(maxRun).toBeLessThanOrEqual(5);
    } finally {
      Object.assign(AFR, prev);
    }
  });

  it('(KI-24) finding a food does not lower the reach expectation; only attempts that ended unable to go on count as not reached', () => {
    const s = sim({ scenarioId: 'open-field', species: 'monkey' });
    const b = s.agents[0].brain as AfrBrain;
    let prev = b.findExperience();
    let prevRate = b.reachRate();
    let failEnds = 0;
    const seen = new Set<object>();
    let foundWithoutOutcome = 0;
    while (!s.done) {
      s.step();
      const x = b.findExperience();
      if (x.found > prev.found && x.reached === prev.reached && x.failed === prev.failed) {
        foundWithoutOutcome++;
        expect(b.reachRate()).toBe(prevRate);
      }
      for (const r of b.records) {
        if (!r.end || seen.has(r)) continue;
        seen.add(r);
        if (r.target && (r.end === 'infeasible' || r.end === 'edge' || (r.end === 'completed' && r.target.via === 'path'))) failEnds++;
      }
      expect(b.reachRate()).toBeCloseTo((AFR.reachPrior.reached + x.reached) / (AFR.reachPrior.found + x.reached + x.failed), 12);
      prev = x;
      prevRate = b.reachRate();
    }
    expect(foundWithoutOutcome).toBeGreaterThan(0);
    // 届かなかった食べ物は、身体的に進めなくなった・道筋の上で最後まで続けても食べられなかった行動の数を超えない (中断 better・event は数えない)
    expect(b.findExperience().failed).toBeLessThanOrEqual(failEnds);
    expect(b.findExperience().failed).toBeLessThan(b.findExperience().found - b.findExperience().reached + 1);
  });

  it('(KI-25) only the meal part (inst) waits for the travel time; the curiosity information keeps the action time', () => {
    const s = sim({ scenarioId: 'occluded-rooms', species: 'monkey' });
    const b = s.agents[0].brain as AfrBrain;
    let checked = 0;
    for (let i = 0; i < 600; i++) {
      s.step();
      for (const c of b.lastCandidates) {
        const d = c.afr!;
        if (!d.find || d.find.pFind <= 0 || d.cells === 0) continue;
        // 行く時間は、新しく見る区画への距離 (口が届くまで) を歩く時間で、0 より大きい
        expect(d.find.travel).toBeGreaterThan(0);
        const T = Math.max(d.T, 1e-3);
        const rel = d.instRel ?? { value: 0, travel: 0 };
        const withoutInst = (d.total - d.gains.inst) / T;
        // 好奇心の情報などの項は行動の時間だけで割り、inst の分だけが長い時間で割られる
        expect(c.value - withoutInst).toBeCloseTo(rel.value / (T + rel.travel) + (d.gains.inst - rel.value) / (T + d.find.travel!), 12);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
