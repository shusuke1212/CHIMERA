# アーキテクチャ (v0.2.0-dev.24、第一期の終わりの構成)

CHIMERA は、ブラウザで動く 3D の仮想動物の実験施設。知覚・記憶・内部状態・身体能力・環境との相互作用から生物らしい行動が生まれる仕組みを研究する。
シミュレーションは描画から独立していて、Node でもそのまま動く (ヘッドレス実験・テスト)。

## 1. 使用技術と依存関係

| 種類 | 中身 (版は `package.json` で固定) |
| --- | --- |
| 言語 | TypeScript 5.6 (ES モジュール) |
| 実行時の依存 | three 0.170 (描画だけ。`src/render/`・`src/ui/` 以外は import しない) |
| 開発の依存 | Vite 5.4 (開発サーバー・ビルド)、Vitest 2.1 (単体テスト)、tsx 4.19 (Node でスクリプトを動かす)、Playwright 1.63 (ブラウザの自動確認)、@types/node・@types/three |
| 実行環境 | 利用者: Windows の Chrome / Edge で GitHub Pages の URL を開くだけ。開発: Node 22 (Claude Code のクラウド環境・GitHub Actions) |
| 外部通信 | なし (CSP `'self'`、`vite.config.ts`) |

## 2. リポジトリの構成

```
src/
  core/        Vec2・角度の計算・シード付き乱数 (Rng)・共通の型 (依存なし)
  world/       真の世界: 施設 (外壁・軸平行の箱の障害物・目印・食べ物)、視線の判定、食べ物の再出現        ← 真の世界
  species/     種のプロファイル (身体・感覚・生理・生得的傾向・内部状態の数値。サル型・ネコ型)、研究用の生理条件 (P0/P1)
  body/        身体 (固定実装): body.ts = 命令 (idle/goto/turn/move + look) の実行・旋回・加減速・回避反射・衝突・頭の回転
               reflex.ts = (AF-1) 感覚だけにもとづく速さの制限反射 (World を import しない)
  mind/        心 (研究対象)。World を import しない
    perception.ts       知覚: World → Percept (視野・距離・遮蔽・ノイズ・奥行きの光線・足元の区画)   ← 真の世界と心の境界
    memory.ts           記憶 (作業記憶・空間記憶・エピソード)
    options.ts          行動の選択肢 (v0.1・v0.2 系)
    brain.ts            v0.1 の知能 (凍結) と、全モデルの共通の基底 (Brain)
    drives.ts           内部状態 (エネルギー・空腹・疲労・好奇心)
    driveBrain.ts       v0.2 の知能 (凍結) と研究用モデル R0・R1・B1 (設定で作る)
    attention.ts        (B1) 注意: どこを見るか
    spatialKnowledge.ts (B1) 空間の知識 (見た区画と確かさ)
    goalBrain.ts        (C1) 目的の保持と変更・放棄。C2a・C2b-1 も (設定で作る)
    beliefs.ts          (C1) 対象の存在・位置の信念
    spaceBelief.ts      (C2a) 空間の特徴の信念 (面・床・接触・通過・進めなかった証拠。afr は容量 64m 四方)
    traversal.ts        (C2a) 身体と空間の関係の評価 (自分の体で通れるか)
    motorEpisodes.ts    (C2b-1) 運動の単位の期待・結果
    afBrain.ts          (AF-3) 身体的に可能な行動の候補と評価 (研究過程の比較対象)
    afrBrain.ts         (afr) 内部状態の全体のずれを減らす見込みで選ぶ研究仮説。第一期の固定モデル
    randomWalkBrain.ts  ランダムウォーク (比較対象)
    learner.ts          経験学習 (Q 学習、既定 OFF)
    mind.ts             知能の共通インタフェース (Mind)・モデルの一覧と切り替え・比較条件 (Ablation)
  agent/       個体 = 身体 + 心 + 生理。1 ステップの順序・摂食の反射・代謝・観察用のイベント
  sim/         固定刻み (20Hz) の決定論的シミュレーション・指紋・軌跡、観察 (判断に影響しない記録):
               observer (行動の終わり方)・relations (B0 物理的な関係)・gaze (B1)・goals (C1)・space (C2a)・episodes (C2b-1)・survey (AF 周囲の認識)
  experiment/  施設の定義 (scenarios.ts)・実験条件・試行の実行・保存形式・CSV・ビルド情報 (buildInfo.ts の APP_VERSION)
  render/      Three.js の描画 (状態を読むだけ)
  ui/          観察画面と実行の制御 (app.ts)、処理負荷の計測 (perf.ts、?perf=1 のときだけ)
scripts/       ヘッドレス実験 (run-experiment)・処理負荷 (profile)・検証 (afr-review・af3-review・afr-contacts・phase1-compare)・
               ブラウザの自動確認 (e2e-smoke)・公開サイトの組み立て (assemble-pages・fetch-releases)
tests/         Vitest。アーキテクチャ規約・凍結モデルの指紋・各段階の性質・保存形式の互換 (fixtures/)・公開の構成
docs/          設計・既知の問題・手動確認・負荷・運用・引継ぎ (一覧は HANDOFF.md)
.github/workflows/  ci.yml・pages.yml・release.yml
```

