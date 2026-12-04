/**
 * ブラウザでの動作確認 (完了条件のスモークテスト)。実際に画面を操作する。
 *   npm run e2e                                         … 開発サーバー + Playwright の Chromium
 *   npm run e2e -- --browser chrome|msedge              … インストール済みの Chrome / Edge を使う
 *   npm run e2e -- --site _site --path main/            … 組み立てた公開サイトを http://127.0.0.1/CHIMERA/ で配信して確認
 *   npm run e2e -- --url https://.../CHIMERA/main/      … 公開中の GitHub Pages を確認
 *   --legacy   v0.1.1 など過去の版: 起動と基本動作だけを確認する
 *   --landing  入口ページ: 各版へのリンクが開けることを確認する
 * スクリーンショットは e2e-output/ に保存。
 */
import { createServer as createHttpServer } from 'node:http';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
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
  head: number;
};

const opt = (name: string) => {
  const k = process.argv.indexOf(`--${name}`);
  return k >= 0 ? process.argv[k + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);
const channel = opt('browser');
const siteDir = opt('site');
const sitePath = opt('path') ?? '';
const remoteUrl = opt('url');
const legacy = flag('legacy');
const landing = flag('landing');
const mode = remoteUrl ? 'url' : siteDir ? 'site' : 'dev';
const what = landing ? 'landing' : legacy ? 'legacy' : 'full';
const label = `${channel ?? 'chromium'}-${mode}-${what}${sitePath ? '-' + sitePath.replace(/[^a-z0-9.]+/gi, '_') : ''}`;
const outDir = 'e2e-output';
mkdirSync(outDir, { recursive: true });

const checks: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `  (${detail})` : ''}`);
};
const snap = (page: Page) => page.evaluate(() => (window as unknown as { chimera: { debugSnapshot(): Snap } }).chimera.debugSnapshot());
const click = (page: Page, text: string) => page.getByRole('button', { name: text, exact: true }).click();

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

/** 公開サイトと同じパス構成 (/CHIMERA/...) で静的ファイルを配信する (GitHub Pages の代わり) */
async function serveSite(dir: string): Promise<{ base: string; close: () => Promise<void> }> {
  const root = resolve(dir);
  const server = createHttpServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://localhost');
    if (!u.pathname.startsWith('/CHIMERA/')) return void res.writeHead(404).end();
    let p = normalize(join(root, decodeURIComponent(u.pathname.slice('/CHIMERA/'.length))));
    if (!p.startsWith(root)) return void res.writeHead(404).end();
    try {
      if (statSync(p).isDirectory()) p = join(p, 'index.html');
      res.writeHead(200, { 'Content-Type': MIME[extname(p)] ?? 'application/octet-stream' });
      res.end(readFileSync(p));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as { port: number }).port;
  return { base: `http://127.0.0.1:${port}/CHIMERA/`, close: () => new Promise((ok) => server.close(() => ok())) };
}

