/**
 * 研究用モデル afr の検証 (docs/DESIGN_AFR.md §8・§11)。観察だけで、モデルの値は変えない (感度の確認は AFR の値を一時的に変える)。
 * 使い方:
 *   npx tsx scripts/afr-review.ts compare <施設> [試行数=5]   モデルの比較 (サル型・ネコ型 × P0・P1 × afr・af3・c2b1・random)
 *   npx tsx scripts/afr-review.ts reasons <施設> [試行数=5]   afr の選んだ理由・止まった理由・終わり方・予測と結果
 *   npx tsx scripts/afr-review.ts sensitivity <施設> [試行数=3] 仮置きの値への依存 (サル型・P1)
 *   npx tsx scripts/afr-review.ts detail <施設> [試行数=5]      afr の行動ごとの確認 (認識と行動の矛盾・負担を伴う行動・項の支配・時間の経過)
 */
import { DEFAULT_CONFIG, createSimulation, runExperiment, type ExperimentConfig } from '../src/experiment/runner';
import { AFR, AFR_ENDS, AFR_STOPS, AfrBrain, type AfrSummary, type AfrTerm } from '../src/mind/afrBrain';
import { assessCell, bodyCapabilities } from '../src/mind/traversal';
import type { MindModel } from '../src/mind/mind';
import { PHYSIOLOGY_CONDITIONS } from '../src/species/profiles';

const [mode, scenarioId, nArg] = process.argv.slice(2);
const N = Number(nArg ?? (mode === 'sensitivity' ? 3 : 5));
const phys = (id: string) => ({ ...PHYSIOLOGY_CONDITIONS.find((x) => x.id === id)! });
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '—');

function run(cfg: Partial<ExperimentConfig>) {
  const t0 = performance.now();
  const r = runExperiment({ ...DEFAULT_CONFIG, scenarioId, trials: N, seed: 1, ...cfg });
  const steps = r.trials.reduce((s, t) => s + t.agents[0].survivalTime * 20, 0);
  return { agents: r.trials.map((t) => t.agents[0]), msPerStep: (performance.now() - t0) / steps };
}

function row(label: string, cfg: Partial<ExperimentConfig>) {
  const { agents: a, msPerStep } = run(cfg);
  const share = (k: 'rest' | 'move') =>
    mean(
      a.map((x) => {
        const t = x.af?.time;
        if (t) return (k === 'rest' ? t.rest : t.move + t.back) / x.survivalTime;
        const tb = x.timeShare;
        if (!tb) return NaN;
        return k === 'rest' ? tb.rest : tb.explore + tb.eat_visible + tb.recall_food + tb.forage_site + tb.follow_scent;
      }),
    );
  console.log(
    `| ${label} | ${a.filter((x) => x.survived).length}/${a.length} | ${f(mean(a.map((x) => x.survivalTime)), 0)} | ${f(mean(a.map((x) => x.foodEaten)))} | ${f(mean(a.map((x) => x.distance)))} | ${f(mean(a.map((x) => x.survey?.newCells ?? NaN)), 0)} | ${f(100 * share('move'), 0)}% | ${f(100 * share('rest'), 0)}% | ${f(mean(a.map((x) => x.survey?.turnRate ?? NaN)), 2)} | ${f(msPerStep, 2)} |`,
  );
  return a;
}

function afrRow(label: string, a: { afr?: AfrSummary; survivalTime: number }[]) {
  const s = a.map((x) => x.afr!).filter(Boolean);
  const sum = <K extends string>(g: (x: AfrSummary) => Record<K, number>, k: K) => s.reduce((t, x) => t + g(x)[k], 0);
  const reasons = (['info', 'eat', 'inst', 'rest', 'none'] as const).map((k) => `${k} ${sum((x) => x.reasons, k)}`).join(' / ');
  const stops = AFR_STOPS.map((k) => `${k} ${sum((x) => x.stops, k)}`).join(' / ');
  const ends = AFR_ENDS.map((k) => `${k} ${sum((x) => x.ends, k)}`).join(' / ');
  const pr = s.reduce((t, x) => t + x.predCells, 0);
  const re = s.reduce((t, x) => t + x.realCells, 0);
  const pd = s.reduce((t, x) => t + x.predDist, 0);
  const rd = s.reduce((t, x) => t + x.realDist, 0);
  console.log(
    `| ${label} | ${reasons} | ${stops} | ${ends} | ${f(re / pr, 2)} | ${f(rd / pd, 2)} | ${f(mean(s.map((x) => x.cellRatio.move)), 2)} / ${f(mean(s.map((x) => x.cellRatio.stand)), 2)} | ${f(mean(s.map((x) => x.energyScale)), 2)} | ${f(mean(s.map((x) => x.structureChanges)))} / ${f(mean(s.map((x) => x.foodGone)))} | ${f(mean(s.map((x) => x.meanT.move ?? NaN)), 1)} / ${f(mean(s.map((x) => x.meanT.rest ?? NaN)), 1)} |`,
  );
}

