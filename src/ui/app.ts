import type { Agent } from '../agent/agent';
import type { Species } from '../core/types';
import {
  DEFAULT_CONFIG,
  buildMeta,
  buildResult,
  conditionsFile,
  createSimulation,
  parseSaved,
  restoreMinds,
  runTrial,
  toCSV,
  verifyReproducibility,
  type ExperimentConfig,
  type TrialRecord,
} from '../experiment/runner';
import { BUILD_INFO, shortCommit } from '../experiment/buildInfo';
import { SCENARIOS } from '../experiment/scenarios';
import { OPTION_IDS, OPTION_LABELS } from '../mind/options';
import { SceneView, type Layers } from '../render/sceneView';
import type { MindStore, SimEvent, Simulation } from '../sim/simulation';
import { PROFILES } from '../species/profiles';

type RunState = 'stopped' | 'running' | 'paused';
const RUN_LABEL: Record<RunState, string> = { stopped: '停止中', running: '実行中', paused: '一時停止中' };
const SPEEDS = [0.5, 1, 2, 5, 10];
const PANEL_REFRESH_MS = 150;
const deg = (r: number) => `${((r * 180) / Math.PI).toFixed(0)}°`;
const xz = (p: { x: number; z: number }) => `(${p.x.toFixed(1)}, ${p.z.toFixed(1)})`;
/** 実験日時の記録用 (画面側でのみ時計を使う。シミュレーションには渡さない) */
const nowIso = () => new Date().toISOString();

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text = '') => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text) e.textContent = text;
  return e;
};

function table(head: string[], rows: string[][], empty: string): HTMLElement {
  if (rows.length === 0) return el('div', { class: 'legend' }, empty);
  const t = el('table');
  const tr = el('tr');
  for (const h of head) tr.append(el('th', {}, h));
  t.append(tr);
  for (const r of rows) {
    const row = el('tr');
    for (const c of r) row.append(el('td', {}, c));
    t.append(row);
  }
  return t;
}

export function describeEvent(e: SimEvent): string {
  switch (e.type) {
    case 'seen':
      return `ターゲット ${e.targetId} を視認 推定位置 ${xz(e.pos)}`;
    case 'lost':
      return `ターゲット ${e.targetId} が視界から外れた 最後の確認位置 ${xz(e.pos)}`;
    case 'action':
      return `行動: ${OPTION_LABELS[e.action]}${e.forced ? ' (反射)' : ''}${e.explored ? ' (試行錯誤)' : ''}`;
    case 'memory':
      return e.kind === 'food-missing' ? `記憶した位置 ${xz(e.pos)} にターゲットが無かった` : `区域 ${xz(e.pos)} は空だった`;
    case 'ate':
      return `ターゲットに到達 (+${e.energy})`;
    case 'exhausted':
      return '力尽きた';
  }
}

/** 実験施設のコントローラ: 実行制御・描画・観察表示・保存/読込を束ねる */
export class LabApp {
  private cfg: ExperimentConfig = { ...DEFAULT_CONFIG };
  private minds = new Map<string, MindStore>();
  private results: TrialRecord[] = [];
  private trial = 0;
  /** この実験 (結果のまとまり) を開始した日時。最初の試行を始めたときに記録 */
  private startedAt: string | null = null;
  private sim!: Simulation;
  private view: SceneView;
  private state: RunState = 'stopped';
  private speed = 1;
  private layers: Layers = { truth: true, perceived: true, vision: true, trail: true, follow: false };
  private acc = 0;
  private lastFrame = performance.now();
  private lastPanel = 0;
  private busy = false;
  private lastLoggedEvents = -1;
  private ui!: Record<
    'purpose' | 'status' | 'perceived' | 'decision' | 'truth' | 'map' | 'results' | 'log' | 'info' | 'overlay',
    HTMLElement
  > & { start: HTMLButtonElement; pause: HTMLButtonElement; controls: Record<string, HTMLInputElement | HTMLSelectElement> };

  constructor(
    private readonly viewport: HTMLElement,
    private readonly panel: HTMLElement,
  ) {
    this.view = new SceneView(viewport);
    this.buildPanel();
    this.resetTrial();
    requestAnimationFrame((t) => this.frame(t));
  }

