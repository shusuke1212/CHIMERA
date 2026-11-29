/**
 * ブラウザでの動作確認 (完了条件のスモークテスト)。
 *   npm run e2e                                   … 開発サーバー + Playwright の Chromium
 *   npm run e2e -- --browser chrome               … インストール済みの Google Chrome
 *   npm run e2e -- --browser msedge               … インストール済みの Microsoft Edge
 *   npm run e2e -- --file release/X/CHIMERA.html  … 配布物の HTML を file:// で直接開く (ダブルクリック起動と同じ)
 *   npm run e2e -- --serve release/X              … 配布物の予備サーバー (serve.mjs) 経由で開く
 * 実際に画面を操作して確認する。スクリーンショットは e2e-output/ に保存。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Page } from 'playwright';

type Snap = {
  mindModel: string;
  drives: { energy: number; hunger: number; fatigue: number; curiosity: number } | null;
  action: string | null;
  state: string;
  time: number;
  trial: number;
  seed: number;
  results: number;
  pos: { x: number; z: number };
  seenIds: string[];
  events: number;
  fingerprint: string;
  info: string;
};

const opt = (name: string) => {
  const k = process.argv.indexOf(`--${name}`);
  return k >= 0 ? process.argv[k + 1] : undefined;
};
const channel = opt('browser');
const filePath = opt('file');
const serveDir = opt('serve');
const mode = filePath ? 'file' : serveDir ? 'serve' : 'dev';
const label = `${channel ?? 'chromium'}-${mode}`;
const outDir = 'e2e-output';
mkdirSync(outDir, { recursive: true });

const checks: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `  (${detail})` : ''}`);
};
const snap = (page: Page) => page.evaluate(() => (window as unknown as { chimera: { debugSnapshot(): Snap } }).chimera.debugSnapshot());
const click = (page: Page, text: string) => page.getByRole('button', { name: text, exact: true }).click();

/** 起動方法ごとにページの URL を用意する */
async function openTarget(): Promise<{ url: string; close: () => Promise<void> }> {
  if (filePath) return { url: pathToFileURL(resolve(filePath)).href, close: async () => {} };
  if (serveDir) {
    const proc: ChildProcess = spawn(process.execPath, ['serve.mjs', '18765'], { cwd: resolve(serveDir) });
    const url = await new Promise<string>((ok, ng) => {
      const t = setTimeout(() => ng(new Error('serve.mjs did not start')), 10000);
      proc.stdout!.on('data', (d: Buffer) => {
        const m = /http:\/\/127\.0\.0\.1:\d+\//.exec(d.toString());
        if (m) {
          clearTimeout(t);
          ok(m[0]);
        }
      });
    });
    return { url, close: async () => void proc.kill() };
  }
  const { createServer } = await import('vite');
  const server = await createServer({ server: { port: 5199, strictPort: false }, logLevel: 'error' });
  await server.listen();
  return { url: server.resolvedUrls?.local[0] ?? 'http://localhost:5199/', close: () => server.close() };
}

const target = await openTarget();
const url = target.url;
const browser = await chromium.launch({ channel: channel === 'chromium' ? undefined : channel });
console.log(`browser: ${label} ${browser.version()}  url: ${url}`);

