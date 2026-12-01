# CLAUDE.md — CHIMERA 実装規約

このリポジトリの主な実装担当は Claude Code。変更前にこのファイルと `docs/ARCHITECTURE.md` を読むこと。

## スコープ (最重要)

- 安定版は **v0.1.1** (範囲は `docs/SPEC_v0.1.md`)。開発中は **v0.2** で、実装済みは E0 + E1 のみ (`docs/DESIGN_v0.2.md`)。
- **高度な知能機能は、追加指示があるまで実装しない。** 指示書に無い機能を先回りして作らない。迷ったら実装前に確認する。
- 既存の発展的なコード (経験学習・嗅覚) は既定で OFF。既定値を勝手に ON にしない。
- GitHub リポジトリが未設定・不明な場合は、既存リポジトリを勝手に変更せず、作成・接続方法を確認する。

## コマンド

- `npm run dev` — ブラウザで実験施設を起動
- `npm run typecheck` / `npm test` / `npm run build` — 変更後は必ず 3 つとも通す (CI と同じ)
- `npm run e2e` — ブラウザ操作の自動確認。画面や操作を変えたら実行する
- `npm run experiment -- --verify` — 再現性の確認
- `npm run build` → `npm run pages:assemble -- --main dist --releases <dir> --out _site` → `npm run e2e -- --site _site --path main/` — 公開サイトと同じ構成で確認

## 設計原則 (指示書 3 章) と、コード上での守り方

1. **動物 AI はターゲットの正確な座標を直接取得しない。** 心 (`src/mind/` の判断・記憶・学習) が受け取るのは `Percept` だけで、位置は視覚ノイズ入りの推定値。`World` を import しない (`tests/architecture.test.ts` で検査)。
2. **知覚・記憶・意思決定・身体制御を独立させる。** perception / memory / brain / body を別モジュールにし、body は mind に依存しない (テストで検査)。
3. **身体能力は固定実装。** `src/body/` は `MotorCommand` を実行するだけ。学習やチューニング実験で変えない。運動の改良は別の変更として行う。
4. **学習は ON/OFF 可能。** 既定は OFF (`mode: 'rule-only'`)。
5. **再現性。** シミュレーション内の乱数は必ず `Rng` (シード付き)。`Math.random()`・`Date.now()` 禁止 (テストで検査)。条件は施設定義ごと保存できる。
6. **保存・読込。** 条件ファイルと実験データ (結果 + 学習状態) を JSON で保存・復元できる状態を保つ。形式を変えたら `parseSaved` の互換性に注意。
7. **真の情報と認識を区別して表示する。** 描画・パネルでは「真の世界」(橙) と「動物の認識」(水色・黄) を混ぜない。新しい表示を足すときもどちらかに分類する。

加えて:

- **シミュレーションと描画を分離。** `src/render/` と `src/ui/` 以外は DOM・Three.js を import しない (テストで検査)。シミュレーションは Node で動くこと。
- **外部通信なし。** 実行時に外部サービスへ通信しない。
- **種の差はパラメータで表す** (`src/species/profiles.ts`)。種ごとの if 分岐をロジックに散らさない。

## 公開の約束 (docs/DESIGN_PAGES.md, docs/DISTRIBUTION.md)

利用者は Windows の Chrome / Edge で **GitHub Pages の URL を開くだけ**。npm・Node.js・管理者権限・セキュリティ設定の変更を求めない。

