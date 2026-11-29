// GitHub Pages に公開するサイト全体を組み立てる (Node 標準機能のみ)。
//
//   node scripts/assemble-pages.mjs --main dist --releases releases --out _site [--previous previous-versions.json]
//
// 入力:
//   --main      main のビルド結果 (npm run build の dist/)
//   --releases  Release ごとのフォルダ (releases/<タグ>/ に Release の ZIP を展開したもの)
//   --previous  前回公開した versions.json (任意)。過去の版のファイルが変わっていたら失敗する
// 出力 (--out):
//   index.html            入口ページ
//   versions.json         公開中の版の一覧と、各ファイルの SHA-256
//   stable/               最新の安定版 (最新の Release) のコピー
//   versions/<タグ>/      すべての安定版。Release の成果物をそのまま置く (ビルドし直さない)
//   main/                 承認済みの最新版 (main)
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const mainDir = arg('main');
const releasesDir = arg('releases');
const out = arg('out') ?? '_site';
const previousPath = arg('previous');
if (!mainDir || !releasesDir) throw new Error('usage: --main <dir> --releases <dir> --out <dir> [--previous versions.json]');

const files = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const manifest = (dir) => Object.fromEntries(files(dir).map((p) => [relative(dir, p).split('\\').join('/'), sha256(p)]).sort());

/** semver の比較 (x.y.z のみ。プレリリースは安定版にしない) */
const parseTag = (t) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(t)?.slice(1).map(Number) ?? null;
const cmp = (a, b) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
};

/**
 * Release の成果物を、配信できる形にそろえる。
 * - 複数ファイル構成 (v0.2 以降): index.html があるフォルダをそのまま使う
 * - 単一 HTML (v0.1.1): CHIMERA-vX/CHIMERA.html を、index.html としても置く
 */
function siteRoot(dir) {
  if (existsSync(join(dir, 'index.html'))) return { root: dir, legacy: false };
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) {
      if (existsSync(join(p, 'index.html'))) return { root: p, legacy: false };
      if (existsSync(join(p, 'CHIMERA.html'))) return { root: p, legacy: true };
    }
  }
  if (existsSync(join(dir, 'CHIMERA.html'))) return { root: dir, legacy: true };
  throw new Error(`no index.html or CHIMERA.html in release folder ${dir}`);
}

