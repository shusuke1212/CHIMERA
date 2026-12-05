# CHIMERA 引継ぎ (新しいチャットの最初に読む)

作成: 2026-12-04 (第一期の終わり)。この文書は入口で、詳細は下の資料にある。過去の会話を読み直さなくても続けられるようにまとめている。

## 1. CHIMERA とは

ブラウザで動く 3D の仮想動物の実験施設 (TypeScript・Vite・Three.js、GitHub Pages で公開)。リポジトリは `shusuke1212/CHIMERA`。
**効率よく餌を集める AI や、最短経路を探す AI を作ることが目的ではない。** 知覚・記憶・内部状態・身体能力・環境との相互作用から、生物らしい行動が生まれる仮想生物を研究する。

## 2. 研究の基本方針

- 知覚や判断が不完全であることは許容する。非効率な行動や判断の失敗も許容する。
- プログラム上の矛盾によって生じる不自然な制約は直す (予測と観察の矛盾、経験の数え方の誤りなど)。
- 生物が知り得ない真の環境情報を知能に与えない (真の座標・施設の寸法・格子の境界・`ctx.isFree`・`ctx.canSee`)。物理演算は真の世界を使ってよいが、知能と身体反射の判断は個体の感覚だけを使う。
- 特定の行動を発生させるための場当たり的な処理・係数の調整をしない。期待した振る舞いが生じなければ、原因を調べて記録する。
- 身体と知能をバランスよく発展させる (知能だけを先行させない)。
- 処理負荷も研究を続けるうえの重要な制約として扱う (段階ごとに記録する)。
- 食べた数・生存率・移動距離・探索範囲などは観察指標で、最大化の対象ではない。

## 3. 今の状態

| 項目 | 状態 |
| --- | --- |
| 第一期「知能の形成」 | 段階 7 (総合比較と固定) まで完了。2026-12-05 に最終承認 ([docs/PHASE1_REPORT.md](docs/PHASE1_REPORT.md)) |
| 固定した知能モデル | `afr` の `AFR_STAGES.dev24` の設定 (v0.2.0-dev.24 で作った設定。v0.2.0 は版の番号だけを変えたもの)。指紋は `tests/phase1.test.ts` |
| 版 | `package.json` = `0.2.0` (第一期の安定版)。リリースノートは [docs/releases/v0.2.0.md](docs/releases/v0.2.0.md)。タグ `v0.2.0` と Release は承認後に `release.yml` で作る |
| 公開 | https://shusuke1212.github.io/CHIMERA/ — `/stable/` (最新の安定版。Release 後は v0.2.0)・`/versions/v0.2.0/`・`/versions/v0.1.1/` (変更しない)・`/main/` (承認済みの最新) |
| 第二期「身体の形成」 | 構想の記録だけ ([docs/PHASE2_PLAN.md](docs/PHASE2_PLAN.md))。実装・新しいリポジトリ・新しい依存関係はまだ作らない |
| 知能の追加開発 | 原則として終了。保留中の課題には手を付けない |

## 4. 利用者の決まり (必ず守る)

- **実機確認と承認が完了するまで main にマージしない。** PR のマージは報告と承認を待つ。
- **GitHub Releases の作成・タグ付けは、明示的な指示があるまで行わない。** (v0.2.0 は 2026-12-05 に指示あり。それ以外の版は改めて指示を待つ)
- **GitHub のアクセストークンをブラウザ側に埋め込まない。** 外部通信をしない (CSP `'self'`)。
- 利用者は Windows の Chrome / Edge で GitHub Pages の URL を開くだけ。npm・Node・管理者権限を求めない。
- 報告・UI の文言は日本語。CI 合格後に 6 項目で報告する (版・変更・自動テスト・実機確認の URL・確認項目・PR の URL)。
- 指示に無い機能を先回りして作らない。重大な矛盾や不具合を見つけたら、独断で直さず内容と影響を報告する。
- 凍結したモデル (v0.1・v0.2・R0・R1・B1・C 系・af3、第一期の afr) の指紋を変えない。

## 5. 資料の地図

