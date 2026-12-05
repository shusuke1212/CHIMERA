# 配布と公開

CHIMERA は **GitHub Pages の実験場** で使う。Windows の Chrome / Edge で URL を開くだけで、インストールは要らない。
設計の詳細は [DESIGN_PAGES.md](DESIGN_PAGES.md)。

## URL

| URL | 用途 |
| --- | --- |
| https://shusuke1212.github.io/CHIMERA/ | 入口ページ |
| https://shusuke1212.github.io/CHIMERA/stable/ | **正式な実験場** (最新の安定版。v0.2.0 の Release 後は v0.2.0) |
| https://shusuke1212.github.io/CHIMERA/versions/v0.2.0/ | 第一期研究の固定版 (Release 後に作られる。変更しない) |
| https://shusuke1212.github.io/CHIMERA/versions/v0.1.1/ | 過去の安定版 (再現実験用。変更しない) |
| https://shusuke1212.github.io/CHIMERA/main/ | 承認済みの最新版 (未リリース) |

## データ

- 実験データはブラウザの中だけで扱い、外部に送信しない (CSP で禁止)。
- 実験データ・条件・試行ログ・CSV は画面から書き出して、この PC に保存する。保存したファイルは画面から読み込める。
- 記録には、バージョン・コミット・実験日時・乱数シード・実験条件・実験場の URL が入る。

## 開発と公開の流れ

1. 専用ブランチで変更し、PR を作る。CI が公開サイトと同じ構成を組み立て、Windows の Chrome / Edge で確認する。
2. 実機確認と承認の後に `main` へ merge する。`pages.yml` が公開し、`/main/` が更新される。
3. 指示があれば、実機確認したビルドを Release に登録する (`release.yml`、手動)。`/stable/` と `/versions/vX.Y.Z/` が更新される。

## Release の成果物

- v0.2 以降: `CHIMERA-vX.Y.Z-site.zip` (公開サイト用のビルド。Pages の `/versions/` に展開される。ブラウザで直接開くものではない)。
- v0.1.1: `CHIMERA-v0.1.1.zip` (単一 HTML。ダブルクリックでも起動できる)。既存の Release 成果物はそのまま残す。

## 背景

Windows 実機では、アプリケーション制御ポリシーにより Vite (Rollup) のネイティブモジュールが読み込めない (`ERR_DLOPEN_FAILED`)。
v0.1.1 ではアプリを単一 HTML にして配布したが、v0.2.0-dev.2 からは GitHub Pages で公開する方式に変えた。
Windows 側で npm・Vite を動かす必要はない。
