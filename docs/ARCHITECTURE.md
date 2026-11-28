# アーキテクチャ

## 層構造

```
src/
  core/        Vec2・角度計算・シード付き乱数 (依存なし)
  world/       実験施設: アリーナ・障害物・目印・餌、視線判定
  species/     種プロファイル (身体・感覚・生理・生得的傾向の数値)
  body/        運動制御 (事前実装・学習対象外)            ← 固定
  mind/        知覚・記憶・行動選択・学習                  ← 研究対象
  agent/       個体 = 身体 + 心 + 生理 (エネルギー)
  sim/         固定刻み (20Hz) の決定論的シミュレーション
  experiment/  シナリオ定義・試行ランナー・集計・CSV
  render/      Three.js 描画 (状態を読むだけ)
  ui/          実験施設のコントロールパネル
scripts/       ヘッドレス実験 (Node)
tests/         Vitest
```

`render/` と `ui/` 以外はブラウザに依存しない。

## 1 ステップの流れ (`Agent.step`)

```
World ──perceive()──▶ Percept ──▶ Brain.decide()
                                     ├─ Memory.observe()       作業記憶・空間記憶の更新
                                     ├─ 選択肢の終了判定 → QLearner.update()
                                     ├─ 選択肢の選択 (ルール + Q)
                                     └─ MotorCommand ──▶ Body.step()   旋回・加減速・回避・衝突
                                                          ├─ 摂食反射 → 報酬・記憶
                                                          └─ 代謝 → 報酬 (エネルギー変化)
```

## 行動選択

- 選択肢 (option) は数秒続く行動方針。終了条件 (到着・タイムアウト・行き詰まり・餌が見えた等) で次を選ぶ。
- 選択スコア = `ruleWeight × ルール + qWeight × Q(状態, 選択肢)`。利用できない選択肢はマスクされる。

| モード | ルール重み | Q 重み | 学習 | ε 探索 |
| --- | --- | --- | --- | --- |
| hybrid | 1 | 0.4 | する | あり |
| rule-only | 1 | 0 | しない | なし |
| learn-only | 0 | 1 | する | あり |

- 学習はセミマルコフ Q 学習: `Q ← Q + α (R + γ^τ max Q(s') − Q)`。τ は選択肢の継続秒数、R はその間のエネルギー変化量 (正規化 × 10)。
- 状態: エネルギー段階 × 餌が見えるか × 作業記憶に餌があるか × 匂いの強さ × 既知の餌場があるか。

## 試行をまたぐ経験

`MindStore` (個体 ID ごとの Q 表 + 任意で長期空間記憶) をシミュレーションに渡すと、試行をまたいで更新される。
作業記憶と滞在時間はそれぞれの試行で初期化される。

## 拡張の入口

| やりたいこと | 触る場所 |
| --- | --- |
| 新しい実験施設 | `experiment/scenarios.ts` |
| 新しい行動選択肢 | `mind/options.ts`, `mind/brain.ts` |
| 知覚の追加 (聴覚など) | `mind/perception.ts` の `Percept` |
| 記憶モデルの比較 | `mind/memory.ts` |
| 学習アルゴリズムの差し替え | `mind/learner.ts` (`choose` / `update` の契約を保つ) |
| 新しい種 | `core/types.ts` の `Species`, `species/profiles.ts`, `render/agentMesh.ts` |
| 新しい指標 | `sim/simulation.ts` の `AgentTrialMetrics`, `experiment/runner.ts` の `toCSV` |
