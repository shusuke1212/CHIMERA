# CLAUDE.md — CHIMERA 実装規約

このリポジトリの主な実装担当は Claude Code。変更前にこのファイルと `docs/ARCHITECTURE.md` を読むこと。

## コマンド

- `npm run dev` — ブラウザで実験施設を起動
- `npm run typecheck` / `npm test` / `npm run build` — 変更後は必ず 3 つとも通すこと (CI と同じ)
- `npm run experiment -- --scenario <id> --mode <hybrid|rule-only|learn-only> --trials N --seed S` — ヘッドレス実験

## 守るべき設計上の約束

1. **シミュレーションと描画を分離する。** `src/render/` と `src/ui/` 以外は DOM・Three.js を import しない。シミュレーションは Node で動くこと。
2. **決定論。** シミュレーション内の乱数は必ず `Rng` (シード付き) を使う。`Math.random()`・`Date.now()` を使わない。同じシードなら同じ結果 (テストで保証)。
3. **心は Percept だけを見る。** `src/mind/` は `World` を直接読まない。必要な判定は `BrainContext` の関数として渡す。
4. **運動は学習対象外。** `src/body/` は心から `MotorCommand` を受けて実行するだけ。学習やチューニング実験で `Body` を変えない。運動の改良は別変更として行う。
5. **外部 API・ネットワーク不要。** 実行時に外部サービスへ通信しない。
6. **種の差はパラメータで表す。** `src/species/profiles.ts` の数値で差をつけ、種ごとの if 分岐をロジックに散らさない。

## 変更の進め方

- 研究対象 (知覚・記憶・探索・行動選択) の変更は `src/mind/` に閉じる。新しい選択肢を足すときは `options.ts` → `brain.ts` (可否・ルール・終了条件・行動) → テストの順。
- 新しい実験施設は `src/experiment/scenarios.ts` に追加し、`tests/simulation.test.ts` の境界テストが全シナリオで通ることを確認する。
- 指標を増やすときは `AgentTrialMetrics` と `toCSV` を両方更新する。
- 挙動を変える変更では、変更前後で `npm run experiment` を同じシードで回し、要約の差をコミットメッセージか PR に書く。
- UI の文言は日本語。コード中の識別子は英語、コメントは日本語で可。
