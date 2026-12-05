# 開発の運用 (第一期で定着した手順)

新しいチャットでも同じ運用を続けるための手順。規約の正本は `CLAUDE.md`、公開の設計は [DESIGN_PAGES.md](DESIGN_PAGES.md)・[DISTRIBUTION.md](DISTRIBUTION.md)。

## 1. 役割

| 役割 | 担当 |
| --- | --- |
| 研究の方針・承認・実機確認 (Windows の Chrome / Edge) | 利用者 |
| 設計の相談・検討 (別のチャット) | ChatGPT 側 |
| 実装・検証・文書・PR・報告 | Claude Code (このリポジトリの主な実装担当) |

## 2. 利用者の決まり (変えない)

- **実機確認と承認が完了するまで main にマージしない。** PR のマージは報告と承認を待ってから行う。
- **GitHub Releases の作成・タグ付けは、明示的な指示があるまで行わない。**
- **GitHub のアクセストークンをブラウザ側に埋め込む実装は禁止。** 外部通信をしない (CSP `'self'`)。
- 報告は日本語。UI の文言も日本語。
- 指示書に無い機能を先回りして作らない。迷ったら実装前に確認する。重大な矛盾や不具合を見つけたら、独断で直さず内容と影響を報告する。

## 3. 1 つの変更の流れ

1. `main` の最新から専用ブランチを切る (Claude Code のクラウド環境ではブランチ名が指定されることがある)。
2. 実装する。挙動を変える変更は、変更前の挙動を再現できる形 (旗・`setAfrStage` など) を残し、指紋のテストを足す。
3. 変更後は必ず `npm run typecheck`・`npm test`・`npm run build` を通す。画面や操作を変えたら `npm run e2e` も。
4. 挙動を変える変更では、変更前後で `npm run experiment` を同じシードで回し、要約と指紋の差をコミットメッセージに書く。
5. 処理負荷に関わる変更では `npm run profile` を同じ機械で前後に回し、`docs/PERFORMANCE.md` §4 に記録する。
6. 文書を更新する: 設計 (`docs/DESIGN_*.md`)・既知の問題 (`docs/KNOWN_ISSUES.md`)・手動確認 (`docs/MANUAL_TEST.md` の先頭に新しい版の表)・`CLAUDE.md` の該当の文。
7. バージョンを上げる (§4)。
8. コミットして push し、PR を作る。PR の本文に変更・検証・確認項目を書く。
9. CI (§5) の合格を確かめ、6 項目の報告 (§6) をする。
10. 利用者の実機確認と承認の後にマージする。`pages.yml` が `/main/` に反映するのを確かめる。

## 4. バージョン

- `package.json` の `version` と `src/experiment/buildInfo.ts` の `APP_VERSION` を揃える (テストで検査)。
- アプリの動作・配布物・保存形式が変わる PR ごとに上げる。開発版は `0.2.0-dev.N`。
- **文書だけの変更** (アプリの動作・配布物・保存形式に変更がない PR) では上げない。検証用のスクリプト・テストだけの追加も配布物を変えない。
- 安定版 (`X.Y.Z`) は Release のときだけ。`release.yml` は `X.Y.Z` の形と `docs/releases/vX.Y.Z.md` を要求する。

## 5. CI と公開 (GitHub Actions)

| ワークフロー | きっかけ | 内容 |
| --- | --- | --- |
| `ci.yml` | すべての push・PR | Linux / Windows で typecheck・test・build・`experiment --verify`。公開サイトと同じ構成を組み立て、Windows の Chrome / Edge で自動確認 (`browser-windows`) |
| `pages.yml` | `main` の CI 合格 (`workflow_run`)・手動 | 公開サイト全体を組み立ててデプロイ (`concurrency: pages`)。過去の版の SHA-256 が変わっていれば止める |
| `release.yml` | 手動のみ (指示があるときだけ) | 実機確認したビルドを `CHIMERA-vX.Y.Z-site.zip` として Release に登録。`/stable/` と `/versions/vX.Y.Z/` を更新 |

公開 URL: `/CHIMERA/stable/` (正式・Release だけが更新)、`/CHIMERA/versions/vX.Y.Z/` (過去の安定版・変更しない)、`/CHIMERA/main/` (承認済みの最新)。P2 の preview は承認まで作らない。

## 6. 報告の決まり (CI 合格後、日本語)

1. バージョン番号
2. 今回の変更内容
3. 自動テストの結果
4. 実機確認の URL (マージ後の `https://shusuke1212.github.io/CHIMERA/main/`)
5. 実機で確認すべき具体的な項目 (`docs/MANUAL_TEST.md` の番号)
6. PR の URL

挙動を変える変更では、変更前後の実験の要約・指紋の差、負荷の変化も添える。未検証のこと・確認できなかったことは、その旨を明記する。

## 7. Claude Code のクラウド環境での注意 (第一期で分かったこと)

- GitHub は `gh api` の REST だけが使える (GraphQL は拒否されるので `gh pr`・`gh issue` などは動かない)。
  - PR の作成: `gh api repos/shusuke1212/CHIMERA/pulls -f title=... -f head=... -f base=main -f body=...`
  - CI: `gh api repos/shusuke1212/CHIMERA/commits/<sha>/check-runs`
  - マージ (承認後のみ): `gh api -X PUT repos/shusuke1212/CHIMERA/pulls/<n>/merge -f merge_method=merge`
- PR の活動 (CI の完了・コメント) は `subscribe_pr_activity` で受け取れる。待つためにポーリングしない。
- コンテナからは `github.io` に届かないことがある。公開の確認は `pages.yml` の実行結果 (デプロイ後の Windows の Chrome / Edge の確認を含む) で行う。
- コミットメッセージ・PR にモデルの識別子を書かない。
- Playwright と Chromium は入っている (`npm run e2e`)。

## 8. 再現と比較の道具

| 目的 | コマンド |
| --- | --- |
| 1 条件の実験 (結果は `results/`) | `npm run experiment -- --mind afr --scenario open-field --species monkey --trials 10 --seed 1` |
| 再現性の確認 | `npm run experiment -- --verify` |
| afr の過去の段階 | `npm run experiment -- --mind afr --afr-stage dev23` (`AFR_STAGES`: dev15〜dev24) |
| 研究用モデルの比較条件 | `npm run experiment -- --mind c1 --ablate goal` など |
| 生理条件 | `--physiology P1` |
| 処理負荷 | `npm run profile` (`docs/PERFORMANCE.md`) |
| 全モデルの総合比較 (段階 7) | `npx tsx scripts/phase1-compare.ts --trials 3 --out results/phase1-compare.md` |
| afr の検証 (段階ごとの表) | `npx tsx scripts/afr-review.ts <mode>` (`stage2`・`stage3`・`stage5`・`stage6`・`stage6inst` など。`AFR_VARIANT`・`AFR_VARIANTS` で旗を選ぶ) |
| AF-3 の検証 | `npx tsx scripts/af3-review.ts` |
| 接触の内訳 | `npx tsx scripts/afr-contacts.ts` |
| 公開サイトと同じ構成で確認 | `npm run build` → `npm run pages:assemble -- --main dist --releases <dir> --out _site` → `npm run e2e -- --site _site --path main/` |