function readInfo(root) {
  if (existsSync(join(root, 'version.json'))) return JSON.parse(readFileSync(join(root, 'version.json'), 'utf8'));
  if (existsSync(join(root, 'VERSION.txt'))) {
    const t = readFileSync(join(root, 'VERSION.txt'), 'utf8').replace(/^\uFEFF/, '').replace(/\r/g, '');
    const get = (k) => new RegExp(`^${k}: (.*)$`, 'm').exec(t)?.[1] ?? null;
    return { name: 'CHIMERA', version: get('version'), commit: get('commit'), builtAt: get('built_at') };
  }
  return { name: 'CHIMERA', version: null, commit: null, builtAt: null };
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// ---- 安定版 (Release) ----
const tags = readdirSync(releasesDir)
  .filter((t) => parseTag(t) && statSync(join(releasesDir, t)).isDirectory())
  .sort((a, b) => cmp(parseTag(a), parseTag(b)));
if (tags.length === 0) throw new Error('no releases found');
const versions = [];
for (const tag of tags) {
  const { root, legacy } = siteRoot(join(releasesDir, tag));
  const dest = join(out, 'versions', tag);
  cpSync(root, dest, { recursive: true });
  if (legacy) cpSync(join(dest, 'CHIMERA.html'), join(dest, 'index.html'));
  versions.push({ tag, path: `versions/${tag}/`, info: readInfo(dest), files: manifest(dest) });
}
const stable = versions[versions.length - 1];
cpSync(join(out, stable.path), join(out, 'stable'), { recursive: true });

// ---- main ----
if (!existsSync(join(mainDir, 'index.html'))) throw new Error(`${mainDir}/index.html not found (run npm run build)`);
cpSync(mainDir, join(out, 'main'), { recursive: true });
const mainInfo = readInfo(join(out, 'main'));

// ---- 過去の版が変わっていないことを確認 ----
if (previousPath && existsSync(previousPath)) {
  const prev = JSON.parse(readFileSync(previousPath, 'utf8'));
  for (const pv of prev.versions ?? []) {
    const now = versions.find((v) => v.tag === pv.tag);
    if (!now) throw new Error(`version ${pv.tag} was published before but is missing now`);
    if (JSON.stringify(now.files) !== JSON.stringify(pv.files)) {
      throw new Error(`version ${pv.tag} changed since the previous deployment (published versions must not change)`);
    }
  }
  console.log(`checked ${prev.versions?.length ?? 0} previously published versions: unchanged`);
}

const index = {
  generatedAt: new Date().toISOString(),
  stable: { tag: stable.tag, path: 'stable/' },
  main: { path: 'main/', info: mainInfo },
  versions,
};
writeFileSync(join(out, 'versions.json'), JSON.stringify(index, null, 2) + '\n');
writeFileSync(join(out, '.nojekyll'), '');

// ---- 入口ページ (スクリプトなしの静的 HTML) ----
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const short = (c) => (c && /^[0-9a-f]{7,}$/i.test(c) ? c.slice(0, 7) : esc(c ?? '-'));
const rows = [...versions]
  .reverse()
  .map(
    (v) =>
      `<tr><td><a href="./${esc(v.path)}">${esc(v.tag)}</a></td><td>${short(v.info.commit)}</td><td>${esc((v.info.builtAt ?? '').slice(0, 10))}</td></tr>`,
  )
  .join('\n');
const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>CHIMERA 実験場</title>
<style>
:root { color-scheme: dark; font-family: system-ui, -apple-system, 'Segoe UI', 'Hiragino Sans', 'Noto Sans JP', sans-serif; }
body { margin: 0; background: #0f1216; color: #dfe6ee; }
main { max-width: 720px; margin: 0 auto; padding: 32px 16px 48px; }
h1 { font-size: 22px; letter-spacing: 0.1em; margin: 0 0 4px; }
p { color: #8a98a8; line-height: 1.7; }
.card { background: #171c22; border: 1px solid #2a323b; border-radius: 8px; padding: 16px; margin: 16px 0; }
.card h2 { font-size: 15px; margin: 0 0 6px; }
a.enter { display: inline-block; background: #1d4a63; border: 1px solid #2a6a8c; color: #fff; text-decoration: none; padding: 10px 18px; border-radius: 6px; font-weight: 600; }
a.enter.sub { background: #232b34; border-color: #35414d; }
.meta { color: #8a98a8; font-size: 13px; margin-top: 8px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
td, th { padding: 6px 4px; border-bottom: 1px solid #222a32; text-align: left; }
th { color: #8a98a8; font-weight: 500; }
a { color: #7fd4ff; }
</style>
</head>
<body>
<main>
<h1>CHIMERA 実験場</h1>
<p>仮想動物の知覚・記憶・行動選択を観察する 3D 実験施設です。Chrome または Edge でそのまま使えます。インストールは不要です。<br />
実験データはこの PC のブラウザの中だけで扱い、外部には送信しません。必要なデータは画面から書き出して保存してください。</p>

<div class="card">
<h2>正式な実験場 (安定版 ${esc(stable.tag)})</h2>
<a class="enter" href="./stable/">実験場に入る</a>
<div class="meta">コミット ${short(stable.info.commit)} / 実機確認済みの版</div>
</div>

<div class="card">
<h2>承認済みの最新版 (未リリース)</h2>
<a class="enter sub" href="./main/">最新版を開く</a>
<div class="meta">v${esc(mainInfo.version)} / コミット ${short(mainInfo.commit)} / 正式な実験の前の確認用</div>
</div>

<div class="card">
<h2>過去の安定版 (再現実験用)</h2>
<p>実験記録に書かれたバージョンと同じ版で開くと、同じ条件・同じシードで同じ結果を再現できます。公開した版は変更しません。</p>
<table><tr><th>版</th><th>コミット</th><th>ビルド日</th></tr>
${rows}
</table>
</div>

<p class="meta">ソースコード: <a href="https://github.com/shusuke1212/CHIMERA">github.com/shusuke1212/CHIMERA</a> / 版の一覧: <a href="./versions.json">versions.json</a></p>
</main>
</body>
</html>
`;
writeFileSync(join(out, 'index.html'), html);

console.log(`assembled ${out}: stable=${stable.tag}, versions=${tags.join(', ')}, main=v${mainInfo.version} (${short(mainInfo.commit)})`);
