import { MIND_MODES, type MindMode } from '../mind/brain';
import { OPTION_IDS, OPTION_LABELS } from '../mind/options';
import { buildResult, runTrial, toCSV, trialSeed, type ExperimentConfig } from '../experiment/runner';
import { SCENARIOS, getScenario } from '../experiment/scenarios';
import type { Agent } from '../agent/agent';
import { SceneView } from '../render/sceneView';
import { Simulation, type MindStore, type TrialMetrics } from '../sim/simulation';

const MODE_LABELS: Record<MindMode, string> = {
  hybrid: 'ハイブリッド (ルール+学習)',
  'rule-only': 'ルールのみ (対照)',
  'learn-only': '学習のみ',
};
const SPEEDS = [1, 2, 5, 10, 30];
const PANEL_REFRESH_MS = 150;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text = '') => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text) e.textContent = text;
  return e;
};

/** 実験施設のコントローラ: シミュレーションの実行・描画・計測・書き出しを束ねる */
export class LabApp {
  private cfg: ExperimentConfig = { scenarioId: SCENARIOS[0].id, mode: 'hybrid', trials: 10, seed: 1, persistLongTerm: true };
  private minds = new Map<string, MindStore>();
  private results: (TrialMetrics & { trial: number })[] = [];
  private trial = 0;
  private sim!: Simulation;
  private view: SceneView;
  private running = false;
  private autoNext = true;
  private speed = 1;
  private selectedId: string | null = null;
  private acc = 0;
  private lastFrame = performance.now();
  private lastPanel = 0;
  private batchRunning = false;
  private ui!: {
    purpose: HTMLElement;
    status: HTMLElement;
    play: HTMLButtonElement;
    agents: HTMLElement;
    inspector: HTMLElement;
    map: HTMLCanvasElement;
    results: HTMLElement;
    log: HTMLElement;
    overlay: HTMLElement;
    batchInfo: HTMLElement;
  };

  constructor(
    private readonly viewport: HTMLElement,
    private readonly panel: HTMLElement,
  ) {
    this.view = new SceneView(viewport);
    this.view.onPick = (id) => this.select(id);
    this.buildPanel();
    this.newTrial();
    requestAnimationFrame((t) => this.frame(t));
  }

  // ---------- 試行の管理 ----------

  private newTrial(): void {
    this.sim = new Simulation(getScenario(this.cfg.scenarioId), {
      seed: trialSeed(this.cfg.seed, this.trial),
      mode: this.cfg.mode,
      minds: this.minds,
      persistLongTerm: this.cfg.persistLongTerm,
    });
    this.view.build(this.sim);
    if (!this.sim.agents.some((a) => a.id === this.selectedId)) this.selectedId = this.sim.agents[0]?.id ?? null;
    this.acc = 0;
    this.renderAgentButtons();
    this.refreshPanel(true);
  }

  private endTrial(): void {
    this.results.push({ trial: this.trial, ...this.sim.finalize() });
    this.trial++;
    this.renderResults();
    if (this.autoNext && this.running) this.newTrial();
    else {
      this.running = false;
      this.newTrial();
    }
  }

  private resetLearning(): void {
    this.minds.clear();
    this.results = [];
    this.trial = 0;
    this.renderResults();
    this.newTrial();
  }

  private async runBatch(n: number): Promise<void> {
    if (this.batchRunning) return;
    this.batchRunning = true;
    this.running = false;
    for (let i = 0; i < n; i++) {
      this.ui.batchInfo.textContent = `一括実行中… ${i + 1}/${n}`;
      this.results.push(runTrial(this.cfg, this.trial, this.minds));
      this.trial++;
      await new Promise((r) => setTimeout(r, 0));
    }
    this.ui.batchInfo.textContent = `${n} 試行を完了 (描画なし)`;
    this.batchRunning = false;
    this.renderResults();
    this.newTrial();
  }

  // ---------- ループ ----------

