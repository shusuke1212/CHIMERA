/**
 * AF-3 の評価理論の再検証のための調査 (docs/AF3_REVIEW.md)。観察だけで、知能・乱数・身体には触れない。
 * 使い方: npx tsx scripts/af3-review.ts [試行数=5]
 */
import { DEFAULT_CONFIG, createSimulation, runExperiment } from '../src/experiment/runner';
import { AfBrain } from '../src/mind/afBrain';
import { CERTAINTY_TAU } from '../src/mind/spatialKnowledge';
import { assessCell, bodyCapabilities } from '../src/mind/traversal';
import { PHYSIOLOGY_CONDITIONS } from '../src/species/profiles';

const N = Number(process.argv[2] ?? 5);
const P1 = PHYSIOLOGY_CONDITIONS.find((x) => x.id === 'P1')!;
const pct = (a: number, b: number) => `${b > 0 ? ((100 * a) / b).toFixed(0) : '—'}%`;
const avg = (a: number, b: number, d = 2) => (b > 0 ? (a / b).toFixed(d) : '—');

for (const scenarioId of ['empty-field', 'gap-room']) {
  for (const species of ['monkey', 'cat'] as const) {
    const A = { cands: 0, reach0: 0, reach0Unknown: 0, seen: 0, seenTravUnknown: 0 };
    const S = { n: 0, held: 0, pred: 0, predEnd: 0, real: 0 };
    const R = { n: 0, fat: 0, lowFat: 0, termFat: 0, termMetab: 0 };
    const M = { n: 0, planned: 0, actual: 0 };
    const D = { n: 0, loss: 0, gain: 0 };
    for (let t = 0; t < N; t++) {
      const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId, species, mindModel: 'af3', physiology: { ...P1 } }, t);
      const ag = sim.agents[0];
      const b = ag.brain as AfBrain;
      const k = b.knowledge!;
      const cap = bodyCapabilities(ag.profile, 'walk');
      const certSum = () => {
        let s = 0;
        for (let i = 0; i < k.count.length; i++) s += k.currentCertainty(i, sim.time);
        return s;
      };
      let last: unknown = null;
      let stand: { t: number; pred: number; cert: number } | null = null;
      let move: { x: number; z: number; reach: number } | null = null;
      let gain0 = -1;
      while (!sim.done) {
        sim.step();
        const d = b.lastAf;
        if (d && d !== last) {
          last = d;
          if (stand) {
            S.n++;
            S.held += sim.time - stand.t;
            S.pred += stand.pred;
            S.real += certSum() - stand.cert;
            const st = d.candidates.find((c) => c.key === 'stand')!;
            S.predEnd += st.infoNovel + st.infoKnown;
            stand = null;
          }
          if (move) {
            M.n++;
            M.planned += move.reach;
            M.actual += Math.hypot(ag.body.pos.x - move.x, ag.body.pos.z - move.z);
            move = null;
          }
          const c = d.chosen;
          if (c.kind === 'stand') stand = { t: sim.time, pred: c.infoNovel + c.infoKnown, cert: certSum() };
          if (c.kind === 'move') move = { x: ag.body.pos.x, z: ag.body.pos.z, reach: c.reach };
          if (c.kind === 'rest') {
            R.n++;
            R.fat += b.drives.fatigue;
            if (b.drives.fatigue < 0.1) R.lowFat++;
            R.termFat += c.terms.rest;
            R.termMetab += c.terms.effort;
          }
        }
        if (Math.round(sim.time * 20) % 20 !== 0) continue;
        // 1 秒ごと: 歩く速さの移動候補の実現可能性
        for (const c of b.lastCandidates) {
          if (c.kind !== 'move' || c.speedLevel !== 'walk') continue;
          A.cands++;
          if (c.reach < 0.05) {
            A.reach0++;
            if (!(c.blockedAt < c.knownFree + 0.3)) A.reach0Unknown++;
          }
        }
        // 60 秒以降: 記憶の確かさが薄れる量と、観察で上がる量
        if (sim.time >= 60) {
          const sm = b.summary();
          const g = sm.infoGainNovel + sm.infoGainKnown;
          if (gain0 >= 0) {
            D.n++;
            D.loss += certSum() / CERTAINTY_TAU;
            D.gain += g - gain0;
          }
          gain0 = g;
        }
      }
      // 試行の終わり: 空間の知識で「見た」区画のうち、空間の特徴の信念では通過可能性が判断できない区画
      for (let i = 0; i < k.count.length; i++) {
        if (k.count[i] === 0) continue;
        const j = b.space.cellOf(k.cellCenter(i));
        if (j < 0) continue;
        A.seen++;
        if (assessCell(b.space, j, sim.time, cap).passability === 'unknown') A.seenTravUnknown++;
      }
    }
    console.log(`## ${scenarioId} ${species} (P1, ${N} 試行)`);
    console.log(`- 歩く速さの移動候補で進める距離が 0: ${pct(A.reach0, A.cands)} (うち先が「判断できない」${pct(A.reach0Unknown, A.reach0)})`);
    console.log(`- 空間の知識で「見た」区画のうち、通過可能性が判断できない: ${pct(A.seenTravUnknown, A.seen)}`);
    console.log(`- 止まって見る: 平均 ${avg(S.held, S.n, 1)} 秒、見込み 開始 ${avg(S.pred, S.n, 3)} → 終了 ${avg(S.predEnd, S.n, 3)}、その間の確かさの実際の増減 ${avg(S.real, S.n, 1)} 区画`);
    console.log(`- 休む: 選んだ時の疲労 ${avg(R.fat, R.n, 3)} (0.1 未満 ${pct(R.lowFat, R.n)})、価値のうち 疲労の項 ${avg(R.termFat, R.n, 3)} / 代謝が軽くなる項 ${avg(R.termMetab, R.n, 3)}`);
    console.log(`- 移動: 評価で見込んだ距離 ${avg(M.planned, M.n)}m、実際に進んだ距離 ${avg(M.actual, M.n)}m`);
    console.log(`- 60 秒以降: 記憶の確かさが薄れる ${avg(D.loss, D.n, 1)} 区画/秒、観察で上がる ${avg(D.gain, D.n, 1)} 区画/秒`);
  }
}

// 餌のある施設 (AF-3 は空腹を評価に入れない)
for (const scenarioId of ['open-field', 'sight-detour']) {
  for (const mindModel of ['c2b1', 'af3'] as const) {
    const r = runExperiment({ ...DEFAULT_CONFIG, scenarioId, species: 'monkey', mindModel, trials: N, seed: 1 });
    const a = r.trials.map((t) => t.agents[0]);
    const m = (f: (x: (typeof a)[number]) => number) => (a.reduce((s, x) => s + f(x), 0) / a.length).toFixed(1);
    console.log(`- ${scenarioId} ${mindModel} P0: 食べた数 ${m((x) => x.foodEaten)}、180 秒まで ${a.filter((x) => x.survived).length}/${N}、平均の空腹 ${m((x) => x.meanDrives?.hunger ?? 0)}、移動距離 ${m((x) => x.distance)}m`);
  }
}
