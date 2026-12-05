# GitHub Pages による CHIMERA 実験場の設計

> 状態: **P1 を実装 (v0.2.0-dev.2、実機確認待ち)**。P2 (PR の preview)・P3 (ブラウザ内保存とバックアップ) は承認待ちで未実装。
> 承認: 構成案は承認済み (2026-11-29)。最初の stable は v0.1.1。v0.2.0 (第一期研究の安定版) の Release は 2026-12-05 に承認 (タグと Release は v0.2.0 の PR の承認後に `release.yml` で作る)。

## 1. 方針

- GitHub リポジトリが開発の正本。GitHub 上でビルド・テスト・公開し、利用者は Windows の Chrome / Edge で URL を開くだけで実験する。
- Windows 側に Node.js・管理者権限・セキュリティ設定の変更を求めない。アプリをダウンロードして実行する方式は原則使わない。
- ローカルに保存するのは、学習データのバックアップ・実験記録・行動ログ・分析用データだけ。
- 単一 HTML の制約は廃止し、複数ファイル構成にする。外部通信の禁止は続ける (CSP で `'self'` のみ許可)。
- ブラウザ側にトークンなどの秘密情報を置かない。

## 2. 公開サイトの構成

公開 URL: **https://shusuke1212.github.io/CHIMERA/**

| パス | 中身 | 更新のタイミング | 段階 |
| --- | --- | --- | --- |
| `/CHIMERA/` | 入口ページ (スクリプトなしの静的 HTML) | デプロイのたび | P1 |
| `/CHIMERA/stable/` | **正式な実験場** = 最新の Release | Release 登録時だけ | P1 |
| `/CHIMERA/versions/vX.Y.Z/` | すべての安定版。変更しない | Release ごとに追加 | P1 |
| `/CHIMERA/main/` | 承認済みの最新版 (`main`、CI 合格のコミット) | `main` への merge | P1 |
| `/CHIMERA/versions.json` | 公開中の版の一覧と、各ファイルの SHA-256 | デプロイのたび | P1 |
| `/CHIMERA/preview/pr-N/` | 未承認の開発版 (PR ごと) | PR の更新 | **P2 (未実装)** |

- 承認の流れ: (P2 以降) PR の preview で実機確認 → 承認 → `main` に merge (`/main/` に反映) → 指示があれば Release (`/stable/` と `/versions/` に反映)。
- **未承認の版は正式な実験場に反映しない**: `/stable/` と `/versions/` は Release だけが更新する。`main` へは実機確認と承認の後にしか merge しない。
- **どの実験場かはビルドに埋め込まない**: 画面が URL から判定して表示する (`/stable/`・`/versions/` = 正式な実験場、`/main/` = 承認済みの最新版、`/preview/` = 未承認の開発版)。
  そのため `/main/` で確認したビルドを、そのまま (同じバイト列のまま) 安定版として公開できる。

## 3. ビルドとデプロイ (GitHub Actions)

| ワークフロー | きっかけ | 内容 |
| --- | --- | --- |
| `ci.yml` | すべての push・PR | 型チェック・単体テスト・ビルド・再現性確認 (Linux / Windows)。公開サイトと同じ構成を組み立て、`http://127.0.0.1/CHIMERA/` で配信して Windows の Chrome / Edge で確認 (入口・main は全項目・stable は基本動作) |
| `pages.yml` | `main` の CI 合格 (`workflow_run`)・手動 | 公開サイト全体を組み立ててデプロイ。デプロイ後、公開 URL を Windows の Chrome / Edge で確認 |
| `release.yml` | 手動のみ (指示があるときだけ) | 実機確認したビルド (CI の artifact) を `CHIMERA-vX.Y.Z-site.zip` として Release に添付し、`pages.yml` を起動 |

### 組み立て (`scripts/assemble-pages.mjs`)

1. `scripts/fetch-releases.sh` で、公開済みの Release の成果物を取得する (ビルドし直さない)。
   - v0.1.1: `CHIMERA-v0.1.1.zip` (単一 HTML)。`CHIMERA.html` をそのまま置き、`index.html` としても置く。
   - 以降: `CHIMERA-vX.Y.Z-site.zip` (複数ファイル)。
2. `main` をビルドする。
3. 入口ページと `versions.json` を作る。

### 競合の防止

- `pages.yml` は `concurrency: pages` で常に 1 つずつ実行し、実行中のデプロイは止めない。待っている間に来たデプロイは最新の 1 つだけが残る。
- どの実行も公開サイト全体をその時点の正本 (Release と `main`) から組み立てるので、後から実行されたデプロイが常に最新の正しい状態になる。
- デプロイは `main` 上のワークフローからだけ行う (`workflow_run` / 手動)。PR のワークフローは公開サイトに書き込めない。
- P2 の preview も、別のデプロイではなく同じ組み立てに含める (デプロイ先は 1 つ)。

### 過去の安定版を変更しない