  private frame(now: number): void {
    const realDt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    if (this.running && !this.batchRunning) {
      this.acc += realDt * this.speed;
      let steps = 0;
      while (this.acc >= Simulation.DT && steps < 2000) {
        this.sim.step();
        this.acc -= Simulation.DT;
        steps++;
        if (this.sim.done) {
          this.endTrial();
          break;
        }
      }
    }
    this.view.sync(this.sim, this.selectedId, this.running ? realDt * this.speed : 0);
    if (now - this.lastPanel > PANEL_REFRESH_MS) {
      this.lastPanel = now;
      this.refreshPanel(false);
    }
    requestAnimationFrame((t) => this.frame(t));
  }

  private select(id: string): void {
    this.selectedId = id;
    this.renderAgentButtons();
    this.refreshPanel(true);
  }

  // ---------- パネル ----------

  private buildPanel(): void {
    const p = this.panel;
    p.append(el('h1', {}, 'CHIMERA LAB'), el('div', { class: 'sub' }, 'v0.1 — 知覚・記憶・探索・行動選択の実験施設'));

    p.append(el('h2', {}, '実験条件'));
    const scen = el('select');
    for (const s of SCENARIOS) scen.append(el('option', { value: s.id }, s.name));
    scen.value = this.cfg.scenarioId;
    const mode = el('select');
    for (const m of MIND_MODES) mode.append(el('option', { value: m }, MODE_LABELS[m]));
    mode.value = this.cfg.mode;
    const seed = el('input', { type: 'number', value: String(this.cfg.seed) });
    const persist = el('input', { type: 'checkbox' });
    persist.checked = this.cfg.persistLongTerm;
    const lab = (t: string, c: HTMLElement) => {
      const l = el('label', {}, t);
      l.append(c);
      return l;
    };
    const purpose = el('p', { class: 'purpose' });
    p.append(lab('施設', scen), purpose, lab('心のモード', mode), lab('シード', seed), lab('長期記憶を持ち越す', persist));
    const onCfg = () => {
      this.cfg = {
        ...this.cfg,
        scenarioId: scen.value,
        mode: mode.value as MindMode,
        seed: Number(seed.value) || 0,
        persistLongTerm: persist.checked,
      };
      this.resetLearning();
    };
    for (const c of [scen, mode, seed, persist]) c.addEventListener('change', onCfg);

    p.append(el('h2', {}, '実行'));
    const row = el('div', { class: 'row' });
    const play = el('button', { class: 'primary' }, '▶ 開始');
    play.onclick = () => {
      this.running = !this.running;
      this.refreshPanel(true);
    };
    const restart = el('button', {}, '試行をやり直す');
    restart.onclick = () => this.newTrial();
    const reset = el('button', {}, '学習をリセット');
    reset.onclick = () => this.resetLearning();
    row.append(play, restart, reset);
    p.append(row);

    const speedRow = el('div', { class: 'row' });
    const speedBtns = SPEEDS.map((s) => {
      const b = el('button', {}, `${s}×`);
      b.onclick = () => {
        this.speed = s;
        speedBtns.forEach((x, i) => x.classList.toggle('on', SPEEDS[i] === s));
      };
      return b;
    });
    speedBtns[0].classList.add('on');
    speedRow.append(...speedBtns);
    p.append(speedRow);

    const auto = el('input', { type: 'checkbox' });
    auto.checked = this.autoNext;
    auto.onchange = () => (this.autoNext = auto.checked);
    p.append(lab('終了後に次の試行へ', auto));

    const batchRow = el('div', { class: 'row' });
    for (const n of [10, 50]) {
      const b = el('button', {}, `${n}試行を一括実行`);
      b.onclick = () => void this.runBatch(n);
      batchRow.append(b);
    }
    const batchInfo = el('div', { class: 'legend' });
    p.append(batchRow, batchInfo);
    const status = el('div', { class: 'status' });
    p.append(status);

    p.append(el('h2', {}, '個体'));
    const agents = el('div', { class: 'agents' });
    const inspector = el('div');
    const map = el('canvas', { class: 'map' });
    p.append(agents, inspector, map, el('div', { class: 'legend' }, '青: 滞在時間 / 橙: 餌場の記憶価値 / 黄: 作業記憶の餌 / 白: 自分'));

    p.append(el('h2', {}, '結果'));
    const results = el('div');
    const exportRow = el('div', { class: 'row' });
    const exJson = el('button', {}, 'JSON 書き出し');
    exJson.onclick = () => this.download('json');
    const exCsv = el('button', {}, 'CSV 書き出し');
    exCsv.onclick = () => this.download('csv');
    exportRow.append(exJson, exCsv);
    p.append(results, exportRow);

    p.append(el('h2', {}, 'イベント'));
    const log = el('div', { class: 'log' });
    p.append(log);

    const overlay = el('div', { class: 'overlay' });
    this.viewport.append(overlay);

    this.ui = { purpose, status, play, agents, inspector, map, results, log, overlay, batchInfo };
    this.renderResults();
  }

