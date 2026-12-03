/**
 * (dev.19) シミュレーションの処理負荷の内訳 (描画なし、Node)。シミュレーションのコードは変えず、外から計測を挟む。
 *   npm run profile                                   (既定: afr / af3 / c2b1 × sight-detour・open-field・empty-field × サル型・ネコ型)
 *   npm run profile -- --mind afr --scenario gap-room --species cat --trials 2 --seed 1
 *   npm run profile -- --afr-stage dev18              (afr の段階の設定)
 *   npm run profile -- --out results/profile.md       (Markdown をファイルにも書く)
 *
 * 項目:
 *   world      … 世界の更新 (Simulation.step の中の world.step)
 *   perception … 知覚 (perceive・depthRays・surfaceScan・groundView)。関数を直接呼んで測った 1 回の時間 × 1 ステップあたりの呼び出し回数
 *                (知覚の関数は ES モジュールの関数で外から包めないため。乱数は別の Rng を使い、シミュレーションの状態を変えない)
 *   mind       … 知能の判断 (brain.decide)。内訳: 記憶の更新 (afr の perceive・空間の信念の observe)、候補の評価、通れる範囲の探索、頭の注意
 *   body       … 身体 (命令の実行・物理の 1 ステップ・速さの制限反射の感覚)
 *   observers  … 観察 (判断に影響しない記録。行動・関係・視線・目的・運動の単位・周囲の認識)
 *   99% 点 / 最大 … 1 ステップの時間の分布 (候補の評価は 0.2 秒ごとなので、そのステップだけ長くなる。描画のコマ落ちの目安)
 *   other      … 1 個体の step の残り (摂食・エネルギー・イベントの記録など。知覚の見積もりとの差なので誤差を含む)
 * 計測の仕組み自体の負荷 (performance.now の呼び出し) が少し加わる。値は同じ機械での比較に使い、絶対値は機械によって変わる。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { Rng } from '../src/core/rng';
import type { Species } from '../src/core/types';
import { DEFAULT_CONFIG, createSimulation, type ExperimentConfig } from '../src/experiment/runner';
import { bodySense } from '../src/agent/agent';
import { AfBrain } from '../src/mind/afBrain';
import { AFR_STAGES, setAfrStage, type AfrStage } from '../src/mind/afrBrain';
import { DriveBrain } from '../src/mind/driveBrain';
import { GoalBrain } from '../src/mind/goalBrain';
import { MIND_MODELS, type MindModel } from '../src/mind/mind';
import { Simulation } from '../src/sim/simulation';
import { depthRays, groundView, perceive, surfaceScan } from '../src/mind/perception';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const list = (name: string, def: string[]) => (arg(name) ? arg(name)!.split(',') : def);
const minds = list('mind', ['afr', 'af3', 'c2b1']) as MindModel[];
const scenarios = list('scenario', ['sight-detour', 'open-field', 'empty-field']);
const species = list('species', ['monkey', 'cat']) as Species[];
const trials = Number(arg('trials') ?? 2);
const seed = Number(arg('seed') ?? DEFAULT_CONFIG.seed);
for (const m of minds) if (!MIND_MODELS.includes(m)) throw new Error(`--mind must be a comma list of ${MIND_MODELS.join(', ')}`);
if (arg('afr-stage')) {
  if (!AFR_STAGES[arg('afr-stage') as AfrStage]) throw new Error(`--afr-stage must be one of ${Object.keys(AFR_STAGES).join(', ')}`);
  setAfrStage(arg('afr-stage') as AfrStage);
}

/** FLOOR_RANGE (agent.ts) と同じ: 足元の細かい区画を見る距離 */
const FLOOR_RANGE = 6;
const DT = Simulation.DT;

type Timers = Record<string, number>;
/** obj のメソッド name を包んで、timers[label] に時間を足す (同じ label の入れ子は外側だけを数える) */
function wrap(obj: unknown, name: string, label: string, timers: Timers, depth: Record<string, number>): void {
  const o = obj as Record<string, unknown> | undefined;
  if (!o || typeof o[name] !== 'function') return;
  const orig = o[name] as (...a: unknown[]) => unknown;
  timers[label] ??= 0;
  o[name] = function (this: unknown, ...a: unknown[]) {
    if (depth[label]) return orig.apply(this, a);
    depth[label] = 1;
    const t0 = performance.now();
    try {
      return orig.apply(this, a);
    } finally {
      timers[label] += performance.now() - t0;
      depth[label] = 0;
    }
  };
}
/** obj のプロトタイプにあるすべてのメソッドを同じ label で包む (観察者用) */
function wrapAll(obj: object, label: string, timers: Timers, depth: Record<string, number>): void {
  const names = new Set<string>();
  for (let p = Object.getPrototypeOf(obj); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const k of Object.getOwnPropertyNames(p)) {
      const d = Object.getOwnPropertyDescriptor(p, k);
      if (k !== 'constructor' && d && typeof d.value === 'function') names.add(k);
    }
  }
  for (const k of names) wrap(obj, k, label, timers, depth);
}

