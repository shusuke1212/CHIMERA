/**
 * 研究用モデル afr の検証 (docs/DESIGN_AFR.md §8・§11)。観察だけで、モデルの値は変えない (感度の確認は AFR の値を一時的に変える)。
 * 使い方:
 *   npx tsx scripts/afr-review.ts compare <施設> [試行数=5]   モデルの比較 (サル型・ネコ型 × P0・P1 × afr・af3・c2b1・random)
 *   npx tsx scripts/afr-review.ts reasons <施設> [試行数=5]   afr の選んだ理由・止まった理由・終わり方・予測と結果
 *   npx tsx scripts/afr-review.ts sensitivity <施設> [試行数=3] 仮置きの値への依存 (サル型・P1)
 *   npx tsx scripts/afr-review.ts detail <施設> [試行数=5]      afr の行動ごとの確認 (認識と行動の矛盾・負担を伴う行動・項の支配・時間の経過)
 *   (dev.16、§14)
 *   npx tsx scripts/afr-review.ts stages <施設> [試行数=5]      修正の段階の比較 (v1 = dev.15 / A = 情報の予測だけ / B = 発見の見込みだけ / C = 両方)
 *   npx tsx scripts/afr-review.ts info <施設> [試行数=3]        情報の予測の検証: 予測した区画が実際に足元の見える区画か (観察者が真の世界で確かめる)、死角とした区画、予測と結果
 *   npx tsx scripts/afr-review.ts wall - -                      情報の予測の検証: 1 枚の中くらいの壁の前 (微小な移動 / 壁の端を越える移動)
 *   npx tsx scripts/afr-review.ts timeline <施設> [シード=1]    発見の見込みの時系列 (空腹・エネルギー・疲労・存在の見込み・発見の見込み・経験・行動と理由)
 *   npx tsx scripts/afr-review.ts load <施設> [試行数=3]        処理負荷の内訳と、候補の評価が選択にどれだけ関わったか (単独で実行する)
 *   npx tsx scripts/afr-review.ts stall <施設> [試行数=2]       移動の命令中に動けていない時間 (運動の失敗が信念に返らない問題、§14.8)
 *   (dev.17、§15)
 *   npx tsx scripts/afr-review.ts body <施設> [試行数=5]        身体の感覚 (進めないと感じたこと) の比較: v1 = dev.16 / held = dev.17
 *   npx tsx scripts/afr-review.ts reach <施設> [試行数=5]       移動の予測 (体の幅) の比較: v1 = dev.17 / body = dev.18 (接触・壁沿い・隙間の通過は観察者の値)
 *   npx tsx scripts/afr-review.ts stage2 <施設> [試行数=5]      段階 2 の比較: dev18 (比較基準) / dev20 (施設に依存しない空間の記憶・進めなかった経験を障害物にしない)
 *   npx tsx scripts/afr-review.ts stage3 <施設> [試行数=5]      段階 3 の比較: dev18 / dev20 / dev21 (情報の予測と実際の視線・観察の整合)
 *   npx tsx scripts/afr-review.ts gaze <施設> [試行数=5]        行動の種類ごとの実際の視線 (dev20 / dev21)
 *   npx tsx scripts/afr-review.ts behind <施設> <種>              (dev.22 の確認) 面に隣り合う中身の分からない区画を識別できないとする条件が、視線の向きに関係なく除外する区画の量
 *   npx tsx scripts/afr-review.ts dev23 <施設> [試行数=5]       (dev.23) dev22 / ki20 / ki21 / dev23 の修正ごとの比較 (選択・向きを変えるの連続・止まり・反射・接触・負荷)
 *   npx tsx scripts/afr-review.ts gap - -                       (段階 4) 狭い隙間: 予測した進める距離と実際に身体を動かした結果・矛盾の数
 * 環境変数 AFR_BODY=v1|held で、他のモードの身体の感覚の方式を選べる (既定 held = dev.17)。AFR_REACH=v1|body|located で移動の予測の方式 (既定は AFR の既定)、AFR_BEHIND で面の隣の区画の予測の方式
 * 環境変数 AFR_STAGE=v1|A|B|C で、compare・reasons・detail などの afr の段階を選べる (既定 C = dev.16)
 */
import { DEFAULT_CONFIG, createSimulation, runExperiment, type ExperimentConfig } from '../src/experiment/runner';
import { AfBrain } from '../src/mind/afBrain';
import { AFR, AFR_ENDS, AFR_STOPS, AfrBrain, setAfrStage, type AfrStage, type AfrSummary, type AfrTerm } from '../src/mind/afrBrain';
import { assessCell, bodyCapabilities } from '../src/mind/traversal';
import type { MindModel } from '../src/mind/mind';
import { PHYSIOLOGY_CONDITIONS } from '../src/species/profiles';
import { wrapAngle } from '../src/core/math';

const [mode, scenarioId, nArg] = process.argv.slice(2);
/** 修正の段階 (§14.4): [情報の予測, 発見の見込み] */
const STAGES = { v1: ['v1', 'v1'], A: ['sightline', 'v1'], B: ['v1', 'searched'], C: ['sightline', 'searched'] } as const;
type Stage = keyof typeof STAGES;
function setStage(st: Stage): void {
  AFR.infoModel = STAGES[st][0];
  AFR.findModel = STAGES[st][1];
}
setStage((process.env.AFR_STAGE as Stage | undefined) ?? 'C');
AFR.bodySense = (process.env.AFR_BODY as 'v1' | 'held' | undefined) ?? 'held';
if (process.env.AFR_REACH) AFR.reachModel = process.env.AFR_REACH as 'v1' | 'body' | 'located';
if (process.env.AFR_BEHIND) AFR.behindSurface = process.env.AFR_BEHIND as typeof AFR.behindSurface;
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

// ---------- (dev.16) 修正の段階の比較と、情報の予測・発見の見込みの検証 (docs/DESIGN_AFR.md §14) ----------

if (mode === 'stages') {
  console.log(`### ${scenarioId} afr の修正の段階 (${N} 試行、シード 1〜)`);
  console.log('| 条件 | 180 秒まで | 生存時間 | 食べた数 | 移動距離 m | 新しく見た区画 | 移動の割合 | 休息の割合 | 旋回 rad/s | ms/ステップ |');
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  const keep: [string, { afr?: AfrSummary; survivalTime: number }[]][] = [];
  for (const species of ['monkey', 'cat'] as const)
    for (const ph of ['P0', 'P1'])
      for (const st of Object.keys(STAGES) as Stage[]) {
        setStage(st);
        keep.push([`${species} ${ph} ${st}`, row(`${species} ${ph} ${st}`, { species, mindModel: 'afr', physiology: phys(ph) })]);
      }
  console.log(
    '\n| 条件 | 選んだ主な理由 (回) | 止まる・休むの理由 (回) | 行動の終わり方 (回) | 分かった量 実際/予測 | 距離 実際/予測 | 補正 移動 / 止まって見る | エネルギー補正 | 構造の変化 / 食べ物の消失 | 平均の見込み時間 移動 / 休む (秒) |',
  );
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const [label, a] of keep) afrRow(label, a);
}

/** 観察者による確認 (真の世界を使うのはここだけで、個体には渡さない): 見る位置のどれかから、区画の中心の地面近くが 6m 以内で見えるか */
function trulyVisible(sim: ReturnType<typeof createSimulation>, b: AfrBrain, points: { x: number; z: number }[], i: number): boolean {
  const q = b.space.cellCenter(i);
  return points.some((pt) => Math.hypot(q.x - pt.x, q.z - pt.z) <= AFR.floorRange && sim.world.visibleFrom(pt, b.profile.senses.eyeHeight, q));
}

if (mode === 'info') {
  const n = Number(nArg ?? 3);
  console.log(`### ${scenarioId} 情報の予測の検証 (サル型 P0、${n} 試行。v1 = dev.15、A = 面の高さと目の高さから足元への視線を予測)`);
  console.log(
    '| 段階 | 状況 | 候補 (成り立つ移動) | 予測した区画 / 候補 | うち実際に足元が見える | 死角とした区画 / 候補 | うち実際に見えない | 選んだ移動で予測した区画のうち、終わるまでに判断できた割合 (最後まで / 途中で変えた・成り立たなくなった) |',
  );
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- |');
  AFR.keepViews = true;
  for (const st of ['v1', 'A'] as Stage[]) {
    setStage(st);
    const acc: Record<string, { n: number; pred: number; vis: number; sh: number; inv: number; cp: number; ch: number; ip: number; ih: number }> = {};
    for (let k = 1; k <= n; k++) {
      const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species: 'monkey', mindModel: 'afr' }, k);
      const b = sim.agents[0].brain as AfrBrain;
      let last: unknown = null;
      const cat = new Map<object, { label: string; cells: number[] }>();
      const done = new Set<object>();
      while (!sim.done) {
        sim.step();
        const d = b.lastAf;
        const p = b.lastPercept!;
        // 終わった記録の予測と結果 (状況ごと)
        for (const r of b.records) {
          if (!r.real || done.has(r) || !cat.has(r)) continue;
          done.add(r);
          const c = cat.get(r)!;
          const a = acc[c.label];
          const hit = c.cells.filter((i) => b.isDetermined(i)).length;
          if (r.end === 'completed' || r.end === 'edge' || r.end === 'ate') {
            a.cp += c.cells.length;
            a.ch += hit;
          } else {
            a.ip += c.cells.length;
            a.ih += hit;
          }
        }
        if (!d || d === last) continue;
        last = d;
        const near = b.space.cellsWithin(p.pos, 1.5).some((i) => b.space.evidence('surface', i, p.time) > 0.3 && b.space.surfaceHeight[i] < 50);
        const label = (L: number) => `${near ? '面の近く' : '開けた所'}・${L < 0.3 ? '微小な移動 (0.3m 未満)' : '0.3m 以上の移動'}`;
        for (const c of d.candidates) {
          if (c.kind !== 'move' || !c.feasibility) continue;
          const det = c.afr!;
          const v = det.views;
          if (!v) continue;
          const a = (acc[label(det.L)] ??= { n: 0, pred: 0, vis: 0, sh: 0, inv: 0, cp: 0, ch: 0, ip: 0, ih: 0 });
          a.n++;
          for (const i of v.cells) {
            a.pred++;
            if (trulyVisible(sim, b, v.points, i)) a.vis++;
          }
          for (const i of v.shadow) {
            a.sh++;
            if (!trulyVisible(sim, b, v.points, i)) a.inv++;
          }
        }
        const ch = b.records.at(-1);
        const cv = ch ? b.lastDetail.get(ch.key)?.views : undefined;
        if (ch && ch.kind === 'move' && cv && !cat.has(ch)) cat.set(ch, { label: label(ch.pred.L), cells: cv.cells });
      }
    }
    for (const [k, a] of Object.entries(acc).sort())
      console.log(
        `| ${st} | ${k} | ${a.n} | ${f(a.pred / a.n)} | ${f((100 * a.vis) / Math.max(1, a.pred), 0)}% | ${f(a.sh / a.n)} | ${a.sh ? f((100 * a.inv) / a.sh, 0) + '%' : '—'} | ${a.cp ? f((100 * a.ch) / a.cp, 0) + '%' : '—'} (${a.cp}) / ${a.ip ? f((100 * a.ih) / a.ip, 0) + '%' : '—'} (${a.ip}) |`,
      );
  }
  AFR.keepViews = false;
}

