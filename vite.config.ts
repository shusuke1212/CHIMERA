import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/**
 * 配布用ビルド: 成果物を CHIMERA.html 1ファイルにまとめる。
 *
 * - JS と CSS を HTML に埋め込む。ブラウザは file:// で開いたページから
 *   別ファイルの JS/CSS を読み込めない (CORS) ため、ダブルクリック起動にはこれが必要。
 * - Content-Security-Policy で外部への通信をブラウザ側で禁止する。
 */
const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  "connect-src 'none'",
  "font-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function singleFileHtml(): Plugin {
  return {
    name: 'chimera-single-file',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const html = Object.values(bundle).find((f) => f.type === 'asset' && f.fileName.endsWith('.html'));
      if (!html || html.type !== 'asset') throw new Error('index.html not found in bundle');
      let source = String(html.source);

      for (const file of Object.values(bundle)) {
        if (file.type === 'chunk') {
          const tag = new RegExp(`<script type="module" crossorigin src="\\./${file.fileName}"></script>\\s*`);
          if (!tag.test(source)) throw new Error(`script tag for ${file.fileName} not found`);
          // HTML パーサーが途中で script を閉じないよう、JS としては同じ意味の表記に置き換える
          const code = file.code.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
          source = source.replace(tag, '');
          source = source.replace('</body>', () => `  <script type="module">${code}</script>\n  </body>`);
          delete bundle[file.fileName];
        } else if (file.fileName.endsWith('.css')) {
          const tag = new RegExp(`<link rel="stylesheet" crossorigin href="\\./${file.fileName}">`);
          if (!tag.test(source)) throw new Error(`stylesheet link for ${file.fileName} not found`);
          source = source.replace(tag, () => `<style>${String(file.source)}</style>`);
          delete bundle[file.fileName];
        }
      }
      source = source.replace('<meta charset="UTF-8" />', () => `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`);

      if (/<script[^>]+src=|<link[^>]+rel="(stylesheet|modulepreload)"/.test(source)) {
        throw new Error('external script/stylesheet reference remains in CHIMERA.html');
      }
      const rest = Object.keys(bundle).filter((k) => k !== html.fileName);
      if (rest.length) throw new Error(`unexpected extra build outputs: ${rest.join(', ')}`);

      html.source = source;
      html.fileName = 'CHIMERA.html';
    },
  };
}

function gitCommit(): string {
  if (process.env.CHIMERA_COMMIT) return process.env.CHIMERA_COMMIT;
  try {
    return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return 'unknown';
  }
}

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig(({ command }) => ({
  base: './',
  server: { host: true },
  define: {
    // ビルド情報 (src/experiment/buildInfo.ts が読む)。dev サーバーとテストでも定義される
    __CHIMERA_BUILD__: JSON.stringify({
      version: pkg.version,
      commit: gitCommit(),
      builtAt: command === 'build' ? new Date().toISOString() : null,
    }),
  },
  build: {
    chunkSizeWarningLimit: 1000,
    cssCodeSplit: false,
    modulePreload: false,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
  plugins: [singleFileHtml()],
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
}));