interface Row {
  mind: string;
  scenario: string;
  species: string;
  steps: number;
  ms: Record<string, number>;
}

function profile(mindModel: MindModel, scenarioId: string, sp: Species): Row {
  const timers: Timers = {};
  const percTimers: Timers = { perceive: 0, depthRays: 0, surfaceScan: 0, floor: 0, ground: 0, bodySense: 0 };
  const percCalls: Timers = { perceive: 0, depthRays: 0, surfaceScan: 0, floor: 0, ground: 0, bodySense: 0 };
  const percSamples: Timers = { perceive: 0, depthRays: 0, surfaceScan: 0, floor: 0, ground: 0, bodySense: 0 };
  let steps = 0;
  const stepTimes: number[] = [];
  for (let k = 0; k < trials; k++) {
    const cfg: ExperimentConfig = { ...DEFAULT_CONFIG, scenarioId, species: sp, mindModel, seed };
    const sim = createSimulation(cfg, k);
    const depth: Record<string, number> = {};
    wrap(sim.world, 'step', 'world', timers, depth);
    const sampleRng = new Rng(12345 + k);
    for (const a of sim.agents) {
      wrap(a, 'step', 'agent', timers, depth);
      const b = a.brain as unknown as Record<string, unknown>;
      wrap(b, 'decide', 'mind', timers, depth);
      wrap(b, 'perceive', 'mind.memory', timers, depth); // afr: 証拠・判断できた区画・発見の経験
      wrap(b.space, 'observe', 'mind.memory', timers, depth); // 空間の信念 (C2a・AF)
      wrap(b.knowledge, 'observe', 'mind.memory', timers, depth); // 空間の知識 (R 系以降)
      wrap(b, 'evaluateAfr', 'mind.evaluate', timers, depth);
      wrap(b, 'evaluateAf', 'mind.evaluate', timers, depth);
      wrap(b, 'evaluate', 'mind.evaluate', timers, depth);
      wrap(b, 'probe', 'mind.probe', timers, depth);
      wrap(b.attention, 'update', 'mind.attention', timers, depth);
      wrap(a.body, 'command', 'body', timers, depth);
      wrap(a.body, 'step', 'body', timers, depth);
      for (const o of [a.observer, a.relations, a.gaze, a.goals, a.space, a.episodes, a.survey]) wrapAll(o, 'observers', timers, depth);
    }
    while (!sim.done) {
      // 知覚の見積もり: 10 ステップに 1 回、今の状態で知覚の関数を直接呼ぶ (シミュレーションの乱数・状態は使わない)
      if (steps % 10 === 0) {
        for (const a of sim.agents) {
          if (!a.alive) continue;
          const senses = a.profile.senses;
          const self = { pos: a.body.pos, heading: a.body.heading, gaze: a.body.gaze };
          const others = sim.agents.filter((x) => x !== a).map((x) => ({ id: x.id, pos: x.body.pos, species: x.species }));
          const time = (f: () => unknown, key: string) => {
            const t0 = performance.now();
            const r = f();
            percTimers[key] += performance.now() - t0;
            percSamples[key]++;
            return r;
          };
          time(() => perceive(self, senses, sim.world, others as never, sampleRng), 'perceive');
          time(() => depthRays(self, senses, sim.world), 'depthRays');
          const space = (a.brain instanceof GoalBrain && a.brain.wantsSpace) || a.brain instanceof AfBrain;
          const scan = space ? (time(() => surfaceScan(self, senses, sim.world), 'surfaceScan') as ReturnType<typeof surfaceScan>) : undefined;
          if (space) time(() => groundView(self, senses, sim.world, 0.5, FLOOR_RANGE), 'floor');
          if (a.brain instanceof DriveBrain && a.brain.wantsGround) time(() => groundView(self, senses, sim.world), 'ground');
          time(() => bodySense(self, senses, sim.world, scan), 'bodySense');
          // 1 ステップあたりの呼び出し回数 (agent.ts と同じ周期)
          percCalls.perceive += 10;
          percCalls.depthRays += 10;
          if (space) percCalls.surfaceScan += 10;
          if (space) percCalls.floor += 10 / 4;
          if (a.brain instanceof DriveBrain && a.brain.wantsGround) percCalls.ground += 10 / 2;
          if (a.body.cmd.kind === 'move') percCalls.bodySense += 10;
        }
      }
      const s0 = performance.now();
      sim.step();
      const el = performance.now() - s0;
      timers.total = (timers.total ?? 0) + el;
      stepTimes.push(el);
      steps++;
    }
  }
  const per = (x: number) => x / steps;
  const perc: Timers = {};
  for (const k of Object.keys(percTimers)) perc[k] = percSamples[k] ? ((percTimers[k] / percSamples[k]) * percCalls[k]) / steps : 0;
  const perception = perc.perceive + perc.depthRays + perc.surfaceScan + perc.floor + perc.ground;
  const ms: Record<string, number> = {
    total: per(timers.total ?? 0),
    world: per(timers.world ?? 0),
    agent: per(timers.agent ?? 0),
    perception,
    'perception.vision': perc.perceive + perc.depthRays,
    'perception.surface': perc.surfaceScan,
    'perception.ground': perc.floor + perc.ground,
    mind: per(timers.mind ?? 0),
    'mind.memory': per(timers['mind.memory'] ?? 0),
    'mind.evaluate': per(timers['mind.evaluate'] ?? 0),
    'mind.probe': per(timers['mind.probe'] ?? 0),
    'mind.attention': per(timers['mind.attention'] ?? 0),
    body: per(timers.body ?? 0) + perc.bodySense,
    observers: per(timers.observers ?? 0),
  };
  stepTimes.sort((x, y) => x - y);
  ms.p99 = stepTimes[Math.floor(stepTimes.length * 0.99)] ?? 0;
  ms.max = stepTimes[stepTimes.length - 1] ?? 0;
  ms.other = Math.max(0, ms.agent - ms.perception - ms.mind - ms.body - ms.observers);
  return { mind: mindModel, scenario: scenarioId, species: sp, steps, ms };
}

