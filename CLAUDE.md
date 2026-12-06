# CLAUDE.md

Queria のプロファイル API (profile.queria.io)。地域コードか法人番号を受けて、`queria/area_profile` と `queria/company_profile` の 1 行を返す Cloudflare Worker。座標を受けて、`queria/point_profile` の点を含む区域・メッシュの行を返す (`/v1/points`)。円・多角形の中の人口・世帯・施設 (`/v1/stats`) は、到達圏の API の Worker に計算を渡す。応答の形とデータの読み方は [DESIGN.md](DESIGN.md) が正。

- ID と座標だけを受ける。名前や住所の検索はジオコーダーと法人名寄せ API、座標から地域コードはジオコーダーの逆引き、周りの地点は場所の検索 (places-search) の役目なので、ここには入れない
- 直下は point_profile のデータセット (dbt、`scripts/build.sh`)。他のデータセットを読むだけで取得しない。表は毎回まるごと作り直す。メッシュコードの式は `macros/mesh.sql` と `src/mesh.ts` で同じにする
- 境界タイルの読み方 (`src/boundary.ts`) は geocoder の `worker/src/lookup.ts` と同じにする。境界タイルのファイル名 (`BOUNDARY_TILES_FILE`) も geocoder とそろえる
- この Worker で値を計算しない (`/v1/stats` の集計は到達圏の API の Worker が計算する)。指標を増やすときはデータセットに列を追加し、`src/indicators.ts` に載せる
- データセットの Parquet は data.queria.io からデータセットの名前で Range で読む (読み方は fdl-js、R2 のバインディングでは読まない)。テーブルの列・並び・行グループ・ファイルの分け方はデータセットの `dbt_project.yml` が決めるので、片方だけ変えない
- `pnpm test`・`pnpm typecheck`・`pnpm check` を通してから PR を出す
- `main` への直接コミットはしない。PR にして出し、マージは人間が行う。コミットメッセージは Conventional Commits
