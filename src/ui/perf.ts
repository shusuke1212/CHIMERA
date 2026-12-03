/**
 * (dev.19) 処理負荷の計測 (`?perf=1` のときだけ)。通常の画面には何も出さず、計測の処理も動かない。
 * 1 コマごとに、シミュレーション (うち知能の判断)・描画 (Three.js の同期と描画の命令)・空間の推定の表示・パネルの更新の時間と、
 * 実時間に対してシミュレーションが進んだ割合 (追いつけているか) を、再生の速さごとに集計する。
 * 結果は文字としてコピー、または JSON ファイルとして保存できる。描画の GPU の処理は非同期なので、ここでは CPU 側の時間だけを測る。
 */
import type { Simulation } from '../sim/simulation';

export interface PerfFrame {
  /** コマの間隔 (ms、上限なし) と再生の速さ */
  interval: number;
  speed: number;
  running: boolean;
  /** このコマで進めたシミュレーションのステップ数 */
  steps: number;
  sim: number;
  render: number;
  space: number;
  panel: number;
}

interface Bucket {
  frames: number;
  realMs: number;
  simSeconds: number;
  steps: number;
  sim: number;
  mind: number;
  render: number;
  space: number;
  panel: number;
  snapshot: number;
  frameMax: number;
  /** 50ms を超えたコマ (目に見えるコマ落ち) */
  long: number;
  intervals: number[];
}

const newBucket = (): Bucket => ({ frames: 0, realMs: 0, simSeconds: 0, steps: 0, sim: 0, mind: 0, render: 0, space: 0, panel: 0, snapshot: 0, frameMax: 0, long: 0, intervals: [] });

/** URL に perf=1 があるときだけ有効 */
export const perfRequested = (search: string): boolean => new URLSearchParams(search).get('perf') === '1';

export class PerfMonitor {
  /** 再生の速さごとの集計 (再生中のコマだけ) と、止まっている間の描画だけのコマ */
  private buckets = new Map<string, Bucket>();
  private mindMs = 0;
  private snapshotMs = 0;
  private startedAt = new Date().toISOString();
  private readonly box: HTMLElement;
  private readonly text: HTMLElement;
  private lastShown = 0;
  private context: () => Record<string, string> = () => ({});