規約はテストで検査している (`tests/architecture.test.ts`): mind は World を import しない、body は mind を import しない、`render/`・`ui/` 以外は DOM・Three.js を import しない、`Math.random`・`Date.now` を使わない、など。

## 3. シミュレーションの処理順序

`Simulation.step` (`src/sim/simulation.ts`、1 ステップ = 0.05 秒):

1. `world.step` — 食べ物の再出現 (食べた食べ物は 6〜10 秒後に同じ id で別の位置に現れる)
2. 各個体の `Agent.step` (`src/agent/agent.ts`):
   1. **知覚** `perceive` (視線 = 体の向き + 頭の向き) と、モデルが必要とする奥行き・接触・固有感覚 (速さ・頭の向き)・足元の区画 → `Percept`
   2. **知能** `brain.decide(percept, ctx)` → `MotorCommand`。`ctx` は凍結モデルのための `canSee`・`isFree` (真の世界の問い合わせ。KI-12・KI-14) と `rng`。**af3・afr は `ctx.rng` しか使わない** (テストで検査)
   3. 観察 (判断の後の記録)
   4. **身体** `body.command` → `body.step` (`move` のときは速さの制限反射に視覚の奥行きを渡す)
   5. **摂食の反射** (真の距離で、届けば自動で食べる) → `brain.onAte`
   6. **代謝** (エネルギーの消費。生理条件の倍率)
   7. 観察 (周囲の認識など)・報酬 (学習 ON のときだけ使う)
3. 位置・向き・エネルギー・頭の向きをハッシュに混ぜる (指紋)

詳しい知能と身体の接続は [BODY_INTERFACE.md](BODY_INTERFACE.md)。

## 4. 知覚・知能・身体・環境・観察の責務

| 機能 | 責務 | 真の世界を読むか |
| --- | --- | --- |
| 環境 (world) | 施設の形・食べ物の位置と再出現・視線の判定 | 真の世界そのもの |
| 知覚 (perception) | 真の世界から、個体の感覚器官で得られることだけを作る (ノイズ・視野・遮蔽・目の高さ) | 読む (唯一の入口) |
| 知能 (mind) | 知覚と自分の記憶から、内部状態・信念・予測を持ち、行動を選んで身体に命令する | 読まない |
| 身体 (body) | 命令を実行する (運動学)。反射 (回避・速さの制限)・衝突 | 衝突と `goto` の回避反射は読む。速さの制限反射は読まない |
| 個体 (agent) | 1 ステップの順序・摂食・代謝 | 摂食は読む (物理) |
| 観察 (sim の observer など) | 判断に影響しない記録。観察者の真の世界の値と、個体の信念の値を分けて記録する | 観察側は読んでよい (知能には渡さない) |
| 表示 (render・ui) | 状態を読むだけ。真の世界 (橙) と動物の認識 (水色・黄) を分ける | 読む (表示だけ) |

## 5. 知能のモデルと切り替え

`ExperimentConfig.mindModel` で切り替える。画面の「知能」、CLI の `--mind`。一覧と表示名は `src/mind/mind.ts` の `MIND_MODELS`・`MIND_MODEL_LABELS`。
設計思想と行動特性は [PHASE1_REPORT.md](PHASE1_REPORT.md) §2。