if (mode === 'wall') {
  // 1 枚の中くらいの壁 (高さ 0.5m、長さ 6m) と、その向こうの食べ物。サル型 (目 0.8m) は壁越しに遠くの地面と食べ物が見えるが、壁のすぐ裏の地面は見えない
  const scenario = {
    id: 'afr-wall-check',
    name: '検証用の壁',
    purpose: '(afr の検証用) 情報の予測',
    duration: 30,
    world: {
      width: 20,
      depth: 20,
      obstacles: [{ minX: -0.2, maxX: 0.2, minZ: -3, maxZ: 3, height: 0.5 }],
      landmarks: [],
      food: { count: 1, energy: 25, respawnDelay: 999, patches: [{ center: { x: -2.6, z: 0 }, radius: 0.05 }] },
    },
  };
  const behind = (b: AfrBrain, i: number) => {
    const c = b.space.cellCenter(i);
    return c.x < -0.2 && c.x > -4 && Math.abs(c.z) < 3;
  };
  AFR.keepViews = true;
  for (const [title, spawn, stop] of [
    ['壁の正面 (壁から 0.7m、1 秒後の評価)', { pos: { x: 0.9, z: 0 }, heading: Math.PI }, (b: AfrBrain) => (b.lastPercept?.time ?? 0) >= 1],
    [
      '壁の端の近く (端を越えて進める移動が候補に入った最初の評価)',
      { pos: { x: 0.9, z: 2.0 }, heading: Math.PI },
      (b: AfrBrain) => [...b.lastDetail].some(([k, d]) => k.startsWith('m') && d.views && d.views.points.at(-1)!.z > 3.4 && d.views.points.at(-1)!.x < 1.2),
    ],
  ] as const) {
    console.log(`\n### ${title}`);
    console.log('| 段階 | 候補 | 進む距離 m | 終点 | 予測した区画 (実際に足元が見える) | 壁の裏の予測 (実際に見える) | 壁の裏の未判断の区画のうち、この行動で実際に見える数 | 予測の根拠: 見通せる区画を通して / 中身の分からない区画の手前 / 死角で数えない |');
    console.log('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const st of ['v1', 'A'] as Stage[]) {
      setStage(st);
      const sim = createSimulation({ ...DEFAULT_CONFIG, scenario: { ...scenario, spawn }, scenarioId: scenario.id, species: 'monkey', mindModel: 'afr' }, 1);
      const b = sim.agents[0].brain as AfrBrain;
      let last: unknown = null;
      while (!sim.done) {
        sim.step();
        if (b.lastAf === last) continue;
        last = b.lastAf;
        if (stop(b)) break;
      }
      const und: number[] = [];
      for (let i = 0; i < b.space.size; i++) if (behind(b, i) && !b.isDetermined(i)) und.push(i);
      for (const [key, d] of b.lastDetail) {
        if (!key.startsWith('m') || d.L === 0 || !d.views || key.endsWith('r')) continue;
        const v = d.views;
        const vis = (i: number) => trulyVisible(sim, b, v.points, i);
        const bh = v.cells.filter((i) => behind(b, i));
        const end = v.points.at(-1)!;
        console.log(
          `| ${st} | ${key} | ${f(d.L, 2)} | ${f(end.x)}, ${f(end.z)} | ${d.cells} (${v.cells.filter(vis).length}) | ${bh.length} (${bh.filter(vis).length}) | ${und.filter(vis).length} | ${st !== 'v1' && d.basis ? `${d.basis.clear} / ${d.basis.frontier} / ${d.basis.shadow}` : '—'} |`,
        );
      }
    }
  }
  AFR.keepViews = false;
}

if (mode === 'timeline') {
  const seed = Number(nArg ?? 1);
  for (const ph of ['P0', 'P1']) {
    for (const st of ['v1', 'C'] as Stage[]) {
      setStage(st);
      const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species: 'monkey', mindModel: 'afr', physiology: phys(ph) }, seed);
      const b = sim.agents[0].brain as AfrBrain;
      console.log(`\n### ${scenarioId} サル型 ${ph} 段階 ${st} (試行 #${seed})`);
      console.log(
        '| 時刻 s | エネルギー | 空腹 (不足) | 疲労 | 好奇心 | 存在の見込み (1m² あたり) | 経験: 識別できる条件で見た区画 / 確認できなかった区画 / 見つけた / 届いた | 届く見込み | 選んだ行動 | 主な理由 | その行動の発見の見込み (新しく見る区画) | 食べたときの改善 (動機) | この間の出来事 |',
      );
      console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
      let next = 0;
      const events: string[] = [];
      let prevFound = 0;
      let prevAte = 0;
      let prevLambda = b.foodFindRate();
      while (!sim.done) {
        sim.step();
        const p = b.lastPercept!;
        const x = b.findExperience();
        if (x.found > prevFound) events.push(`食べ物を見つけた (${x.found - prevFound})`);
        if (b.afrSummary().ate > prevAte) events.push('食べた');
        prevFound = x.found;
        prevAte = b.afrSummary().ate;
        if (p.time + 1e-9 < next && !sim.done) continue;
        next += 10;
        const lambda = b.foodFindRate();
        const r = b.records.at(-1);
        const det = r ? b.lastAf?.chosen.afr : undefined;
        const n = b.needs();
        const chg = lambda < prevLambda * 0.98 ? '存在の見込みが下がった' : lambda > prevLambda * 1.02 ? '存在の見込みが上がった' : '';
        prevLambda = lambda;
        const area = b.space.cellSize * b.space.cellSize;
        console.log(
          `| ${f(p.time, 0)} | ${f(p.energy01, 2)} | ${f(n.energy, 2)} | ${f(n.fatigue, 2)} | ${f(n.curiosity, 2)} | ${(lambda / area).toExponential(1)} | ${st === 'v1' ? `(判断した区画 ${x.determined})` : x.searched} / ${x.unconfirmed} / ${x.found} / ${x.reached} | ${f(b.reachRate(), 2)} | ${r ? `${r.kind} ${r.key}` : '—'} | ${r?.reason ?? '—'} | ${det?.find ? `${f(det.find.pFind, 3)} (${f(det.find.n, 0)})` : st === 'v1' && det ? `(${det.cells})` : '—'} | ${det?.find ? f(det.find.stake * 1000, 1) + '/1000' : '—'} | ${[...events, chg].filter(Boolean).join('、')} |`,
        );
        events.length = 0;
      }
    }
  }
}

if (mode === 'load') {
  // 処理負荷の内訳と、候補の評価が行動の選択にどれだけ関わったか (§14.9)。並列で動かすと時間が伸びるので、単独で実行する
  const n = Number(nArg ?? 3);
  const proto = AfrBrain.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const timers: Record<string, number> = { decide: 0, perceive: 0, evaluateAfr: 0, probe: 0 };
  const orig: Record<string, (...a: unknown[]) => unknown> = {};
  for (const k of Object.keys(timers)) {
    orig[k] = proto[k];
    proto[k] = function (this: unknown, ...a: unknown[]) {
      const t0 = performance.now();
      const r = orig[k].apply(this, a);
      timers[k] += performance.now() - t0;
      return r;
    };
  }
  console.log(`### ${scenarioId} afr サル型 P0 (${n} 試行) の処理負荷と候補の関わり`);
  let steps = 0;
  let total = 0;
  let evals = 0;
  let sels = 0;
  let changes = 0;
  const top: number[] = [0, 0, 0, 0];
  let massTop5 = 0;
  let over1 = 0;
  let feasible = 0;
  const kinds: Record<string, number> = {};
  for (let k = 1; k <= n; k++) {
    const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species: 'monkey', mindModel: 'afr' }, k);
    const b = sim.agents[0].brain as AfrBrain;
    let last: unknown = null;
    const t0 = performance.now();
    while (!sim.done) {
      sim.step();
      steps++;
      const d = b.lastAf;
      if (!d || d === last) continue;
      last = d;
      sels++;
      if (d.reason !== 'start') changes++;
      const pool = d.candidates.filter((c) => c.prob > 0).sort((x, y) => y.prob - x.prob);
      feasible += pool.length;
      const rank = pool.findIndex((c) => c.key === d.chosen.key);
      top[rank === 0 ? 0 : rank < 3 ? 1 : rank < 10 ? 2 : 3]++;
      massTop5 += pool.slice(0, 5).reduce((s, c) => s + c.prob, 0);
      over1 += pool.filter((c) => c.prob > 0.01).length;
      kinds[d.chosen.kind] = (kinds[d.chosen.kind] ?? 0) + 1;
    }
    total += performance.now() - t0;
    evals += b.summary().evaluations;
  }
  for (const k of Object.keys(timers)) proto[k] = orig[k];
  const ms = (x: number) => f(x / steps, 3);
  console.log('| 項目 | 値 |');
  console.log('| --- | --- |');
  console.log(`| 1 ステップの時間 (シミュレーション全体) | ${ms(total)} ms |`);
  console.log(`| うち afr の判断 (decide) | ${ms(timers.decide)} ms |`);
  console.log(`| 　知覚と記憶の更新 (perceive。証拠・判断できた区画・発見の経験) | ${ms(timers.perceive)} ms |`);
  console.log(`| 　候補の評価 (evaluateAfr。53 候補の見え方・食べる見込み・内部状態の見込み) | ${ms(timers.evaluateAfr)} ms (うち通れる範囲の探索 ${ms(timers.probe)} ms) |`);
  console.log(`| 候補の評価の回数 / 1 秒あたり | ${evals} / ${f(evals / (steps * 0.05), 1)} 回 |`);
  console.log(`| 行動を選んだ回数 (評価のうち選び直しに至った割合) | ${sels} (${f((100 * sels) / evals, 0)}%) |`);
  console.log(`| 選べる候補 (成り立つ候補) の平均の数 | ${f(feasible / sels, 1)} |`);
  console.log(`| 選ばれやすさが 1% を超える候補の平均の数 | ${f(over1 / sels, 1)} |`);
  console.log(`| 上位 5 候補の選ばれやすさの合計 (平均) | ${f((100 * massTop5) / sels, 0)}% |`);
  console.log(`| 選んだ候補の順位: 1 位 / 2〜3 位 / 4〜10 位 / 11 位以下 | ${top.map((x) => f((100 * x) / sels, 0) + '%').join(' / ')} |`);
  console.log(`| 選んだ行動の種類 | ${Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join(' / ')} |`);
}

