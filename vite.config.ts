import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/**
 * 実験場 (GitHub Pages) 用のビルド。複数ファイル構成。
 *
 * - 外部への通信はブラウザ側で禁止する (Content-Security-Policy)。読み込めるのは同じサイトのファイルだけ。
 * - ビルド結果に外部 URL の読み込みが残っていればビルドを失敗させる。
 * - ビルド情報を version.json として出力する (入口ページ・デプロイの組み立てで使う)。
 */
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  // 画面の一部で style 属性を使うため。スクリプトの実行は許可しない
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "worker-src 'self'",
  "font-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function gitCommit(): string {
  if (process.env.CHIMERA_COMMIT) return process.env.CHIMERA_COMMIT;
  try {
    return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return 'unknown';
  }
}

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

function siteBuild(info: Record<string, unknown>): Plugin {
  return {
    name: 'chimera-site',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml(html) {
      return html.replace(
        '<meta charset="UTF-8" />',
        () => `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
      );
    },
    generateBundle(_options, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type !== 'asset' || !file.fileName.endsWith('.html')) continue;
        const html = String(file.source);
        const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
        const external = refs.filter((r) => !r.startsWith('./') && !r.startsWith('data:'));
        if (external.length) throw new Error(`external or absolute reference in ${file.fileName}: ${external.join(', ')}`);
      }
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify(info, null, 2) + '\n' });
    },
  };
}

export default defineConfig(({ command }) => {
  // どの実験場 (stable / main / preview) で使うかはビルドに埋め込まない。
  // 同じビルドを main で確認し、そのまま安定版として公開できるようにするため (画面側で URL から判定する)
  const info = {
    name: 'CHIMERA',
    version: pkg.version,
    commit: gitCommit(),
    builtAt: command === 'build' ? new Date().toISOString() : null,
  };
  return {
    // サブパス (/CHIMERA/stable/ など) のどこに置いても動くように相対パスにする
    base: './',
    server: { host: true },
    define: {
      // ビルド情報 (src/experiment/buildInfo.ts が読む)。dev サーバーとテストでも定義される
      __CHIMERA_BUILD__: JSON.stringify({ version: info.version, commit: info.commit, builtAt: info.builtAt }),
    },
    build: { chunkSizeWarningLimit: 1000 },
    plugins: [siteBuild(info)],
    test: {
      include: ['tests/**/*.test.ts'],
      environment: 'node',
    },
  };
});