- 安定版は Release の添付ファイルをそのまま置く。ビルドし直さないので、実機確認したものと同じバイト列になる。
- `versions.json` に各版の全ファイルの SHA-256 を記録する。デプロイ前に、公開中の `versions.json` と比べ、過去の版のファイルが変わっていたり消えていたりすればデプロイを中止する。
- 推奨: タグ `v*` の削除・付け替えを禁止するルールを GitHub に設定する (§8)。

## 4. 実験記録の内容 (再現性)

保存する実験データ (`chimera-experiment`)・条件ファイル (`chimera-conditions`)・試行ログの `meta`:

| 項目 | 内容 | 追加した版 |
| --- | --- | --- |
| `app.version` / `app.commit` / `app.builtAt` | アプリのバージョン・Git コミット・ビルド日時 | v0.1.1 |
| `startedAt` / `savedAt` / 各試行の `recordedAt` | 実験日時 | v0.1.1 |
| `seed` / 各試行の `seed` と `fingerprint` | 乱数シードと、再現性を確かめる指紋 | v0.1.1 |
| `conditions` と `config` (施設定義を含む完全な条件) | 実験条件 | v0.1.1 / v0.2 (`mindModel`) |
| `site` / `channel` | 実験に使った実験場の URL と種類 (stable / main / preview / dev) | v0.2.0-dev.2 |

再現実験: 記録の `app.version` と同じ `/versions/vX.Y.Z/` を開き、条件ファイルを読み込めば、同じ指紋になる。

## 5. ブラウザ内の保存 (P3・未実装の設計)

P1 の時点では、アプリはブラウザ内に何も保存しない (`localStorage`・IndexedDB を使っていない)。

| データ | 保存先 |
| --- | --- |
| 実験セッション (条件・全試行の結果・学習状態・ログ) | IndexedDB。停止・一括実行のたびに自動保存 |
| 個体ライブラリ (名前付きの個体と学習状態・記憶) | IndexedDB (v0.3 の S6 で使う) |
| 画面の設定 | localStorage (消えても困らないものだけ) |

- データベース名を実験場の種類ごとに分ける (`chimera-stable`・`chimera-main`・`chimera-preview-pr-N`)。形式に番号を付け、新しい版で古い形式を変換する。
- バックアップ: 全データを 1 ファイル (gzip 圧縮の JSON、ブラウザ標準の `CompressionStream`) にまとめて書き出す・読み込む。
  任意で、利用者が選んだフォルダへの自動書き出し (File System Access API。OneDrive の同期フォルダを選べばクラウドにも残る)。
- 継続保存の方式の比較 (トークンをブラウザに置かない前提): ① IndexedDB + フォルダへの自動バックアップ (推奨)、② 正式な実験記録を PR で `data/` に保管し CI で検証、③ ブラウザから GitHub に直接保存 (トークンが必要なので不可)、④ 外部サーバー (外部通信なしの方針の変更が必要)。

### 保存の失敗・容量不足・バックアップ失敗の検出

| 起こりうること | 検出方法 | 画面での扱い |
| --- | --- | --- |
| IndexedDB が開けない (プライベートウィンドウ・ブラウザの設定・別タブの古い版が使用中) | `open` の `error` / `blocked`、`SecurityError` | 「この環境では自動保存できません」と常時表示し、書き出しだけで運用 |
| 書き込みの失敗 | トランザクションの `error` / `abort` を必ず監視。書き込み後に読み戻して件数とチェックサムを照合 | 失敗した保存を記録し、画面上部に警告。次の保存で再試行 |
| 容量不足 | `QuotaExceededError`、`navigator.storage.estimate()` の使用量 / 上限 | 使用量を常時表示。80% で警告、上限で自動保存を止めて書き出しを促す |
| ブラウザによる削除 | `navigator.storage.persist()` の結果、起動時に保存済みデータの目録と照合 | 永続化が許可されていなければ表示。前回あったデータが無ければ警告 |
| バックアップの失敗 | フォルダへの書き込みの例外・権限の取り消し (`queryPermission`) | 「最後に成功したバックアップの日時」を常時表示し、失敗をイベントログに記録 |
| 書き出しファイルの破損 | 書き出し時に SHA-256 を計算してファイルに含め、読み込み時に照合 | 不一致なら読み込みを拒否 |

## 6. 同一オリジン上でのアクセスリスクの評価

### 前提

`https://shusuke1212.github.io/` の下にあるページは、すべて同じオリジンとして扱われる。
ブラウザの保存領域 (IndexedDB・localStorage など) はオリジン単位なので、次のどのページのスクリプトからも、CHIMERA の保存データを読み書き・削除できる。

1. CHIMERA の `/stable/`・`/versions/`・`/main/`・(P2) `/preview/pr-N/`
2. `shusuke1212` の他のリポジトリの GitHub Pages (公開している場合)

データベース名を分けるのは「間違って混ざらない」ための論理的な分離であり、**セキュリティ上の境界ではない**
(`indexedDB.databases()` で一覧を取り、どれでも開ける)。