if (mode === 'stall') {
  // 移動の命令中に速さ 0.05 m/s 未満が 2 秒以上続いた時間の割合 (§14.8)。観察者の値で、個体には渡さない
  const n = Number(nArg ?? 2);
  console.log(`### ${scenarioId} 移動の命令中に動けていない時間 (サル型・ネコ型 × P0・P1 × ${n} 試行)`);
  console.log('| 段階 | 2 秒以上動けていない時間の割合 | 10 秒以上続いた回数 |');
  console.log('| --- | --- | --- |');
  for (const st of Object.keys(STAGES) as Stage[]) {
    setStage(st);
    let stuck = 0;
    let total = 0;
    let loops = 0;
    for (const species of ['monkey', 'cat'] as const)
      for (const ph of ['P0', 'P1'])
        for (let k = 1; k <= n; k++) {
          const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'afr', physiology: phys(ph) } as ExperimentConfig, k);
          const b = sim.agents[0].brain as AfrBrain;
          let run = 0;
          while (!sim.done) {
            sim.step();
            const p = b.lastPercept!;
            const a = b.afAction;
            total += p.dt;
            if (a && (a.kind === 'move' || a.kind === 'back') && Math.abs(p.speed ?? 0) < 0.05) {
              run += p.dt;
              if (run > 2) stuck += p.dt;
              if (Math.abs(run - 10) < p.dt / 2) loops++;
            } else run = 0;
          }
        }
    console.log(`| ${st} | ${f((100 * stuck) / total, 1)}% | ${loops} |`);
  }
}

if (mode === 'body') {
  // (dev.17、§15) 身体の感覚の比較。同じ施設・シード・初期条件で、dev.16 (v1) と dev.17 (held) を比べる。速さ・反射の値は観察者のもので、個体には渡さない
  console.log(`### ${scenarioId} 身体の感覚の比較 (${N} 試行、シード 1〜。v1 = dev.16、held = dev.17)`);
  console.log(
    '| 条件 | 移動の命令中に速さ 0 が 2 秒以上続いた時間 (秒/試行) | 最長の継続 (秒) | 同じ移動の連続の選び直し (成り立たない終わりの直後に同じ移動、回/試行) | 3 回以上続けて同じ移動を選んだ回数 | 命令の速さと実際の速さの差 (向きが合っている移動、平均 m/s) | 反射が速さを抑えたステップの割合 | 成り立たない終わりの直後: その移動の価値 選んだ時 → 直後 / 実現可能のまま | 新しく見た区画 | 食べた数 | 消費エネルギー | 生存時間 | 休む: 回/試行・平均の長さ・時間の割合 | 止まって見る: 回/試行・平均の長さ・時間の割合 | 進めないと感じた回数 (うち視覚で位置が分かった) |',
  );
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const species of ['monkey', 'cat'] as const)
    for (const ph of ['P0', 'P1'])
      for (const bs of ['v1', 'held'] as const) {
        AFR.bodySense = bs;
        const acc = { zero: 0, longest: 0, same: 0, triple: 0, gap: 0, gapN: 0, lim: 0, cmd: 0, vSel: 0, vAfter: 0, vN: 0, feas: 0, cells: 0, ate: 0, spent: 0, surv: 0, rest: [0, 0], stand: [0, 0], restT: 0, standT: 0, held: 0, seen: 0 };
        for (let k = 1; k <= N; k++) {
          const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'afr', physiology: phys(ph) } as ExperimentConfig, k);
          const ag = sim.agents[0] as unknown as { brain: AfrBrain; body: { reflexLimited: boolean; speed: number }; survey: { summary(): { newCells: number } }; energyUse: { spent: number }; stats: { foodEaten: number } };
          const b = ag.brain;
          let run = 0;
          let last: unknown = null;
          let streak = 0;
          const selVal = new Map<string, number>();
          while (!sim.done) {
            sim.step();
            const p = b.lastPercept!;
            const a = b.afAction;
            if (a && (a.kind === 'move' || a.kind === 'back')) {
              acc.cmd++;
              if (ag.body.reflexLimited) acc.lim++;
              if (Math.abs(p.speed ?? 0) < 0.05) {
                run += p.dt;
                if (run > 2) acc.zero += p.dt;
                acc.longest = Math.max(acc.longest, run);
              } else run = 0;
              const dir = a.kind === 'back' ? p.heading : a.direction;
              if (Math.abs(wrapAngle(dir - p.heading)) < 0.05) {
                acc.gap += Math.max(0, Math.abs(a.speed) - Math.abs(p.speed ?? 0));
                acc.gapN++;
              }
            } else run = 0;
            if (a?.kind === 'rest') acc.restT += p.dt;
            if (a?.kind === 'stand') acc.standT += p.dt;
            const d = b.lastAf;
            if (!d || d === last) continue;
            last = d;
            if (d.reason === 'infeasible' && d.from) {
              const prev = d.candidates.find((c) => c.key === d.from);
              if (prev && selVal.has(d.from)) {
                acc.vSel += selVal.get(d.from)!;
                acc.vAfter += prev.value;
                acc.vN++;
                if (prev.feasibility > 0) acc.feas++;
              }
              if (d.chosen.key === d.from) acc.same++;
            }
            streak = d.from && d.chosen.key === d.from ? streak + 1 : 0;
            if (streak === 2) acc.triple++;
            selVal.set(d.chosen.key, d.chosen.value);
            if (d.chosen.kind === 'rest') acc.rest[0]++;
            if (d.chosen.kind === 'stand') acc.stand[0]++;
          }
          const m = sim.finalize().agents[0];
          acc.cells += ag.survey.summary().newCells;
          acc.ate += ag.stats.foodEaten;
          acc.spent += ag.energyUse.spent;
          acc.surv += m.survivalTime;
          const sm = b.afrSummary();
          acc.held += sm.held;
          acc.seen += sm.heldSeen;
        }
        const per = (x: number, d = 1) => f(x / N, d);
        console.log(
          `| ${species} ${ph} ${bs} | ${per(acc.zero)} | ${f(acc.longest)} | ${per(acc.same)} | ${per(acc.triple)} | ${f(acc.gap / acc.gapN, 3)} | ${f((100 * acc.lim) / acc.cmd, 1)}% | ${f(acc.vSel / acc.vN, 3)} → ${f(acc.vAfter / acc.vN, 3)} / ${acc.feas}/${acc.vN} | ${per(acc.cells, 0)} | ${per(acc.ate)} | ${per(acc.spent)} | ${per(acc.surv, 0)} | ${per(acc.rest[0])}・${f(acc.restT / Math.max(1, acc.rest[0]))} 秒・${f((100 * acc.restT) / acc.surv, 0)}% | ${per(acc.stand[0])}・${f(acc.standT / Math.max(1, acc.stand[0]))} 秒・${f((100 * acc.standT) / acc.surv, 0)}% | ${per(acc.held)} (${per(acc.seen)}) |`,
        );
      }
  AFR.bodySense = 'held';
}