| 知りたいこと | 資料 |
| --- | --- |
| 実装の規約 (Claude Code が毎回従う) | [CLAUDE.md](CLAUDE.md) |
| 第一期の総括・総合比較・固定するモデル・再現方法 | [docs/PHASE1_REPORT.md](docs/PHASE1_REPORT.md) |
| システム構成・処理順序・責務・モデルの切り替え | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| 採用・不採用・撤回・保留の設計判断 (**再提案してはいけない方式**) | [docs/DECISIONS.md](docs/DECISIONS.md) |
| 既知の課題とその分類・再検討の条件 | [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md) (冒頭の一覧と「第一期の終わりの分類」) |
| 知能と身体の接続 (第二期の準備の現状調査) | [docs/BODY_INTERFACE.md](docs/BODY_INTERFACE.md) |
| 第二期の構想と、始める前に判断が必要な事項 | [docs/PHASE2_PLAN.md](docs/PHASE2_PLAN.md) |
| 開発の運用 (ブランチ・PR・CI・版・報告・クラウド環境の注意) | [docs/OPERATIONS.md](docs/OPERATIONS.md) |
| 処理負荷の測り方と記録 | [docs/PERFORMANCE.md](docs/PERFORMANCE.md) |
| 実機の確認手順 | [docs/MANUAL_TEST.md](docs/MANUAL_TEST.md) |
| 公開 (Pages) の設計・配布 | [docs/DESIGN_PAGES.md](docs/DESIGN_PAGES.md)・[docs/DISTRIBUTION.md](docs/DISTRIBUTION.md) |
| afr の設計と全段階の検証 (長い。§0〜§1 の原則、§12 の実装、§14〜§24 の修正) | [docs/DESIGN_AFR.md](docs/DESIGN_AFR.md) |
| それ以前のモデルの設計 | SPEC_v0.1・DESIGN_v0.2・DESIGN_RESEARCH・DESIGN_BODY・DESIGN_COORDINATION・DESIGN_AFFORDANCE・AF3_REVIEW・DESIGN_ENV (すべて `docs/`) |

主なソース: 知能 `src/mind/afrBrain.ts` (afr)・`src/mind/perception.ts` (知覚)、身体 `src/body/body.ts`・`src/body/reflex.ts`、個体の 1 ステップ `src/agent/agent.ts`、施設 `src/experiment/scenarios.ts`、種 `src/species/profiles.ts`。

## 6. 新しい Claude Code のチャットを始めるとき

1. このファイル (`HANDOFF.md`) と `CLAUDE.md` を読む。作業の内容に応じて §5 の資料を読む。
2. `git log --oneline -5` で `main` の状態を確かめる (第一期の最後のマージより後に何があるか)。
3. `npm install` → `npm run typecheck` → `npm test` が通ることを確かめる (`tests/phase1.test.ts` で第一期の afr が再現できる)。
4. 新しい作業は、利用者の指示を受けてから専用ブランチで始める ([docs/OPERATIONS.md](docs/OPERATIONS.md) §3)。
5. 第二期の作業を始める前に、[docs/PHASE2_PLAN.md](docs/PHASE2_PLAN.md) §3 の判断事項を利用者に確かめる。

## 7. ChatGPT 側 (設計の相談) へ渡す技術情報の要点

- 知能と身体の境界: 知能は `Percept` (ノイズ入りの知覚と固有感覚) を受け取り、`MotorCommand` (`idle`・`goto`・`turn`・`move` + 見る方向) を返す。身体は運動学の円 (位置・向き・速さ) で、質量・関節・姿勢・高さを持たない ([docs/BODY_INTERFACE.md](docs/BODY_INTERFACE.md))。
- afr は身体の能力 (速さ・加速度・旋回の速さ・頭の範囲・体の半径・目の高さ) を「知っている値」として予測に使う。物理的な身体ではこの前提が変わる。
- シミュレーションは 20Hz の固定刻みで決定的 (シード付きの乱数、全ステップの指紋)。物理エンジンを入れるときは決定性と刻みの分け方が論点。
- afr の処理負荷は 1 ステップ約 2 ms (評価のステップ 8〜10 ms)。身体の計算と複数個体 (基本 3 個体) はこの上に加わる。
- 公開は GitHub Pages だけで、外部通信なし。新しい依存関係もこの制約の中で選ぶ。
- 保留した課題 (KI-22・KI-23 など) は身体構造・筋肉・関節・姿勢制御と合わせて再検討する。

## 8. 引継ぎ資料の一式 (ZIP)

この文書・`CLAUDE.md`・`README.md` と、`docs/` の全 Markdown (設計資料を含む)・`docs/data/phase1-compare-seed1.md` をまとめた ZIP は、リポジトリには入れず、PR の報告で利用者に渡す (ソースコードは含めない。ソースはリポジトリで参照する)。