const MODELS: MindModel[] = ['afr', 'af3', 'c2b1', 'random'];
if (mode === 'compare') {
  console.log(`### ${scenarioId} (${N} 試行、シード 1〜)`);
  console.log('| 条件 | 180 秒まで | 生存時間 | 食べた数 | 移動距離 m | 新しく見た区画 | 移動の割合 | 休息の割合 | 旋回 rad/s | ms/ステップ |');
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const species of ['monkey', 'cat'] as const) for (const ph of ['P0', 'P1']) for (const m of MODELS) row(`${species} ${ph} ${m}`, { species, mindModel: m, physiology: phys(ph) });
} else if (mode === 'reasons') {
  console.log(`### ${scenarioId} afr (${N} 試行)`);
  console.log(
    '| 条件 | 選んだ主な理由 (回) | 止まる・休むの理由 (回) | 行動の終わり方 (回) | 分かった量 実際/予測 | 距離 実際/予測 | 補正 移動 / 止まって見る | エネルギー補正 | 構造の変化 / 食べ物の消失 | 平均の見込み時間 移動 / 休む (秒) |',
  );
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const species of ['monkey', 'cat'] as const) for (const ph of ['P0', 'P1']) afrRow(`${species} ${ph}`, run({ species, mindModel: 'afr', physiology: phys(ph) }).agents);
} else if (mode === 'sensitivity') {
  const variants: [string, () => void][] = [
    ['既定 (n=4, m=3, w=1)', () => {}],
    ['n=2, m=1', () => Object.assign(AFR, { n: 2, m: 1 })],
    ['n=6, m=5', () => Object.assign(AFR, { n: 6, m: 5 })],
    ['w 好奇心 ×2', () => (AFR.w = { energy: 1, fatigue: 1, curiosity: 2 })],
    ['w エネルギー ×2', () => (AFR.w = { energy: 2, fatigue: 1, curiosity: 1 })],
    ['好奇心の満たされ方 ×0.5', () => (AFR.curiosityScale = 0.5)],
    ['好奇心の満たされ方 ×2', () => (AFR.curiosityScale = 2)],
    ['食べ物を見つける事前の見込み 0', () => (AFR.foodFindPrior = { found: 0, cells: 400 })],
    ['食べ物を見つける事前の見込み ×4', () => (AFR.foodFindPrior = { found: 1, cells: 100 })],
    ['食べ物のエネルギーの事前の見込み 0.1', () => (AFR.foodGainPrior = 0.1)],
    ['食べ物のエネルギーの事前の見込み 0.4', () => (AFR.foodGainPrior = 0.4)],
    ['変わりやすさの事前の値 ×10', () => (AFR.volatilityPrior = { structure: { events: 1, time: 60 }, food: { events: 1, time: 12 } })],
    ['変わりやすさの事前の値 ×0.1', () => (AFR.volatilityPrior = { structure: { events: 1, time: 6000 }, food: { events: 1, time: 1200 } })],
    ['価値の基準: 行動全体 (時間あたりでない)', () => (AFR.valueBasis = 'total')],
    ['温度 ×0.5', () => (AFR.temperature = 0.05)],
    ['温度 ×2', () => (AFR.temperature = 0.2)],
  ];
  const saved = JSON.parse(JSON.stringify(AFR));
  console.log(`### ${scenarioId} afr サル型 P1 (${N} 試行)`);
  console.log('| 条件 | 180 秒まで | 生存時間 | 食べた数 | 移動距離 m | 新しく見た区画 | 移動の割合 | 休息の割合 | 旋回 rad/s | ms/ステップ |');
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  const rs: [string, { afr?: AfrSummary; survivalTime: number }[]][] = [];
  for (const [label, apply] of variants) {
    Object.assign(AFR, JSON.parse(JSON.stringify(saved)));
    apply();
    rs.push([label, row(label, { species: 'monkey', mindModel: 'afr', physiology: phys('P1') })]);
  }
  Object.assign(AFR, saved);
  console.log(
    '\n| 条件 | 選んだ主な理由 (回) | 止まる・休むの理由 (回) | 行動の終わり方 (回) | 分かった量 実際/予測 | 距離 実際/予測 | 補正 移動 / 止まって見る | エネルギー補正 | 構造の変化 / 食べ物の消失 | 平均の見込み時間 移動 / 休む (秒) |',
  );
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const [label, a] of rs) afrRow(label, a);
}