- 実験場: `/CHIMERA/stable/` (正式・Release のみが更新)、`/CHIMERA/versions/vX.Y.Z/` (過去の安定版・**変更しない**)、`/CHIMERA/main/` (承認済みの最新)。P2 の preview は承認まで作らない。
- **未承認の版を正式な実験場に反映しない。** `/stable/` は `release.yml` だけが更新する。
- **外部通信をしない。** CSP (`vite.config.ts`) は `'self'` のみ。緩める変更は理由を説明して確認を取ってから行う。ブラウザ側にトークンなどの秘密情報を置かない。
- 公開した版はビルドし直さず、Release の成果物をそのまま置く。`versions.json` の SHA-256 で変更を検出してデプロイを止める。
- デプロイは `pages.yml` だけ (`main` 上のワークフロー、`concurrency: pages`)。
- 実験記録の `meta` に、バージョン・コミット・実験日時・シード・条件・実験場の URL と種類を保つ。保存形式に項目を足すときは任意項目にし、古いファイル (`tests/fixtures/`) が読めることをテストで保つ。
- バージョンを上げるときは `package.json` と `src/experiment/buildInfo.ts` の `APP_VERSION` を揃える (テストで検査)。アプリの動作や配布物が変わる PR ごとに上げる (開発版は `0.2.0-dev.2` のような形)。
- **文書だけの変更** (`docs/`・`README.md`・`CLAUDE.md` などで、アプリの動作・配布物・保存形式に変更がない PR) では、アプリのバージョン番号を上げない。
- GitHub Releases の作成・タグ付けは、明示的な指示があるまで行わない。

## 変更の進め方

- 知覚・記憶・探索・行動選択の変更は `src/mind/` に閉じる。
- 新しい施設は `src/experiment/scenarios.ts` に追加し、境界テストが全施設で通ることを確認する。
- 指標を増やすときは `AgentTrialMetrics` と `toCSV` を両方更新する。
- 変更は専用ブランチで行い、PR を作って報告する。**実機確認と承認が完了するまで main にマージしない。**
- 次期開発 (本能と欲求) の設計は `docs/DESIGN_v0.2.md`。**v0.1 (`src/mind/brain.ts`) と v0.2 (`DriveBrain` の既定設定) は比較基準として凍結** (`tests/baseline.test.ts` の指紋で検査)。凍結モデルの既知の問題は直さず `docs/KNOWN_ISSUES.md` に記録する。
- 知能の改良は研究用モデル (R 系、`docs/DESIGN_RESEARCH.md`) で行う。R0 の既定設定は v0.2 と同一であること (指紋で検査)。比較条件 (ablation) は研究用モデルだけに付ける。
- 身体と知覚の拡張 (B0・B1) の設計は `docs/DESIGN_BODY.md`。B0 は実装済み (世界・知覚・観察のみ)、B1 は研究用モデル `b1` として実装済み (頭部と注意。頭を正面に固定すると R1 と同一、指紋で検査)。**B1 は C 系の比較基準として凍結** (`tests/b1.test.ts` の指紋)。身体に個体が認識していない経路を計画させない。
- 目的・注意・運動の協調 (C 系) の設計は `docs/DESIGN_COORDINATION.md`。C1 は研究用モデル `c1` として実装済み (目的の保持。目的の保持を外すと B1 と同一、指紋で検査)。欲求・目的・信念・注意・運動を区別し、目的の変更・放棄は評価だけで起こす (知覚の変化や運動の終了で目的を無条件に消さない)。固定的な狩り・回避の手順は実装しない。各段階は比較条件を外すと直前の段階と同一にする。
- 環境拡張の設計は `docs/DESIGN_ENV.md`。CHIMERA の目的は生物らしい動きで、採餌効率や記憶能力の向上そのものではない。
- C 系の C2 以降、R2 以降、B2・B3、その他の環境拡張、その他の身体機能の追加、v0.2 の E2 以降、Pages の P2・P3、v0.3 (S0 以降) は、指示があるまで実装しない。

## 報告の決まり

修正が完了し CI が合格したら、必ず次を報告する。

1. バージョン番号
2. 今回の変更内容
3. 自動テスト結果
4. 実機確認の URL (GitHub Pages の公開 URL が正式な確認対象。P2 までは merge 後の `/main/`)
5. 実機で確認すべき具体的な項目
6. PR の URL

利用者は Windows の Chrome / Edge で公開 URL を開いて確認する。
- 挙動を変える変更では、変更前後で `npm run experiment` を同じシードで回し、要約と指紋の差をコミットメッセージに書く。
- UI の文言は日本語。識別子は英語、コメントは日本語で可。