if (mode === 'reach' || mode === 'stage2') {
  // (dev.18、§16) 移動の予測の比較。同じ施設・シード・初期条件で、dev.17 (v1 = 体の中心線の上だけを調べる) と dev.18 (body = 体の幅を考慮) を比べる。
  // 接触・反射・壁沿い・隙間の通過は観察者が真の世界で測る値で、個体には渡さない
  const gaps = scenarioId === 'gap-room' ? ([[-10, 2.0], [-5, 1.2], [0, 0.8], [5, 0.65], [10, 0.5]] as const) : null;
  // (dev.20) stage2: dev.18 (比較基準) と dev.20 (施設に依存しない空間の記憶・進めなかった経験を障害物にしない) を同じ指標で比べる
  const s2 = mode === 'stage2';
  const variants: { label: string; set: () => void }[] = s2
    ? [
        { label: 'dev18', set: () => setAfrStage('dev18') },
        { label: 'dev20', set: () => setAfrStage('dev20') },
      ]
    : [
        { label: 'v1', set: () => (AFR.reachModel = 'v1') },
        { label: 'body', set: () => (AFR.reachModel = 'body') },
      ];
  const saved = setAfrStage('dev20');
  Object.assign(AFR, saved);
  console.log(s2 ? `### ${scenarioId} 段階 2 の比較 (${N} 試行、シード 1〜。dev18 = 比較基準、dev20)` : `### ${scenarioId} 移動の予測の比較 (${N} 試行、シード 1〜。v1 = dev.17、body = dev.18)`);
  console.log(
    '| 条件 | 運動として終わった移動 (他の行動に移ったものを除く): 予測の距離 → 実際 (m、平均) | その中で予測の半分に届かなかった割合 | 移動の終わり: 成り立たない・確かな範囲の端 (割合) | 反射が速さを抑えたステップの割合 | 接触の始まり (回/試行): 正面・斜め・横後ろ | 進めないと感じた回数 | 速さ 0 が 2 秒以上続いた時間 (秒/試行) | 壁沿いに動いた時間の割合 | 新しく見た区画 | 食べた数 | 消費エネルギー | 生存時間 | 休む: 回・時間の割合 | 止まって見る: 回・時間の割合 |' +
      (gaps ? ' 隙間の通過 (幅 2.0/1.2/0.8/0.65/0.5m、回/試行) |' : '') +
      (s2 ? ' 外壁の面を記録した区画 (施設の外側 0.5m 以内) | 進めなかった経験だけの区画 | 空間の記憶 (MB) |' : ''),
  );
  console.log(`| ${Array(15 + (gaps ? 1 : 0) + (s2 ? 3 : 0)).fill('---').join(' | ')} |`);
  for (const species of ['monkey', 'cat'] as const)
    for (const vr of variants) {
      vr.set();
      const rm = vr.label;
      let outer = 0;
      let stallOnly = 0;
      let mem = 0;
      const acc = { pL: 0, rL: 0, nMove: 0, nDone: 0, short: 0, inf: 0, edge: 0, lim: 0, cmd: 0, front: 0, obl: 0, side: 0, held: 0, zero: 0, wall: 0, movingT: 0, cells: 0, ate: 0, spent: 0, surv: 0, rest: 0, stand: 0, restT: 0, standT: 0, gap: gaps ? gaps.map(() => 0) : [] };
      for (let k = 1; k <= N; k++) {
        const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'afr' } as ExperimentConfig, k);
        const ag = sim.agents[0] as unknown as { brain: AfrBrain; body: { reflexLimited: boolean }; survey: { summary(): { newCells: number } }; energyUse: { spent: number }; stats: { foodEaten: number } };
        const w = sim.world as unknown as { firstSurface(o: { x: number; z: number }, a: number, d: number): { distance: number } };
        const b = ag.brain;
        const r = b.profile.body.radius;
        const counted = new WeakSet<object>();
        let touching = false;
        let run = 0;
        let prev: { x: number; z: number } | null = null;
        let lastAf: unknown = null;
        while (!sim.done) {
          sim.step();
          const p = b.lastPercept!;
          const a = b.afAction;
          const moving = a && (a.kind === 'move' || a.kind === 'back');
          if (moving) {
            acc.cmd++;
            if (ag.body.reflexLimited) acc.lim++;
            if (Math.abs(p.speed ?? 0) < 0.05) {
              run += p.dt;
              if (run > 2) acc.zero += p.dt;
            } else run = 0;
          } else run = 0;
          if (Math.abs(p.speed ?? 0) > 0.3) {
            acc.movingT += p.dt;
            const side = Math.min(w.firstSurface(p.pos, p.heading + Math.PI / 2, r + 0.6).distance, w.firstSurface(p.pos, p.heading - Math.PI / 2, r + 0.6).distance);
            if (side < r + 0.6 - 1e-6) acc.wall += p.dt;
          }
          const c = !!p.touch?.contact;
          if (c && !touching && p.touch!.bearing !== null) {
            const br = Math.abs(p.touch!.bearing);
            if (br < Math.PI / 6) acc.front++;
            else if (br < Math.PI / 2) acc.obl++;
            else acc.side++;
          }
          touching = c;
          if (a?.kind === 'rest') acc.restT += p.dt;
          if (a?.kind === 'stand') acc.standT += p.dt;
          const d = b.lastAf;
          if (d && d !== lastAf) {
            lastAf = d;
            if (d.chosen.kind === 'rest') acc.rest++;
            if (d.chosen.kind === 'stand') acc.stand++;
          }
          for (const rec of b.records.slice(-3)) {
            if (!rec.real || !rec.end || counted.has(rec) || rec.kind !== 'move') continue;
            counted.add(rec);
            acc.nMove++;
            if (rec.end === 'infeasible') acc.inf++;
            if (rec.end === 'edge') acc.edge++;
            // 予測と結果は、他の行動に移った (better・event・ate) のではなく、運動として終わった移動だけで比べる
            if (rec.end === 'better' || rec.end === 'event' || rec.end === 'ate') continue;
            acc.nDone++;
            acc.pL += rec.pred.L;
            acc.rL += rec.real.L;
            if (rec.real.L < 0.5 * rec.pred.L) acc.short++;
          }
          if (gaps && prev && (prev.z - 2) * (p.pos.z - 2) < 0) {
            const x = prev.x + ((p.pos.x - prev.x) * (2 - prev.z)) / (p.pos.z - prev.z);
            const g = gaps.findIndex(([cx, gw]) => Math.abs(x - cx) <= gw / 2 + 0.05);
            if (g >= 0) acc.gap[g]++;
          }
          prev = { ...p.pos };
        }
        const m = sim.finalize().agents[0];
        acc.cells += ag.survey.summary().newCells;
        acc.ate += ag.stats.foodEaten;
        acc.spent += ag.energyUse.spent;
        acc.surv += m.survivalTime;
        acc.held += b.afrSummary().held;
        if (s2) {
          // 観察者の値: 施設の外側 0.5m 以内の区画 (外壁の面の証拠が置かれる所) と、進めなかった証拠だけがある区画
          const sb = b.space;
          const W = (sim.world as unknown as { cfg: { width: number; depth: number } }).cfg;
          const t = sim.time;
          for (let i = 0; i < sb.size; i++) {
            if (!sb.touched(i)) continue;
            const c = sb.cellCenter(i);
            const ox = Math.abs(c.x) - W.width / 2;
            const oz = Math.abs(c.z) - W.depth / 2;
            if (Math.max(ox, oz) > 0 && Math.max(ox, oz) <= 0.5 && sb.evidence('surface', i, t) > 0.3) outer++;
            if (sb.evidence('stall', i, t) > 0.05 && sb.evidence('surface', i, t) < 0.05 && sb.evidence('contact', i, t) < 0.05) stallOnly++;
          }
          mem = b.memoryBytes().total;
        }
      }
      const per = (x: number, d = 1) => f(x / N, d);
      const pc = (x: number, n: number) => `${f((100 * x) / Math.max(1, n), 0)}%`;
      console.log(
        `| ${species} ${rm} | ${f(acc.pL / acc.nDone, 2)} → ${f(acc.rL / acc.nDone, 2)} (${per(acc.nDone)} 回/試行) | ${pc(acc.short, acc.nDone)} | ${pc(acc.inf, acc.nMove)}・${pc(acc.edge, acc.nMove)} | ${f((100 * acc.lim) / acc.cmd, 1)}% | ${per(acc.front)}・${per(acc.obl)}・${per(acc.side)} | ${per(acc.held)} | ${per(acc.zero)} | ${pc(acc.wall, acc.movingT)} | ${per(acc.cells, 0)} | ${per(acc.ate)} | ${per(acc.spent)} | ${per(acc.surv, 0)} | ${per(acc.rest)}・${pc(acc.restT, acc.surv)} | ${per(acc.stand)}・${pc(acc.standT, acc.surv)} |` +
          (gaps ? ` ${acc.gap.map((x) => per(x)).join('/')} |` : '') +
          (s2 ? ` ${per(outer, 0)} | ${per(stallOnly, 1)} | ${f(mem / 1048576, 2)} |` : ''),
      );
    }
  Object.assign(AFR, saved);
}