  private renderAgentButtons(): void {
    this.ui.agents.replaceChildren(
      ...this.sim.agents.map((a) => {
        const b = el('button', {}, `${a.profile.label} (${a.id})`);
        b.classList.toggle('on', a.id === this.selectedId);
        b.onclick = () => this.select(a.id);
        return b;
      }),
    );
  }

  private refreshPanel(force: boolean): void {
    const s = this.sim;
    this.ui.purpose.textContent = s.scenario.purpose;
    this.ui.play.textContent = this.running ? '❚❚ 一時停止' : '▶ 開始';
    this.ui.status.textContent = `試行 #${this.trial}  t = ${s.time.toFixed(1)} / ${s.scenario.duration}s`;
    this.ui.overlay.textContent = `${s.scenario.name} · ${MODE_LABELS[this.cfg.mode]} · 試行 #${this.trial} · ${s.time.toFixed(0)}s`;
    const a = s.agents.find((x) => x.id === this.selectedId);
    if (a && (this.running || force)) {
      this.renderInspector(a);
      this.renderMap(a);
    }
    if (this.running || force) this.renderLog();
  }

  private renderInspector(a: Agent): void {
    const d = a.brain.lastDecision;
    const cur = a.brain.current;
    const p = a.brain.lastPercept;
    const box = el('div');
    const bar = el('div', { class: 'bar' });
    const fill = el('div');
    fill.style.width = `${(a.energy01 * 100).toFixed(0)}%`;
    if (a.energy01 < 0.3) fill.style.background = 'var(--warn)';
    bar.append(fill);

    const kv = el('div', { class: 'kv' });
    const add = (k: string, v: string) => kv.append(el('span', {}, k), el('span', {}, v));
    add('エネルギー', `${a.energy.toFixed(1)}${a.alive ? '' : ' (力尽きた)'}`);
    add('行動', cur ? `${OPTION_LABELS[cur.id]}${cur.explored ? ' (ε探索)' : ''}${d?.forced ? ' (反射)' : ''}` : '-');
    add('状態', d?.stateKey ?? '-');
    if (p) {
      const vis = p.visible.reduce<Record<string, number>>((m, o) => ((m[o.kind] = (m[o.kind] ?? 0) + 1), m), {});
      add('視覚', `餌 ${vis.food ?? 0} / 目印 ${vis.landmark ?? 0} / 他個体 ${vis.agent ?? 0}`);
      add('嗅覚', `${p.smell.intensity.toFixed(2)}${p.smell.bearing === null ? '' : ` → ${((p.smell.bearing * 180) / Math.PI).toFixed(0)}°`}`);
    }
    add('作業記憶', `${[...a.brain.memory.working.values()].filter((e) => e.kind === 'food').length} 個の餌`);
    add('食べた数', String(a.stats.foodEaten));
    add('踏査率', `${(a.brain.memory.coverage() * 100).toFixed(0)}%`);
    add('学習', `${a.brain.learner.q.size} 状態 / ${a.brain.learner.updates} 更新`);
    box.append(bar, kv);

    if (d) {
      const t = el('table');
      const head = el('tr');
      for (const h of ['選択肢', 'ルール', 'Q', '合計']) head.append(el('th', {}, h));
      t.append(head);
      OPTION_IDS.forEach((id, i) => {
        const tr = el('tr');
        if (id === d.chosen) tr.className = 'chosen';
        else if (!d.mask[i]) tr.className = 'na';
        const sc = d.scores[i];
        tr.append(
          el('td', {}, OPTION_LABELS[id]),
          el('td', {}, d.ruleScores[i].toFixed(2)),
          el('td', {}, d.qValues[i].toFixed(2)),
          el('td', {}, Number.isFinite(sc) ? sc.toFixed(2) : '—'),
        );
        t.append(tr);
      });
      const h = el('h2', {}, '直近の行動選択');
      box.append(h, t);
    }
    this.ui.inspector.replaceChildren(box);
  }