  /** 自動テスト (scripts/e2e-smoke.ts) 用の読み取り専用スナップショット */
  debugSnapshot() {
    const a = this.sim.agents[0];
    return {
      state: this.state,
      time: this.sim.time,
      trial: this.trial,
      seed: this.sim.opts.seed,
      results: this.results.length,
      pos: { ...a.body.pos },
      seenIds: a.brain.lastPercept?.visible.filter((o) => o.kind === 'food').map((o) => o.id) ?? [],
      events: this.sim.events.length,
      fingerprint: this.sim.fingerprint(),
      info: this.ui.info.textContent ?? '',
    };
  }

  // ---------- 実行制御 ----------

  /** 同じ初期条件 (施設・シード・試行番号) で t=0 に戻す */
  private resetTrial(): void {
    this.sim = createSimulation(this.cfg, this.trial, this.minds);
    this.view.build(this.sim);
    this.state = 'stopped';
    this.acc = 0;
    this.lastLoggedEvents = -1;
    this.refreshPanel();
  }

  private start(): void {
    if (this.sim.done) this.resetTrial();
    this.startedAt ??= nowIso();
    this.state = 'running';
    this.refreshPanel();
  }

  private togglePause(): void {
    if (this.state === 'running') this.state = 'paused';
    else if (this.state === 'paused') this.state = 'running';
    this.refreshPanel();
  }

  /** 試行を終了して結果を記録する。次の「開始」は次の試行番号から始まる。 */
  private stop(): void {
    if (this.sim.time > 0) {
      this.results.push({ trial: this.trial, ...this.sim.finalize(), recordedAt: nowIso() });
      this.trial++;
      this.renderResults();
    }
    this.resetTrial();
  }

  private applyConfig(next: ExperimentConfig, keepData = false): void {
    this.cfg = { ...next, persistLongTerm: next.mode !== 'rule-only' };
    if (!keepData) {
      this.minds.clear();
      this.results = [];
      this.trial = 0;
      this.startedAt = null;
    }
    this.syncControls();
    this.renderResults();
    this.resetTrial();
  }