if (mode === 'stage3') {
  // (dev.21、§18) 情報の予測と、実際の視線・観察の整合。dev18 (比較基準) / dev20 / dev21 を同じ施設・シード・初期条件で比べる。
  // 予測した区画のうち行動の終わりまでに判断できた割合は観察者の集計 (個体の記憶の値を読むだけ)
  // 環境変数 AFR_STAGES で比べる段階を選べる (既定 dev18,dev20,dev21)
  const variants = (process.env.AFR_STAGES ?? 'dev18,dev20,dev21').split(',') as AfrStage[];
  const saved = setAfrStage('dev21');
  AFR.keepViews = true;
  console.log(`### ${scenarioId} 段階 3 の比較 (${N} 試行、シード 1〜。${variants.join(' / ')})`);
  console.log(
    '| 条件 | 実際に分かった区画 ÷ 予測 (移動・後退 / 止まって見る・向きを変える・休む) | 予測した区画のうち終わりまでに判断できた割合 (移動 / 止まって見る等) | 予測した区画のうち、行動の間に実際の視野 (頭の向き ± 視野角の半分、6m 以内) に入った割合 (移動 / 止まって見る等) | 同じ割合を最後まで行った行動だけで (移動 / 止まって見る・向きを変える / 休む、回/試行) | 選んだ回数 (移動 / 止まって見る / 向きを変える / 休む、回/試行) | 時間の割合 (移動 / 止まって見る / 休む) | 移動 1 回の見込みの時間 (秒) | 視線の切り替え (回/分) | 新しく見た区画 | 移動距離 m | 旋回 rad/s | 食べた数 | 生存時間 |',
  );
  console.log(`| ${Array(14).fill('---').join(' | ')} |`);
  for (const species of ['monkey', 'cat'] as const)
    for (const st of variants) {
      setAfrStage(st);
      AFR.keepViews = true;
      const grp: Record<string, { l: number; n: number; k: number }> = {};
      const acc = { pm: 0, rm: 0, ps: 0, rs: 0, hm: 0, nm: 0, hs: 0, ns: 0, lm: 0, ls: 0, cm: 0, cnm: 0, cs: 0, cns: 0, km: 0, ks: 0, move: 0, stand: 0, turn: 0, rest: 0, tm: 0, ts: 0, tr: 0, T: 0, nT: 0, sw: 0, cells: 0, dist: 0, turnRate: 0, ate: 0, surv: 0 };
      for (let k = 1; k <= N; k++) {
        const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'afr' } as ExperimentConfig, k);
        const b = sim.agents[0].brain as AfrBrain;
        const chosen = new Map<object, number[]>();
        const done = new WeakSet<object>();
        const looked = new Map<object, Set<number>>();
        const fovHalf = (b.profile.senses.fovDeg * Math.PI) / 360;
        while (!sim.done) {
          sim.step();
          const p = b.lastPercept!;
          const a = b.afAction;
          if (a?.kind === 'move' || a?.kind === 'back') acc.tm += p.dt;
          if (a?.kind === 'stand' || a?.kind === 'turn') acc.ts += p.dt;
          if (a?.kind === 'rest') acc.tr += p.dt;
          const ch = b.records.at(-1);
          // 観察者の集計: 予測した区画が、実際の視線の向きの視野に入ったか
          if (ch && chosen.has(ch) && !ch.end) {
            const g = p.heading + (p.head ?? 0);
            const seen = looked.get(ch)!;
            for (const i of chosen.get(ch)!) {
              if (seen.has(i)) continue;
              const q = b.space.cellCenter(i);
              const d = Math.hypot(q.x - p.pos.x, q.z - p.pos.z);
              if (d <= AFR.floorRange && Math.abs(wrapAngle(Math.atan2(q.z - p.pos.z, q.x - p.pos.x) - g)) <= fovHalf) seen.add(i);
            }
          }
          if (ch && !chosen.has(ch)) {
            looked.set(ch, new Set());
            chosen.set(ch, b.lastDetail.get(ch.key)?.views?.cells ?? []);
            acc[ch.kind === 'back' ? 'move' : (ch.kind as 'move' | 'stand' | 'turn' | 'rest')]++;
            if (ch.kind === 'move') {
              acc.T += ch.pred.T;
              acc.nT++;
            }
          }
          for (const r of b.records.slice(-3)) {
            if (!r.real || !r.end || done.has(r) || !chosen.has(r)) continue;
            done.add(r);
            const mv = r.kind === 'move' || r.kind === 'back';
            const frac = r.pred.T > 0 ? Math.min(1, r.real.T / r.pred.T) : 1;
            const pc = (r.pred.cells + r.pred.recheck) * frac;
            const cells = chosen.get(r)!;
            const hit = cells.filter((i) => b.isDetermined(i)).length;
            const full = r.end === 'completed' || r.end === 'edge';
            if (full) {
              const g = (grp[mv ? 'move' : r.kind === 'rest' ? 'rest' : 'stand'] ??= { l: 0, n: 0, k: 0 });
              g.l += looked.get(r)!.size;
              g.n += cells.length;
              g.k++;
            }
            if (mv) {
              acc.pm += pc;
              acc.rm += r.real.cells;
              acc.hm += hit;
              acc.lm += looked.get(r)!.size;
              acc.nm += cells.length;
            } else {
              acc.ps += pc;
              acc.rs += r.real.cells;
              acc.hs += hit;
              acc.ls += looked.get(r)!.size;
              acc.ns += cells.length;
            }
          }
        }
        const m = sim.finalize().agents[0];
        acc.sw += b.attention!.switches / (m.survivalTime / 60);
        acc.cells += m.survey?.newCells ?? 0;
        acc.dist += m.distance;
        acc.turnRate += m.survey?.turnRate ?? 0;
        acc.ate += m.foodEaten;
        acc.surv += m.survivalTime;
      }
      const per = (x: number, d = 1) => f(x / N, d);
      const pc = (x: number, n: number) => `${f((100 * x) / Math.max(1e-9, n), 0)}%`;
      console.log(
        `| ${species} ${st} | ${f(acc.rm / acc.pm, 2)} / ${f(acc.rs / acc.ps, 2)} | ${pc(acc.hm, acc.nm)} / ${pc(acc.hs, acc.ns)} | ${pc(acc.lm, acc.nm)} / ${pc(acc.ls, acc.ns)} | ${(['move', 'stand', 'rest'] as const).map((k) => (grp[k] ? `${pc(grp[k].l, grp[k].n)} (${per(grp[k].k)})` : '—')).join(' / ')} | ${per(acc.move)} / ${per(acc.stand)} / ${per(acc.turn)} / ${per(acc.rest)} | ${pc(acc.tm, acc.surv)} / ${pc(acc.ts, acc.surv)} / ${pc(acc.tr, acc.surv)} | ${f(acc.T / acc.nT, 2)} | ${per(acc.sw)} | ${per(acc.cells, 0)} | ${per(acc.dist)} | ${per(acc.turnRate, 2)} | ${per(acc.ate)} | ${per(acc.surv, 0)} |`,
      );
    }
  AFR.keepViews = false;
  Object.assign(AFR, saved);
}

if (mode === 'gaze') {
  // (dev.21、§18.4) 行動の種類ごとの実際の視線: 頭の角度、行動の向き (向きを変えるは変えた先) と視線のずれ、視線の切り替え、
  // 注意の情報の項 (好奇心 × 不確かさの最大) と切り替えに必要な差 (ATTENTION.switchMargin) の比較。観察者の集計
  console.log(`### ${scenarioId} 行動の種類ごとの視線 (${N} 試行、シード 1〜。${process.env.AFR_STAGES ?? 'dev20,dev21'})`);
  console.log('| 条件 | 行動 | ステップ/試行 | 頭の角度 (平均の絶対値) | 行動の向きと視線のずれ | 視線の切り替え (回/分) | 好奇心 | 注意の不確かさ (方向の最大) | 情報の項 (好奇心 × 不確かさの最大) |');
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  const saved = setAfrStage('dev21');
  const deg = (x: number) => `${f((x * 180) / Math.PI, 0)}°`;
  for (const species of ['monkey', 'cat'] as const)
    for (const st of (process.env.AFR_STAGES ?? 'dev20,dev21').split(',') as AfrStage[]) {
      setAfrStage(st);
      const acc: Record<string, { n: number; head: number; off: number; sw: number; cur: number; u: number; info: number }> = {};
      for (let k = 1; k <= N; k++) {
        const s = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'afr' } as ExperimentConfig, k);
        const b = s.agents[0].brain as AfrBrain;
        let lastSw = 0;
        while (!s.done) {
          s.step();
          const a = b.afAction;
          const p = b.lastPercept!;
          const at = b.attention!;
          if (!a) continue;
          const x = (acc[a.kind] ??= { n: 0, head: 0, off: 0, sw: 0, cur: 0, u: 0, info: 0 });
          const um = Math.max(0, ...at.last.map((c) => c.uncertainty));
          x.n++;
          x.head += Math.abs(p.head ?? 0);
          x.off += Math.abs(wrapAngle(p.heading + (p.head ?? 0) - a.direction));
          x.sw += at.switches - lastSw;
          x.cur += b.drives.curiosity;
          x.u += um;
          x.info += b.drives.curiosity * um;
          lastSw = at.switches;
        }
      }
      for (const k of ['move', 'back', 'turn', 'stand', 'rest']) {
        const x = acc[k];
        if (!x) continue;
        console.log(`| ${species} ${st} | ${k} | ${f(x.n / N, 0)} | ${deg(x.head / x.n)} | ${deg(x.off / x.n)} | ${f((x.sw / x.n) * 1200)} | ${f(x.cur / x.n, 2)} | ${f(x.u / x.n, 3)} | ${f(x.info / x.n, 3)} |`);
      }
    }
  Object.assign(AFR, saved);
}

