# CHIMERA

動物型エージェントの **知覚・記憶・探索・行動選択** を研究するための、3D ブラウザ実験施設。

- サル型・ネコ型の 2 種類
- 運動能力 (歩行・旋回・障害物回避・摂食反射) は事前実装済みで、学習対象から除外
- 心 (Mind) は **ルールベース + 経験学習 (Q 学習)** のハイブリッド
- 完全ローカル実行。外部 AI API は使わない
- シミュレーションは描画から独立しており、ブラウザでも Node (ヘッドレス) でも同じ結果になる

## 使い方

```bash
npm install
npm run dev          # ブラウザで実験施設を開く (http://localhost:5173)
```

ブラウザでは、施設 (シナリオ)・心のモード・シードを選んで「▶ 開始」。
個体をクリックすると、視野 (遮蔽を反映)・現在の行動目標・行動選択の内訳 (ルール / Q / 合計)・記憶マップが見られる。
「10試行を一括実行」で描画なしに試行を重ね、結果を JSON / CSV で書き出せる。

### ヘッドレス実験

```bash
npm run experiment -- --scenario fixed-patches --mode hybrid --trials 20 --seed 1
npm run experiment -- --scenario fixed-patches --mode rule-only --trials 20 --seed 1
```

`results/` に JSON (全試行・要約・学習済み Q 表) と CSV (1 行 = 1 試行 × 1 個体) が保存される。

### 開発

```bash
npm run typecheck
npm test
npm run build
```

## ドキュメント

- [docs/SPEC_v0.1.md](docs/SPEC_v0.1.md) — 初期仕様と v0.1 の範囲
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 構成・データの流れ・拡張方法
- [CLAUDE.md](CLAUDE.md) — 実装担当 (Claude Code) 向けの作業規約
