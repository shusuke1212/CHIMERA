// CHIMERA 予備ローカルサーバー
//
// 通常は不要です。CHIMERA.html をダブルクリックで開いてください。
// 組織のポリシーなどでファイルを直接開けない場合だけ、このフォルダで次を実行します:
//
//     node serve.mjs
//
// - Node.js の標準機能だけを使います (npm install 不要、追加のプログラムなし)
// - この PC (127.0.0.1) からの接続だけを受け付けます。外部とは通信しません
// - このフォルダ直下のファイルだけを配信します
// - 終了するには Ctrl + C を押します

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const HOST = '127.0.0.1';
const FIRST_PORT = Number(process.argv[2]) || 8765;
const TYPES = { '.html': 'text/html; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };

const server = createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  let name;
  try {
    name = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname).replace(/^\/+/, '') || 'CHIMERA.html';
  } catch {
    res.writeHead(400).end();
    return;
  }
  // サブフォルダや親フォルダへのアクセスは拒否する
  if (name !== basename(name) || !(extname(name) in TYPES)) {
    res.writeHead(404).end('Not Found');
    return;
  }
  try {
    const body = await readFile(join(ROOT, name));
    res.writeHead(200, {
      'Content-Type': TYPES[extname(name)],
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(404).end('Not Found');
  }
});

function listen(port, attempts = 0) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && attempts < 20) listen(port + 1, attempts + 1);
    else {
      console.error(`起動できませんでした: ${err.message}`);
      process.exit(1);
    }
  });
  server.listen(port, HOST, () => {
    console.log('CHIMERA 予備ローカルサーバーを起動しました。');
    console.log(`ブラウザ (Chrome / Edge) で次の URL を開いてください: http://${HOST}:${port}/`);
    console.log('終了するには Ctrl + C を押します。');
  });
}

listen(FIRST_PORT);
