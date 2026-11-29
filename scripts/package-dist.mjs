// 配布用フォルダを作る: release/CHIMERA-v<version>-<commit>/
//   npm run build && npm run package
// CI ではこのフォルダを artifact (ZIP) としてアップロードする。
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
let commit = process.env.CHIMERA_COMMIT;
if (!commit) {
  try {
    commit = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    commit = 'unknown';
  }
}
const short = /^[0-9a-f]{7,}$/i.test(commit) ? commit.slice(0, 7) : commit;

const distFiles = readdirSync('dist');
if (distFiles.length !== 1 || distFiles[0] !== 'CHIMERA.html') {
  throw new Error(`dist/ must contain only CHIMERA.html (found: ${distFiles.join(', ')}). Run "npm run build" first.`);
}
const html = readFileSync('dist/CHIMERA.html', 'utf8');
if (/<script[^>]+src=|<link[^>]+rel="(stylesheet|modulepreload)"/.test(html)) {
  throw new Error('CHIMERA.html references external scripts or stylesheets');
}
const builtAt = /"?builtAt"?:"([^"]+)"/.exec(html)?.[1] ?? new Date().toISOString();

const name = `CHIMERA-v${pkg.version}-${short}`;
const out = join('release', name);
rmSync('release', { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// Windows のメモ帳で確実に読めるよう、テキストは BOM 付き UTF-8・CRLF にする
const text = (s) => '﻿' + s.replace(/\r?\n/g, '\r\n');
copyFileSync('dist/CHIMERA.html', join(out, 'CHIMERA.html'));
copyFileSync('distribution/serve.mjs', join(out, 'serve.mjs'));
writeFileSync(join(out, 'README.txt'), text(readFileSync('distribution/README.txt', 'utf8').replaceAll('{{VERSION}}', `v${pkg.version}`)));
writeFileSync(
  join(out, 'VERSION.txt'),
  text(`CHIMERA\nversion: ${pkg.version}\ncommit: ${commit}\nbuilt_at: ${builtAt}\n`),
);

if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT, `name=${name}\ndir=${out}\n`, { flag: 'a' });
console.log(`packaged ${out}`);
for (const f of readdirSync(out)) console.log(`  ${f}`);