try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  const errors: string[] = [];
  const external: string[] = [];
  const origin = mode === 'dev' ? new URL(url).origin : mode === 'serve' ? new URL(url).origin : null;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('response', (r) => r.status() >= 400 && errors.push(`HTTP ${r.status()} ${r.url()}`));
  // 外部通信の監視: 許すのは file:/data:/blob: と、サーバー方式なら自分自身だけ
  page.on('request', (r) => {
    const u = r.url();
    if (/^(file|data|blob):/.test(u)) return;
    if (origin && u.startsWith(origin)) return;
    external.push(u);
  });
  await page.goto(url);
  await page.waitForFunction(() => 'chimera' in window, null, { timeout: 20000 });
  await page.waitForTimeout(500);

  // 1. 3D 施設が表示される
  const gl = await page.evaluate(() => {
    const c = document.querySelector('#viewport canvas') as HTMLCanvasElement | null;
    return c ? { w: c.width, h: c.height } : null;
  });
  check('3D 施設 (WebGL キャンバス) が表示される', !!gl && gl.w > 0 && gl.h > 0, gl ? `${gl.w}x${gl.h}` : 'canvas なし');
  await page.screenshot({ path: `${outDir}/${label}-1-initial.png` });

  // 2. 開始 → 時間が進み、実験体が移動する
  const s0 = await snap(page);
  await click(page, '▶ 開始');
  await click(page, '5×');
  await page.waitForTimeout(3000);
  const s1 = await snap(page);
  check('開始で実験時間が進む', s1.state === 'running' && s1.time > s0.time, `${s0.time.toFixed(1)}s → ${s1.time.toFixed(1)}s`);
  const moved = Math.hypot(s1.pos.x - s0.pos.x, s1.pos.z - s0.pos.z);
  check('実験体が移動する', moved > 0.5, `${moved.toFixed(2)}m`);
  check('センサー・行動のイベントが記録される', s1.events > 0, `${s1.events} 件`);
  await page.screenshot({ path: `${outDir}/${label}-2-running.png` });

  // 3. 一時停止 → 止まる / 再開 → 進む
  await click(page, '❚❚ 一時停止');
  const p1 = await snap(page);
  await page.waitForTimeout(800);
  const p2 = await snap(page);
  check('一時停止で時間が止まる', p2.state === 'paused' && p2.time === p1.time, `${p2.time.toFixed(2)}s`);
  await click(page, '▶ 再開');
  await page.waitForTimeout(800);
  const p3 = await snap(page);
  check('再開で時間が進む', p3.state === 'running' && p3.time > p2.time);

  // 4. 停止 → 結果が記録され t=0 に
  await click(page, '■ 停止');
  const st = await snap(page);
  check('停止で試行が記録され t=0 に戻る', st.state === 'stopped' && st.time === 0 && st.results === 1, `記録 ${st.results} 件`);

  // 5. リセット → 同じ初期条件に戻る (指紋が初期値と一致)
  await click(page, '▶ 開始');
  await page.waitForTimeout(800);
  await click(page, '↺ リセット');
  const r1 = await snap(page);
  await click(page, '↺ リセット');
  const r2 = await snap(page);
  check('リセットで同じ初期状態に戻る', r1.time === 0 && r1.fingerprint === r2.fingerprint && r1.state === 'stopped', r1.fingerprint);

  // 6. 観察画面
  const panelText = await page.locator('#panel').innerText();
  for (const k of ['行動状態', '視認中のターゲット', '最後に確認した位置', '探索履歴', 'イベントログ', '真の世界情報']) {
    check(`観察画面に「${k}」がある`, panelText.includes(k));
  }

  // 7. 再現性の確認ボタン
  await click(page, '再現性を確認');
  await page.waitForTimeout(300);
  const rp = await snap(page);
  check('再現性の確認が一致する', rp.info.startsWith('✓'), rp.info);

  // 7b. v0.2 の知能に切り替え、内部状態と行動候補の評価が観察できる
  await page.getByLabel('知能').selectOption('drives');
  await click(page, '▶ 開始');
  await page.waitForTimeout(2500);
  const v2 = await snap(page);
  check('v0.2 の知能に切り替えて動く', v2.mindModel === 'drives' && v2.time > 0 && v2.drives !== null, `t=${v2.time.toFixed(1)}s 行動=${v2.action}`);
  const v2Text = await page.locator('#panel').innerText();
  check(
    '内部状態 (エネルギー・空腹度・疲労度・好奇心) が表示される',
    ['内部状態', 'エネルギー', '空腹度', '疲労度', '好奇心'].every((k) => v2Text.includes(k)),
  );
  check('行動候補の評価 (確率・主な動機) が表示される', ['行動候補の評価', '主な動機', '継続'].every((k) => v2Text.includes(k)));
  await click(page, '■ 停止');
  await click(page, '旧知能と新知能を比較 (各10試行)');
  await page.waitForFunction(
    () => (window as unknown as { chimera: { debugSnapshot(): Snap } }).chimera.debugSnapshot().info.startsWith('比較が終わりました'),
    null,
    { timeout: 240000 },
  );
  const cmpText = await page.locator('#panel').innerText();
  check('旧知能と新知能の比較表が表示される', ['v0.1 (基準)', '時間: 見回す', '時間: 休む'].every((k) => cmpText.includes(k)));
  await page.screenshot({ path: `${outDir}/${label}-3-v02.png` });

  // 8. 実験データの保存 (ビルド情報・実験日時・シード・条件) と読込
  await click(page, '■ 停止');
  const [dl] = await Promise.all([page.waitForEvent('download'), click(page, '実験データ保存 (JSON)')]);
  const saved = JSON.parse(readFileSync((await dl.path())!, 'utf8'));
  const meta = saved.meta ?? {};
  const metaOk =
    saved.kind === 'chimera-experiment' &&
    typeof meta.app?.version === 'string' &&
    typeof meta.app?.commit === 'string' &&
    typeof meta.startedAt === 'string' &&
    typeof meta.savedAt === 'string' &&
    typeof meta.seed === 'number' &&
    typeof meta.conditions?.scenarioId === 'string' &&
    saved.trials.length >= 1 &&
    typeof saved.trials[0].recordedAt === 'string';
  check(
    '実験データにバージョン・コミット・日時・シード・条件が記録される',
    metaOk,
    `v${meta.app?.version} ${String(meta.app?.commit).slice(0, 7)} seed=${meta.seed} ${meta.conditions?.scenarioId} 試行${saved.trials.length}件`,
  );
  await page.locator('input[type=file]').setInputFiles((await dl.path())!);
  await page.waitForTimeout(300);
  const ld = await snap(page);
  check('保存した実験データを読み込める', ld.info.startsWith('実験データを読み込みました') && ld.results === saved.trials.length, ld.info);

  if (mode !== 'dev') {
    const csp = await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '');
    check('外部通信を禁止する CSP が設定されている', /connect-src 'none'/.test(csp) && /default-src 'none'/.test(csp));
    const externalRefs = await page.evaluate(() => document.querySelectorAll('script[src], link[rel=stylesheet]').length);
    check('JS・CSS を外部ファイルから読み込んでいない', externalRefs === 0, `${externalRefs} 件`);
  }
  check('外部への通信が発生しない', external.length === 0, external.slice(0, 3).join(' | '));
  check('コンソールエラーがない', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close();
  await target.close();
}

const failed = checks.filter((c) => !c.ok);
console.log(`\n${label}: ${checks.length - failed.length}/${checks.length} passed`);
process.exit(failed.length ? 1 : 0);
