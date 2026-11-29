# 配布と起動

## 方針

開発環境と利用環境を分ける。

| | 開発環境 | 利用環境 |
| --- | --- | --- |
| 場所 | GitHub Actions / Claude Code のクラウド環境 | 利用者の Windows PC |
| 必要なもの | Node.js・npm・Vite・Playwright | Chrome または Edge だけ |
| 作業 | ビルド・テスト・パッケージ | `CHIMERA.html` をダブルクリック |

背景: Windows 実機で `npm run dev` を実行したところ、Vite (Rollup) のネイティブモジュール `rollup.win32-x64-msvc.node` が
Windows のアプリケーション制御ポリシーで読み込みを拒否された (`ERR_DLOPEN_FAILED`)。セキュリティ設定は緩めない。

## 配布物

`CHIMERA-v<バージョン>-<コミット7桁>.zip` の中身:

| ファイル | 内容 |
| --- | --- |
| `CHIMERA.html` | アプリ本体。JS (three.js を含む)・CSS をすべて埋め込んだ単一ファイル |
| `README.txt` | 利用者向けの起動方法 |
| `VERSION.txt` | バージョン・コミット ID・ビルド日時 |
| `serve.mjs` | 予備ローカルサーバー (通常は不要) |

実行ファイル (`.exe` `.bat` `.ps1`) は含めない。インターネットから取得した実行ファイルは Windows に止められる可能性が高いため。

## 取得方法

### 安定版: GitHub Releases

Windows 実機で動作確認した版だけを登録する。ログインなしでダウンロードでき、期限もない。

- 最新の安定版: https://github.com/shusuke1212/CHIMERA/releases/latest
- v0.1.1 の ZIP (直接ダウンロード): https://github.com/shusuke1212/CHIMERA/releases/download/v0.1.1/CHIMERA-v0.1.1.zip

ZIP の中は `CHIMERA-v<版>/` フォルダ 1 つで、その中に `CHIMERA.html` がある。

**登録の手順** (明示的な指示があったときだけ): Actions の「Release」ワークフローを手動実行し、
バージョン・実機確認した artifact を作った CI 実行の ID・タグを付ける main 上のコミットを渡す。
ワークフローは新しくビルドせず、その artifact をそのまま ZIP にして添付する
(artifact のソースとタグのコミットのソースが同一であることを検査する)。

### 開発途中の動作確認用: GitHub Actions の artifact

push のたびに作られる。保存期間は 90 日。GitHub へのログインが必要。

- CI 実行ページの「Summary」に、ZIP を直接ダウンロードするリンクが表示される
- または、実行ページ下部の Artifacts から `CHIMERA-v<版>-<コミット7桁>` を選ぶ

成果物名にバージョン番号とコミットが入るので、過去の成果物と区別できる。開発版のバージョンは PR ごとに上げる (例: `0.2.0-dev.1`)。

## 起動方法

1. ZIP を右クリック →「すべて展開」
2. `CHIMERA.html` をダブルクリック (既定のブラウザが Chrome / Edge 以外なら「プログラムから開く」で選ぶ)

### 予備: ローカルサーバー

組織のポリシーで `file://` のページが開けない場合だけ使う。Node.js が必要 (npm install は不要)。

```
node serve.mjs
```

表示された `http://127.0.0.1:8765/` を開く。`127.0.0.1` だけで待ち受けるため外部からは接続できず、外部とも通信しない。
配信するのはフォルダ直下の `.html` `.txt` だけ。

## 仕組み

- **単一ファイル化**: `vite.config.ts` のプラグイン `chimera-single-file` が、ビルド結果の JS と CSS を HTML に埋め込み、`CHIMERA.html` だけを出力する。
  外部ファイルへの参照や余分な出力が残っていればビルドを失敗させる。
  ブラウザは `file://` で開いたページから別ファイルの JS / CSS を読み込めない (CORS) ため、埋め込みが必要。
- **外部通信の禁止**: `CHIMERA.html` に Content-Security-Policy (`default-src 'none'; connect-src 'none'` など) を入れ、
  ブラウザ側で外部への通信を禁止している。インラインの JS / CSS と `data:` / `blob:` 画像だけを許可する。
- **ビルド情報**: ビルド時にバージョン・コミット ID・ビルド日時を埋め込む。画面の左上と、保存する実験データの `meta` に記録される。
- **CI での検証**: 作った artifact そのものを Windows 上の Chrome と Edge で `file://` として直接開き、操作・保存・読込・外部通信なしを確認する。予備サーバー経由も同様に確認する。

## 技術的な制約

- **追加ファイルを使う機能**: `file://` では別ファイルを読み込めない。将来 3D モデル・画像・音声・WebAssembly (Rapier など)・Web Worker を使う場合は、
  HTML に埋め込む (Base64 など) か、予備サーバー方式を標準にする必要がある。CSP の変更も必要になる。
- **利用者 PC での開発・ヘッドレス実験**: `npm run dev` / `npm test` / `npm run experiment` はネイティブモジュール (Rollup・esbuild) を使うため、
  アプリケーション制御が有効な PC では動かない見込み。試行の一括実行と結果の保存は画面から行う。
- **再現性**: 指紋は同じ JavaScript エンジン (V8: Chrome / Edge / Node) の間で一致する。直接起動でもサーバー経由でも同じ。
- **ファイルサイズ**: `CHIMERA.html` は約 540KB (three.js を含む)。
- **ブラウザのポリシー**: 組織によっては Edge / Chrome のポリシーで `file://` の閲覧自体が禁止されている。その場合は予備サーバーを使う。

## 実験データの記録情報 (v0.1.1)

保存した実験データ (`chimera-experiment`) と条件ファイル (`chimera-conditions`) には `meta` が付く。

```json
"meta": {
  "app": { "name": "CHIMERA", "version": "0.1.1", "commit": "<40桁>", "builtAt": "<ビルド日時>" },
  "startedAt": "<実験を開始した日時>",
  "savedAt": "<保存した日時>",
  "seed": 1,
  "conditions": { "scenarioId": "open-field", "scenarioName": "オープンフィールド", "species": "monkey",
                  "learning": false, "mode": "rule-only", "smell": false }
}
```

- 各試行には `recordedAt` (記録した日時) が付く。各試行のシードは従来どおり `trials[].seed`、施設定義を含む完全な条件は `config`。
- CSV は既存の列の後ろに `recorded_at` `app_version` `git_commit` を追加した。
- **互換性**: v0.1.0 で保存したファイル (`meta` なし) もそのまま読み込める (テストで確認)。
