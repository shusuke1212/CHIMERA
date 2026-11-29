#!/usr/bin/env bash
# 公開済みの Release の成果物を releases/<タグ>/ に展開する (GitHub Actions 用。GH_TOKEN が必要)。
# 複数ファイル構成の版は CHIMERA-v*-site.zip、v0.1.1 は CHIMERA-v*.zip (単一 HTML) を使う。
# 成果物はビルドし直さず、Release に添付されたものをそのまま使う。
set -euo pipefail
out="${1:-releases}"
rm -rf "$out"
mkdir -p "$out"
tags=$(gh release list --limit 200 --exclude-drafts --json tagName --jq '.[].tagName')
for tag in $tags; do
  mkdir -p "$out/$tag"
  if ! gh release download "$tag" --pattern 'CHIMERA-v*-site.zip' --dir "$out/$tag" 2>/dev/null; then
    gh release download "$tag" --pattern 'CHIMERA-v*.zip' --dir "$out/$tag"
  fi
  (cd "$out/$tag" && for z in *.zip; do unzip -q "$z" && rm "$z"; done)
  echo "fetched $tag"
done