if (mode === 'detail') {
  console.log(`### ${scenarioId} afr の行動ごとの確認 (${N} 試行)`);
  console.log(
    '| 条件 | 移動中に 0.5m 先が「判断できない・通れない」と認識していたステップ (端に近づく途中を含む) | 実際に入った区画が直前の信念で「判断できない・通れない」だった割合 | 負担を伴う移動を選んだ回数 (主な理由: 好奇心 / 食べる / 空腹のための情報) | 1 つの項が正の見込みの 90% 以上を占めた選択 | 30 秒ごとの移動の割合 | 30 秒ごとの好奇心 / エネルギーの不足 | 30 秒ごとの止まる・休むの理由 (理由なし/見込みなし/評価で負け) |',
  );
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const species of ['monkey', 'cat'] as const)
    for (const ph of ['P0', 'P1']) {
      let moving = 0;
      let contra = 0;
      let crossings = 0;
      let entered = 0;
      const burden: Record<string, number> = { info: 0, eat: 0, inst: 0 };
      let sel = 0;
      let dominated = 0;
      const bins = Array.from({ length: 6 }, () => ({ t: 0, move: 0, c: 0, e: 0, stop: [0, 0, 0] }));
      for (let k = 0; k < N; k++) {
        const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'afr', physiology: phys(ph) }, 1 + k);
        const b = sim.agents[0].brain as AfrBrain;
        const cap = bodyCapabilities(b.profile, 'walk');
        let last: unknown = null;
        while (!sim.done) {
          const prev = b.lastPercept;
          sim.step();
          const p = b.lastPercept!;
          // 実際に入った区画が、直前の時点の信念で「判断できない・通れない」だったか
          if (prev) {
            const ci = b.space.cellOf(p.pos);
            if (ci >= 0 && ci !== b.space.cellOf(prev.pos)) {
              crossings++;
              const pa = assessCell(b.space, ci, prev.time, cap).passability;
              if (pa === 'unknown' || pa === 'blocked') entered++;
            }
          }
          const a = b.afAction;
          const bin = bins[Math.min(5, Math.floor(p.time / 30))];
          bin.t += p.dt;
          const n = b.needs();
          bin.c += n.curiosity * p.dt;
          bin.e += n.energy * p.dt;
          if (a && (a.kind === 'move' || a.kind === 'back') && Math.abs(p.speed ?? 0) > 0.2) {
            bin.move += p.dt;
            moving++;
            const dir = a.kind === 'back' ? p.heading + Math.PI : a.direction;
            const i = b.space.cellOf({ x: p.pos.x + Math.cos(dir) * 0.5, z: p.pos.z + Math.sin(dir) * 0.5 });
            if (i >= 0 && i !== b.space.cellOf(p.pos)) {
              const pa = assessCell(b.space, i, p.time, cap).passability;
              if (pa === 'unknown' || pa === 'blocked') contra++;
            }
          }
          const d = b.lastAf;
          if (d && d !== last) {
            last = d;
            sel++;
            const det = d.chosen.afr!;
            const pos = (['rest', 'info', 'eat', 'inst'] as AfrTerm[]).map((t) => Math.max(0, det.gains[t]));
            const tot = pos.reduce((x, y) => x + y, 0);
            if (tot > 0 && Math.max(...pos) >= 0.9 * tot) dominated++;
            const r = b.records.at(-1)!;
            if ((d.chosen.kind === 'move' || d.chosen.kind === 'back') && det.gains.cost < 0 && det.total > 0 && r.reason in burden) burden[r.reason]++;
            if (r.stop) bin.stop[AFR_STOPS.indexOf(r.stop)]++;
          }
        }
      }
      console.log(
        `| ${species} ${ph} | ${f((100 * contra) / Math.max(1, moving), 1)}% (${contra}/${moving}) | ${f((100 * entered) / Math.max(1, crossings), 1)}% (${entered}/${crossings}) | ${burden.info} / ${burden.eat} / ${burden.inst} | ${f((100 * dominated) / Math.max(1, sel), 0)}% | ${bins.map((x) => (x.t ? f((100 * x.move) / x.t, 0) : '—')).join(' ')} | ${bins.map((x) => (x.t ? `${f(x.c / x.t, 2)}/${f(x.e / x.t, 2)}` : '—')).join(' ')} | ${bins.map((x) => x.stop.join('/')).join(' ')} |`,
      );
    }
}
