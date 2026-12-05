# CHIMERA

ブラウザで動く、3D 仮想動物の知能トレーニング環境。
仮想動物が **自分の知覚情報からターゲットを発見し、記憶・推測・行動選択によって探索する仕組み** を研究するための実験施設と観察基盤。

効率よく餌を集める AI や最短経路を探す AI ではなく、知覚・記憶・内部状態・身体能力・環境との相互作用から生物らしい行動が生まれる仕組みを研究する。

**v0.2.0** は第一期研究「知能の形成」の安定版 (固定版) で、固定した知能は研究用モデル afr の `AFR_STAGES.dev24` の設定 ([docs/PHASE1_REPORT.md](docs/PHASE1_REPORT.md)・[docs/releases/v0.2.0.md](docs/releases/v0.2.0.md))。前の安定版 v0.1.1 も公開を続ける。
実験体は 1 体 (サル型 / ネコ型を切替)、学習は既定で OFF。引継ぎの入口は [HANDOFF.md](HANDOFF.md)。

## 使う人へ (インストール不要)

**https://shusuke1212.github.io/CHIMERA/** を Chrome または Edge で開く。

| URL | 用途 |
| --- | --- |
| [/CHIMERA/stable/](https://shusuke1212.github.io/CHIMERA/stable/) | 正式な実験場 (最新の安定版) |
| [/CHIMERA/main/](https://shusuke1212.github.io/CHIMERA/main/) | 承認済みの最新版 (未リリース) |
| [/CHIMERA/versions/](https://shusuke1212.github.io/CHIMERA/) | 過去の安定版 (再現実験用。入口ページから選ぶ) |

- npm・Node.js・管理者権限・Windows のセキュリティ設定の変更は不要
- 実験データはブラウザの中だけで扱い、外部に送信しない。必要なデータは画面から書き出して保存する

## 画面の使い方

| 操作 | 内容 |
| --- | --- |
| ▶ 開始 | 試行を開始 |
| ❚❚ 一時停止 / ▶ 再開 | 時間を止める / 再開する |
| ■ 停止 | 試行を終了して結果を記録 (次は次の試行番号から) |
| ↺ リセット | 同じ初期条件で t=0 に戻す (記録しない) |
| 速度 | 0.5× 〜 10× |
| 再現性を確認 | 同じ条件で 2 回実行し、指紋 (全ステップの状態のハッシュ) が一致するか確かめる |
| 10試行を一括実行 | 描画なしで試行を重ねる |
| 知能 | v0.1 (基準) / v0.2 (複数の内部状態・基準) / R1 / B1 (頭部と注意) / C1・C2a・C2b-1 (目的の保持・空間の推定) / AF-3 / afr (第一期の固定モデル・研究仮説) / ランダムウォーク。一覧は [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) §5 |
| 旧知能と新知能を比較 | 同じ条件・同じシードで、選んだ組 (v0.1・v0.2・R1・B1・C 系) を各 10 試行走らせ、時間の使い方・行動の終わり方などを並べて表示。AF 系 (af3・afr) を含む全モデルの比較は `scripts/phase1-compare.ts` |
| 条件を保存 / 読込 | 施設配置・初期位置・乱数シード・実験体・学習 ON/OFF を JSON で保存・復元 |
| 実験データ保存 | 全試行の結果と学習状態を JSON で保存 (読込で復元可)。バージョン・コミット ID・実験日時・シード・条件も記録 |
| カメラ | 左ドラッグ: 回転 / 右ドラッグ: 移動 / ホイール: ズーム |

3D 表示では **真の世界** と **動物の認識** を色で区別する。

- 橙の球: 真のターゲット位置 (動物は参照できない)
- 水色の輪: 視認中のターゲット (動物の推定位置)
- 黄の輪: 最後に確認した位置 (動物の記憶)
- 桃の輪: 現在の移動目標

## 開発する人へ

開発環境 (npm・Vite・テスト) と利用環境は分かれている。ビルド・テスト・公開は GitHub Actions で行い、利用者は GitHub Pages の URL を開く。
開発は Node.js が自由に動く環境 (Claude Code のクラウド環境・CI など) で行う。

```bash
npm install
npm run dev          # 開発サーバー
npm run typecheck    # 型チェック
npm test             # 単体テスト
npm run build        # dist/ にビルド (複数ファイル)
npm run pages:assemble -- --main dist --releases <Release を展開したフォルダ> --out _site   # 公開サイトを組み立てる
npm run e2e -- --site _site --path main/            # 組み立てたサイトを http://127.0.0.1/CHIMERA/ で配信して自動確認
npm run experiment -- --verify                       # 再現性の確認 (ヘッドレス)
```

## ドキュメント

- [HANDOFF.md](HANDOFF.md) — 引継ぎの入口 (研究の方針・今の状態・資料の地図)
- [docs/PHASE1_REPORT.md](docs/PHASE1_REPORT.md) — 第一期の最終報告 (総合比較・固定するモデル・再現方法)
- [docs/DECISIONS.md](docs/DECISIONS.md) — 設計判断 (採用・不採用・撤回・保留)
- [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md) — 既知の課題と分類
- [docs/BODY_INTERFACE.md](docs/BODY_INTERFACE.md)・[docs/PHASE2_PLAN.md](docs/PHASE2_PLAN.md) — 知能と身体の接続の現状、第二期の構想
- [docs/OPERATIONS.md](docs/OPERATIONS.md) — 開発の運用
- [docs/DISTRIBUTION.md](docs/DISTRIBUTION.md) — 公開 URL・データの扱い・公開の流れ
- [docs/DESIGN_PAGES.md](docs/DESIGN_PAGES.md) — GitHub Pages の実験場の設計 (セキュリティ・保存の設計を含む)
- [docs/MANUAL_TEST.md](docs/MANUAL_TEST.md) — Windows / Chrome / Edge での手動確認手順
- [docs/SPEC_v0.1.md](docs/SPEC_v0.1.md) — 初回実装の範囲・未実装・既知の問題
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — モジュール構成とデータの流れ
- [docs/DESIGN_COORDINATION.md](docs/DESIGN_COORDINATION.md) — 目的・注意・運動の協調 (C 系) の設計
- [docs/DESIGN_AFFORDANCE.md](docs/DESIGN_AFFORDANCE.md) — アフォーダンス主体の行動生成 (AF 系・案 B) の設計
- [docs/DESIGN_AFR.md](docs/DESIGN_AFR.md) — 研究用モデル afr の設計と各段階の検証
- [docs/PERFORMANCE.md](docs/PERFORMANCE.md) — 処理負荷の計測
- [CLAUDE.md](CLAUDE.md) — 実装担当 (Claude Code) 向けの作業規約
