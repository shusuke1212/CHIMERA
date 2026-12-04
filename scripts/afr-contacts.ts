// afr の接触の場面の内訳 (docs/DESIGN_AFR.md §21.3、KI-23)。
// 使い方: npx tsx scripts/afr-contacts.ts <dev22|ki20|ki21|dev23> <施設> <種>
// 出力: | 施設 | 種 | 条件 | 接触の始まり/試行 | 場面/試行 | 正面 / 横 (場面) | 向きのずれ 30° 以上で進む命令中 (場面) |
import { DEFAULT_CONFIG, createSimulation } from '../src/experiment/runner';
import { AFR, setAfrStage, type AfrStage } from '../src/mind/afrBrain';
import { wrapAngle } from '../src/core/math';
const [v, sc, sp] = process.argv.slice(2);
if (v === 'ki20') { setAfrStage('dev22'); AFR.behindSurface = 'sightline'; } else if (v === 'ki21') { setAfrStage('dev22'); AFR.reachModel = 'located'; } else setAfrStage(v as AfrStage);
let starts = 0, eps = 0, front = 0, side = 0, turning = 0, lastT = -9;
for (let k = 1; k <= 5; k++) {
  const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId: sc, species: sp as 'monkey', mindModel: 'afr' }, k);
  const ag = sim.agents[0]; let touching = false; lastT = -9;
  while (!sim.done) {
    sim.step();
    const c = ag.body.contactAngle;
    if (c !== null && !touching) {
      starts++;
      if (sim.time - lastT > 1) {
        eps++;
        const rel = Math.abs(wrapAngle(c - ag.body.heading));
        if (rel < Math.PI / 6) front++; else side++;
        const cmd = ag.body.cmd as { kind: string; direction?: number };
        if (cmd.kind === 'move' && Math.abs(wrapAngle((cmd.direction ?? 0) - ag.body.heading)) > Math.PI / 6) turning++;
      }
    }
    if (c !== null) lastT = sim.time;
    touching = c !== null;
  }
}
console.log(`| ${sc} | ${sp} | ${v} | ${(starts / 5).toFixed(1)} | ${(eps / 5).toFixed(1)} | ${front} / ${side} | ${turning} |`);