if (mode === 'gap') {
  // (段階 4、検証のみ) 狭い隙間: 予測した進める距離と、実際に身体を動かした結果を比べる (施設は追加しない。検証用の世界をこの中で作る)
  // 1 枚の高い壁 (x = ±0.2、高さ 1.5m) の z = 0 に幅 w の隙間。壁から D = 2m の所から、壁の法線と角度 θ の向きで隙間の中心へ向かう
  //  - 隙間の中心は区画 (0.5m) の境界の上 (z = 0) と区画の中 (z = 0.25) の 2 通り (afr の記憶の格子は世界座標の 0.5m の倍数に揃う)
  //  - 物理: 体 (半径 r) が真っ直ぐ通れるか = w cosθ − 厚さ sinθ ≥ 2r (真の世界の幾何。観察者の値)
  //  - 証拠: 個体の知覚 (今見えている面の点) と記憶 (区画の中で知覚した障害物の点の範囲) のうち、進む線の横 r 以内にある点の有無
  //  - 予測: afr の確かに進める距離 (probe。中心線の区画の評価 + 体の幅)。見えている場合 = 今の知覚と記憶、記憶だけ = 今の知覚を使わない (同じ位置から)
  //  - 結果: 同じ向きへ歩く命令を出し続けたとき、通れたか・触れたか・反射が速さを制限したか
  const T = 0.4;
  const D = 2;
  const widths = (r: number) => [2.0, 1.2, 2 * r + 0.1, 2 * r + 0.02, 2 * r - 0.05, 0.5];
  console.log(`### 狭い隙間 (段階 4)。予測は afr の reachModel = ${AFR.reachModel}。`);
  console.log('1 秒その場で見てから評価し、その後同じ向きへ歩かせる');
  console.log('| 種 | 幅 m | 角度 | 隙間の中心 | 物理的に真っ直ぐ通れる | 見え方 | 証拠: 進む線の横 r 以内の点 (最小の横のずれ m) | 予測: 中心線の区画の評価で塞がる距離 m | 予測: 体の幅で触れる距離 m | 予測: 確かに進める距離 m (通過に要る距離) | 予測の判定 | 結果: 通れた / 触れた / 反射 | 矛盾 |');
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  const tally = { c1: 0, c1calc: 0, c2calc: 0, c2cautious: 0, n: 0 };
  // 同じ身体・知覚条件・障害物との位置関係で、隙間の中心が区画の境界か区画の中かだけが違う 2 つの評価の判定
  const byAlign = new Map<string, string[]>();
  for (const species of ['monkey', 'cat'] as const) {
    for (const deg of [0, 20, 40]) {
      const th = (deg * Math.PI) / 180;
      for (const zc of [0, 0.25])
      for (const w of widths(species === 'monkey' ? 0.35 : 0.3)) {
        const half = w / 2;
        const pos0 = { x: T / 2 + D, z: zc + (T / 2 + D) * Math.tan(th) };
        const dir = Math.atan2(zc - pos0.z, -pos0.x);
        const scenario = {
          id: 'afr-gap-check',
          name: '検証用の隙間',
          purpose: '(afr の検証用) 狭い隙間',
          duration: 40,
          world: {
            width: 16,
            depth: 16,
            obstacles: [
              { minX: -T / 2, maxX: T / 2, minZ: -8, maxZ: zc - half, height: 1.5 },
              { minX: -T / 2, maxX: T / 2, minZ: zc + half, maxZ: 8, height: 1.5 },
            ],
            landmarks: [],
            food: { count: 0, energy: 0, respawnDelay: 0 },
          },
          spawn: { pos: pos0, heading: dir },
        };
        const sim = createSimulation({ ...DEFAULT_CONFIG, scenario, scenarioId: scenario.id, species, mindModel: 'afr' }, 1);
        const ag = sim.agents[0];
        const b = ag.brain as AfrBrain;
        const r = b.profile.body.radius;
        // 1 秒その場で見る (体は動かさない。頭は注意に任せる)
        while ((b.lastPercept?.time ?? 0) < 1) {
          sim.step();
          ag.body.pos = { ...pos0 };
          ag.body.heading = dir;
          ag.body.speed = 0;
        }
        const p = b.lastPercept!;
        const through = (D + T + r) / Math.cos(th);
        const phys = w * Math.cos(th) - T * Math.sin(th) >= 2 * r;
        // 証拠: afr の体の幅の予測と同じ点の集合 (今見えている面の点 + 今見えていない区画のうち通過不能とする強さの証拠のある区画の点の範囲の周)
        const evid = (from: { x: number; z: number }) => {
          const ux = Math.cos(dir);
          const uz = Math.sin(dir);
          const bb = b as unknown as { bodyViewAt: (t: number, f: unknown) => { points: { x: number; z: number }[]; covered: Set<number>; obstacle: Map<number, boolean> }; obstacleCell: (j: number, t: number, m: Map<number, boolean>) => boolean };
          const bv = bb.bodyViewAt(p.time, from);
          const pts = [...bv.points];
          for (let i = 0; i < b.space.size; i++) {
            if (bv.covered.has(i) || !bb.obstacleCell(i, p.time, bv.obstacle)) continue;
            const bx = b.space.obstacleRange(i);
            if (!bx) continue;
            for (let k = 0; k <= 10; k++) {
              const x = bx.minX + ((bx.maxX - bx.minX) * k) / 10;
              const z = bx.minZ + ((bx.maxZ - bx.minZ) * k) / 10;
              pts.push({ x, z: bx.minZ }, { x, z: bx.maxZ }, { x: bx.minX, z }, { x: bx.maxX, z });
            }
          }
          let minLat = Infinity;
          for (const q of pts) {
            const along = (q.x - from.x) * ux + (q.z - from.z) * uz;
            if (along <= 0 || along > through + 0.5) continue;
            minLat = Math.min(minLat, Math.abs((q.x - from.x) * uz - (q.z - from.z) * ux));
          }
          return minLat;
        };
        const rows: [string, { knownFree: number; blockedAt: number }, number, number, number][] = [];
        const probe = (from: { x: number; z: number }) => (b as unknown as { probe: (a: number, f: unknown, t: number, m: string) => { knownFree: number; blockedAt: number } }).probe(dir, from, p.time, 'walk');
        const baseProbe = AfBrain.prototype['probe' as keyof AfBrain] as unknown as (this: AfrBrain, a: number, f: unknown, t: number, m: string) => { blockedAt: number; knownFree: number };
        for (const [label, from] of [
          ['見えている', p.pos],
          ['記憶だけ', { x: p.pos.x + 1e-7, z: p.pos.z }],
        ] as const) {
          const pr = probe(from);
          const cell = baseProbe.call(b, dir, from, p.time, 'walk');
          const bf = b.bodyFree(dir, from, p.time, cell.knownFree);
          rows.push([label, pr, cell.blockedAt, bf, evid(from)]);
        }
        // 実際に歩かせる (同じ向き・歩く速さ。身体と反射は通常どおり)
        b.decide = () => ({ kind: 'move', direction: dir, speed: b.profile.body.walkSpeed, gait: 'walk', look: dir });
        let passed = false;
        let touched = false;
        let reflex = false;
        const tEnd = p.time + through / b.profile.body.walkSpeed + 4;
        while (!sim.done && (b.lastPercept?.time ?? 0) < tEnd) {
          sim.step();
          touched ||= ag.body.contactAngle !== null;
          reflex ||= ag.body.reflexLimited;
          if (ag.body.pos.x < -T / 2 - r) {
            passed = true;
            break;
          }
        }
        for (const [label, pr, cellBlock, bf, minLat] of rows) {
          const verdict = pr.blockedAt < through ? '塞がる' : pr.knownFree >= through ? '通れる' : '分からない (その先の証拠なし)';
          let c = '';
          if (verdict === '通れる' && !passed) {
            c = minLat < r ? '矛盾 1 (計算: 体の幅に入る証拠があるのに通れる)' : '矛盾 1 (証拠に体の幅に入る点が無い)';
            if (minLat < r) tally.c1calc++;
            else tally.c1++;
          } else if (verdict === '塞がる' && phys) {
            if (minLat >= r) {
              c = '矛盾 2 (計算: 証拠は体の幅の外なのに塞がる)';
              tally.c2calc++;
            } else {
              c = '慎重 (証拠が体の幅に入る)';
              tally.c2cautious++;
            }
          }
          tally.n++;
          const key = `${species}|${w}|${deg}|${label}`;
          byAlign.set(key, [...(byAlign.get(key) ?? []), verdict]);
          console.log(
            `| ${species === 'monkey' ? 'サル' : 'ネコ'} | ${f(w, 2)} | ${deg}° | ${zc ? '区画の中' : '区画の境界'} | ${phys ? '○' : '×'} | ${label} | ${Number.isFinite(minLat) ? (minLat < r ? `あり (${f(minLat, 2)})` : `なし (${f(minLat, 2)})`) : 'なし'} | ${Number.isFinite(cellBlock) ? f(cellBlock, 2) : '—'} | ${Number.isFinite(bf) ? f(bf, 2) : '—'} | ${f(pr.knownFree, 2)} (${f(through, 2)}) | ${verdict} | ${passed ? '○' : '×'} / ${touched ? '○' : '×'} / ${reflex ? '○' : '×'} | ${c} |`,
          );
        }
      }
    }
  }
  const differ = [...byAlign].filter(([, v]) => v.length === 2 && v[0] !== v[1]);
  console.log(`\n区画の境界の位置だけで判定が変わった組: ${differ.length} / ${byAlign.size}${differ.length ? ' (' + differ.map(([k, v]) => `${k}: 境界 ${v[0]} / 中 ${v[1]}`).join('、') + ')' : ''}`);
  console.log(`\n矛盾 1 (証拠なし): ${tally.c1} / 矛盾 1 (計算): ${tally.c1calc} / 矛盾 2 (計算): ${tally.c2calc} / 慎重な判断: ${tally.c2cautious} (評価 ${tally.n})`);
}