  private async runBatch(n: number): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.state = 'stopped';
    this.startedAt ??= nowIso();
    for (let i = 0; i < n; i++) {
      this.ui.info.textContent = `一括実行中… ${i + 1}/${n}`;
      this.results.push({ ...runTrial(this.cfg, this.trial++, this.minds), recordedAt: nowIso() });
      await new Promise((r) => setTimeout(r, 0));
    }
    this.ui.info.textContent = `${n} 試行を描画なしで実行しました`;
    this.busy = false;
    this.renderResults();
    this.resetTrial();
  }

  private checkReproducibility(): void {
    const v = verifyReproducibility(this.cfg, this.trial);
    this.ui.info.textContent = v.ok
      ? `✓ 再現性OK: 試行 #${this.trial} を同じ条件で2回実行し、指紋が一致 (${v.a})`
      : `✗ 再現性NG: ${v.a} ≠ ${v.b}`;
  }

  // ---------- ループ ----------

  private frame(now: number): void {
    const realDt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    if (this.state === 'running' && !this.busy) {
      this.acc += realDt * this.speed;
      let steps = 0;
      while (this.acc >= 0.05 && steps < 1000) {
        this.sim.step();
        this.acc -= 0.05;
        steps++;
        if (this.sim.done) {
          this.stop();
          break;
        }
      }
    }
    this.view.sync(this.sim, this.layers, this.state === 'running' ? realDt * this.speed : 0);
    if (now - this.lastPanel > PANEL_REFRESH_MS) {
      this.lastPanel = now;
      if (this.state === 'running') this.refreshPanel();
    }
    requestAnimationFrame((t) => this.frame(t));
  }

  // ---------- パネルの構築 ----------

  private buildPanel(): void {
    const p = this.panel;
    const lab = (t: string, c: HTMLElement) => {
      const l = el('label', {}, t);
      l.append(c);
      return l;
    };
    const check = (on: boolean) => {
      const c = el('input', { type: 'checkbox' });
      c.checked = on;
      return c;
    };

    const build = `v${BUILD_INFO.version} (${shortCommit(BUILD_INFO.commit)})`;
    p.append(el('h1', {}, 'CHIMERA LAB'), el('div', { class: 'sub' }, `${build} — 仮想動物の知覚・探索 観察施設`));

    // 実験条件
    p.append(el('h2', {}, '実験条件'));
    const scenario = el('select');
    for (const s of SCENARIOS) scenario.append(el('option', { value: s.id }, s.name));
    const species = el('select');
    for (const sp of Object.values(PROFILES)) species.append(el('option', { value: sp.species }, sp.label));
    const seed = el('input', { type: 'number' });
    const learning = check(false);
    const purpose = el('p', { class: 'purpose' });
    p.append(
      lab('施設', scenario),
      purpose,
      lab('実験体', species),
      lab('乱数シード', seed),
      lab('学習 (経験学習)', learning),
    );
    const onCfg = () =>
      this.applyConfig({
        ...this.cfg,
        scenarioId: scenario.value,
        scenario: undefined,
        species: species.value as Species,
        seed: Number(seed.value) || 0,
        mode: learning.checked ? 'hybrid' : 'rule-only',
      });
    for (const c of [scenario, species, seed, learning]) c.addEventListener('change', onCfg);

    const io = el('div', { class: 'row' });
    const saveCond = el('button', {}, '条件を保存');
    saveCond.onclick = () => this.download('conditions');
    const load = el('button', {}, '条件・データを読込');
    const file = el('input', { type: 'file', accept: '.json,application/json' });
    file.style.display = 'none';
    load.onclick = () => file.click();
    file.onchange = () => void this.load(file);
    io.append(saveCond, load, file);
    p.append(io);

    // 実行
    p.append(el('h2', {}, '実行'));
    const run = el('div', { class: 'row' });
    const start = el('button', { class: 'primary' }, '▶ 開始');
    start.onclick = () => this.start();
    const pause = el('button', {}, '❚❚ 一時停止');
    pause.onclick = () => this.togglePause();
    const stop = el('button', {}, '■ 停止');
    stop.title = '試行を終了して結果を記録';
    stop.onclick = () => this.stop();
    const reset = el('button', {}, '↺ リセット');
    reset.title = '同じ初期条件で t=0 に戻す (結果は記録しない)';
    reset.onclick = () => this.resetTrial();
    run.append(start, pause, stop, reset);
    p.append(run);
    const speedRow = el('div', { class: 'row' });
    const speedBtns = SPEEDS.map((s) => {
      const b = el('button', {}, `${s}×`);
      b.onclick = () => {
        this.speed = s;
        speedBtns.forEach((x, i) => x.classList.toggle('on', SPEEDS[i] === s));
      };
      return b;
    });
    speedBtns[SPEEDS.indexOf(1)].classList.add('on');
    speedRow.append(el('span', { class: 'legend' }, '速度'), ...speedBtns);
    p.append(speedRow);
    const tools = el('div', { class: 'row' });
    const repro = el('button', {}, '再現性を確認');
    repro.onclick = () => this.checkReproducibility();
    const batch = el('button', {}, '10試行を一括実行');
    batch.onclick = () => void this.runBatch(10);
    tools.append(repro, batch);
    const info = el('div', { class: 'legend' });
    const status = el('div', { class: 'status' });
    p.append(tools, info, status);

    // 表示
    p.append(el('h2', {}, '表示'));
    const layerRow = el('div', { class: 'layers' });
    const layerDefs: [keyof Layers, string][] = [
      ['truth', '真の世界'],
      ['perceived', '動物の認識'],
      ['vision', '視野'],
      ['trail', '軌跡'],
      ['follow', 'カメラ追従'],
    ];
    for (const [k, label] of layerDefs) {
      const c = check(this.layers[k]);
      c.onchange = () => (this.layers[k] = c.checked);
      const l = el('label', { class: 'chip' });
      l.append(c, document.createTextNode(label));
      layerRow.append(l);
    }
    const camReset = el('button', {}, 'カメラを戻す');
    camReset.onclick = () => this.view.resetCamera();
    p.append(layerRow, camReset);

    // 動物の認識
    const perceived = el('div');
    const decision = el('div');
    const map = el('canvas', { class: 'map' });
    p.append(
      el('h2', { class: 'perceived' }, '動物の認識 — 動物が知っていること'),
      perceived,
      el('h3', {}, '探索履歴 (記憶マップ)'),
      map,
      el('div', { class: 'legend' }, '青: 滞在した場所 / 黄: 最後に確認したターゲット / 白: 現在地'),
      decision,
    );

    // 真の世界
    const truth = el('div');
    p.append(el('h2', { class: 'truth' }, '真の世界情報 — デバッグ用 (動物は参照できない)'), truth);

    // 結果・ログ
    p.append(el('h2', {}, '結果'));
    const results = el('div');
    const ex = el('div', { class: 'row' });
    for (const [k, label] of [
      ['data', '実験データ保存 (JSON)'],
      ['csv', 'CSV'],
      ['log', '試行ログ (JSON)'],
    ] as const) {
      const b = el('button', {}, label);
      b.onclick = () => this.download(k);
      ex.append(b);
    }
    p.append(results, ex);
    const log = el('div', { class: 'log' });
    p.append(el('h2', {}, 'イベントログ'), log);

    const overlay = el('div', { class: 'overlay' });
    const legend = el('div', { class: 'overlay legend-box' });
    legend.innerHTML =
      '<div><b class="sw truth"></b>真のターゲット位置 (動物は参照不可)</div>' +
      '<div><b class="sw seen"></b>視認中のターゲット (推定位置)</div>' +
      '<div><b class="sw mem"></b>最後に確認した位置 (記憶)</div>' +
      '<div><b class="sw goal"></b>現在の移動目標</div>' +
      '<div class="legend">左ドラッグ: 回転 / 右ドラッグ: 移動 / ホイール: ズーム</div>';
    this.viewport.append(overlay, legend);

    this.ui = {
      purpose, status, perceived, decision, truth, map, results, log, info, overlay, start, pause,
      controls: { scenario, species, seed, learning },
    };
    this.syncControls();
    this.renderResults();
  }

  private syncControls(): void {
    const c = this.ui.controls;
    (c.scenario as HTMLSelectElement).value = this.cfg.scenarioId;
    (c.species as HTMLSelectElement).value = this.cfg.species;
    (c.seed as HTMLInputElement).value = String(this.cfg.seed);
    (c.learning as HTMLInputElement).checked = this.cfg.mode !== 'rule-only';
  }

  // ---------- パネルの更新 ----------

  private refreshPanel(): void {
    const s = this.sim;
    const a = s.agents[0];
    this.ui.purpose.textContent = s.scenario.purpose;
    this.ui.pause.textContent = this.state === 'paused' ? '▶ 再開' : '❚❚ 一時停止';
    this.ui.pause.disabled = this.state === 'stopped';
    this.ui.status.textContent = `${RUN_LABEL[this.state]} · 試行 #${this.trial} · 試行シード ${s.opts.seed} · 実験時間 ${s.time.toFixed(1)} / ${s.scenario.duration}s`;
    this.ui.overlay.textContent = `${s.scenario.name} · ${a.profile.label} · 学習${this.cfg.mode === 'rule-only' ? 'OFF' : 'ON'} · ${RUN_LABEL[this.state]} · ${s.time.toFixed(1)}s`;
    this.renderPerceived(a);
    this.renderDecision(a);
    this.renderTruth(a);
    this.renderMap(a);
    this.renderLog();
  }

  private renderPerceived(a: Agent): void {
    const p = a.brain.lastPercept;
    const cur = a.brain.current;
    const sen = a.profile.senses;
    const kv = el('div', { class: 'kv' });
    const add = (k: string, v: string) => kv.append(el('span', {}, k), el('span', {}, v));
    add('行動状態', cur ? OPTION_LABELS[cur.id] + (a.alive ? '' : ' (停止)') : '—');
    add('移動目標', cur?.target ? xz(cur.target) : '—');
    add('エネルギー', `${a.energy.toFixed(1)} / ${a.profile.physiology.maxEnergy}`);
    add('視覚センサー', `視野角 ${sen.fovDeg}° / 視認距離 ${sen.visionRange}m`);
    add('嗅覚センサー', this.cfg.smell ? (p ? p.smell.intensity.toFixed(2) : '—') : 'OFF');
    add('体性感覚', p ? `${p.blocked ? '前方に障害物' : '前方クリア'}${p.stuck ? ' / 行き詰まり' : ''}` : '—');
    add('踏査率', `${(a.brain.memory.coverage() * 100).toFixed(0)}%`);

    const seen = p?.visible.filter((o) => o.kind === 'food') ?? [];
    const seenTable = table(
      ['ID', '距離', '方位', '推定位置'],
      seen.map((o) => [o.id, `${o.distance.toFixed(1)}m`, deg(o.bearing), xz(o.pos)]),
      '視認中のターゲットなし',
    );
    const now = this.sim.time;
    const seenIds = new Set(seen.map((o) => o.id));
    const mem = [...a.brain.memory.working.values()].filter((e) => e.kind === 'food');
    const memTable = table(
      ['ID', '最後に確認した位置', '経過'],
      mem.map((e) => [e.id + (seenIds.has(e.id) ? ' (視認中)' : ''), xz(e.pos), `${(now - e.lastSeen).toFixed(1)}s前`]),
      '記憶しているターゲットなし',
    );
    this.ui.perceived.replaceChildren(kv, el('h3', {}, `視認中のターゲット (${seen.length})`), seenTable, el('h3', {}, '最後に確認した位置'), memTable);
  }

  private renderDecision(a: Agent): void {
    const d = a.brain.lastDecision;
    if (!d) {
      this.ui.decision.replaceChildren();
      return;
    }
    const learning = this.cfg.mode !== 'rule-only';
    const head = learning ? ['選択肢', 'ルール', '学習値', '合計'] : ['選択肢', 'ルール点'];
    const t = el('table');
    const hr = el('tr');
    for (const h of head) hr.append(el('th', {}, h));
    t.append(hr);
    OPTION_IDS.forEach((id, i) => {
      if (!this.cfg.smell && id === 'follow_scent') return;
      const tr = el('tr');
      if (id === d.chosen) tr.className = 'chosen';
      else if (!d.mask[i]) tr.className = 'na';
      tr.append(el('td', {}, OPTION_LABELS[id]), el('td', {}, d.mask[i] ? d.ruleScores[i].toFixed(2) : '—'));
      if (learning) {
        tr.append(el('td', {}, d.qValues[i].toFixed(2)), el('td', {}, Number.isFinite(d.scores[i]) ? d.scores[i].toFixed(2) : '—'));
      }
      t.append(tr);
    });
    this.ui.decision.replaceChildren(el('h3', {}, `行動選択の内訳 (${d.time.toFixed(1)}s, 灰色 = 選べない)`), t);
  }

  private renderTruth(a: Agent): void {
    const seenIds = new Set(a.brain.lastPercept?.visible.map((o) => o.id) ?? []);
    const kv = el('div', { class: 'kv' });
    kv.append(el('span', {}, '実験体の真の位置'), el('span', {}, `${xz(a.body.pos)} 向き ${deg(a.body.heading)} 速度 ${a.body.speed.toFixed(2)}m/s`));
    const t = table(
      ['ID', '真の位置', '状態'],
      this.sim.world.food.map((f) => [
        `food:${f.id}`,
        xz(f.pos),
        !f.active ? `再出現待ち (${Math.max(0, f.respawnAt - this.sim.world.time).toFixed(1)}s)` : seenIds.has(`food:${f.id}`) ? '視認されている' : '視認されていない',
      ]),
      'ターゲットなし',
    );
    this.ui.truth.replaceChildren(kv, t);
  }

  private renderMap(a: Agent): void {
    const m = a.brain.memory;
    const c = this.ui.map as HTMLCanvasElement;
    if (c.width !== m.cols || c.height !== m.rows) {
      c.width = m.cols;
      c.height = m.rows;
    }
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(m.cols, m.rows);
    for (let i = 0; i < m.visits.length; i++) {
      const v = Math.min(1, Math.log1p(m.visits[i]) / 3);
      img.data[i * 4] = 18 + v * 30;
      img.data[i * 4 + 1] = 22 + v * 110;
      img.data[i * 4 + 2] = 28 + v * 210;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const px = (p: { x: number; z: number }) => {
      const i = m.cellIndex(p);
      return [i % m.cols, Math.floor(i / m.cols)] as const;
    };
    ctx.fillStyle = '#ffd84f';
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
    if (!this.ui) return;
    if (this.results.length === 0) {
      this.ui.results.replaceChildren(el('div', { class: 'legend' }, 'まだ記録された試行はありません (■ 停止 または時間切れで記録)。'));
      return;
    }
    const rows = this.results.slice(-12).map((r) => {
      const a = r.agents[0];
      return [`#${r.trial}`, String(a.foodEaten), a.timeToFirstFood?.toFixed(1) ?? '-', `${(a.coverage * 100).toFixed(0)}%`, r.fingerprint];
    });
    this.ui.results.replaceChildren(
      el('div', { class: 'legend' }, `全 ${this.results.length} 試行 (直近12件)`),
      table(['試行', '到達数', '初到達(s)', '踏査率', '指紋'], rows, ''),
    );
  }

  private renderLog(): void {
    const ev = this.sim.events;
    if (ev.length === this.lastLoggedEvents) return;
    this.lastLoggedEvents = ev.length;
    this.ui.log.replaceChildren(
      ...ev.slice(-60).reverse().map((e) => el('div', { class: `ev ev-${e.type}` }, `${e.t.toFixed(1)}s  ${describeEvent(e)}`)),
    );
  }

  // ---------- 保存・読込 ----------

  private download(kind: 'conditions' | 'data' | 'csv' | 'log'): void {
    let body: string;
    let name: string;
    const tag = `${this.cfg.scenarioId}_${this.cfg.species}_seed${this.cfg.seed}`;
    const times = { startedAt: this.startedAt, savedAt: nowIso() };
    if (kind === 'conditions') {
      body = JSON.stringify(conditionsFile(this.cfg, times), null, 2);
      name = `chimera_conditions_${tag}.json`;
    } else if (kind === 'log') {
      body = JSON.stringify(
        {
          kind: 'chimera-trial-log',
          meta: buildMeta(this.cfg, times),
          config: conditionsFile(this.cfg).config,
          trial: this.trial,
          seed: this.sim.opts.seed,
          time: this.sim.time,
          fingerprint: this.sim.fingerprint(),
          events: this.sim.events,
          trajectories: Object.fromEntries(this.sim.trajectories),
        },
        null,
        2,
      );
      name = `chimera_log_${tag}_trial${this.trial}.json`;
    } else {
      const result = buildResult(this.cfg, this.results, this.minds, times);
      body = kind === 'data' ? JSON.stringify(result, null, 2) : toCSV(result);
      name = `chimera_data_${tag}_${this.results.length}trials.${kind === 'data' ? 'json' : 'csv'}`;
    }
    const blob = new Blob([body], { type: kind === 'csv' ? 'text/csv' : 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  private async load(input: HTMLInputElement): Promise<void> {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    try {
      const { config, result } = parseSaved(JSON.parse(await f.text()));
      if (result) {
        this.minds = restoreMinds(result.minds);
        this.results = result.trials;
        this.trial = result.trials.length;
        this.applyConfig(config, true);
        this.startedAt = result.meta?.startedAt ?? null;
        this.ui.info.textContent = `実験データを読み込みました (${result.trials.length} 試行・学習状態を復元)`;
      } else {
        this.applyConfig(config);
        this.ui.info.textContent = '条件を読み込みました (施設配置・シード・実験体)';
      }
    } catch (e) {
      this.ui.info.textContent = `読込エラー: ${(e as Error).message}`;
    }
  }
}