### リスクと対策

| リスク | 影響 | 対策 | 残るリスク |
| --- | --- | --- | --- |
| 未承認の preview のコード (バグ) が安定版のデータを壊す | 学習データの破損・消失 | preview は別のデータベースだけを使う (コード上の約束)。安定版は読み込み時に形式とチェックサムを検証。安定版のデータは定期的に書き出す | 悪意のあるコードは約束を無視できる |
| preview に悪意のあるコードが入る | データの読み出し・改ざん | preview を作るのは **このリポジトリ内のブランチからの PR だけ** (フォークからの PR は作らない)。ブランチに push できるのは書き込み権限を持つ人だけ。加えて、所有者が PR に `preview` ラベルを付けたものだけを公開する (ラベルを付けられるのも書き込み権限を持つ人だけ) | 書き込み権限を持つ人を信頼することになる |
| 書き込み権限の拡大 | 上の対策が無効になる | 共同編集者を追加するときは、この前提を見直す (§8 の設定も確認) | — |
| 他のリポジトリの Pages | データの読み出し・改ざん | `shusuke1212` の他のリポジトリで Pages を公開するときは、外部のスクリプトを読み込まない。どのリポジトリが Pages を公開しているかを定期的に確認 | 同じオリジンである限り完全には防げない |
| データの持ち出し (外部送信) | — | CSP で外部への通信を禁止 (`connect-src 'self'`)。ただし同じオリジン上の他のページの CSP は CHIMERA では制御できない | 他のページからの送信 |
| 依存パッケージの改ざん | 不正なコードの混入 | `package-lock.json` で固定、`npm ci` で検証付きインストール | — |
| 読み込むファイルへの細工 | 画面への不正な表示 | 形式・サイズの検査、文字列は HTML として解釈しない | — |

### 結論

- 実験データに個人情報・秘密情報を入れない限り、P1・P2 の運用で受け入れられるリスクと評価する。
- 完全に分離するには、CHIMERA 専用のオリジン (独自ドメイン、または CHIMERA 専用の GitHub アカウント / 組織の Pages) が必要。共同開発者が増える・外部の協力者から PR を受ける場合は、これを再検討する。

## 7. PR の更新権限と preview の安全対策 (P2・未実装の設計)

- preview を作る条件 (すべて満たすもの):
  1. PR の作成元ブランチがこのリポジトリ内にある (フォークではない)
  2. PR に `preview` ラベルが付いている (所有者が付ける)
  3. その PR の先頭コミットで CI が合格している
- PR に新しいコミットが push されたら、CI 合格後に preview を更新する。PR を閉じたら次のデプロイで消える。
- デプロイは `main` 上の `pages.yml` が行う (PR 側のワークフローには Pages への書き込み権限がない)。
- preview の画面には「未承認の開発版」と常に表示し、検索エンジンに載らない設定を入れる。

## 8. GitHub の設定 (所有者が行う)

### 必須 (P1 の公開前)

1. **Pages の公開元**: リポジトリの Settings → Pages → Build and deployment → Source を **「GitHub Actions」** にする。
2. **デプロイ元の制限**: Settings → Environments → `github-pages` (1. の後に自動で作られる。無ければ「New environment」で `github-pages` を作る) →
   Deployment branches and tags → 「Selected branches and tags」→ 「Add deployment branch or tag rule」で **`main`** だけを追加する。

### 推奨

3. **`main` の保護**: Settings → Rules → Rulesets → New branch ruleset → 対象 `main` →
   「Require a pull request before merging」「Require status checks to pass」(CI の各チェック)「Block force pushes」「Restrict deletions」。
4. **タグの保護**: New tag ruleset → 対象 `v*` → 「Restrict updates」「Restrict deletions」(公開した版のタグを動かせないようにする)。
5. **Actions の既定の権限**: Settings → Actions → General → Workflow permissions を「Read repository contents and packages permissions」にする
   (各ワークフローが必要な権限だけを個別に宣言している)。

## 9. 段階

| 段階 | 内容 | 状態 |
| --- | --- | --- |
| P1 | 複数ファイルのビルド、CSP を `'self'` に、`pages.yml`、入口ページ、`/stable/`・`/versions/`・`/main/`、過去の版の不変性の検査、記録への URL と種類の追加 | **実装 (v0.2.0-dev.2)** |
| P2 | PR の preview (`/preview/pr-N/`)、ラベルによる公開の制御、報告ルールの変更 (ZIP → preview の URL) | 承認待ち |
| P3 | IndexedDB への自動保存、全データのバックアップと復元、フォルダへの自動バックアップ、失敗の検出、版の違いの警告 | 承認待ち |

P1 の実機確認について: P1 の変更そのものは、`main` に merge されるまで公開 URL に載らない (preview は P2)。
P1 は CI で公開サイトと同じ構成を Windows の Chrome / Edge で確認し、merge 後に公開 URL で実機確認する。