if (mode === 'behind') {
  // (dev.22 の確認) behindSurface 'continued' の条件 (面の証拠も中身の証拠も無く、判断できていない区画で、8 方向の隣に面の証拠がある) に当てはまる区画を、
  // 判断のたびに今の位置から数える。観察者が真の世界で、今の位置から足元が実際に見えるか・視線が隣の面の区画を通るかを調べる
  console.log('| 施設 | 種 | 判断 | 6m 以内の判断できていない区画 / 判断 | 条件に当てはまる区画 / 判断 (割合) | うち視線が隣の面の区画を通らない | その中で実際に足元が見える | 視線が面の区画を通る中で実際に見える | 当てはまった区画 (延べでなく) | どこかの判断の位置から実際に見えた | 面の区画を通らずに見えた | 試行の終わりに判断できた | (dev.23 の条件) 除外する区画 / 判断 | その中で実際に足元が見える | 除外された区画 (重複なし) のうち、除外された位置から実際に見えたことがある |');
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  const N = 5;
  const tot = { ent: 0, entVis: 0, uniqEnt: 0, uniqEntVisEver: 0, dec: 0, und: 0, S: 0, Sopen: 0, Svis: 0, SopenVis: 0, SbetweenVis: 0, uniq: 0, uniqVisEver: 0, uniqOpenEver: 0, uniqDet: 0, uniqDetNoVisOpen: 0 };
  for (let k = 1; k <= N; k++) {
    const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species: nArg as 'monkey', mindModel: 'afr' }, k);
    const b = sim.agents[0].brain as AfrBrain;
    const sb = b.space;
    const E = b.profile.senses.eyeHeight;
    let last: unknown = null;
    const seen = new Map<number, { vis: boolean; open: boolean; ent: boolean; entVis: boolean }>();
    while (!sim.done) {
      sim.step();
      if (b.lastAf === last) continue;
      last = b.lastAf;
      const p = b.lastPercept!;
      const t = p.time;
      const pos = p.pos;
      tot.dec++;
      const ev = (k: string, i: number) => sb.evidence(k as 'floor', i, t) > 0.05;
      for (const i of sb.cellsWithin(pos, AFR.floorRange)) {
        if (b.isDetermined(i) || ev('surface', i)) continue;
        const c = sb.cellCenter(i);
        if (Math.hypot(c.x - pos.x, c.z - pos.z) > AFR.floorRange || sb.cellOf(pos) === i) continue;
        tot.und++;
        if (ev('floor', i) || ev('contact', i) || ev('passed', i)) continue;
        const nb: number[] = [];
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
          if (!dx && !dz) continue;
          const j = sb.cellOf({ x: c.x + dx * sb.cellSize, z: c.z + dz * sb.cellSize });
          if (j >= 0 && ev('surface', j)) nb.push(j);
        }
        if (!nb.length) continue;
        tot.S++;
        // 視線 (今の位置から区画の中心) が、隣の面の区画を通ってから届くか
        const L = Math.hypot(c.x - pos.x, c.z - pos.z);
        let between = false;
        for (let d = 0; d < L; d += 0.05) {
          const j = sb.cellOf({ x: pos.x + ((c.x - pos.x) * d) / L, z: pos.z + ((c.z - pos.z) * d) / L });
          if (nb.includes(j)) { between = true; break; }
        }
        const vis = sim.world.visibleFrom(pos, E, c, AFR.groundSightHeight);
        if (!between) { tot.Sopen++; if (vis) tot.SopenVis++; } else if (vis) tot.SbetweenVis++;
        if (vis) tot.Svis++;
      // (dev.23) 新しい条件: 足元への視線がこの区画に入る直前の区画が、面か、面が続いているかもしれない区画のときだけ除外する
      const cont = (e: number) => {
        if (ev('surface', e) || b.isDetermined(e) || ev('floor', e) || ev('contact', e) || ev('passed', e)) return false;
        const ce = sb.cellCenter(e);
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
          if (!dx && !dz) continue;
          const q = sb.cellOf({ x: ce.x + dx * sb.cellSize, z: ce.z + dz * sb.cellSize });
          if (q >= 0 && ev('surface', q)) return true;
        }
        return false;
      };
      let entered = false;
      for (let d = 0.05; d < L; d += 0.05) {
        const e = sb.cellOf({ x: c.x + ((pos.x - c.x) * d) / L, z: c.z + ((pos.z - c.z) * d) / L });
        if (e === i) continue;
        entered = e >= 0 && e !== sb.cellOf(pos) && (ev('surface', e) || cont(e));
        break;
      }
      if (entered) {
        tot.ent++;
        if (vis) tot.entVis++;
      }
        const s = seen.get(i) ?? { vis: false, open: false, ent: false, entVis: false };
        s.vis ||= vis; s.open ||= !between && vis; s.ent ||= entered; s.entVis ||= entered && vis;
        seen.set(i, s);
      }
    }
    for (const [i, s] of seen) {
      tot.uniq++;
      if (s.vis) tot.uniqVisEver++;
      if (s.open) tot.uniqOpenEver++;
    if (s.ent) tot.uniqEnt++;
    if (s.entVis) tot.uniqEntVisEver++;
      if (b.isDetermined(i)) tot.uniqDet++;
    }
  }
  const pc = (a: number, b: number) => `${((100 * a) / Math.max(1, b)).toFixed(0)}%`;
  console.log(`| ${scenarioId} | ${nArg} | ${tot.dec} | ${(tot.und / tot.dec).toFixed(1)} | ${(tot.S / tot.dec).toFixed(1)} (${pc(tot.S, tot.und)}) | ${pc(tot.Sopen, tot.S)} | ${pc(tot.SopenVis, tot.Sopen)} | ${pc(tot.SbetweenVis, tot.S - tot.Sopen)} | ${tot.uniq} | ${pc(tot.uniqVisEver, tot.uniq)} | ${pc(tot.uniqOpenEver, tot.uniq)} | ${pc(tot.uniqDet, tot.uniq)} | ${(tot.ent / tot.dec).toFixed(1)} (${pc(tot.ent, tot.und)}) | ${pc(tot.entVis, tot.ent)} | ${pc(tot.uniqEntVisEver, tot.uniqEnt)} |`);
}

/** (dev.23) 段階の名前に加えて、dev.22 に一方の修正だけを入れた条件 (修正ごとの影響を分ける) */
function setVariant(v: string): void {
  if (v === 'ki20') {
    setAfrStage('dev22');
    AFR.behindSurface = 'sightline';
  } else if (v === 'ki21') {
    setAfrStage('dev22');
    AFR.reachModel = 'located';
  } else if (v === 'entry' || v === 'ki24' || v === 'ki25' || v === 'entry+ki24' || v === 'entry+ki25') {
    // (dev.24) dev.23 に、自分の区画の面の判定 (entry)・KI-24・KI-25 を 1 つずつ足す
    setAfrStage('dev23');
    if (v.includes('entry')) AFR.behindSurface = 'entry';
    if (v.includes('ki24')) AFR.reachCount = 'attempted';
    if (v.includes('ki25')) AFR.instTime = 'travel';
  } else setAfrStage(v as AfrStage);
}
// (dev.24) AFR_VARIANT=dev23|ki24|ki25|dev24 などで、全体の設定を変えて各モードを動かす
if (process.env.AFR_VARIANT) setVariant(process.env.AFR_VARIANT);

if (mode === 'dev23') {
  // (dev.23、§21) dev22 / ki20 (面の隣の区画の視線の判断だけ) / ki21 (面の位置と体の幅だけ) / dev23 (両方) を同じ施設・シード・初期条件で比べる。
  // 接触・反射・速さは観察者の値 (身体の状態を読むだけ)
  const variants = (process.env.AFR_VARIANTS ?? 'dev22,ki20,ki21,dev23').split(',');
  const saved = setAfrStage('dev23');
  console.log(`### ${scenarioId} dev.23 の修正ごとの比較 (${N} 試行、シード 1〜、P0)`);
  console.log('| 種 | 条件 | 選んだ回数 (移動 / 止まって見る / 向きを変える / 休む、回/試行) | 向きを変えるの連続 (最長、回) | 移動の命令中に速さ 0 が 2 秒以上 (秒/試行) | 反射が速さを抑えた (移動の命令の時間の割合) | 接触の始まり (回/試行) | 予測の距離 → 実際 (移動、m) | 新しく見た区画 | 移動距離 m | 食べた数 | 生存時間 | ms/ステップ |');
  console.log(`| ${Array(13).fill('---').join(' | ')} |`);
  for (const species of ['monkey', 'cat'] as const)
    for (const v of variants) {
      setVariant(v);
      const acc = { move: 0, stand: 0, turn: 0, rest: 0, runMax: 0, stop: 0, moveT: 0, reflexT: 0, contact: 0, pd: 0, rd: 0, nd: 0, cells: 0, dist: 0, ate: 0, surv: 0, ms: 0, steps: 0 };
      for (let k = 1; k <= N; k++) {
        const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'afr' } as ExperimentConfig, k);
        const ag = sim.agents[0];
        const b = ag.brain as AfrBrain;
        const seen = new WeakSet<object>();
        const ended = new WeakSet<object>();
        let run = 0;
        let still = 0;
        let touching = false;
        const t0 = performance.now();
        while (!sim.done) {
          sim.step();
          acc.steps++;
          const p = b.lastPercept!;
          const r = b.records.at(-1);
          if (r && !seen.has(r)) {
            seen.add(r);
            const kind = r.kind === 'back' ? 'move' : (r.kind as 'move' | 'stand' | 'turn' | 'rest');
            acc[kind]++;
            run = r.kind === 'turn' ? run + 1 : 0;
            acc.runMax = Math.max(acc.runMax, run);
          }
          for (const q of b.records.slice(-3)) {
            if (!q.end || !q.real || ended.has(q) || q.kind !== 'move') continue;
            ended.add(q);
            acc.pd += q.pred.L ?? 0;
            acc.rd += q.real.L ?? 0;
            acc.nd++;
          }
          const moving = ag.body.cmd.kind === 'move' && (ag.body.cmd as { speed: number }).speed !== 0;
          if (moving) {
            acc.moveT += p.dt;
            if (ag.body.reflexLimited) acc.reflexT += p.dt;
          }
          if (moving && Math.abs(ag.body.speed) < 0.05) still += p.dt;
          else {
            if (still >= 2) acc.stop += still;
            still = 0;
          }
          const c = ag.body.contactAngle !== null;
          if (c && !touching) acc.contact++;
          touching = c;
        }
        if (still >= 2) acc.stop += still;
        acc.ms += performance.now() - t0;
        const a = sim.agents[0] as unknown as { survey: { summary(): { newCells: number } }; stats: { foodEaten: number } };
        acc.cells += a.survey.summary().newCells;
        acc.dist += ag.body.distance;
        acc.ate += a.stats.foodEaten;
        acc.surv += b.lastPercept!.time;
      }
      const per = (x: number) => f(x / N);
      console.log(
        `| ${species === 'monkey' ? 'サル' : 'ネコ'} | ${v} | ${per(acc.move)} / ${per(acc.stand)} / ${per(acc.turn)} / ${per(acc.rest)} | ${acc.runMax} | ${per(acc.stop)} | ${f((100 * acc.reflexT) / Math.max(1e-9, acc.moveT), 1)}% | ${per(acc.contact)} | ${f(acc.pd / Math.max(1, acc.nd), 2)} → ${f(acc.rd / Math.max(1, acc.nd), 2)} | ${per(acc.cells)} | ${per(acc.dist)} | ${per(acc.ate)} | ${f(acc.surv / N, 0)} | ${f(acc.ms / acc.steps, 2)} |`,
      );
    }
  Object.assign(AFR, saved);
}

