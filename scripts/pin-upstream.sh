#!/usr/bin/env bash
# profiles.yml が読む上流のデータセットごとに、最新の公開バージョンのメタデータの URL を
# UPSTREAM_<エイリアス> として export する文を出す。ビルドの前に eval "$(scripts/pin-upstream.sh)" で使う。
# バージョンのメタデータは後から変わらないので、ビルドの途中で上流が新しいバージョンを出しても同じメタデータを読み続ける
set -euo pipefail

for name in nlftp reinfolib; do
    url="$(uv run --frozen python -c 'import sys; from shared.scripts.project_catalog import catalogs; print(next(catalogs(sys.argv[1]))[0])' "$name")"
    echo "export UPSTREAM_$(echo "$name" | tr '[:lower:]' '[:upper:]')=$url"
done
