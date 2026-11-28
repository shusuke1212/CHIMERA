# CHIMERA

ブラウザで動く、3D 仮想動物の知能トレーニング環境。
仮想動物が **自分の知覚情報からターゲットを発見し、記憶・推測・行動選択によって探索する仕組み** を研究するための実験施設と観察基盤。

現在は **v0.1 (初回実装)**。実験施設と観察基盤を優先し、実験体は 1 体 (サル型 / ネコ型を切替)、学習は既定で OFF。

- TypeScript / Vite / Three.js
- 完全ローカル実行。外部 AI API・クラウドサービスへの実行時依存なし
- 対象環境: Windows PC の Chrome / Edge

## Windows でのセットアップ

1. [Node.js](https://nodejs.org/) の LTS 版 (v20 以上、推奨 v22) をインストール
2. このリポジトリを取得し、フォルダで PowerShell かコマンドプロンプトを開く
3. 次を実行

```powershell
npm install
npm run dev
```

4. 表示された `http://localhost:5173/` を Chrome または Edge で開く

## 画面の使い方

| 操作 | 内容 |
| --- | --- |
| ▶ 開始 | 試行を開始 |
| ❚❚ 一時停止 / ▶ 再開 | 時間を止める / 再開する |
| ■ 停止 | 試行を終了して結果を記録 (次は次の試行番号から) |
| ↺ リセット | 同じ初期条件で t=0 に戻す (記録しない) |
| 速度 | 0.5× 〜 10× |
| 再現性を確認 | 同じ条件で 2 回実行し、指紋 (全ステップの状態のハッシュ) が一致するか確かめる |
| 条件を保存 / 読込 | 施設配置・初期位置・乱数シード・実験体・学習 ON/OFF を JSON で保存・復元 |
| 実験データ保存 | 全試行の結果と学習状態を JSON で保存 (読込で復元可) |
| カメラ | 左ドラッグ: 回転 / 右ドラッグ: 移動 / ホイール: ズーム |

3D 表示では **真の世界** と **動物の認識** を色で区別する。

- 橙の球: 真のターゲット位置 (動物は参照できない)
- 水色の輪: 視認中のターゲット (動物の推定位置)
- 黄の輪: 最後に確認した位置 (動物の記憶)
- 桃の輪: 現在の移動目標

右のパネルも「動物の認識」と「真の世界情報 (デバッグ用)」に分かれている。

## コマンド

```powershell
npm run dev          # 開発サーバー
npm run typecheck    # 型チェック
npm test             # 単体テスト
npm run build        # 本番ビルド (dist/)
npm run e2e          # ブラウザ操作の自動確認 (--browser chrome / msedge で実ブラウザ)
npm run experiment -- --scenario open-field --species monkey --trials 10 --seed 1
npm run experiment -- --verify                       # 再現性の確認のみ
npm run experiment -- --conditions saved.json        # 保存した条件で再実行
```

## ドキュメント

- [docs/SPEC_v0.1.md](docs/SPEC_v0.1.md) — 初回実装の範囲・未実装・既知の問題
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — モジュール構成とデータの流れ
- [docs/MANUAL_TEST.md](docs/MANUAL_TEST.md) — Windows / Chrome / Edge での手動確認手順
- [CLAUDE.md](CLAUDE.md) — 実装担当 (Claude Code) 向けの作業規約
