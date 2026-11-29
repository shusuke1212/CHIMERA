# CLAUDE.md — CHIMERA 実装規約

このリポジトリの主な実装担当は Claude Code。変更前にこのファイルと `docs/ARCHITECTURE.md` を読むこと。

## スコープ (最重要)

- 現在は **v0.1 初回実装** の範囲。範囲は `docs/SPEC_v0.1.md` に定義。
- **高度な知能機能は、追加指示があるまで実装しない。** 指示書に無い機能を先回りして作らない。迷ったら実装前に確認する。
- 既存の発展的なコード (経験学習・嗅覚) は既定で OFF。既定値を勝手に ON にしない。
- GitHub リポジトリが未設定・不明な場合は、既存リポジトリを勝手に変更せず、作成・接続方法を確認する。

## コマンド

- `npm run dev` — ブラウザで実験施設を起動
- `npm run typecheck` / `npm test` / `npm run build` — 変更後は必ず 3 つとも通す (CI と同じ)
- `npm run e2e` — ブラウザ操作の自動確認。画面や操作を変えたら実行する
- `npm run experiment -- --verify` — 再現性の確認
- `npm run build && npm run package` — 配布物 (`release/CHIMERA-v…/`) を作る。`npm run e2e -- --file <その中の CHIMERA.html>` で直接起動を確認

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

## 配布物の約束 (docs/DISTRIBUTION.md)

利用者の Windows PC ではアプリケーション制御により npm・Vite が動かない。利用者は `CHIMERA.html` をダブルクリックするだけ、を守る。

- 成果物は **`CHIMERA.html` 単体で起動** できること。JS・CSS・画像などを外部ファイルから読み込まない (ビルドプラグインが検査して失敗させる)。
- **外部通信をしない。** CSP (`vite.config.ts`) を緩める変更は、理由を説明して確認を取ってから行う。
- 利用者に npm・Node.js・セキュリティ設定の変更を求めない。配布物に `.exe` `.bat` `.ps1` を入れない。
- 予備サーバー `distribution/serve.mjs` は Node 標準機能のみ・`127.0.0.1` のみ。通常の利用手順には含めない。
- 保存形式に項目を足すときは任意項目にし、古いファイル (`tests/fixtures/`) が読めることをテストで保つ。
- バージョンを上げるときは `package.json` と `src/experiment/buildInfo.ts` の `APP_VERSION` を揃える (テストで検査)。
- GitHub Releases の作成・タグ付けは、明示的な指示があるまで行わない。

## 変更の進め方

- 知覚・記憶・探索・行動選択の変更は `src/mind/` に閉じる。
- 新しい施設は `src/experiment/scenarios.ts` に追加し、境界テストが全施設で通ることを確認する。
- 指標を増やすときは `AgentTrialMetrics` と `toCSV` を両方更新する。
- 変更は専用ブランチで行い、PR を作って報告する。main へのマージは指示を待つ。
- 挙動を変える変更では、変更前後で `npm run experiment` を同じシードで回し、要約と指紋の差をコミットメッセージに書く。
- UI の文言は日本語。識別子は英語、コメントは日本語で可。