const f = (x: number) => x.toFixed(3);
const out: string[] = [];
const log = (s: string) => {
  console.log(s);
  out.push(s);
};
log(`### シミュレーションの処理負荷の内訳 (ms / ステップ。${trials} 試行、シード ${seed}${arg('afr-stage') ? `、afr ${arg('afr-stage')}` : ''})`);
log('');
log('| 知能 | 施設 | 種 | 合計 | 世界 | 知覚 (視覚 / 面 / 足元) | 知能 | 記憶の更新 | 候補の評価 | うち通れる範囲 | 頭の注意 | 身体 | 観察 | その他 | 1 ステップの 99% 点 / 最大 | 10 倍速の CPU 時間 (ms / 実時間 1 秒) |');
log('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
const t0 = performance.now();
for (const m of minds) {
  for (const s of scenarios) {
    for (const sp of species) {
      const r = profile(m, s, sp);
      const x = r.ms;
      // 10 倍速 = 実時間 1 秒あたり 10 / dt ステップ
      const cpu10 = x.total * (10 / DT);
      log(
        `| ${r.mind} | ${r.scenario} | ${r.species} | ${f(x.total)} | ${f(x.world)} | ${f(x.perception)} (${f(x['perception.vision'])} / ${f(x['perception.surface'])} / ${f(x['perception.ground'])}) | ${f(x.mind)} | ${f(x['mind.memory'])} | ${f(x['mind.evaluate'])} | ${f(x['mind.probe'])} | ${f(x['mind.attention'])} | ${f(x.body)} | ${f(x.observers)} | ${f(x.other)} | ${f(x.p99)} / ${f(x.max)} | ${cpu10.toFixed(0)} |`,
      );
    }
  }
}
log('');
log(`計測にかかった時間 ${((performance.now() - t0) / 1000).toFixed(1)} 秒 (Node ${process.version})`);
if (arg('out')) {
  mkdirSync(dirname(arg('out')!), { recursive: true });
  writeFileSync(arg('out')!, out.join('\n') + '\n');
  console.log(`saved ${arg('out')}`);
}