  constructor(
    host: HTMLElement,
    private readonly meta: Record<string, string>,
  ) {
    this.box = document.createElement('div');
    this.box.className = 'perf';
    this.box.dataset.testid = 'perf';
    this.text = document.createElement('pre');
    const row = document.createElement('div');
    const btn = (label: string, f: () => void, id: string) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.dataset.testid = id;
      b.onclick = f;
      row.append(b);
      return b;
    };
    const copy = btn('コピー', () => void this.copy(copy), 'perf-copy');
    btn('保存 (JSON)', () => this.save(), 'perf-save');
    btn('リセット', () => this.reset(), 'perf-reset');
    const title = document.createElement('div');
    title.className = 'perf-title';
    title.textContent = '処理負荷の計測 (?perf=1)';
    this.box.append(title, this.text, row);
    host.append(this.box);
    this.show();
  }

  /** 実験条件など、記録に添える情報 (コピー・保存のときに読む) */
  setContext(f: () => Record<string, string>): void {
    this.context = f;
  }

  /**
   * 新しい試行のシミュレーションの知能の判断 (brain.decide) を測るように包む。
   * 計測が有効なときだけ呼ばれ、包むのはこの試行の個体だけ (シミュレーションの結果は変わらない)
   */
  attach(sim: Simulation): void {
    for (const a of sim.agents) {
      const b = a.brain as unknown as { decide: (...x: unknown[]) => unknown };
      const orig = b.decide;
      b.decide = (...x: unknown[]) => {
        const t0 = performance.now();
        try {
          return orig.apply(b, x);
        } finally {
          this.mindMs += performance.now() - t0;
        }
      };
    }
  }

  /** 空間の推定の表示用スナップショット (パネルの更新の中) の時間を測る関数を返す */
  timeSnapshot<T>(f: () => T): T {
    const t0 = performance.now();
    try {
      return f();
    } finally {
      this.snapshotMs += performance.now() - t0;
    }
  }

  frame(f: PerfFrame): void {
    const key = f.running ? `${f.speed}×` : '停止中 (描画のみ)';
    let b = this.buckets.get(key);
    if (!b) this.buckets.set(key, (b = newBucket()));
    b.frames++;
    b.realMs += f.interval;
    b.simSeconds += f.steps * 0.05;
    b.steps += f.steps;
    b.sim += f.sim;
    b.mind += this.mindMs;
    b.render += f.render;
    b.space += f.space;
    b.panel += f.panel;
    b.snapshot += this.snapshotMs;
    this.mindMs = 0;
    this.snapshotMs = 0;
    const work = f.sim + f.render + f.space + f.panel;
    b.frameMax = Math.max(b.frameMax, work);
    if (f.interval > 50) b.long++;
    // 間隔の分布用 (最新の 600 コマ)
    b.intervals.push(f.interval);
    if (b.intervals.length > 600) b.intervals.shift();
    const now = performance.now();
    if (now - this.lastShown > 500) {
      this.lastShown = now;
      this.show();
    }
  }

  reset(): void {
    this.buckets.clear();
    this.startedAt = new Date().toISOString();
    this.show();
  }

  /** 集計 (コピー・保存・表示で同じもの) */
  report(): { meta: Record<string, string>; startedAt: string; rows: Record<string, number | string>[] } {
    const rows: Record<string, number | string>[] = [];
    for (const [key, b] of this.buckets) {
      if (!b.frames) continue;
      const per = (x: number) => +(x / b.frames).toFixed(2);
      const sorted = [...b.intervals].sort((x, y) => x - y);
      rows.push({
        speed: key,
        frames: b.frames,
        fps: +((1000 * b.frames) / b.realMs).toFixed(1),
        frameIntervalP95: +(sorted[Math.floor(sorted.length * 0.95)] ?? 0).toFixed(1),
        longFrames: b.long,
        stepsPerFrame: per(b.steps),
        // 実時間 1 秒あたりに進んだシミュレーションの秒数 (再生の速さに届いていれば追いつけている)
        achievedSpeed: +((1000 * b.simSeconds) / b.realMs).toFixed(2),
        simMsPerFrame: per(b.sim),
        mindMsPerFrame: per(b.mind),
        simMsPerStep: b.steps ? +(b.sim / b.steps).toFixed(3) : 0,
        renderMsPerFrame: per(b.render),
        spaceMsPerFrame: per(b.space),
        panelMsPerFrame: per(b.panel),
        snapshotMsPerFrame: per(b.snapshot),
        workMsMax: +b.frameMax.toFixed(1),
      });
    }
    return { meta: { ...this.meta, ...this.context(), userAgent: navigator.userAgent, cores: String(navigator.hardwareConcurrency ?? '?'), pixelRatio: String(window.devicePixelRatio), viewport: `${window.innerWidth}x${window.innerHeight}` }, startedAt: this.startedAt, rows };
  }

  /** 人が読む形 (コピー用。表示と同じ) */
  plainText(): string {
    const r = this.report();
    const lines = [`CHIMERA 処理負荷 ${Object.entries(r.meta).map(([k, v]) => `${k}=${v}`).join(' ')}`, `計測開始 ${r.startedAt}`];
    lines.push('速さ | コマ/秒 | 間隔95% | 遅いコマ | 歩/コマ | 実際の速さ | シミュ ms (知能) | 描画 ms | 空間 ms | パネル ms (表示用の推定) | 最大 ms');
    for (const x of r.rows) {
      lines.push(
        `${x.speed} | ${x.fps} | ${x.frameIntervalP95} | ${x.longFrames}/${x.frames} | ${x.stepsPerFrame} | ${x.achievedSpeed} | ${x.simMsPerFrame} (${x.mindMsPerFrame}) | ${x.renderMsPerFrame} | ${x.spaceMsPerFrame} | ${x.panelMsPerFrame} (${x.snapshotMsPerFrame}) | ${x.workMsMax}`,
      );
    }
    return lines.join('\n');
  }

  private show(): void {
    const r = this.report();
    const head = '速さ  コマ/秒 実際の速さ シミュ(知能) 描画 パネル';
    const rows = r.rows.map((x) => `${String(x.speed).padEnd(5)} ${String(x.fps).padStart(5)} ${String(x.achievedSpeed).padStart(6)} ${String(x.simMsPerFrame).padStart(6)}(${x.mindMsPerFrame}) ${x.renderMsPerFrame} ${x.panelMsPerFrame}`);
    this.text.textContent = [head, ...(rows.length ? rows : ['(再生すると集計します)'])].join('\n');
  }

  private async copy(b: HTMLButtonElement): Promise<void> {
    const s = this.plainText();
    // 1. 押した直後に選択してコピーする (ブラウザの許可を待たない。多くのブラウザで使える)
    const ta = document.createElement('textarea');
    ta.value = s;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    // 2. できなければクリップボードの機能を試す (許可の確認が終わらない環境があるので 1 秒で打ち切る)
    if (!ok && navigator.clipboard) {
      try {
        ok = await Promise.race([
          navigator.clipboard.writeText(s).then(
            () => true,
            () => false,
          ),
          new Promise<boolean>((r) => setTimeout(() => r(false), 1000)),
        ]);
      } catch {
        ok = false;
      }
    }
    // 3. どちらもできなければ、選択できる文字として表示する (手で選んでコピーする)
    if (!ok) this.showText(s);
    // 結果を残す (自動確認用。表示の文字は 3 秒で戻る)
    this.box.dataset.copy = ok ? 'copied' : 'shown';
    b.textContent = ok ? 'コピーしました' : '下の文字を選んでコピーしてください';
    setTimeout(() => (b.textContent = 'コピー'), 3000);
  }

  private showText(s: string): void {
    let area = this.box.querySelector('textarea');
    if (!area) {
      area = document.createElement('textarea');
      area.rows = 6;
      area.style.cssText = 'width:100%;font-size:11px;';
      area.setAttribute('readonly', '');
      this.box.append(area);
    }
    area.value = s;
    area.focus();
    area.select();
  }

  private save(): void {
    const body = JSON.stringify({ kind: 'chimera-perf', ...this.report(), text: this.plainText() }, null, 2);
    const blob = new Blob([body], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `chimera-perf-${this.startedAt.replace(/[:.]/g, '-')}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  }
}