  private renderMap(a: Agent): void {
    const m = a.brain.memory;
    const c = this.ui.map;
    if (c.width !== m.cols || c.height !== m.rows) {
      c.width = m.cols;
      c.height = m.rows;
    }
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(m.cols, m.rows);
    for (let i = 0; i < m.visits.length; i++) {
      const v = Math.min(1, Math.log1p(m.visits[i]) / 3);
      const f = Math.min(1, m.foodValue[i] / 2);
      img.data[i * 4] = 20 + f * 235;
      img.data[i * 4 + 1] = 24 + v * 80 + f * 120;
      img.data[i * 4 + 2] = 30 + v * 200;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const px = (p: { x: number; z: number }) => {
      const i = m.cellIndex(p);
      return [i % m.cols, Math.floor(i / m.cols)] as const;
    };
    ctx.fillStyle = '#ffe066';
    for (const e of m.working.values()) {
      if (e.kind !== 'food') continue;
      const [x, y] = px(e.pos);
      ctx.fillRect(x, y, 1, 1);
    }
    const [x, y] = px(a.body.pos);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x, y, 1, 1);
  }

  private renderResults(): void {
    if (this.results.length === 0) {
      this.ui.results.replaceChildren(el('div', { class: 'legend' }, 'まだ試行がありません。試行が終わるとここに記録されます。'));
      return;
    }
    const ids = this.results[0].agents.map((a) => a.agentId);
    const t = el('table');
    const head = el('tr');
    head.append(el('th', {}, '試行'));
    for (const id of ids) head.append(el('th', {}, `${id} 餌`), el('th', {}, '初餌(s)'));
    t.append(head);
    for (const r of this.results.slice(-15)) {
      const tr = el('tr');
      tr.append(el('td', {}, `#${r.trial}`));
      for (const a of r.agents) {
        tr.append(el('td', {}, `${a.foodEaten}${a.survived ? '' : '✝'}`), el('td', {}, a.timeToFirstFood?.toFixed(1) ?? '-'));
      }
      t.append(tr);
    }
    const summary = buildResult(this.cfg, this.results, this.minds).summary;
    const s = el('div', { class: 'legend' });
    s.textContent = summary
      .map((x) => `${x.agentId}: 前半平均 ${x.meanFoodFirstHalf.toFixed(1)} → 後半平均 ${x.meanFoodSecondHalf.toFixed(1)} (生存率 ${(x.survivalRate * 100).toFixed(0)}%)`)
      .join(' / ');
    this.ui.results.replaceChildren(el('div', { class: 'legend' }, `全 ${this.results.length} 試行 (直近15件を表示)`), t, s);
  }

  private renderLog(): void {
    const ev = this.sim.events.slice(-12).reverse();
    this.ui.log.replaceChildren(
      ...ev.map((e) =>
        el('div', {}, `${e.t.toFixed(1)}s  ${e.agentId}  ${e.type === 'ate' ? `餌を食べた (+${e.energy})` : '力尽きた'}`),
      ),
    );
  }

  private download(kind: 'json' | 'csv'): void {
    const result = buildResult(this.cfg, this.results, this.minds);
    const body = kind === 'json' ? JSON.stringify(result, null, 2) : toCSV(result);
    const blob = new Blob([body], { type: kind === 'json' ? 'application/json' : 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `chimera_${this.cfg.scenarioId}_${this.cfg.mode}_${this.results.length}trials.${kind}`;
    a.click();
    URL.revokeObjectURL(a.href);
  }
}
