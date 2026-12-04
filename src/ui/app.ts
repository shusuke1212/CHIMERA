import type { Agent } from '../agent/agent';
import { wrapAngle } from '../core/math';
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
import { BUILD_INFO, CHANNEL_LABELS, channelFromPath, shortCommit } from '../experiment/buildInfo';
import { SCENARIOS } from '../experiment/scenarios';
import { Brain } from '../mind/brain';
import { DriveBrain, MOTIVE_LABELS, REASON_LABELS, type DriveSample, type Motive } from '../mind/driveBrain';
import { DRIVE_KEYS, DRIVE_LABELS, type DriveLevels } from '../mind/drives';
import { MIND_MODEL_LABELS, MIND_MODEL_SHORT, UI_MIND_MODELS, hasGoals, hasHead, hasSpace, isAfModel, isResearchModel, type Ablation, type MindModel } from '../mind/mind';
import { AF, AF_CHANGE_LABELS, AF_KIND_LABELS, AfBrain, SPEED_LABELS, describe as describeAf, type AfCandidate } from '../mind/afBrain';
import { AFR, AFR_END_LABELS, AFR_STOP_LABELS, AFR_TERM_LABELS, AfrBrain, type AfrTerm } from '../mind/afrBrain';
import type { MotorEpisode } from '../mind/motorEpisodes';
import { SPACE_CHANNEL_LABELS, TALL } from '../mind/spaceBelief';
import { MOTION_MODE_LABELS, PASSABILITIES, PASSABILITY_LABELS, assessCell, bodyCapabilities, surfaceMeaning, type CellAssessment } from '../mind/traversal';
import { GOAL_KIND_LABELS, GOAL_OUTCOME_LABELS, GOAL_OUTCOMES, GoalBrain } from '../mind/goalBrain';
import { FIXATION_BIN_LABELS } from '../sim/gaze';
import { PerfMonitor, perfRequested } from './perf';
import { END_REASON_LABELS, END_REASONS, MOVING_SPEED } from '../sim/observer';
import { APPROACH_LABELS, APPROACH_OUTCOMES } from '../sim/relations';
import { OPTION_IDS, OPTION_LABELS, type OptionId } from '../mind/options';
import { SPACE_COLORS, SceneView, type Layers, type SpaceSnapshot } from '../render/sceneView';
import type { AgentTrialMetrics, MindStore, SimEvent, Simulation } from '../sim/simulation';
import { PHYSIOLOGY_CONDITIONS, PHYSIOLOGY_LABELS, PROFILES } from '../species/profiles';
import { PLACE_REVISIT_AFTER, REVISIT_AFTER } from '../sim/survey';

type RunState = 'stopped' | 'running' | 'paused';
const RUN_LABEL: Record<RunState, string> = { stopped: '停止中', running: '実行中', paused: '一時停止中' };
const SPEEDS = [0.5, 1, 2, 5, 10];
const PANEL_REFRESH_MS = 150;
const deg = (r: number) => `${((r * 180) / Math.PI).toFixed(0)}°`;
const xz = (p: { x: number; z: number }) => `(${p.x.toFixed(1)}, ${p.z.toFixed(1)})`;
/** 実験日時の記録用 (画面側でのみ時計を使う。シミュレーションには渡さない) */
const nowIso = () => new Date().toISOString();
/** 実験場の URL (記録用)。クエリとハッシュは含めない */
const siteUrl = () => (typeof location === 'undefined' ? null : `${location.origin}${location.pathname}`);
const CHANNEL = channelFromPath(typeof location === 'undefined' ? '' : location.pathname);

/** 画面の条件から比較条件を作る。研究用モデル以外は無し。「頭を正面に固定」は B1・C1、「目的の保持なし」は C1 のときだけ */
function ablationFor(model: MindModel, prev: Ablation | undefined, headFixed: boolean, goalOff: boolean): Ablation | undefined {
  if (!isResearchModel(model)) return undefined;
  const { head: _head, goalRetention: _goal, motorFailure: _motor, spaceBelief: _space, motorEpisodes: _ep, ...rest } = prev ?? {};
  const next: Ablation = {
    ...rest,
    ...(hasHead(model) && headFixed ? { head: false } : {}),
    ...(hasGoals(model) && goalOff ? { goalRetention: false } : {}),
    ...(hasGoals(model) && prev?.motorFailure === false ? { motorFailure: false } : {}),
    ...(hasSpace(model) && prev?.spaceBelief === false ? { spaceBelief: false } : {}),
    ...(model === 'c2b1' && prev?.motorEpisodes === false ? { motorEpisodes: false } : {}),
  };
  return Object.keys(next).length > 0 ? next : undefined;
}

/** 比較表の列: 画面で選べる知能 + B1 で頭を正面に固定した比較条件 */
interface CompareColumn {
  key: string;
  label: string;
  model: MindModel;
  ablation?: Ablation;
}
const ALL_COMPARE_COLUMNS: CompareColumn[] = [
  ...UI_MIND_MODELS.map((m) => ({ key: m, label: m === 'v0.1' ? 'v0.1 (基準)' : MIND_MODEL_SHORT[m], model: m })),
  { key: 'b1-head-fixed', label: 'B1 頭固定', model: 'b1', ablation: { head: false } },
];
/** 比較する組 (スマートフォンで表が長くならないよう選べる) */
const COMPARE_SETS: Record<string, { label: string; keys: string[] }> = {
  all: { label: 'すべて', keys: ['v0.1', 'drives', 'r1', 'b1', 'b1-head-fixed', 'c1'] },
  base: { label: '基準 (v0.1・v0.2・R1)', keys: ['v0.1', 'drives', 'r1'] },
  b1: { label: 'B1 (R1・B1・B1 頭固定)', keys: ['r1', 'b1', 'b1-head-fixed'] },
  c1: { label: 'C1 (B1・C1)', keys: ['b1', 'c1'] },
  c2a: { label: 'C2a (C1・C2a)', keys: ['c1', 'c2a'] },
  c2b1: { label: 'C2b-1 (C2a・C2b-1)', keys: ['c2a', 'c2b1'] },
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text = '') => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text) e.textContent = text;
  return e;
};

/** (C2a・AF-3) 個体の空間の特徴の信念 (持たない知能では null) */
function spaceOf(a: Agent) {
  return a.brain instanceof GoalBrain || a.brain instanceof AfBrain ? a.brain.space : null;
}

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

/** 内部状態の表示色 (真の世界の橙・認識の水色/黄とは別の色にする) */
const DRIVE_COLORS: Record<keyof DriveLevels, string> = {
  energy: '#7ee08a',
  hunger: '#ff6b6b',
  fatigue: '#b48cff',
  curiosity: '#5ab4ff',
};
const HISTORY_SECONDS = 120;

/** 内部状態の時系列を描く (外部ライブラリなし) */
function drawHistory(c: HTMLCanvasElement, h: DriveSample[]): void {
  const ctx = c.getContext('2d');
  if (!ctx) return;
  const w = c.width;
  const ht = c.height;
  ctx.clearRect(0, 0, w, ht);
  ctx.strokeStyle = '#2a323b';
  ctx.lineWidth = 1;
  for (const y of [0.25, 0.5, 0.75]) {
    ctx.beginPath();
    ctx.moveTo(0, ht * y);
    ctx.lineTo(w, ht * y);
    ctx.stroke();
  }
  if (h.length < 2) return;
  const tEnd = h[h.length - 1][0];
  const tStart = Math.max(h[0][0], tEnd - HISTORY_SECONDS);
  const span = Math.max(1, tEnd - tStart);
  DRIVE_KEYS.forEach((k, idx) => {
    ctx.strokeStyle = DRIVE_COLORS[k];
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let started = false;
    for (const s of h) {
      if (s[0] < tStart) continue;
      const x = ((s[0] - tStart) / span) * (w - 2) + 1;
      const y = (1 - s[idx + 1]) * (ht - 4) + 2;
      if (started) ctx.lineTo(x, y);
      else {
        ctx.moveTo(x, y);
        started = true;
      }
    }
    ctx.stroke();
  });
}

/**
 * (dev.20) 空間の推定を表示する範囲 (記憶の区画の列・行)。施設の格子 (既存のモデル) は全体。
 * 自分の記憶の容量の格子 (afr) は、証拠のある範囲に余白 (2 区画) を付け、8 区画単位に広げた範囲 (描き直しのたびに大きさが変わらないように)
 */
function spaceWindow(sb: { anchor: 'world' | 'self'; cols: number; rows: number; touchedBounds: { c0: number; c1: number; r0: number; r1: number } }) {
  if (sb.anchor === 'world') return { c0: 0, r0: 0, cols: sb.cols, rows: sb.rows };
  const b = sb.touchedBounds;
  if (!Number.isFinite(b.c0)) return { c0: Math.floor(sb.cols / 2), r0: Math.floor(sb.rows / 2), cols: 1, rows: 1 };
  const span = (lo: number, hi: number, max: number) => {
    const a = Math.max(0, lo - 2);
    const len = Math.min(max - a, Math.ceil((hi + 3 - a) / 8) * 8);
    return [a, len] as const;
  };
  const [c0, cols] = span(b.c0, b.c1, sb.cols);
  const [r0, rows] = span(b.r0, b.r1, sb.rows);
  return { c0, r0, cols, rows };
}

function saveFile(name: string, body: string, type: string): void {
  const blob = new Blob([body], { type });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
}