/** 起動方法ごとにページの URL を用意する */
async function openTarget(): Promise<{ url: string; close: () => Promise<void> }> {
  if (remoteUrl) return { url: remoteUrl, close: async () => {} };
  if (siteDir) {
    const s = await serveSite(siteDir);
    return { url: s.base + sitePath, close: s.close };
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
  const origin = new URL(url).origin;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('response', (r) => r.status() >= 400 && errors.push(`HTTP ${r.status()} ${r.url()}`));
  // 外部通信の監視: 許すのは data:/blob: と、同じサイト (オリジン) だけ
  page.on('request', (r) => {
    const u = r.url();
    if (/^(data|blob):/.test(u)) return;
    if (u.startsWith(origin + '/')) return;
    external.push(u);
  });

  if (landing) {
    await page.goto(url);
    const links = await page.evaluate(() => [...document.querySelectorAll('a[href^="./"]')].map((a) => (a as HTMLAnchorElement).href));
    check('入口ページに安定版・最新版・過去の版へのリンクがある', links.some((l) => l.endsWith('/stable/')) && links.some((l) => l.endsWith('/main/')) && links.some((l) => /\/versions\/v\d/.test(l)), `${links.length} 件`);
    for (const l of links) {
      const r = await page.request.get(l);
      check(`リンク先が開ける: ${l.slice(origin.length)}`, r.ok(), String(r.status()));
    }
    await page.screenshot({ path: `${outDir}/${label}.png` });
    check('外部への通信が発生しない', external.length === 0, external.slice(0, 3).join(' | '));
    check('コンソールエラーがない', errors.length === 0, errors.join(' | '));
    throw new Error('__done__');
  }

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

  if (legacy) {
    await click(page, '▶ 開始');
    await page.waitForTimeout(2500);
    const lt = await snap(page);
    check('過去の版: 開始で実験時間が進む', lt.time > 0, `${lt.time.toFixed(1)}s`);
    await click(page, '再現性を確認');
    await page.waitForTimeout(500);
    check('過去の版: 再現性の確認が一致する', (await snap(page)).info.startsWith('✓'));
    check('外部への通信が発生しない', external.length === 0, external.slice(0, 3).join(' | '));
    check('コンソールエラーがない', errors.length === 0, errors.join(' | '));
    throw new Error('__done__');
  }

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
  check('行動の記録 (終了理由・移動状態) が表示される', ['行動の記録', '終了理由'].every((k) => v2Text.includes(k)) && /移動中|止まっている|その場で回転中/.test(v2Text));
  await page.getByLabel('知能').selectOption('r1');
  await click(page, '▶ 開始');
  await page.waitForTimeout(2500);
  const sr1 = await snap(page);
  check('R1 の知能に切り替えて動く', sr1.mindModel === 'r1' && sr1.time > 0 && sr1.drives !== null, `t=${sr1.time.toFixed(1)}s 行動=${sr1.action}`);
  await click(page, '■ 停止');
  await click(page, '旧知能と新知能を比較 (各10試行)');
  await page.waitForFunction(
    () => (window as unknown as { chimera: { debugSnapshot(): Snap } }).chimera.debugSnapshot().info.startsWith('比較が終わりました'),
    null,
    { timeout: 240000 },
  );
  const cmpText = await page.locator('#panel').innerText();
  check('旧知能と新知能の比較表が表示される', ['v0.1 (基準)', 'R1', '時間: 見回す', '時間: 休む', '行動の終わり方'].every((k) => cmpText.includes(k)));
  check('(B1) 比較表に B1 と頭を固定した B1 の列・視線の指標がある', ['B1 頭固定', '視線の切り替え (毎分)', '正面以外で見つけたターゲットへの選択'].every((k) => cmpText.includes(k)));
  check('(C1) 比較表に C1 の列と目的の指標がある', ['C1', '接近の対象の往復', '(C1) 目的: 達成 / 変更 / 放棄 / 反射'].every((k) => cmpText.includes(k)));
  check('比較表に、重複のない身体の行き詰まり判定の回数がある (KI-3)', cmpText.includes('身体の行き詰まり判定が立った回数'));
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

  // (B0) 見通しと回り込み: 接触・奥行き・物理的な関係の表示 (施設を変えると結果表はリセットされるので最後に確認)
  await page.locator('#panel select').first().selectOption('sight-detour');
  await page.getByLabel('知能').selectOption('r1');
  await click(page, '▶ 開始');
  await page.waitForTimeout(2500);
  const b0Text = await page.locator('#panel').innerText();
  check('(B0) 接触・奥行き・物理的な関係が表示される', ['接触', '奥行き (正面)', '個体と環境の物理的な関係', '推定誤差'].every((k) => b0Text.includes(k)));

  // (B1) 頭部と注意: 頭が実際に動き、視線の評価と観察が表示される。頭を正面に固定すると動かない
  await page.getByLabel('知能').selectOption('b1');
  await click(page, '▶ 開始');
  await click(page, '2×');
  let maxHead = 0;
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(250);
    maxHead = Math.max(maxHead, Math.abs((await snap(page)).head));
  }
  const b1 = await snap(page);
  check('(B1) B1 の知能に切り替えて頭が動く', b1.mindModel === 'b1' && b1.time > 0 && maxHead > 0.2, `最大 ${((maxHead * 180) / Math.PI).toFixed(0)}°`);
  const b1Text = await page.locator('#panel').innerText();
  check('(B1) 頭の向き・視線の候補の評価・頭部と視線の観察・空間の知識が表示される', ['頭の向き', '注視', '視線の候補の評価', '頭部と視線', '空間の知識 (確かさ)'].every((k) => b1Text.includes(k)));
  await page.screenshot({ path: `${outDir}/${label}-4-b1.png` });
  await page.getByLabel('頭を正面に固定 (B1・C1 の比較条件)').check();
  await click(page, '▶ 開始');
  let fixedHead = 0;
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(250);
    fixedHead = Math.max(fixedHead, Math.abs((await snap(page)).head));
  }
  check('(B1) 頭を正面に固定すると頭は動かない', fixedHead === 0 && (await page.locator('#viewport').innerText()).includes('頭を正面に固定'));

  // (C1) 目的と運動を分けて表示する。「目的の保持なし」を選べる
  await page.getByLabel('頭を正面に固定 (B1・C1 の比較条件)').uncheck();
  await page.getByLabel('知能').selectOption('c1');
  await click(page, '▶ 開始');
  await page.waitForTimeout(4000);
  const c1 = await snap(page);
  const c1Text = await page.locator('#panel').innerText();
  check('(C1) C1 の知能に切り替えて動き、目的・運動・信念・目的と接近の観察が表示される', c1.mindModel === 'c1' && c1.time > 0 && ['目的', '運動 (今の行動)', '目的と接近', '接近の対象の切替'].every((k) => c1Text.includes(k)));
  await page.getByLabel('目的の保持なし (C1 の比較条件。B1 と同じ)').check();
  await click(page, '▶ 開始');
  await page.waitForTimeout(500);
  check('(C1) 「目的の保持なし」を選べる', (await page.locator('#viewport').innerText()).includes('目的の保持なし'));

  // (C2a) 空間の推定: 区分のマップ・区画の根拠・真の地形との比較が表示される (挙動は C1 と同じ)
  await page.getByLabel('目的の保持なし (C1 の比較条件。B1 と同じ)').uncheck();
  await page.getByLabel('知能').selectOption('c2a');
  await click(page, '▶ 開始');
  await page.waitForTimeout(3000);
  const c2 = await snap(page);
  const spaceMap = page.locator('canvas.space-map');
  await spaceMap.scrollIntoViewIfNeeded();
  const mb = await spaceMap.boundingBox();
  if (mb) await page.mouse.click(mb.x + mb.width * 0.5, mb.y + mb.height * (11.9 / 30));
  await page.waitForTimeout(300);
  const c2Text = await page.locator('#panel').innerText();
  check(
    '(C2a) C2a の知能で、空間の推定 (区分・区画の根拠) と、真の地形との比較が表示される',
    c2.mindModel === 'c2a' && ['空間の推定 (身体との関係から見た通過可能性)', '区分ごとの区画数', '推定の根拠', '空間の推定の当たり外れ'].every((k) => c2Text.includes(k)),
  );
  await page.screenshot({ path: `${outDir}/${label}-5-c2a.png` });

  // (C2b-1) 運動の予測と結果: 運動の単位 (意図・期待・3 つの成果) と、失敗の 3 つの区別が表示される (挙動は C2a と同じ)
  await page.getByLabel('知能').selectOption('c2b1');
  await click(page, '▶ 開始');
  await page.waitForTimeout(4000);
  const c2b = await snap(page);
  const c2bText = await page.locator('#panel').innerText();
  check(
    '(C2b-1) 運動の予測と結果 (意図・開始時の期待・3 つの成果) と、失敗の 3 つの区別が表示される',
    c2b.mindModel === 'c2b1' && ['運動の予測と結果 (C2b-1)', '今の運動 (意図)', '開始時の期待', '運動の成果', '目的への寄与', '情報の成果', '失敗の 3 つの区別'].every((k) => c2bText.includes(k)),
  );

  // (AF-2) 餌のない施設を選んで動かせる (餌は出ない)
  for (const id of ['empty-field', 'sight-detour-nofood', 'gap-room']) {
    await page.locator('#panel select').first().selectOption(id);
    await click(page, '▶ 開始');
    await page.waitForTimeout(1200);
  }
  const af2 = await snap(page);
  check('(AF-2) 餌のない施設 (何もない広場・見通しと回り込みの餌なし・隙間と低い壁の部屋) を選んで動かせる', af2.time > 0 && (await page.locator('#panel select').first().inputValue()) === 'gap-room' && af2.seenIds.length === 0);
  await page.screenshot({ path: `${outDir}/${label}-7-af2.png` });

  // (AF) 研究用の生理条件 P1 を選んで動かせる。観察 (周囲の認識と活動の負担) が表示される
  await page.getByLabel('生理条件 (研究用。P0 = 現行)').selectOption('P1');
  await click(page, '▶ 開始');
  await page.waitForTimeout(2000);
  const ph = await snap(page);
  const phText = await page.locator('#panel').innerText();
  const overlayText = await page.locator('body').innerText();
  check(
    '(AF) 研究用の生理条件 P1 を選んで動かせ、周囲の認識と活動の負担 (観察) が表示される',
    ph.time > 0 && overlayText.includes('生理 P1 (消費 0.25 倍)') && ['周囲の認識と活動の負担 (観察)', '施設のうち視野に入った区画', '活動の負担 (倍率適用前)', '(×0.25)'].every((k) => phText.includes(k)),
  );

  // (AF-3) 研究用モデル AF-3 を選んで動かせる。行動の候補と評価・身体命令・変更の理由が表示される (P1 のまま)
  await page.getByLabel('知能').selectOption('af3');
  await click(page, '▶ 開始');
  await page.waitForTimeout(4000);
  const af3 = await snap(page);
  const af3Text = await page.locator('#panel').innerText();
  check(
    '(AF-3) AF-3 の知能に切り替えて動き、行動の候補と評価 (実現可能性・情報の見込み・負担・継続性・身体命令・変更の理由) が表示される',
    af3.mindModel === 'af3' && af3.time > 0 && ['行動の候補と評価 (AF-3', '確かに進める距離 / 実現可能性', '情報の見込み 未知 / 既知', '身体命令', '継続性', '最後の変更', '体の向きの変化'].every((k) => af3Text.includes(k)),
  );
  await page.screenshot({ path: `${outDir}/${label}-8-af3.png` });
  // (afr) 研究用モデル afr を選んで動かせる。内部状態のずれ・項ごとの見込み・選んだ時点の理由・食べ物の記憶が表示される (P1 のまま)
  await page.getByLabel('知能').selectOption('afr');
  await click(page, '▶ 開始');
  await page.waitForTimeout(4000);
  const afr = await snap(page);
  const afrText = await page.locator('#panel').innerText();
  check(
    '(afr) afr の知能に切り替えて動き、内部状態のずれ・候補の項ごとの見込み・選んだ時点の理由・予測の補正・食べ物の記憶・存在と発見と到達の見込みが表示される',
    afr.mindModel === 'afr' &&
      afr.time > 0 &&
      ['行動の候補と評価 (afr', '内部状態のずれ (設定値から)', '選んだ時点の理由', '予測の補正 (同じ試行の中だけ)', '空腹のための情報', '食べ物の記憶 (存在と到達可能性を分ける)', '身体命令', '食べ物の存在の見込み (経験から)', '見つけた食べ物に届く見込み (経験から)', '選んだ行動で、まだ見ていない所に食べ物を見つける見込み', '体の感覚 (命令した速さ → 実際の速さ)'].every((k) => afrText.includes(k)),
  );
  await page.screenshot({ path: `${outDir}/${label}-8b-afr.png` });
  await page.getByLabel('知能').selectOption('random');
  await click(page, '▶ 開始');
  await page.waitForTimeout(1500);
  const rw = await snap(page);
  check('(AF-3) 比較対象のランダムウォークに切り替えて動く', rw.mindModel === 'random' && rw.time > 0);
  await page.getByLabel('生理条件 (研究用。P0 = 現行)').selectOption('P0');

  // (dev.19) 処理負荷の計測は ?perf=1 のときだけ表示され、通常の画面には出ない
  check('(dev.19) 通常の画面に処理負荷の計測が表示されない', (await page.locator('[data-testid="perf"]').count()) === 0);
  {
    const pp = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
    pp.on('pageerror', (e) => errors.push(`perf: ${e.message}`));
    pp.on('console', (m) => m.type() === 'error' && errors.push(`perf: ${m.text()}`));
    pp.on('request', (r) => {
      const u = r.url();
      if (!/^(data|blob):/.test(u) && !u.startsWith(origin + '/')) external.push(u);
    });
    await pp.goto(url + (url.includes('?') ? '&' : '?') + 'perf=1');
    await pp.waitForFunction(() => 'chimera' in window, null, { timeout: 20000 });
    await pp.getByLabel('知能').selectOption('afr');
    await click(pp, '10×');
    await click(pp, '▶ 開始');
    await pp.waitForTimeout(3000);
    const shown = await pp.locator('[data-testid="perf"]').innerText();
    check('(dev.19) ?perf=1 で処理負荷の計測が表示され、再生の速さごとに集計される', shown.includes('処理負荷の計測') && shown.includes('10×'), shown.split('\n').slice(0, 3).join(' / '));
    // (dev.22) 保存・コピーは一時停止してから押す。10× の再生中は 1 コマが遅い CI で 0.4〜0.5 秒かかり、
    // Playwright のクリックは操作可能かの確認に何コマも待つため 30 秒を超えることがあった (人の 1 回のクリックは 1 コマで処理される)。
    // 10× の集計は一時停止までの分で残る
    await click(pp, '❚❚ 一時停止');
    const [dl] = await Promise.all([pp.waitForEvent('download'), pp.getByTestId('perf-save').click()]);
    const body = JSON.parse(readFileSync((await dl.path())!, 'utf8')) as { kind: string; rows: { speed: string; simMsPerStep: number; achievedSpeed: number }[]; meta: Record<string, string> };
    const r10 = body.rows.find((r) => r.speed === '10×');
    check('(dev.19) 計測結果を JSON ファイルとして保存でき、版・知能・速さごとの値が入る', body.kind === 'chimera-perf' && body.meta.mind === 'afr' && !!body.meta.version && !!r10 && r10.simMsPerStep > 0, r10 ? `10×: ${r10.simMsPerStep} ms/歩・実際の速さ ${r10.achievedSpeed}` : 'なし');
    await pp.getByTestId('perf-copy').click();
    // コピーできたか、できない環境では選んでコピーできる文字が表示される (dev.20: Edge の自動確認でクリップボードの許可が終わらなかったため)
    // 結果は data-copy に残る (表示の文字は 3 秒で戻るので、遅い環境でも読めるように)
    await pp.waitForFunction(() => !!(document.querySelector('[data-testid="perf"]') as HTMLElement | null)?.dataset.copy, null, { timeout: 10000, polling: 100 }).catch(() => {});
    const copied = (await pp.locator('[data-testid="perf"]').getAttribute('data-copy')) ?? 'なし';
    const shownText = copied === 'shown' ? await pp.locator('[data-testid="perf"] textarea').inputValue() : '';
    check('(dev.19) 計測結果をコピーできる (できない環境では、選んでコピーできる文字が表示される)', copied === 'copied' || shownText.includes('CHIMERA 処理負荷'), copied);
    await pp.close();
  }

  if (mode !== 'dev') {
    const csp = await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '');
    check('外部通信を禁止する CSP が設定されている', /default-src 'none'/.test(csp) && /script-src 'self'/.test(csp) && /connect-src 'self'/.test(csp));
    const refs = await page.evaluate(() =>
      [...document.querySelectorAll('script[src], link[href]')].map((e) => (e as HTMLScriptElement).src || (e as HTMLLinkElement).href),
    );
    const outside = refs.filter((r) => !r.startsWith('data:') && !r.startsWith(origin + '/'));
    check('JS・CSS を同じサイトからだけ読み込んでいる', outside.length === 0, outside.join(' | '));
    check('記録に実験場の URL が入る', typeof meta.site === 'string' && url.startsWith(meta.site), String(meta.site));
  }
  check('外部への通信が発生しない', external.length === 0, external.slice(0, 3).join(' | '));
  check('コンソールエラーがない', errors.length === 0, errors.join(' | '));
} catch (e) {
  if ((e as Error).message !== '__done__') throw e;
} finally {
  await browser.close();
  await target.close();
}

const failed = checks.filter((c) => !c.ok);
console.log(`\n${label}: ${checks.length - failed.length}/${checks.length} passed`);
process.exit(failed.length ? 1 : 0);