// 段階 5 (検証のみ): 見つけた食べ物に「届いた」「目指したが届かなかった」「目指さなかった」を分けて数え、
// 経験から求める届く見込み (reachRate) の分母との関係を見る (docs/DESIGN_AFR.md §22)
if (mode === 'stage5') {
  // 施設の食べ物は食べると別の位置に同じ id で再び現れる。個体は食べた食べ物を忘れるので、再び見えたものは新しく見つけた食べ物として数える。
  // ここでも「見つけてから、食べるか試行が終わるまで」を 1 つの食べ物として数える
  const species = (process.env.SPECIES ?? 'monkey') as 'monkey';
  console.log('| 施設 | 生理 | 試行 | 見つけた | 届いた (食べた) | 目指したが届かなかった | 目指さなかった | 試行の終わりの届く見込み | 届く見込み (目指した食べ物だけで数えた場合) | 見つけた時点の空腹の平均 | 個体が数えた届かなかった (dev.24) | 目指した行動の終わり方 (食べた / 変えた / 進めなくなった / 最後まで続けた) |');
  console.log('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const ph of ['P0', 'P1']) {
    for (let k = 1; k <= N; k++) {
      const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'afr', physiology: phys(ph) }, k);
      const b = sim.agents[0].brain as AfrBrain;
      const priv = b as unknown as { foods: Map<string, unknown> };
      const open = new Map<string, { targeted: boolean }>();
      let found = 0;
      let reached = 0;
      let missed = 0;
      let never = 0;
      const hungerAtFind: number[] = [];
      const ends = { ate: 0, better: 0, stuck: 0, completed: 0 };
      const seenRec = new WeakSet<object>();
      while (!sim.done) {
        sim.step();
        for (const r of b.records) {
          if (!r.end || !r.target || seenRec.has(r)) continue;
          seenRec.add(r);
          if (r.end === 'ate') ends.ate++;
          else if (r.end === 'better' || r.end === 'event') ends.better++;
          else if (r.end === 'infeasible' || r.end === 'edge') ends.stuck++;
          else ends.completed++;
        }
        for (const id of priv.foods.keys()) if (!open.has(id)) { open.set(id, { targeted: false }); found++; hungerAtFind.push(b.needs().energy); }
        const e = b.lastAf?.chosen.afr?.eat;
        if (e && open.has(e.id)) open.get(e.id)!.targeted = true;
        for (const [id, o] of open) if (!priv.foods.has(id)) { reached++; void o; open.delete(id); }
      }
      for (const o of open.values()) if (o.targeted) missed++; else never++;
      const x = b.findExperience();
      const att = reached + missed;
      console.log(`| ${scenarioId} | ${ph} | ${k} | ${x.found} (${found}) | ${x.reached} (${reached}) | ${missed} | ${never} | ${f(b.reachRate(), 2)} | ${f((AFR.reachPrior.reached + reached) / (AFR.reachPrior.found + att), 2)} | ${f(mean(hungerAtFind), 2)} | ${x.failed} | ${ends.ate} / ${ends.better} / ${ends.stuck} / ${ends.completed} |`);
    }
  }
}

// 段階 6 (検証のみ): 時間あたりの評価で、短い行動の所要時間の予測が実際より短く見積もられていないかを見る。
// 最後まで続いた (completed) 行動について、予測の所要時間 T と実際の時間、予測の区画と実際に分かった区画を、移動の長さ・始めの向きのずれで分ける (docs/DESIGN_AFR.md §23)
if (mode === 'stage6') {
  const species = (process.env.SPECIES ?? 'monkey') as 'monkey';
  type Row = { kind: string; L: number; dir: number; predT: number; realT: number; predC: number; realC: number; end: string };
  const rows: Row[] = [];
  for (let k = 1; k <= N; k++) {
    const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'afr' }, k);
    const ag = sim.agents[0];
    const b = ag.brain as AfrBrain;
    const startDir = new Map<object, number>();
    const done = new Set<object>();
    while (!sim.done) {
      sim.step();
      for (const r of b.records) {
        if (!startDir.has(r)) {
          const cur = b.current as unknown as { direction?: number } | null;
          const dir = r.kind === 'move' && cur?.direction !== undefined ? Math.abs(wrapAngle(cur.direction - ag.body.heading)) : 0;
          startDir.set(r, dir);
        }
        if (r.end && r.real && !done.has(r)) {
          done.add(r);
          rows.push({ kind: r.kind, L: r.pred.L, dir: startDir.get(r)!, predT: r.pred.T, realT: r.real.T, predC: r.pred.cells, realC: r.real.cells, end: r.end ?? '' });
        }
      }
    }
  }
  const sum = (xs: Row[], g: (r: Row) => number) => xs.reduce((a, r) => a + g(r), 0);
  const line = (label: string, xs: Row[]) =>
    console.log(`| ${scenarioId} | ${species} | ${label} | ${xs.length} | ${f(sum(xs, (r) => r.predT) / Math.max(1, xs.length), 2)} | ${f(sum(xs, (r) => r.realT) / Math.max(1, xs.length), 2)} | ${f(sum(xs, (r) => r.realT) / Math.max(1e-9, sum(xs, (r) => r.predT)), 2)} | ${f(sum(xs, (r) => r.realC) / Math.max(1e-9, sum(xs, (r) => r.predC)), 2)} |`);
  console.log('| 施設 | 種 | 行動 (最後まで続いたもの) | 数 | 予測の時間 s | 実際の時間 s | 時間 実際 ÷ 予測 | 区画 実際 ÷ 予測 |');
  console.log('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |');
  const comp = rows.filter((r) => r.end === 'completed');
  const mv = comp.filter((r) => r.kind === 'move');
  for (const [lo, hi] of [[0, 0.5], [0.5, 1], [1, 2], [2, 4], [4, Infinity]] as const) line(`移動 ${lo}〜${hi === Infinity ? '' : hi}m`, mv.filter((r) => r.L >= lo && r.L < hi));
  for (const [lo, hi] of [[0, 30], [30, 90], [90, 181]] as const) line(`移動 始めの向きのずれ ${lo}〜${hi}°`, mv.filter((r) => (r.dir * 180) / Math.PI >= lo && (r.dir * 180) / Math.PI < hi));
  for (const kd of ['stand', 'turn', 'rest', 'back']) line(kd, comp.filter((r) => r.kind === kd));
  line('移動 (途中で終わったものを含む)', rows.filter((r) => r.kind === 'move'));
}

// 段階 6 (検証のみ): 「まだ見ていない食べ物のための情報 (inst)」の利益は、見つけた後に食べ物へ行く時間の後に得られるが、
// 時間あたりの評価の分母は観察までの時間 T だけ。分母に行く時間 Ta を足した場合に、選ぶ候補 (最も価値の高い候補) がどれだけ変わるかを数える。
// Ta は個体の経験 (見つけてから食べるまでの時間の平均) を観察者が測った値を使う (比較のための計算で、個体には渡さない)
if (mode === 'stage6inst') {
  const species = (process.env.SPECIES ?? 'monkey') as 'monkey';
  let decisions = 0;
  let instMain = 0;
  let instShare = 0;
  const changed = { 3: 0, 6: 0 } as Record<number, number>;
  const shorter = { 3: 0, 6: 0 } as Record<number, number>;
  const tFind: number[] = [];
  const chosenT: number[] = [];
  const altT = { 3: [] as number[], 6: [] as number[] } as Record<number, number[]>;
  const travels: number[] = [];
  for (let k = 1; k <= N; k++) {
    const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'afr' }, k);
    const b = sim.agents[0].brain as AfrBrain;
    const priv = b as unknown as { lastDetail: Map<string, { T: number; total: number; gains: Record<string, number> }>; foods: Map<string, { firstSeen: number }> };
    let last: unknown = null;
    const seenAt = new Map<string, number>();
    while (!sim.done) {
      sim.step();
      for (const [id, fb] of priv.foods) if (!seenAt.has(id)) seenAt.set(id, fb.firstSeen);
      for (const id of [...seenAt.keys()]) if (!priv.foods.has(id)) { tFind.push(sim.time - seenAt.get(id)!); seenAt.delete(id); }
      const d = b.lastAf;
      if (!d || d === last) continue;
      last = d;
      const feas = d.candidates.filter((c) => c.feasibility > 0);
      if (!feas.length) continue;
      decisions++;
      const ch = priv.lastDetail.get(d.chosen.key)! as { T: number; total: number; gains: Record<string, number>; find?: { travel?: number } | null };
      if (ch.find?.travel !== undefined) travels.push(ch.find.travel);
      const pos = Object.values(ch.gains).reduce((a, x) => a + Math.max(0, x), 0);
      if (pos > 0) instShare += Math.max(0, ch.gains.inst) / pos;
      if (b.records.at(-1)?.reason === 'inst') instMain++;
      const best0 = feas.reduce((a, c) => (c.value > a.value ? c : a));
      chosenT.push(priv.lastDetail.get(best0.key)!.T);
      for (const Ta of [3, 6]) {
        let best = best0;
        let bv = -Infinity;
        for (const c of feas) {
          const x = priv.lastDetail.get(c.key)!;
          const T = Math.max(x.T, 1e-3);
          const v = (x.total - x.gains.inst) / T + x.gains.inst / (T + Ta);
          if (v > bv) { bv = v; best = c; }
        }
        if (best.key !== best0.key) {
          changed[Ta]++;
          const t1 = priv.lastDetail.get(best.key)!.T;
          if (t1 > priv.lastDetail.get(best0.key)!.T) shorter[Ta]++;
          altT[Ta].push(t1);
        } else altT[Ta].push(priv.lastDetail.get(best0.key)!.T);
      }
    }
  }
  const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
  console.log(`| ${scenarioId} | ${species} | ${decisions} | ${f((100 * instMain) / decisions, 0)}% | ${f((100 * instShare) / decisions, 0)}% | ${f(mean(tFind), 1)} (${tFind.length}) | ${f((100 * changed[3]) / decisions, 0)}% (${changed[3] ? f((100 * shorter[3]) / changed[3], 0) : '—'}%) | ${f((100 * changed[6]) / decisions, 0)}% (${changed[6] ? f((100 * shorter[6]) / changed[6], 0) : '—'}%) | ${f(mean(chosenT), 2)} → ${f(mean(altT[3]), 2)} / ${f(mean(altT[6]), 2)} | ${f(med(chosenT), 2)} → ${f(med(altT[3]), 2)} / ${f(med(altT[6]), 2)} | ${travels.length ? f(mean(travels), 2) : '—'} |`);
}
