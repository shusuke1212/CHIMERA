/**
 * ブラウザでの動作確認 (完了条件のスモークテスト)。
 *   npm run e2e                      … Playwright の Chromium
 *   npm run e2e -- --browser chrome  … インストール済みの Google Chrome
 *   npm run e2e -- --browser msedge  … インストール済みの Microsoft Edge
 * 開発サーバーを起動し、実際に画面を操作して確認する。スクリーンショットは e2e-output/ に保存。
 */
import { mkdirSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { createServer } from 'vite';

type Snap = {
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

const i = process.argv.indexOf('--browser');
const channel = i >= 0 ? process.argv[i + 1] : undefined;
const label = channel ?? 'chromium';
const outDir = 'e2e-output';
mkdirSync(outDir, { recursive: true });

const checks: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `  (${detail})` : ''}`);
};
const snap = (page: Page) => page.evaluate(() => (window as unknown as { chimera: { debugSnapshot(): Snap } }).chimera.debugSnapshot());
const click = (page: Page, text: string) => page.getByRole('button', { name: text, exact: true }).click();

const server = await createServer({ server: { port: 5199, strictPort: false }, logLevel: 'error' });
await server.listen();
const url = server.resolvedUrls?.local[0] ?? 'http://localhost:5199/';
const browser = await chromium.launch({ channel: channel === 'chromium' ? undefined : channel });
console.log(`browser: ${label} ${browser.version()}  url: ${url}`);

try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('response', (r) => r.status() >= 400 && errors.push(`HTTP ${r.status()} ${r.url()}`));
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

  check('コンソールエラーがない', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close();
  await server.close();
}

const failed = checks.filter((c) => !c.ok);
console.log(`\n${label}: ${checks.length - failed.length}/${checks.length} passed`);
process.exit(failed.length ? 1 : 0);