| モデル | `mindModel` | 状態 | 設計 |
| --- | --- | --- | --- |
| v0.1 | `v0.1` (既定) | 凍結 | SPEC_v0.1.md |
| v0.2 | `drives` | 凍結 | DESIGN_v0.2.md |
| R0・R1 | `r0`・`r1` | 凍結 | DESIGN_RESEARCH.md |
| B1 | `b1` | 凍結 (C 系の基準) | DESIGN_BODY.md |
| C1・C2a・C2b-1 | `c1`・`c2a`・`c2b1` | 実装済み (以降は保留) | DESIGN_COORDINATION.md |
| AF-3 | `af3` | 研究過程の比較対象 (評価式は前提にしない) | DESIGN_AFFORDANCE.md、AF3_REVIEW.md |
| afr | `afr` | **第一期の固定モデル (dev.24)** | DESIGN_AFR.md |
| ランダムウォーク | `random` | 比較対象 | DESIGN_AFFORDANCE.md |

- afr の過去の段階は `setAfrStage('dev15'〜'dev24')` (`AFR_STAGES`、CLI `--afr-stage`)。条件ファイルには保存されない。
- 研究用モデルの比較条件は `ExperimentConfig.ablation` (CLI `--ablate`)。
- 生理条件は `ExperimentConfig.physiology` (P0 = 現行・既定、P1 = 消費 0.25 倍)。
- 画面の既定の知能は v0.1 (保存形式・凍結の比較のため。第一期で変えていない)。

## 6. 再現性

- 乱数は `Rng(seed)` の 1 系統だけ。試行 n のシードは `trialSeed(基本シード, n)`。
- 毎ステップの位置・向き・エネルギー (と頭の向き) をハッシュに混ぜ、試行の「指紋」(`xxxxxxxx-ステップ数`) とする。1 ビットでも挙動が違えば変わる。
- 条件ファイルには施設の定義 (配置・初期位置) を丸ごと埋め込むので、コード側の施設が変わっても同じ条件で再現できる。
- 凍結したモデルと各段階の指紋はテストで固定している (`tests/baseline.test.ts`・`b1`・`c1`・`c2a`・`c2b1`・`afr`・`phase1`)。

## 7. 保存形式

| 種類 | `kind` | 内容 |
| --- | --- | --- |
| 条件ファイル | `chimera-conditions` | 実験条件 (施設定義・シード・実験体・知能・学習 ON/OFF・比較条件・生理条件) |
| 実験データ | `chimera-experiment` | 条件 + 全試行の結果 + 要約 + 学習状態 (読込で復元) |
| 試行ログ | `chimera-trial-log` | 1 試行のイベントと軌跡 (分析用) |

各ファイルに `meta` (版・コミット・ビルド日時・実験日時・シード・条件・実験場の URL と種類) が付く。項目を足すときは任意項目にし、古いファイル (`tests/fixtures/`) が読めることをテストで保つ (`parseSaved`)。
日時は画面側で取得して渡し、シミュレーションの中では時計を使わない。CSV (`toCSV`) は末尾に列を足していく。

## 8. 実行環境

| 環境 | 方法 |
| --- | --- |
| 公開 (利用者) | https://shusuke1212.github.io/CHIMERA/ — `/stable/` (Release)・`/versions/vX.Y.Z/` (過去の安定版)・`/main/` (承認済みの最新) |
| ローカル (開発) | `npm install` → `npm run dev` (ブラウザ)。ヘッドレスは `npm run experiment`・`npm run profile` |
| 公開と同じ構成の確認 | `npm run build` → `npm run pages:assemble -- --main dist --releases <dir> --out _site` → `npm run e2e -- --site _site --path main/` |

バージョン管理・CI・公開の手順は [OPERATIONS.md](OPERATIONS.md)、公開の設計は [DESIGN_PAGES.md](DESIGN_PAGES.md)。

## 9. 処理負荷

afr の 1 ステップは約 2 ms (Node、コンテナの CPU)、評価のステップ (0.2 秒ごと) は 8〜10 ms。C2b-1 の約 10 倍、AF-3 の約 5 倍。
内訳・ブラウザでの計測 (`?perf=1`)・段階ごとの変化は [PERFORMANCE.md](PERFORMANCE.md)、全モデルの比較は [PHASE1_REPORT.md](PHASE1_REPORT.md) §4。