export function describeEvent(e: SimEvent): string {
  switch (e.type) {
    case 'seen':
      return `ターゲット ${e.targetId} を視認 推定位置 ${xz(e.pos)}`;
    case 'lost':
      return `ターゲット ${e.targetId} が視界から外れた 最後の確認位置 ${xz(e.pos)}`;
    case 'action':
      if (e.motive) {
        const reason = REASON_LABELS[e.reason as keyof typeof REASON_LABELS] ?? e.reason;
        return `行動: ${OPTION_LABELS[e.action]} (動機: ${MOTIVE_LABELS[e.motive as Motive] ?? e.motive} / ${reason})`;
      }
      return `行動: ${OPTION_LABELS[e.action]}${e.forced ? ' (反射)' : ''}${e.explored ? ' (試行錯誤)' : ''}`;
    case 'memory':
      return e.kind === 'food-missing' ? `記憶した位置 ${xz(e.pos)} にターゲットが無かった` : `区域 ${xz(e.pos)} は空だった`;
    case 'ate':
      return `ターゲットに到達 (+${e.energy})`;
    case 'exhausted':
      return '力尽きた';
    case 'action-end':
      return `　└ ${OPTION_LABELS[e.action]} 終了: ${END_REASON_LABELS[e.reason]} (${e.duration.toFixed(1)}秒、うち移動 ${e.moving.toFixed(1)}秒)`;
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
  private layers: Layers = { truth: true, perceived: true, vision: true, trail: true, follow: false, space: true };
  /** (C2a) 空間の推定の表示用スナップショットと、その時点の評価 (区画ごと) */
  private spaceSnap: SpaceSnapshot | null = null;
  private spaceAssess: CellAssessment[] = [];
  private spaceAt = -Infinity;
  private spaceSimAt = -Infinity;
  /** (C2a) マップで選んだ区画 (-1 は未選択) */
  private selectedCell = -1;
  private acc = 0;
  private lastFrame = performance.now();
  private lastPanel = 0;
  private busy = false;
  private lastLoggedEvents = -1;
  /** (dev.19) 処理負荷の計測。URL に ?perf=1 があるときだけ作る (通常は null で、計測の処理も動かない) */
  private perf: PerfMonitor | null = null;
  private ui!: Record<
    'purpose' | 'status' | 'perceived' | 'drives' | 'decision' | 'truth' | 'map' | 'mapTitle' | 'mapLegend' | 'space' | 'episodes' | 'results' | 'compare' | 'log' | 'info' | 'overlay',
    HTMLElement
  > & { start: HTMLButtonElement; pause: HTMLButtonElement; controls: Record<string, HTMLInputElement | HTMLSelectElement> };

  constructor(
    private readonly viewport: HTMLElement,
    private readonly panel: HTMLElement,
  ) {
    this.view = new SceneView(viewport);
    if (perfRequested(location.search)) {
      const perf = new PerfMonitor(viewport, { version: BUILD_INFO.version, commit: shortCommit(BUILD_INFO.commit), channel: CHANNEL });
      perf.setContext(() => ({ mind: this.cfg.mindModel ?? 'v0.1', scenario: this.cfg.scenarioId, species: this.cfg.species, trial: String(this.trial) }));
      // 表示用の空間の推定 (パネルの更新の中) の時間も分けて測る
      const snap = this.updateSpaceSnapshot.bind(this);
      this.updateSpaceSnapshot = (a: Agent) => perf.timeSnapshot(() => snap(a));
      this.perf = perf;
    }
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
      mindModel: a.mindModel,
      drives: a.brain instanceof DriveBrain ? a.brain.drives.levels() : null,
      action: a.brain.current?.id ?? null,
      head: a.body.headAngle,
    };
  }

  // ---------- 実行制御 ----------

  /** 同じ初期条件 (施設・シード・試行番号) で t=0 に戻す */
  private resetTrial(): void {
    this.sim = createSimulation(this.cfg, this.trial, this.minds);
    this.perf?.attach(this.sim);
    this.view.build(this.sim);
    this.spaceSnap = null;
    this.spaceAssess = [];
    this.spaceAt = -Infinity;
    this.spaceSimAt = -Infinity;
    this.selectedCell = -1;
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
    const interval = now - this.lastFrame;
    const realDt = Math.min(0.1, interval / 1000);
    this.lastFrame = now;
    // (dev.19) ?perf=1 のときだけ時刻を取る (通常は performance.now を呼ばない)
    const perf = this.perf;
    const t0 = perf ? performance.now() : 0;
    const running = this.state === 'running' && !this.busy;
    let steps = 0;
    if (running) {
      this.acc += realDt * this.speed;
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
    const t1 = perf ? performance.now() : 0;
    this.view.sync(this.sim, this.layers, this.state === 'running' ? realDt * this.speed : 0);
    const t2 = perf ? performance.now() : 0;
    this.view.setSpace(this.spaceSnap, this.layers.space);
    const t3 = perf ? performance.now() : 0;
    if (now - this.lastPanel > PANEL_REFRESH_MS) {
      this.lastPanel = now;
      if (this.state === 'running') this.refreshPanel();
    }
    if (perf) perf.frame({ interval, speed: this.speed, running, steps, sim: t1 - t0, render: t2 - t1, space: t3 - t2, panel: performance.now() - t3 });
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

    const channel = CHANNEL_LABELS[CHANNEL];
    const build = `v${BUILD_INFO.version} (${shortCommit(BUILD_INFO.commit)}) · ${channel}`;
    p.append(el('h1', {}, 'CHIMERA LAB'), el('div', { class: 'sub' }, `${build} — 仮想動物の知覚・探索 観察施設`));

    // 実験条件
    p.append(el('h2', {}, '実験条件'));
    const scenario = el('select');
    for (const s of SCENARIOS) scenario.append(el('option', { value: s.id }, s.name));
    const species = el('select');
    for (const sp of Object.values(PROFILES)) species.append(el('option', { value: sp.species }, sp.label));
    const seed = el('input', { type: 'number' });
    const mind = el('select');
    for (const m of UI_MIND_MODELS) mind.append(el('option', { value: m }, MIND_MODEL_LABELS[m]));
    const learning = check(false);
    const headFixed = check(false);
    const goalOff = check(false);
    const physiology = el('select');
    for (const ph of PHYSIOLOGY_CONDITIONS) physiology.append(el('option', { value: ph.id }, PHYSIOLOGY_LABELS[ph.id] ?? ph.id));
    const purpose = el('p', { class: 'purpose' });
    p.append(
      lab('施設', scenario),
      purpose,
      lab('実験体', species),
      lab('乱数シード', seed),
      lab('知能', mind),
      lab('学習 (経験学習・v0.1 のみ)', learning),
      lab('頭を正面に固定 (B1・C1 の比較条件)', headFixed),
      lab('目的の保持なし (C1 の比較条件。B1 と同じ)', goalOff),
      lab('生理条件 (研究用。P0 = 現行)', physiology),
    );
    const onCfg = () =>
      this.applyConfig({
        ...this.cfg,
        scenarioId: scenario.value,
        scenario: undefined,
        species: species.value as Species,
        seed: Number(seed.value) || 0,
        mindModel: mind.value as MindModel,
        ablation: ablationFor(mind.value as MindModel, this.cfg.ablation, headFixed.checked, goalOff.checked),
        // v0.2 の知能は学習しない (E1 の範囲外)
        mode: learning.checked && mind.value === 'v0.1' ? 'hybrid' : 'rule-only',
        // P0 (現行) は記録しない (従来の条件ファイルと同じ形)。実験記録の meta には常に生理条件を残す
        physiology: physiology.value === 'P0' ? undefined : { ...PHYSIOLOGY_CONDITIONS.find((x) => x.id === physiology.value)! },
      });
    for (const c of [scenario, species, mind, seed, learning, headFixed, goalOff, physiology]) c.addEventListener('change', onCfg);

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
    const compareBtn = el('button', {}, '旧知能と新知能を比較 (各10試行)');
    const compareSet = el('select');
    for (const [k, v] of Object.entries(COMPARE_SETS)) compareSet.append(el('option', { value: k }, v.label));
    compareBtn.onclick = () => void this.compareModels(10, compareSet.value);
    tools.append(repro, batch, compareBtn, lab('比較の組', compareSet));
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
      ['space', '空間の推定 (C2a)'],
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
    const drives = el('div');
    const decision = el('div');
    const map = el('canvas', { class: 'map' });
    const mapTitle = el('h3', {}, '探索履歴 (記憶マップ)');
    const mapLegend = el('div', { class: 'legend' }, '青: 滞在した場所 / 黄: 最後に確認したターゲット / 白: 現在地');
    // (C2a) 空間の推定 (C2a のときだけ中身が入る)
    const space = el('div');
    const episodes = el('div');
    p.append(
      el('h2', { class: 'perceived' }, '動物の認識 — 動物が知っていること'),
      drives,
      perceived,
      mapTitle,
      map,
      mapLegend,
      space,
      episodes,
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
    const compare = el('div');
    p.append(results, ex, el('h2', {}, '旧知能と新知能の比較'), compare);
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
      purpose, status, perceived, drives, decision, truth, map, mapTitle, mapLegend, space, episodes, results, compare, log, info, overlay, start, pause,
      controls: { scenario, species, mind, seed, learning, headFixed, goalOff, physiology },
    };
    this.syncControls();
    this.renderResults();
  }

  private syncControls(): void {
    const c = this.ui.controls;
    (c.scenario as HTMLSelectElement).value = this.cfg.scenarioId;
    (c.species as HTMLSelectElement).value = this.cfg.species;
    (c.seed as HTMLInputElement).value = String(this.cfg.seed);
    (c.mind as HTMLSelectElement).value = this.cfg.mindModel ?? 'v0.1';
    (c.learning as HTMLInputElement).checked = this.cfg.mode !== 'rule-only';
    (c.learning as HTMLInputElement).disabled = (this.cfg.mindModel ?? 'v0.1') !== 'v0.1';
    (c.headFixed as HTMLInputElement).checked = this.cfg.ablation?.head === false;
    (c.headFixed as HTMLInputElement).disabled = !hasHead(this.cfg.mindModel ?? 'v0.1');
    (c.goalOff as HTMLInputElement).checked = this.cfg.ablation?.goalRetention === false;
    (c.goalOff as HTMLInputElement).disabled = !hasGoals(this.cfg.mindModel ?? 'v0.1');
    (c.physiology as HTMLSelectElement).value = this.cfg.physiology?.id ?? 'P0';
  }

  // ---------- パネルの更新 ----------

  private refreshPanel(): void {
    const s = this.sim;
    const a = s.agents[0];
    this.ui.purpose.textContent = s.scenario.purpose;
    this.ui.pause.textContent = this.state === 'paused' ? '▶ 再開' : '❚❚ 一時停止';
    this.ui.pause.disabled = this.state === 'stopped';
    this.ui.status.textContent = `${RUN_LABEL[this.state]} · 試行 #${this.trial} · 試行シード ${s.opts.seed} · 実験時間 ${s.time.toFixed(1)} / ${s.scenario.duration}s`;
    const model = this.cfg.mindModel ?? 'v0.1';
    const learn = model === 'v0.1' ? ` · 学習${this.cfg.mode === 'rule-only' ? 'OFF' : 'ON'}` : '';
    const fixed =
      (hasHead(model) && this.cfg.ablation?.head === false ? ' (頭を正面に固定)' : '') +
      (model === 'c1' && this.cfg.ablation?.goalRetention === false ? ' (目的の保持なし)' : '');
    const phys = this.cfg.physiology && this.cfg.physiology.id !== 'P0' ? ` · 生理 ${this.cfg.physiology.id} (消費 ${this.cfg.physiology.energyCostScale} 倍)` : '';
    this.ui.overlay.textContent = `${s.scenario.name} · ${a.profile.label} · 知能 ${MIND_MODEL_SHORT[model]}${fixed}${learn}${phys} · ${RUN_LABEL[this.state]} · ${s.time.toFixed(1)}s`;
    this.renderDrives(a);
    this.renderPerceived(a);
    this.renderDecision(a);
    this.renderTruth(a);
    this.renderMap(a);
    this.renderSpace(a);
    this.renderEpisodes(a);
    this.renderLog();
  }

  private renderPerceived(a: Agent): void {
    const p = a.brain.lastPercept;
    const cur = a.brain.current;
    const sen = a.profile.senses;
    const kv = el('div', { class: 'kv' });
    const add = (k: string, v: string) => kv.append(el('span', {}, k), el('span', {}, v));
    const motive = a.brain instanceof DriveBrain && a.brain.current ? ` (動機: ${MOTIVE_LABELS[a.brain.current.motive]})` : '';
    const motion = a.body.speed >= MOVING_SPEED ? '移動中' : a.body.cmd.kind === 'turn' ? 'その場で回転中' : '止まっている';
    // (C1) 目的 (何を達成したいか) と運動 (今の行動) を分けて表示する
    if (a.brain instanceof GoalBrain && a.brain.goal) {
      const g = a.brain.goal;
      const obj = g.objectId ? ` ${g.objectId}` : '';
      const since = (this.sim.time - g.start).toFixed(1);
      add('目的', `${GOAL_KIND_LABELS[g.kind]}${obj} (${since}秒、運動の終了 ${g.motorEnds}回・うち失敗 ${g.failures}回)`);
    }
    const act = a.brain instanceof AfBrain ? a.brain.afAction : null;
    const label = act ? describeAf(act) : cur ? OPTION_LABELS[cur.id] + motive : null;
    add(a.brain instanceof GoalBrain ? '運動 (今の行動)' : '行動状態', label ? label + (a.alive ? ` — ${motion}` : ' (停止)') : '—');
    add('移動目標', cur?.target ? xz(cur.target) : '—');
    add('エネルギー', `${a.energy.toFixed(1)} / ${a.profile.physiology.maxEnergy}`);
    add('視覚センサー', `視野角 ${sen.fovDeg}° / 視認距離 ${sen.visionRange}m`);
    // (B1) 頭の向き (固有感覚) と注視
    const headRange = deg(a.profile.body.headRange);
    add('頭の向き', p?.head !== undefined && (hasHead(a.mindModel) || isAfModel(a.mindModel)) && this.cfg.ablation?.head !== false ? `${deg(p.head)} (体の正面から。回せる範囲 ±${headRange})` : '正面 (頭は動かさない)');
    if (a.brain instanceof DriveBrain && a.brain.attention && a.brain.attention.target !== null) {
      const at = a.brain.attention;
      add('注視', `${deg(wrapAngle(at.target! - a.body.heading))} の方向を ${(this.sim.time - at.since).toFixed(1)}秒 / 切り替え ${at.switches}回`);
    }
    add('嗅覚センサー', this.cfg.smell ? (p ? p.smell.intensity.toFixed(2) : '—') : 'OFF');
    add('体性感覚', p ? `${p.blocked ? '前方に障害物' : '前方クリア'}${p.stuck ? ' / 行き詰まり' : ''}` : '—');
    // (B0) 接触と奥行き (動物が感じている情報)
    add('接触', p?.touch?.contact ? `触れている (${deg(p.touch.bearing ?? 0)})` : '触れていない');
    if (p?.depth?.length) {
      const front = p.depth.reduce((x, y) => (Math.abs(y.bearing) < Math.abs(x.bearing) ? y : x));
      const surf = front.seeOver === null ? '面なし' : front.seeOver ? '越えて見える低い面' : '見通せない面';
      add('奥行き (正面)', `${front.distance.toFixed(1)}m (${surf})`);
    }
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
    // (C1) 信念: 対象ごとの存在の確からしさ・推定位置・位置の不確かさ
    const beliefs: HTMLElement[] = [];
    if (a.brain instanceof GoalBrain) {
      const goalId = a.brain.goal?.objectId;
      const rows = [...a.brain.beliefs.objects.values()].map((b) => [
        b.id + (b.id === goalId ? ' (目的)' : ''),
        b.visible ? '見えている' : `${(now - b.lastSeen).toFixed(1)}s前`,
        xz(b.pos),
        `±${b.sd.toFixed(2)}m`,
        `${(b.existence * 100).toFixed(0)}%`,
      ]);
      beliefs.push(el('h3', {}, '信念 (対象ごとの推定)'), table(['ID', '最後に見た', '推定位置', '位置の不確かさ', '存在の確からしさ'], rows, '信念のある対象なし'));
    }
    this.ui.perceived.replaceChildren(kv, el('h3', {}, `視認中のターゲット (${seen.length})`), seenTable, ...beliefs, el('h3', {}, '最後に確認した位置'), memTable);
  }

  private renderDecision(a: Agent): void {
    if (a.brain instanceof AfrBrain) {
      this.ui.decision.replaceChildren(...this.renderAfrDecision(a.brain), this.renderGaze(a.brain), this.renderActionHistory(a));
      return;
    }
    if (a.brain instanceof AfBrain) {
      this.ui.decision.replaceChildren(...this.renderAfDecision(a.brain), this.renderGaze(a.brain), this.renderActionHistory(a));
      return;
    }
    if (a.brain instanceof DriveBrain) {
      this.renderDriveDecision(a.brain);
      if (a.brain.attention) this.ui.decision.append(this.renderGaze(a.brain));
      this.ui.decision.append(this.renderActionHistory(a));
      return;
    }
    const d = a.brain instanceof Brain ? a.brain.lastDecision : null;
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
    this.ui.decision.replaceChildren(el('h3', {}, `行動選択の内訳 (${d.time.toFixed(1)}s, 灰色 = 選べない)`), t, this.renderActionHistory(a));
  }

  /**
   * (AF-3) 行動の候補と評価 (動物の認識)。知覚と信念から作った候補ごとに、実現可能性・情報の見込み (未知の発見・既知の再確認)・
   * 活動の負担・疲労と好奇心による項・向きを変える負担・面の近さ・合計を示す。候補は向き × 速さなどで 53 個あるので、
   * 種類ごとの最良と、合計の上位を表示する。
   */
  private renderAfDecision(b: AfBrain): HTMLElement[] {
    const c = b.lastCandidates;
    const f = (x: number, d = 2) => x.toFixed(d);
    const name = (x: AfCandidate) => describeAf(x);
    const act = b.afAction;
    const shown: AfCandidate[] = [];
    for (const kind of ['move', 'back', 'turn', 'stand', 'rest'] as const) {
      const best = c.find((x) => x.kind === kind);
      if (best) shown.push(best);
    }
    for (const x of c.slice(0, 5)) if (!shown.includes(x)) shown.push(x);
    if (act) {
      const cur = c.find((x) => x.key === act.key);
      if (cur && !shown.includes(cur)) shown.push(cur);
    }
    shown.sort((x, y) => y.value - x.value);
    const rows = shown.map((x) => [
      name(x) + (act && x.key === act.key ? ' ◀実行中' : ''),
      x.kind === 'move' || x.kind === 'back' ? `${f(x.knownFree, 1)}m / ${(x.feasibility * 100).toFixed(0)}%` : '—',
      `${f(x.infoNovel, 3)} / ${f(x.infoKnown, 3)}`,
      f(x.terms.info),
      f(x.terms.effort),
      f(x.terms.rest),
      f(x.terms.turn + x.terms.risk),
      f(x.value, 3),
    ]);
    const d = b.lastAf;
    const kv = el('div', { class: 'kv' });
    const add = (k: string, v: string) => kv.append(el('span', {}, k), el('span', {}, v));
    add('選んだ行動', act ? describeAf(act) : '—');
    const motor = !act
      ? '—'
      : act.kind === 'move'
        ? `move (向き ${deg(act.direction)}・${f(act.speed)} m/s・${SPEED_LABELS[act.speedLevel ?? 'walk']})`
        : act.kind === 'back'
          ? `move (後退 ${f(act.speed)} m/s)`
          : act.kind === 'turn'
            ? `move (速さ 0・${deg(act.direction)} へ向きを変える)`
            : 'idle (止まる。頭と視線は注意が動かす)';
    add('身体命令', motor);
    if (act && b.lastPercept) {
      const held = b.lastPercept.time - act.start;
      const me = c.find((x) => x.key === act.key);
      const other = c.find((x) => x.key !== act.key);
      const gap = me && other ? other.value - me.value : null;
      add(
        '継続性',
        `${f(held, 1)}秒続けている (${held < AF.minDuration ? `${AF.minDuration}秒未満は変えない` : '他の候補との比較中'}) / 最良の他の候補との差 ${gap === null ? '—' : f(gap, 3)} (変更には +${AF.switchMargin} 以上)`,
      );
    }
    add('最後の変更', d ? `${f(d.time, 1)}s ${AF_CHANGE_LABELS[d.reason]}${d.detail ? ` (${d.detail})` : ''}${d.from ? ` — ${d.from} から` : ''}` : '—');
    const sm = b.summary();
    const total = Object.values(sm.time).reduce((x, y) => x + y, 0);
    add(
      '時間の配分',
      total > 0
        ? (Object.keys(sm.time) as (keyof typeof sm.time)[])
            .map((k) => `${AF_KIND_LABELS[k]} ${((100 * sm.time[k]) / total).toFixed(0)}%`)
            .join(' / ')
        : '—',
    );
    add('得た情報 (確かさの増加)', `未知の発見 ${f(sm.infoGainNovel, 0)} / 既知の再確認 ${f(sm.infoGainKnown, 0)} (区画数相当)`);
    add(
      '変更の理由の累計',
      (Object.keys(sm.changes) as (keyof typeof sm.changes)[])
        .filter((k) => sm.changes[k] > 0)
        .map((k) => `${AF_CHANGE_LABELS[k]} ${sm.changes[k]}`)
        .join(' / ') + ` / 向きの調整 ${sm.adjustments}`,
    );
    return [
      el('h3', {}, `行動の候補と評価 (AF-3、${b.lastPercept ? f(b.lastPercept.time, 1) : '—'}s)`),
      kv,
      table(['候補', '確かに進める距離 / 実現可能性', '情報の見込み 未知 / 既知', '好奇心×情報', '負担 (疲労込み)', '疲労 (休む)', '向き・面の近さ', '合計'], rows, '—'),
      el(
        'div',
        { class: 'legend' },
        `すべて個体の知覚と信念による値です (真の地形ではありません)。候補は毎回すべて (向き ${AF.directions} × 速さ 3 段階・下がる・その場で向きを変える・止まって見る・休む) を評価し、${AF.evaluateEvery} 秒ごとに見直します。` +
          `行動を変えるのは、今の行動が成り立たなくなったとき、または ${AF.minDuration} 秒以上続けた後に他の候補の合計が ${AF.switchMargin} 以上上回ったときです。空腹はまだ評価に入れていません (AF-4 まで)。` +
          '3D 表示の水色の線は向きごとの「確かに空いていると分かっている距離」(明るいほど価値が高い)、黄色の線は選んだ行動の向きです。',
      ),
    ];
  }

  /**
   * (afr) 行動の候補と評価 (動物の認識)。各候補について、何もしなかった場合と比べて内部状態の全体のずれ D がどれだけ減る見込みかを、
   * 項 (身体の負担・休息・好奇心・食べる見込み・空腹のための情報) に分けて示す。選んだ時点の理由と、実際の結果 (予測との比較) は分けて示す。
   */
  private renderAfrDecision(b: AfrBrain): HTMLElement[] {
    const c = b.lastCandidates;
    const f = (x: number, d = 2) => x.toFixed(d);
    const k3 = (x: number) => (x * 1000).toFixed(2);
    const act = b.afAction;
    const shown: AfCandidate[] = [];
    for (const kind of ['move', 'back', 'turn', 'stand', 'rest'] as const) {
      const best = c.find((x) => x.kind === kind && x.feasibility > 0);
      if (best) shown.push(best);
    }
    for (const x of c.slice(0, 5)) if (!shown.includes(x)) shown.push(x);
    if (act) {
      const cur = c.find((x) => x.key === act.key);
      if (cur && !shown.includes(cur)) shown.push(cur);
    }
    shown.sort((x, y) => y.value - x.value);
    const terms: AfrTerm[] = ['cost', 'rest', 'info', 'eat', 'inst'];
    const rows = shown.map((x) => {
      const d = x.afr!;
      return [
        describeAf(x) + (act && x.key === act.key ? ' ◀実行中' : '') + (x.feasibility > 0 ? '' : ' (成り立たない)'),
        x.kind === 'move' || x.kind === 'back' ? `${f(x.knownFree, 1)}m / ${f(d.L, 1)}m` : '—',
        f(d.T, 1),
        `${d.cells}${d.basis ? ` (死角 ${d.basis.shadow})` : ''} + ${f(d.recheck, 1)} → ${f(d.expected, 0)}`,
        d.eat ? `${(d.eat.p * 100).toFixed(0)}% (${d.eat.via === 'path' ? 'この運動の中' : '次の移動で'})` : '—',
        ...terms.map((t) => k3(d.gains[t])),
        k3(x.value),
      ];
    });
    const kv = el('div', { class: 'kv' });
    const add = (k: string, v: string) => kv.append(el('span', {}, k), el('span', {}, v));
    const n = b.needs();
    add('内部状態のずれ (設定値から)', `エネルギーの不足 ${f(n.energy)} / 疲労 ${f(n.fatigue)} / 好奇心 ${f(n.curiosity)} → 全体 D ${f(b.D({ e: b.drives.energy, f: b.drives.fatigue, c: b.drives.curiosity }), 3)} (n=${AFR.n}, m=${AFR.m})`);
    add('選んだ行動', act ? describeAf(act) : '—');
    const motor = !act
      ? '—'
      : act.kind === 'move'
        ? `move (向き ${deg(act.direction)}・${f(act.speed)} m/s・${SPEED_LABELS[act.speedLevel ?? 'walk']})`
        : act.kind === 'back'
          ? `move (後退 ${f(act.speed)} m/s)`
          : act.kind === 'turn'
            ? `move (速さ 0・${deg(act.direction)} へ向きを変える)`
            : 'idle (止まる。頭と視線は注意が動かす)';
    add('身体命令', motor);
    const rec = b.records.at(-1);
    if (rec) {
      add(
        '選んだ時点の理由',
        `${rec.reason === 'none' ? '減る見込みのある項なし' : AFR_TERM_LABELS[rec.reason]}${rec.stop ? ` / 止まる・休む: ${AFR_STOP_LABELS[rec.stop]}` : ''} (見込み ${f(rec.pred.T, 1)} 秒・${f(rec.pred.L, 1)}m・新しく分かる ${rec.pred.cells} 区画)`,
      );
    }
    const done = [...b.records].reverse().find((r) => r.end && r.real);
    if (done) {
      add(
        '直前の行動の結果 (予測 → 実際)',
        `${AF_KIND_LABELS[done.kind]}: ${AFR_END_LABELS[done.end!]} / ${f(done.pred.T, 1)} → ${f(done.real!.T, 1)} 秒、${f(done.pred.L, 1)} → ${f(done.real!.L, 1)}m、分かった区画 ${f(done.pred.cells + done.pred.recheck, 0)} → ${done.real!.cells}${done.real!.ate ? '、食べた' : ''}`,
      );
    }
    add('最後の変更', b.lastAf ? `${f(b.lastAf.time, 1)}s ${AF_CHANGE_LABELS[b.lastAf.reason]}${b.lastAf.detail ? ` (${b.lastAf.detail})` : ''}` : '—');
    const s = b.afrSummary();
    add('予測の補正 (同じ試行の中だけ)', `分かる量 移動 ×${f(s.cellRatio.move)} / 止まって見る ×${f(s.cellRatio.stand)}、歩く距離 ×${f(s.distRatio.walk)}、エネルギーの消費 ×${f(s.energyScale)}`);
    add('変わりやすさの推定', `構造 ${s.volatility.structure.toExponential(1)}/秒 (変化 ${s.structureChanges}) / 食べ物 ${s.volatility.food.toExponential(1)}/秒 (消失 ${s.foodGone})`);
    {
      // (dev.20) 空間の記憶の容量と使っているメモリ (個体ごと)
      const mem = b.memoryBytes();
      const ext = b.space.extent();
      const tb = b.space.touchedBounds;
      const known = Number.isFinite(tb.c0) ? `${((tb.c1 - tb.c0 + 1) * b.space.cellSize).toFixed(0)}×${((tb.r1 - tb.r0 + 1) * b.space.cellSize).toFixed(0)}m` : '—';
      add(
        '空間の記憶',
        `${b.space.anchor === 'self' ? `容量 ${b.space.width}m 四方 (最初の位置が中心)` : '施設の大きさの格子 (dev.18 まで)'}${ext ? '' : ' (未配置)'}・証拠のある範囲 ${known}・メモリ ${(mem.total / 1048576).toFixed(2)}MB (信念 ${(mem.space / 1048576).toFixed(2)} / afr ${(mem.afr / 1048576).toFixed(2)} / 注意 ${(mem.knowledge / 1048576).toFixed(2)})`,
      );
    }
    const fx = b.findExperience();
    const area = b.space.cellSize * b.space.cellSize;
    add(
      '食べ物の存在の見込み (経験から)',
      AFR.findModel === 'v1'
        ? `区画あたり見つかる ${s.foodFind.toExponential(1)} (見つけた ${s.foodsFound} / 判断した区画 ${fx.determined}。dev.15 の方式)`
        : `1m² あたり ${(s.foodFind / area).toExponential(1)} (見つけた ${fx.found} / 識別できる条件で見た区画 ${fx.searched}。確認できなかった区画 ${fx.unconfirmed} とまだ見ていない所は、無い証拠にしない)`,
    );
    add(
      '見つけた食べ物に届く見込み (経験から)',
      AFR.findModel === 'v1'
        ? '1 とみなす (dev.15 の方式)'
        : AFR.reachCount === 'attempted'
          ? `${f(b.reachRate())} (目指して届いた ${fx.reached} / 目指して届かなかった ${fx.failed}。見つけた ${fx.found} のうち、目指さなかった・途中で変えたものは数えない)`
          : `${f(b.reachRate())} (届いた ${fx.reached} / 見つけた ${fx.found})`,
    );
    const cf = act ? b.lastDetail.get(act.key)?.find : null;
    add(
      '選んだ行動で、まだ見ていない所に食べ物を見つける見込み',
      cf
        ? `${f(cf.pFind, 3)} (新しく見る区画 ${f(cf.n, 0)}) × 届く見込み ${f(cf.pReach)} × 食べたときの改善 (動機) ${k3(cf.stake)}/1000` +
            (cf.travel !== undefined ? `。見つけた後に行く時間の見込み ${f(cf.travel)} 秒 (食べるまでの時間に足す)` : '')
        : '—',
    );
    add('1 個のエネルギーの見込み', `${f(s.foodGain)} (食べた ${s.ate})`);
    const cb = act ? b.lastDetail.get(act.key)?.basis : null;
    if (cb) add('選んだ行動の情報の予測の根拠', `見通せる区画を通して足元が見える ${cb.clear} / 中身の分からない区画の手前 ${cb.frontier} / 記憶している面の高さによる死角で数えない ${cb.shadow}`);
    {
      // (dev.17) 身体の感覚 (動物の認識): 命令した速さと実際の速さの差から、体が進めないと感じた所 (今の状況の知覚)
      const p = b.lastPercept;
      const held = AFR.bodySense === 'v1' ? null : b.held;
      add(
        '体の感覚 (命令した速さ → 実際の速さ)',
        `${p && act && (act.kind === 'move' || act.kind === 'back') ? `${f(Math.abs(act.speed))} → ${f(Math.abs(p.speed ?? 0))} m/s` : '移動の命令なし'}${
          held === null
            ? ' (dev.16 の方式: 止まったことは一定時間後に行動を終えることにだけ使う)'
            : held.length
              ? `、進めないと感じている所 ${held.length} (${held.map((h) => `${h.via === 'vision' ? '見えている面' : '体の縁の先'} ${f(t0(h.time), 1)}秒前`).join('、')})。その向きの移動は成り立たないと予測`
              : '、進めないと感じている所なし'
        } / この試行で ${s.held} 回 (うち面の位置が見えていた ${s.heldSeen} 回)`,
      );
      function t0(x: number) {
        return (p?.time ?? x) - x;
      }
    }
    add('新しく分かった区画', `${s.determined}`);
    const t = b.lastPercept?.time ?? 0;
    const foods = [...b.foods.values()].map((x) => {
      const e = b.existence(x, t);
      const via = [...b.lastDetail.values()].some((d) => d.eat?.id === x.id) ? '届く見込みあり' : x.gone ? '—' : '届くか判断できない';
      return [x.id, `(${f(x.pos.x, 1)}, ${f(x.pos.z, 1)})`, `${f(t - x.lastSeen, 1)}秒前`, x.gone ? '見えるはずの所に無かった' : `${(e * 100).toFixed(0)}%`, via];
    });
    return [
      el('h3', {}, `行動の候補と評価 (afr、${b.lastPercept ? f(b.lastPercept.time, 1) : '—'}s)`),
      kv,
      table(['候補', '確かに通れる距離 / 進む距離', '見込み時間 (秒)', '新しく分かる区画 + 変化の見込み → 補正後', '食べる見込み', '負担', '休息', '好奇心', '食べる', '空腹のための情報', '価値 (×1/1000 毎秒)'], rows, '—'),
      el('h3', {}, '食べ物の記憶 (存在と到達可能性を分ける)'),
      table(['ID', '推定位置', '最後に見た', '今もある見込み', '到達可能性'], foods, '記憶している食べ物なし'),
      el(
        'div',
        { class: 'legend' },
        'すべて個体の知覚と記憶による値です (真の地形・真の餌ではありません)。各項は、同じ時間何もしなかった場合と比べて、内部状態の全体のずれ D がどれだけ減る見込みか (負は増える) を表し、価値は合計 ÷ 見込み時間です。' +
          '運動は確かに通れると分かっている範囲の中だけで成り立ち、餌の推定位置を移動先にはしません。届くか判断できない餌は、届くかを確かめる情報に価値が付きます。' +
          '新しく分かる区画は、自分の目の高さと記憶している面の高さから、足元への視線が通る区画だけを数えます (死角は数えません)。空腹は、食べたときの改善 (動機) を大きくしますが、食べ物が見つかる見込みは変えません。' +
          '評価式と数値は研究用の仮置きで、妥当性は検証の対象です (docs/DESIGN_AFR.md)。',
      ),
    ];
  }

  /** (B1) 視線の候補の評価 (上位 5 方向)。見る価値 = 好奇心 × 不確かさ + 空腹 × 食べ物の期待 + 進行方向 − 向きを変える負担 */
  private renderGaze(b: DriveBrain): HTMLElement {
    const at = b.attention!;
    const d = b.drives;
    const cur = at.target === null || !b.lastPercept ? null : wrapAngle(at.target - b.lastPercept.heading);
    const f = (x: number) => x.toFixed(2);
    const top = [...at.last].sort((x, y) => y.total - x.total).slice(0, 5);
    const rows = top.map((c) => [
      `${deg(c.rel)}${cur !== null && Math.abs(c.rel - cur) < 0.05 ? ' (注視中)' : ''}`,
      f(d.curiosity * c.uncertainty),
      f(d.hunger * c.food),
      f(c.motion),
      f(-c.turn),
      f(c.total),
    ]);
    const box = el('div');
    box.append(
      el('h3', {}, '視線の候補の評価 (上位5方向)'),
      table(['方向', '好奇心×不確かさ', '空腹×食べ物', '進行方向', '負担', '合計'], rows, '—'),
      el(
        'div',
        { class: 'legend' },
        '方向は体の正面から。注視は最低 0.4 秒続き、合計が今の方向を一定以上上回ったときだけ切り替わります。' +
          (at.fieldSource
            ? ' (afr dev.21) 不確かさは、afr 自身の記憶と予測 (今の位置から足元が見えると見込む、まだ判断できない区画と、再確認の見込み) から求めます。'
            : ''),
      ),
    );
    return box;
  }

  /** 行動の記録 (R0): 直近の行動の終了理由・継続時間・実際に移動していた時間 */
  private renderActionHistory(a: Agent): HTMLElement {
    const h = a.observer.history.slice(-8).reverse();
    const rows = h.map((r) => [
      `${r.start.toFixed(1)}s`,
      OPTION_LABELS[r.action],
      `${r.duration.toFixed(1)}秒`,
      `${r.duration > 0 ? Math.round((100 * r.moving) / r.duration) : 0}%`,
      END_REASON_LABELS[r.reason],
    ]);
    const o = a.observer.summary();
    const reasons = END_REASONS.filter((k) => o.endReasons[k] > 0)
      .map((k) => `${END_REASON_LABELS[k]} ${o.endReasons[k]}`)
      .join(' / ');
    const box = el('div');
    box.append(
      el('h3', {}, '行動の記録 (直近8件)'),
      table(['開始', '行動', '継続', '移動', '終了理由'], rows, 'まだ終了した行動はありません'),
      el('div', { class: 'legend' }, `終了理由の累計: ${reasons || '—'} / 移動していた時間 ${(o.movingShare * 100).toFixed(0)}%`),
    );
    return box;
  }

  /** 内部状態 (v0.2 の知能) */
  private renderDrives(a: Agent): void {
    if (!(a.brain instanceof DriveBrain)) {
      this.ui.drives.replaceChildren(
        el('h3', {}, '内部状態'),
        el('div', { class: 'legend' }, 'v0.1 の知能はエネルギー残量だけで判断します (空腹度・疲労度・好奇心はありません)。'),
      );
      return;
    }
    const d = a.brain.drives;
    const rows = DRIVE_KEYS.map((k) => {
      const row = el('div', { class: 'drive' });
      const bar = el('div', { class: 'bar' });
      const fill = el('div');
      fill.style.width = `${(d[k] * 100).toFixed(0)}%`;
      fill.style.background = DRIVE_COLORS[k];
      bar.append(fill);
      row.append(el('span', {}, DRIVE_LABELS[k]), bar, el('span', { class: 'num' }, d[k].toFixed(2)));
      return row;
    });
    const chart = el('canvas', { class: 'chart', width: '320', height: '80' });
    drawHistory(chart, a.brain.history);
    const legend = el('div', { class: 'legend' });
    legend.innerHTML = DRIVE_KEYS.map((k) => `<b class="sw" style="background:${DRIVE_COLORS[k]}"></b>${DRIVE_LABELS[k]}`).join('　') + '　(直近 120 秒)';
    this.ui.drives.replaceChildren(el('h3', {}, '内部状態'), ...rows, chart, legend);
  }

  /** v0.2 の知能の行動候補の評価 */
  private renderDriveDecision(b: DriveBrain): void {
    const ev = b.lastEvaluation;
    const d = b.lastDecision;
    if (!ev || !d) {
      this.ui.decision.replaceChildren();
      return;
    }
    const t = el('table', { class: 'eval' });
    const hr = el('tr');
    const motorCol = ev.candidates.some((c) => c.terms.motor !== undefined);
    for (const h of ['行動候補', '空腹', '疲労', '好奇心', '基礎', '継続', ...(motorCol ? ['運動の失敗'] : []), '点数', '確率', '主な動機']) hr.append(el('th', {}, h));
    t.append(hr);
    const f = (x: number) => (x === 0 ? '·' : x.toFixed(2));
    for (const c of ev.candidates) {
      if (!this.cfg.smell && c.id === 'follow_scent') continue;
      const tr = el('tr');
      const isCur = c.id === b.current?.id && (c.objectId === undefined || c.objectId === b.current?.targetId);
      if (isCur) tr.className = 'chosen';
      else if (!c.available) tr.className = 'na';
      tr.append(
        el('td', {}, OPTION_LABELS[c.id] + (c.objectId ? ` ${c.objectId}` : '')),
        el('td', {}, f(c.terms.hunger)),
        el('td', {}, f(c.terms.fatigue)),
        el('td', {}, f(c.terms.curiosity)),
        el('td', {}, f(c.terms.base)),
        el('td', {}, f(c.terms.persistence)),
        ...(motorCol ? [el('td', {}, f(c.terms.motor ?? 0))] : []),
        el('td', {}, c.available ? c.score.toFixed(2) : '—'),
        el('td', {}, c.available && ev.current === null ? `${(c.prob * 100).toFixed(0)}%` : c.available ? '' : '—'),
        el('td', {}, MOTIVE_LABELS[c.motive]),
      );
      t.append(tr);
    }
    const kind = ev.current === null ? '選択時の評価 (確率で選ぶ)' : '実行中の再評価 (継続ボーナス付き。他が上回れば中断)';
    const note = el(
      'div',
      { class: 'legend' },
      `選択: ${OPTION_LABELS[d.chosen]} / 主な動機: ${MOTIVE_LABELS[d.motive]} / 理由: ${REASON_LABELS[d.reason]} (${d.time.toFixed(1)}s)`,
    );
    const wrap = el('div', { class: 'scroll-x' });
    wrap.append(t);
    this.ui.decision.replaceChildren(el('h3', {}, `行動候補の評価 — ${kind} ${ev.time.toFixed(1)}s`), wrap, note);
  }

  /** 同じ条件・同じシードで v0.1 と v0.2 の知能を描画なしで走らせて比べる */
  private async compareModels(n: number, setKey = 'all'): Promise<void> {
    const keys = (COMPARE_SETS[setKey] ?? COMPARE_SETS.all).keys;
    const COMPARE_COLUMNS = ALL_COMPARE_COLUMNS.filter((c) => keys.includes(c.key));
    if (this.busy) return;
    this.busy = true;
    this.state = 'stopped';
    const out = Object.fromEntries(COMPARE_COLUMNS.map((c) => [c.key, []])) as unknown as Record<string, AgentTrialMetrics[]>;
    const csv: string[] = [];
    for (const col of COMPARE_COLUMNS) {
      const model = col.model;
      const cfg: ExperimentConfig = { ...this.cfg, mindModel: model, ablation: col.ablation, mode: model === 'v0.1' ? this.cfg.mode : 'rule-only' };
      const minds = new Map<string, MindStore>();
      const trials: TrialRecord[] = [];
      for (let i = 0; i < n; i++) {
        this.ui.info.textContent = `比較中… ${col.label} ${i + 1}/${n}`;
        const t = { ...runTrial(cfg, i, minds), recordedAt: nowIso() };
        trials.push(t);
        out[col.key].push(t.agents[0]);
        await new Promise((r) => setTimeout(r, 0));
      }
      const c = toCSV(buildResult(cfg, trials, minds, { startedAt: this.startedAt, savedAt: nowIso(), site: siteUrl(), channel: CHANNEL })).trimEnd().split('\n');
      csv.push(...(csv.length ? c.slice(1) : c));
    }
    this.busy = false;
    this.ui.info.textContent = `比較が終わりました (各 ${n} 試行、試行 #0〜#${n - 1} を同じシードで実行)`;
    this.renderComparison(out, n, csv.join('\n') + '\n', COMPARE_COLUMNS);
    this.resetTrial();
  }

  private renderComparison(out: Record<string, AgentTrialMetrics[]>, n: number, csv: string, COMPARE_COLUMNS: CompareColumn[]): void {
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
    const share = (m: string, ids: OptionId[]) => mean(out[m].map((a) => ids.reduce((s, id) => s + (a.timeShare?.[id] ?? 0), 0)));
    const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
    const firsts = (m: string) => mean(out[m].map((a) => a.timeToFirstFood).filter((x): x is number => x !== null));
    const perMin = (m: string) => mean(out[m].map((a) => Object.values(a.optionCounts).reduce((s, x) => s + x, 0) / (a.survivalTime / 60)));
    const endShare = (m: string, r: (typeof END_REASONS)[number]) => {
      const tot = out[m].reduce((s, a) => s + END_REASONS.reduce((x, k) => x + (a.observation?.endReasons[k] ?? 0), 0), 0);
      return tot > 0 ? out[m].reduce((s, a) => s + (a.observation?.endReasons[r] ?? 0), 0) / tot : 0;
    };
    const row = (label: string, f: (m: string) => string) => [label, ...COMPARE_COLUMNS.map((c) => f(c.key))];
    // (B1) 頭部と視線の指標 (B1 の列だけ値が入る)
    const gz = (m: string, f: (g: NonNullable<NonNullable<AgentTrialMetrics['observation']>['gaze']>) => number | null, fmt: (x: number) => string) => {
      const xs = out[m].map((a) => (a.observation?.gaze ? f(a.observation.gaze) : null)).filter((x): x is number => x !== null);
      return xs.length ? fmt(mean(xs)) : '—';
    };
    const rows = [
      row('ターゲット到達数 (平均)', (m) => mean(out[m].map((a) => a.foodEaten)).toFixed(1)),
      row('最初の到達まで (秒)', (m) => (Number.isNaN(firsts(m)) ? '-' : firsts(m).toFixed(1))),
      row('生存率', (m) => pct(mean(out[m].map((a) => (a.survived ? 1 : 0))))),
      row('踏査率', (m) => pct(mean(out[m].map((a) => a.coverage)))),
      row('時間: 休む', (m) => pct(share(m, ['rest']))),
      row('時間: 見回す', (m) => pct(share(m, ['scan']))),
      row('時間: 探索', (m) => pct(share(m, ['explore']))),
      row('時間: ターゲットへ向かう', (m) => pct(share(m, ['eat_visible', 'recall_food', 'forage_site', 'follow_scent']))),
      row('行動の選択回数 (毎分)', (m) => perMin(m).toFixed(1)),
      row('実際に移動していた時間', (m) => pct(mean(out[m].map((a) => a.observation?.movingShare ?? 0)))),
      row('探索中に止まっていた時間 (秒)', (m) => mean(out[m].map((a) => a.observation?.stationaryByAction.explore ?? 0)).toFixed(0)),
      row('行動の終わり方: 時間切れ', (m) => pct(endShare(m, 'timeout'))),
      row('行動の終わり方: 到着', (m) => pct(endShare(m, 'arrived'))),
      row('最高点の候補が選ばれた割合', (m) => pct(mean(out[m].map((a) => a.observation?.argmaxRate ?? 0)))),
      row('接触の回数', (m) => mean(out[m].map((a) => a.observation?.relations?.contacts ?? 0)).toFixed(1)),
      row('見えているのに行けない時間 (秒)', (m) => mean(out[m].map((a) => a.observation?.relations?.visibleBlocked ?? 0)).toFixed(1)),
      row('接近の失敗 (推定: 知覚 / 目標選択 / 身体)', (m) =>
        (['perception', 'goal', 'body'] as const).map((k) => mean(out[m].map((a) => a.observation?.relations?.approaches[k] ?? 0)).toFixed(1)).join(' / '),
      ),
      row('視線の切り替え (毎分)', (m) => gz(m, (g) => g.switchesPerMin, (x) => x.toFixed(1))),
      row('注視の長さ (中央値・秒)', (m) => gz(m, (g) => g.fixationMedian, (x) => x.toFixed(1))),
      row('頭が横を向いていた時間', (m) => gz(m, (g) => g.headTurnedShare, pct)),
      row('体ごと見回した回数 (毎分)', (m) => gz(m, (g) => g.bodyScansPerMin, (x) => x.toFixed(1))),
      row('移動 1m あたりに見えた区画', (m) => gz(m, (g) => g.cellsPerMeter, (x) => x.toFixed(1))),
      row('最初にターゲットが見えるまで (秒)', (m) => gz(m, (g) => g.firstSight, (x) => x.toFixed(1))),
      row('正面以外で見つけたターゲットへの選択', (m) => gz(m, (g) => g.offFrontShare, pct)),
      row('接近中に見失った (視線が外れて / その他)', (m) =>
        gz(m, (g) => g.lostByLookingAway, (x) => x.toFixed(1)) + ' / ' + gz(m, (g) => g.lostOther, (x) => x.toFixed(1)),
      ),
      row('行き詰まりの回数', (m) => mean(out[m].map((a) => a.observation?.endReasons.stuck ?? 0)).toFixed(1)),
      row('接近の対象の往復 (1 秒以内に元へ戻った)', (m) => (out[m][0]?.observation?.goals ? mean(out[m].map((a) => a.observation?.goals?.targetFlipBacks ?? 0)).toFixed(1) : '—')),
      row('接近中に見失った獲物を 15 秒以内に食べた割合', (m) => {
        const xs = out[m].map((a) => a.observation?.goals).filter((g) => g && g.lostTargets > 0).map((g) => g!.lostThenEaten / g!.lostTargets);
        return xs.length ? pct(mean(xs)) : '—';
      }),
      row('身体の行き詰まり判定が立った回数 (重複なし・直線距離基準)', (m) => mean(out[m].map((a) => a.observation?.bodyStuckEvents ?? 0)).toFixed(1)),
      row('(C2a) 低い壁を通過不能と推定した長さ', (m) => {
        const xs = out[m].map((a) => a.observation?.space?.lowObstacleBlockedShare).filter((x): x is number => typeof x === 'number');
        return xs.length ? pct(mean(xs)) : '—';
      }),
      row('(C2a) 推定の誤り: 不能と推定したが通れる / 可能と推定したが通れない', (m) => {
        const sp = out[m].map((a) => a.observation?.space).filter((x) => x !== undefined);
        if (!sp.length) return '—';
        return `${pct(mean(sp.map((x) => x!.falseBlockedShare ?? 0)))} / ${pct(mean(sp.map((x) => x!.falsePassableShare ?? 0)))}`;
      }),
      row('(C2b-1) 運動の成果: 実行率 / 向きの一致 / 反射の割合', (m) => {
        const es = out[m].map((a) => a.observation?.episodes).filter((x) => x !== undefined);
        if (!es.length) return '—';
        const g = (f: (e: NonNullable<(typeof es)[number]>) => number | null) => mean(es.map((e) => f(e!) ?? NaN).filter((x) => !Number.isNaN(x)));
        return `${g((e) => e.meanExecution).toFixed(2)} / ${g((e) => e.meanAlignment).toFixed(2)} / ${pct(g((e) => e.reflexShare))}`;
      }),
      row('(C2b-1) 運動は意図どおりだが目的に寄与しない / 情報の成果がある', (m) => {
        const es = out[m].map((a) => a.observation?.episodes).filter((x) => x !== undefined);
        if (!es.length) return '—';
        return `${pct(mean(es.map((e) => e!.motionOkGoalNo ?? 0)))} / ${pct(mean(es.map((e) => e!.infoShare ?? 0)))}`;
      }),
      row('(C2b-1) 失敗: 計測上 / 物理的 / 個体が認識', (m) => {
        const es = out[m].filter((a) => a.observation?.episodes);
        if (!es.length) return '—';
        return [mean(es.map((a) => a.observation!.bodyStuckEvents ?? 0)), mean(es.map((a) => a.observation!.episodes!.physicalBlocks)), mean(es.map((a) => a.observation!.episodes!.recognizedFailures))].map((x) => x.toFixed(1)).join(' / ');
      }),
      row('(C1) 目的: 達成 / 変更 / 放棄 / 反射', (m) => {
        const gs = out[m].map((a) => a.observation?.goals?.goals).filter((g) => g !== undefined);
        if (!gs.length) return '—';
        const o = (k: (typeof GOAL_OUTCOMES)[number][]) => mean(gs.map((g) => k.reduce((s, x) => s + g!.outcomes[x], 0))).toFixed(1);
        return [o(['achieved']), o(['changed']), o(['abandoned-belief', 'abandoned-drive', 'abandoned-motor']), o(['reflex'])].join(' / ');
      }),
      row('(C1) 運動は終わったが目的を維持', (m) => {
        const gs = out[m].map((a) => a.observation?.goals?.goals).filter((g) => g !== undefined);
        return gs.length ? mean(gs.map((g) => g!.motorRestarts)).toFixed(1) : '—';
      }),
      row('平均 空腹度 / 疲労度 / 好奇心', (m) =>
        !out[m][0]?.meanDrives ? '—' : ['hunger', 'fatigue', 'curiosity'].map((k) => mean(out[m].map((a) => a.meanDrives?.[k as 'hunger'] ?? NaN)).toFixed(2)).join(' / '),
      ),
    ];
    const dl = el('button', {}, '比較結果を CSV で保存');
    dl.onclick = () => saveFile(`chimera_compare_${this.cfg.scenarioId}_${this.cfg.species}_seed${this.cfg.seed}_${n}trials.csv`, csv, 'text/csv');
    this.ui.compare.replaceChildren(
      el('div', { class: 'legend' }, `${this.sim.scenario.name} / ${PROFILES[this.cfg.species].label} / シード ${this.cfg.seed} / 各 ${n} 試行`),
      table(['指標', ...COMPARE_COLUMNS.map((c) => c.label)], rows, ''),
      dl,
    );
  }

  private renderTruth(a: Agent): void {
    const seenIds = new Set(a.brain.lastPercept?.visible.map((o) => o.id) ?? []);
    const kv = el('div', { class: 'kv' });
    kv.append(el('span', {}, '実験体の真の位置'), el('span', {}, `${xz(a.body.pos)} 向き ${deg(a.body.heading)} 頭 ${deg(a.body.headAngle)} 速度 ${a.body.speed.toFixed(2)}m/s`));
    const est = new Map((a.brain.lastPercept?.visible ?? []).map((o) => [o.id, o.pos]));
    const t = table(
      ['ID', '真の位置', '状態', '推定誤差'],
      this.sim.world.food.map((f) => {
        const e = est.get(`food:${f.id}`);
        return [
          `food:${f.id}`,
          xz(f.pos),
          !f.active ? `再出現待ち (${Math.max(0, f.respawnAt - this.sim.world.time).toFixed(1)}s)` : seenIds.has(`food:${f.id}`) ? '視認されている' : '視認されていない',
          e ? `${Math.hypot(e.x - f.pos.x, e.z - f.pos.z).toFixed(2)}m` : '—',
        ];
      }),
      'ターゲットなし',
    );
    // (B0) 個体と環境の物理的な関係 (観察側)
    const r = a.relations.summary();
    const rel = el('div', { class: 'kv' });
    const addR = (k: string, v: string) => rel.append(el('span', {}, k), el('span', {}, v));
    addR('接触の回数', String(r.contacts));
    addR('見えているのに行けない時間', `${r.visibleBlocked.toFixed(1)}秒`);
    addR('見えてから到達まで', r.sightToReach === null ? '—' : `${r.sightToReach.toFixed(1)}秒 (平均)`);
    addR('遠回りの度合い', r.detourRatio === null ? '—' : `${r.detourRatio.toFixed(2)} (移動距離 ÷ 直線距離)`);
    addR('接近の結果', APPROACH_OUTCOMES.filter((o) => r.approaches[o] > 0).map((o) => `${APPROACH_LABELS[o]} ${r.approaches[o]}`).join(' / ') || '—');
    this.ui.truth.replaceChildren(
      kv,
      t,
      el('h3', {}, '個体と環境の物理的な関係'),
      rel,
      el('div', { class: 'legend' }, '「推定: 〜」は観察上の推定で、原因を断定するものではありません。'),
      ...this.surveyBlock(a),
      ...(a.gaze.active ? this.gazeBlock(a) : []),
      ...(a.goals.active ? this.goalBlock(a) : []),
      ...(a.space.active ? this.spaceTruthBlock(a) : []),
      ...(a.episodes.active ? this.failureBlock(a) : []),
    );
  }

  /** (AF) 周囲の認識と活動の負担 (観察者の値。施設全体の割合は個体の判断には使われない) */
  private surveyBlock(a: Agent): HTMLElement[] {
    const s = a.survey.summary();
    const e = a.energyUse;
    const kv = el('div', { class: 'kv' });
    const add = (k: string, v: string) => kv.append(el('span', {}, k), el('span', {}, v));
    const pct = (x: number | null) => (x === null ? '—' : `${(x * 100).toFixed(0)}%`);
    add('施設のうち視野に入った区画', `${pct(s.seenShare)} (${s.newCells} 区画)`);
    add('見直した区画', `${s.revisits} 回 (${REVISIT_AFTER} 秒以上見ていなかった区画)`);
    add('休息・停止の開始', `休息 ${s.rest.count} 回 / 停止 ${s.halt.count} 回 (うち周囲を把握した状態 ${s.rest.lowUnknown} / ${s.halt.lowUnknown})`);
    add('体の向きの変化', `平均 ${deg(s.turnRate ?? 0)}/秒 · 左右の揺れ ${s.swayReversals ?? 0} 回 · 同じ場所への再訪 ${s.placeRevisits ?? 0} 回 (${PLACE_REVISIT_AFTER} 秒以上たってから)`);
    add('活動の負担 (倍率適用前)', `起きている ${e.loadAwake.toFixed(1)} · 休息 ${e.loadRest.toFixed(1)} · 移動 ${e.loadMove.toFixed(1)} → 実際の消費 ${e.spent.toFixed(1)} (×${a.energyCostScale})`);
    return [
      el('h3', {}, '周囲の認識と活動の負担 (観察)'),
      kv,
      el('div', { class: 'legend' }, '視野に入った区画・見直し・周囲の把握は、真の世界を使う観察者の値です (個体の判断には使われません)。個体自身の空間の知識による不確かさは記録 (CSV の belief_*) に残します。'),
    ];
  }

  /** (C2b-1) 運動の単位: 意図 (手段)・開始時の期待・実行中の様子・直近の結果 (3 つの成果を分けて) */
  private renderEpisodes(a: Agent): void {
    const m = a.brain instanceof GoalBrain ? a.brain.episodes : null;
    if (!m) {
      this.ui.episodes.replaceChildren();
      return;
    }
    const f = (x: number | null | undefined, d = 2) => (x === null || x === undefined ? '—' : x.toFixed(d));
    const intent = (e: MotorEpisode) =>
      e.intent.kind === 'goto'
        ? `${OPTION_LABELS[e.option]} (${e.intent.mode === 'run' ? '走る' : '歩く'}、目標 ${e.intent.target ? xz(e.intent.target) : '—'})`
        : `${OPTION_LABELS[e.option]} (${e.intent.kind === 'turn' ? 'その場で回る' : '止まる'})`;
    const kv = el('div', { class: 'kv' });
    const add = (k: string, v: string) => kv.append(el('span', {}, k), el('span', {}, v));
    const e = m.current;
    if (e) {
      const x = e.expect;
      add('今の運動 (意図)', intent(e));
      add('開始時の期待', e.intent.kind === 'goto'
        ? `目標への直線: 通過可能 ${x.path.passable}・負荷 ${x.path.costly}・不能 ${x.path.blocked}・判断できない ${x.path.unknown} 区画 (確かさ ${f(x.pathConfidence)})${x.firstBlockedAt !== null ? ` / ${x.firstBlockedAt.toFixed(1)}m 先で通過不能と推定` : ''} / 目的までの推定コスト ${f(x.costToGoal, 1)}`
        : '移動しない運動');
      add('経過', `${(this.sim.time - e.start).toFixed(1)}秒`);
    }
    const rows = m.history.slice(-5).reverse().map((h) => {
      const r = h.result!;
      return [
        `${h.start.toFixed(0)}s ${OPTION_LABELS[h.option]}`,
        `${r.duration.toFixed(1)}秒`,
        r.execution === null ? '—' : `実行 ${f(r.execution)} / 向き ${f(r.alignment)} / 反射 ${(r.reflexShare * 100).toFixed(0)}%`,
        r.goal ? `${f(r.goal.total, 1)} (移動 ${f(r.goal.move, 1)} / 情報 ${f(r.goal.info, 1)} / 対象 ${f(r.goal.target, 1)})` : '—',
        `判明 ${r.info.newlyKnown} / 誤り ${r.info.corrected}`,
      ];
    });
    this.ui.episodes.replaceChildren(
      el('h3', {}, '運動の予測と結果 (C2b-1)'),
      kv,
      table(['運動', '長さ', '運動の成果', '目的への寄与 (推定コストの減少)', '情報の成果 (区画)'], rows, 'まだ終わった運動はありません'),
      el(
        'div',
        { class: 'legend' },
        'C2b-1 の「意図」は目標と運動方法だけで、進む向きは身体の反射が決めています (反射の割合)。運動の成果・目的への寄与・情報の成果は別々に評価し、1 つの成否にまとめていません。観察だけで、行動には使っていません。',
      ),
    );
  }

  /** (C2b-1) 失敗の 3 つの区別 (観察側。混同しない) */
  private failureBlock(a: Agent): HTMLElement[] {
    const s = a.episodes.summary();
    const o = a.observer.summary();
    if (!s) return [];
    const kv = el('div', { class: 'kv' });
    const add = (k: string, v: string) => kv.append(el('span', {}, k), el('span', {}, v));
    add('計測上の失敗 (直線距離の行き詰まり判定)', `${o.bodyStuckEvents ?? 0}回`);
    add('物理的な運動不能 (押し戻されて動けなかった)', `${s.physicalBlocks}回`);
    add('個体が認識した失敗 (意図した向きへ進めなかった運動)', `${s.recognizedFailures}回`);
    add('運動は意図どおりだが目的に寄与しない', s.motionOkGoalNo === null ? '—' : `${(s.motionOkGoalNo * 100).toFixed(0)}%`);
    return [el('h3', {}, '失敗の 3 つの区別'), kv];
  }

  /** (C2a) 空間の推定と真の地形の比較 (観察側。推定の誤りも観察対象) */
  private spaceTruthBlock(a: Agent): HTMLElement[] {
    // 空間の推定の表示と同じ時刻の値を使う (画面の時間で 0.5 秒ごと)
    const s = a.space.at(this.sim.world, this.spaceSimAt === -Infinity ? this.sim.time : this.spaceSimAt);
    if (!s) return [];
    const kv = el('div', { class: 'kv' });
    const add = (k: string, v: string) => kv.append(el('span', {}, k), el('span', {}, v));
    const pc = (x: number | null) => (x === null ? '—' : `${(x * 100).toFixed(0)}%`);
    add('低い壁の長さのうち通過不能と推定', `${pc(s.lowObstacleBlockedShare)} (判断できない ${pc(s.lowObstacleUnknownShare)})`);
    add('通過不能と推定したが実際は通れる', pc(s.falseBlockedShare));
    add('通過可能と推定したが実際は通れない', pc(s.falsePassableShare));
    add('証拠のある区画', pc(s.coveredShare));
    const i = this.selectedCell;
    const sb = spaceOf(a);
    if (sb && i >= 0 && i < sb.size) {
      const c = sb.cellCenter(i);
      const r = a.profile.body.radius;
      const obs = this.sim.world.obstacles.find((o) => c.x + 0.25 > o.minX && c.x - 0.25 < o.maxX && c.z + 0.25 > o.minZ && c.z - 0.25 < o.maxZ);
      add('選んだ区画の真の状態', `${this.sim.world.isFree(c, r) && this.sim.world.inBounds(c, r) ? '体が通れる' : '体が通れない'}${obs ? ` (障害物 高さ ${obs.height}m)` : ''}`);
    }
    return [el('h3', {}, '空間の推定の当たり外れ (真の地形と比較)'), kv];
  }

  /** (C1) 接近の連続性と目的の記録 (観察側の記録) */
  private goalBlock(a: Agent): HTMLElement[] {
    const s = a.goals.summary();
    const kv = el('div', { class: 'kv' });
    const add = (k: string, v: string) => kv.append(el('span', {}, k), el('span', {}, v));
    add('接近の対象の切替', `${s.targetSwitches}回 (うち 1 秒以内に元へ戻った ${s.targetFlipBacks}回)`);
    add('接近中に見失った', `${s.lostTargets}回 (うち 15 秒以内に同じ獲物を食べた ${s.lostThenEaten}回)`);
    if (s.goals) {
      const g = s.goals;
      add('「対象に近づく」目的', `${g.approachGoals}回 / 平均 ${g.meanApproachSec === null ? '—' : g.meanApproachSec.toFixed(1)}秒 / 対象が見えていなかった時間 ${g.unseenShare === null ? '—' : (g.unseenShare * 100).toFixed(0)}%`);
      add('運動は終わったが目的を維持', `${g.motorRestarts}回`);
      add('目的の終わり方', GOAL_OUTCOMES.filter((o) => g.outcomes[o] > 0).map((o) => `${GOAL_OUTCOME_LABELS[o]} ${g.outcomes[o]}`).join(' / ') || '—');
    }
    return [el('h3', {}, '目的と接近'), kv, el('div', { class: 'legend' }, '放棄の理由は評価の内訳からの推定です。')];
  }

  /** (B1) 頭部と視線の観察 (観察側の記録) */
  private gazeBlock(a: Agent): HTMLElement[] {
    const g = a.gaze.summary();
    const kv = el('div', { class: 'kv' });
    const add = (k: string, v: string) => kv.append(el('span', {}, k), el('span', {}, v));
    add('視線の切り替え', `${g.switchesPerMin.toFixed(1)}回/分`);
    add('注視の長さ', g.fixationMedian === null ? '—' : `中央値 ${g.fixationMedian.toFixed(1)}秒 (${FIXATION_BIN_LABELS.map((l, i) => `${l} ${g.fixationBins[i]}`).join(' / ')})`);
    add('頭が横を向いていた時間', `${(g.headTurnedShare * 100).toFixed(0)}% (15°以上) / 平均 ${g.meanHeadDeg.toFixed(0)}°`);
    add('体ごと見回した回数', `${g.bodyScansPerMin.toFixed(1)}回/分`);
    add('見えた地面', `${g.cellsSeen}区画 (移動 1m あたり ${g.cellsPerMeter.toFixed(1)})`);
    add('最初にターゲットが見えた', g.firstSight === null ? '—' : `${g.firstSight.toFixed(1)}秒`);
    add('正面以外で見つけたターゲットへ', g.offFrontShare === null ? '—' : `${(g.offFrontShare * 100).toFixed(0)}% (${g.approachChoices}回中)`);
    add('接近中に見失った', `視線が外れて ${g.lostByLookingAway}回 / その他 ${g.lostOther}回`);
    return [el('h3', {}, '頭部と視線'), kv];
  }

  /** (C2a) 個体の信念と評価から、表示用のスナップショットを作る (画面の時間で 0.5 秒ごと。高速再生でも負荷が増えないように) */
  private updateSpaceSnapshot(a: Agent): void {
    const sb = spaceOf(a);
    if (!sb) {
      this.spaceSnap = null;
      return;
    }
    const t = this.sim.time;
    const real = performance.now();
    if (this.spaceSnap && (t === this.spaceSimAt || real - this.spaceAt < 500)) return;
    this.spaceAt = real;
    this.spaceSimAt = t;
    const cap = bodyCapabilities(a.profile, 'walk');
    // (dev.20) 表示する範囲: 施設の格子 (既存のモデル) は全体、自分の記憶の容量の格子 (afr) は証拠のある範囲 + 余白だけ (容量の全体を回らない)
    const w = spaceWindow(sb);
    const n = w.cols * w.rows;
    const at = (k: number) => (w.r0 + Math.floor(k / w.cols)) * sb.cols + w.c0 + (k % w.cols);
    const cls = new Uint8Array(n).fill(PASSABILITIES.indexOf('unknown'));
    const surface = new Float32Array(n);
    const low = new Uint8Array(n);
    const assess: CellAssessment[] = new Array(n);
    // 近くに証拠の無い区画は評価を省いて「判断できない」にする (評価の結果は同じ)
    const near = new Uint8Array(sb.size);
    for (let k = 0; k < n; k++) {
      const i = at(k);
      if (!sb.touched(i)) continue;
      for (const j of sb.cellsWithin(sb.cellCenter(i), cap.radius + 0.4 + sb.cellSize)) near[j] = 1;
    }
    const none: CellAssessment = { passability: 'unknown', cost: 3, confidence: 1, obstacle: 0, free: 0, near: 0, reasons: [] };
    for (let k = 0; k < n; k++) {
      const i = at(k);
      const r = near[i] ? assessCell(sb, i, t, cap) : none;
      assess[k] = r;
      cls[k] = PASSABILITIES.indexOf(r.passability);
      if (sb.evidence('surface', i, t) > 0.3) {
        surface[k] = sb.surfaceHeight[i];
        low[k] = sb.surfaceHeight[i] < cap.eyeHeight ? 1 : 0;
      }
    }
    const o = sb.cellCenter(at(0));
    this.spaceAssess = assess;
    this.spaceSnap = { cols: w.cols, rows: w.rows, c0: w.c0, r0: w.r0, cellSize: sb.cellSize, ox: o.x - sb.cellSize / 2, oz: o.z - sb.cellSize / 2, cls, surface, lowSurface: low };
  }

  /** (C2a) 空間の推定: マップ・区分ごとの数・足元と正面・選んだ区画の根拠 */
  private renderSpace(a: Agent): void {
    const sb = spaceOf(a);
    if (!sb) {
      this.ui.space.replaceChildren();
      this.spaceSnap = null;
      return;
    }
    const before = this.spaceSnap;
    this.updateSpaceSnapshot(a);
    const snap = this.spaceSnap!;
    // 推定も選んだ区画も変わっていなければ描き直さない (スマートフォンでの負荷を抑える)
    const key = `${this.selectedCell}`;
    if (snap === before && this.ui.space.dataset.key === key && this.ui.space.childElementCount > 0) return;
    this.ui.space.dataset.key = key;
    const t = this.sim.time;
    let canvas = this.ui.space.querySelector('canvas') as HTMLCanvasElement | null;
    if (!canvas) {
      canvas = el('canvas', { class: 'map space-map' }) as HTMLCanvasElement;
      canvas.title = 'タップ・クリックで区画の推定の根拠を表示';
      canvas.addEventListener('click', (e) => {
        const r = canvas!.getBoundingClientRect();
        // 今の表示の範囲で読む (afr は表示の範囲が知っている範囲とともに広がる)
        const cur = this.spaceSnap;
        const sbNow = spaceOf(this.sim.agents[0]);
        if (!cur || !sbNow) return;
        const c = Math.floor(((e.clientX - r.left) / r.width) * cur.cols);
        const row = Math.floor(((e.clientY - r.top) / r.height) * cur.rows);
        this.selectedCell = c >= 0 && row >= 0 && c < cur.cols && row < cur.rows ? (cur.r0 + row) * sbNow.cols + cur.c0 + c : -1;
        this.renderSpace(this.sim.agents[0]);
        this.renderTruth(this.sim.agents[0]);
      });
    }
    // 1 区画 = 2×2 画素。3 画素に推定の区分、左上の 1 画素に見えた面の印
    const W = snap.cols * 2;
    const H = snap.rows * 2;
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(W, H);
    const rgb = (hex: string) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
    const cols = SPACE_COLORS.map((c) => (c ? rgb(c) : [24, 28, 34]));
    const put = (x: number, y: number, c: number[]) => {
      const k = (y * W + x) * 4;
      img.data[k] = c[0];
      img.data[k + 1] = c[1];
      img.data[k + 2] = c[2];
      img.data[k + 3] = 255;
    };
    for (let i = 0; i < snap.cls.length; i++) {
      const k = snap.cls[i];
      const dim = k === 3 ? 1 : k === 0 ? 0.45 : 0.9;
      const c = cols[k].map((v) => v * dim);
      const x = (i % snap.cols) * 2;
      const y = Math.floor(i / snap.cols) * 2;
      put(x, y, c);
      put(x + 1, y, c);
      put(x, y + 1, c);
      put(x + 1, y + 1, c);
      // 見えた面: 見通せる低い面は黄、見通せない面は白に近い水色
      if (snap.surface[i] > 0) put(x, y, snap.lowSurface[i] ? [255, 216, 79] : [200, 240, 255]);
    }
    ctx.putImageData(img, 0, 0);
    // 記憶の区画の番号 → 表示の範囲の中の位置 (範囲の外は null)
    const inSnap = (i: number) => {
      const c = (i % sb.cols) - snap.c0;
      const r = Math.floor(i / sb.cols) - snap.r0;
      return i >= 0 && c >= 0 && r >= 0 && c < snap.cols && r < snap.rows ? { x: c * 2, y: r * 2 } : null;
    };
    const self = inSnap(sb.cellOf(a.body.pos));
    ctx.fillStyle = '#ffffff';
    if (self) ctx.fillRect(self.x, self.y, 2, 2);
    const sel = inSnap(this.selectedCell);
    if (sel) {
      ctx.strokeStyle = '#ff6bd6';
      ctx.lineWidth = 0.6;
      ctx.strokeRect(sel.x - 0.5, sel.y - 0.5, 3, 3);
    }
    // 区分ごとの数と、足元・正面
    const counts = Object.fromEntries(PASSABILITIES.map((p) => [p, 0])) as Record<string, number>;
    for (const x of this.spaceAssess) counts[x.passability]++;
    const kv = el('div', { class: 'kv' });
    const add = (k: string, v: string) => kv.append(el('span', {}, k), el('span', {}, v));
    add('区分ごとの区画数', PASSABILITIES.map((p) => `${PASSABILITY_LABELS[p].replace('と推定', '')} ${counts[p]}`).join(' / '));
    const walk = bodyCapabilities(a.profile, 'walk');
    const front = sb.cellOf({ x: a.body.pos.x + Math.cos(a.body.heading) * 1, z: a.body.pos.z + Math.sin(a.body.heading) * 1 });
    if (front >= 0) add('正面 1m の区画', PASSABILITY_LABELS[assessCell(sb, front, t, walk).passability]);
    const details: HTMLElement[] = [];
    const i = this.selectedCell;
    if (i >= 0 && i < sb.size) {
      const c = sb.cellCenter(i);
      const dk = el('div', { class: 'kv' });
      const addD = (k: string, v: string) => dk.append(el('span', {}, k), el('span', {}, v));
      for (const mode of ['walk', 'run'] as const) {
        const r = assessCell(sb, i, t, bodyCapabilities(a.profile, mode));
        addD(`${MOTION_MODE_LABELS[mode]}とき`, `${PASSABILITY_LABELS[r.passability]} / コスト ${Number.isFinite(r.cost) ? r.cost.toFixed(2) : '∞'} / 確かさ ${(r.confidence * 100).toFixed(0)}%`);
      }
      const ev = Object.entries(SPACE_CHANNEL_LABELS)
        .map(([ch, label]) => {
          const v = sb.evidence(ch as keyof typeof SPACE_CHANNEL_LABELS, i, t);
          const at = sb.lastTime(ch as keyof typeof SPACE_CHANNEL_LABELS, i);
          return v > 0.02 ? `${label} ${(v * 100).toFixed(0)}% (${(t - at).toFixed(0)}秒前・${sb.hits[ch as keyof typeof SPACE_CHANNEL_LABELS][i]}回)` : '';
        })
        .filter(Boolean);
      addD('推定の根拠 (証拠の強さ)', ev.join(' / ') || '証拠なし');
      if (sb.evidence('surface', i, t) > 0.02) addD('見えた面', surfaceMeaning(sb.surfaceHeight[i] >= TALL ? TALL : sb.surfaceHeight[i], walk));
      details.push(el('h3', {}, `選んだ区画 ${xz(c)} の推定`), dk);
    }
    const legend = el(
      'div',
      { class: 'legend' },
      '水色 (淡): 通過可能と推定 / 黄: 負荷・危険あり / 青: 通過不能と推定 / 暗い: 判断できない。区画の左上の点: 見えた面 (黄 = 見通せる低い面、白 = 見通せない面)。白い四角: 現在地。マップをタップすると、その区画の推定の根拠を表示します。',
    );
    this.ui.space.replaceChildren(el('h3', {}, '空間の推定 (身体との関係から見た通過可能性)'), canvas, legend, kv, ...details);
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
    // (B1) 空間の知識を持つ知能では、区画ごとの今の確かさ (最後に見てからの時間で薄れる) を表示する
    const k = a.brain instanceof DriveBrain ? a.brain.knowledge : null;
    const kTitle = k ? '空間の知識 (確かさ)' : '探索履歴 (記憶マップ)';
    if (this.ui.mapTitle.textContent !== kTitle) {
      this.ui.mapTitle.textContent = kTitle;
      this.ui.mapLegend.textContent = k
        ? '緑: 最近よく見た区画 (確かさが高い) / 暗い: 見ていない・時間がたった区画 / 黄: 最後に確認したターゲット / 白: 現在地'
        : '青: 滞在した場所 / 黄: 最後に確認したターゲット / 白: 現在地';
    }
    for (let i = 0; i < m.visits.length; i++) {
      if (k && k.cols === m.cols && k.rows === m.rows) {
        const v = k.currentCertainty(i, this.sim.time);
        img.data[i * 4] = 18 + v * 40;
        img.data[i * 4 + 1] = 22 + v * 200;
        img.data[i * 4 + 2] = 28 + v * 90;
      } else {
        const v = Math.min(1, Math.log1p(m.visits[i]) / 3);
        img.data[i * 4] = 18 + v * 30;
        img.data[i * 4 + 1] = 22 + v * 110;
        img.data[i * 4 + 2] = 28 + v * 210;
      }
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
    const pct = (x: number | undefined) => (x === undefined ? '-' : `${(x * 100).toFixed(0)}%`);
    const rows = this.results.slice(-12).map((r) => {
      const a = r.agents[0];
      return [
        `#${r.trial}`,
        MIND_MODEL_SHORT[a.mindModel ?? 'v0.1'],
        String(a.foodEaten),
        a.timeToFirstFood?.toFixed(1) ?? '-',
        pct(a.timeShare?.rest),
        pct(a.timeShare?.scan),
        `${(a.coverage * 100).toFixed(0)}%`,
        r.fingerprint,
      ];
    });
    this.ui.results.replaceChildren(
      el('div', { class: 'legend' }, `全 ${this.results.length} 試行 (直近12件)`),
      table(['試行', '知能', '到達数', '初到達(s)', '休息', '見回し', '踏査率', '指紋'], rows, ''),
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
    const times = { startedAt: this.startedAt, savedAt: nowIso(), site: siteUrl(), channel: CHANNEL };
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
          // v0.2 の知能のみ: 内部状態の時系列 [時刻, エネルギー, 空腹度, 疲労度, 好奇心]
          drives: Object.fromEntries(this.sim.agents.filter((a) => a.brain instanceof DriveBrain).map((a) => [a.id, (a.brain as DriveBrain).history])),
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
    saveFile(name, body, kind === 'csv' ? 'text/csv' : 'application/json');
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
