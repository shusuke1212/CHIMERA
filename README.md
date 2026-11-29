# CHIMERA

ブラウザで動く、3D 仮想動物の知能トレーニング環境。
仮想動物が **自分の知覚情報からターゲットを発見し、記憶・推測・行動選択によって探索する仕組み** を研究するための実験施設と観察基盤。

安定版は **v0.1.1**。開発中の **v0.2** では、知能を「v0.1 エネルギー中心 (基準)」と「v0.2 複数の内部状態」から選べる。
実験体は 1 体 (サル型 / ネコ型を切替)、学習は既定で OFF。

## 使う人へ (インストール不要)

1. 安定版の ZIP をダウンロードする: [Releases](https://github.com/shusuke1212/CHIMERA/releases/latest)
   (開発途中の確認用は [docs/DISTRIBUTION.md](docs/DISTRIBUTION.md))
2. ZIP を右クリック →「すべて展開」
3. 展開したフォルダの **`CHIMERA.html` をダブルクリック** (Chrome または Edge で開く)

- npm・Node.js・Vite は不要。インターネット接続も不要で、実験中に外部と通信しない
- Windows のセキュリティ設定の変更は不要
- 直接開けない環境では、同梱の予備サーバーを使う (`node serve.mjs`。通常は不要)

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
| 知能 | v0.1 (エネルギー中心・基準) / v0.2 (空腹度・疲労度・好奇心など複数の内部状態) |
| 旧知能と新知能を比較 | 同じ条件・同じシードで v0.1 と v0.2 を各 10 試行走らせ、時間の使い方などを並べて表示 |
| 条件を保存 / 読込 | 施設配置・初期位置・乱数シード・実験体・学習 ON/OFF を JSON で保存・復元 |
| 実験データ保存 | 全試行の結果と学習状態を JSON で保存 (読込で復元可)。バージョン・コミット ID・実験日時・シード・条件も記録 |
| カメラ | 左ドラッグ: 回転 / 右ドラッグ: 移動 / ホイール: ズーム |

3D 表示では **真の世界** と **動物の認識** を色で区別する。

- 橙の球: 真のターゲット位置 (動物は参照できない)
- 水色の輪: 視認中のターゲット (動物の推定位置)
- 黄の輪: 最後に確認した位置 (動物の記憶)
- 桃の輪: 現在の移動目標

## 開発する人へ

開発環境 (npm・Vite・テスト) と利用環境は分かれている。ビルドは GitHub Actions で行い、利用者は成果物の `CHIMERA.html` だけを使う。
開発は Node.js が自由に動く環境 (Claude Code のクラウド環境・CI など) で行う。

```bash
npm install
npm run dev          # 開発サーバー
npm run typecheck    # 型チェック
npm test             # 単体テスト
npm run build        # dist/CHIMERA.html (単一ファイル) を作る
npm run package      # release/CHIMERA-v<版>-<コミット>/ に配布フォルダを作る
npm run e2e -- --file release/<フォルダ>/CHIMERA.html   # 配布物を直接開いて自動確認
npm run experiment -- --verify                       # 再現性の確認 (ヘッドレス)
```

## ドキュメント

- [docs/DISTRIBUTION.md](docs/DISTRIBUTION.md) — 配布物の作り方・取得方法・技術的な制約
- [docs/MANUAL_TEST.md](docs/MANUAL_TEST.md) — Windows / Chrome / Edge での手動確認手順
- [docs/SPEC_v0.1.md](docs/SPEC_v0.1.md) — 初回実装の範囲・未実装・既知の問題
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — モジュール構成とデータの流れ
- [CLAUDE.md](CLAUDE.md) — 実装担当 (Claude Code) 向けの作業規約
