# CLAUDE.md

Queria のプロファイル API (profile.queria.io)。地域コードか法人番号を受けて、`queria/area_profile` と `queria/company_profile` の 1 行を返す Cloudflare Worker。法人の財務 (`/v1/companies/{id}/financials`) は国ごとの表 (`queria/company_profile`・`queria/us_filings`) から、ある時点で公表済みだった行を返す。法人の出資の関係 (`/v1/companies/{legal_entity_number}/relations`) は `queria/company_profile` の `profile.company_relations` の行を返す。町丁目を受けて、指標の組が近い町丁目を返す (`/v1/areas/{code}/similar`、`queria/area_profile` の `profile.small_area_features`)。野菜の ID と国を受けて、`queria/e_stat` の収穫量・物価・輸入量と産地を返す (`/v1/crops/{id}/{country}`)。座標を受けて、`queria/point_profile` の点を含む区域・メッシュの行を返す (`/v1/points`)。応答の形とデータの読み方は [DESIGN.md](DESIGN.md) が正。

- ID と座標だけを受ける。名前や住所の検索はジオコーダーと法人名寄せ API、座標から地域コードはジオコーダーの逆引き、周りの地点は場所の検索 (places-search) の役目なので、ここには入れない
- 直下は point_profile のデータセット (dbt、`scripts/build.sh`)。他のデータセットを読むだけで取得しない。表は毎回まるごと作り直す。メッシュコードの式は `macros/mesh.sql` と `src/mesh.ts` で同じにする
- 境界タイルの読み方 (`src/boundary.ts`) は [queria-io/geocoder の `worker/src/lookup.ts`](https://github.com/queria-io/geocoder/blob/main/worker/src/lookup.ts) と同じにする。境界タイルのファイル名 (`BOUNDARY_TILES_FILE`) も geocoder とそろえる
- API で値を計算しない。指標を増やすときはデータセットに列を追加し、`src/indicators.ts` に載せる
- データセットの表は SDB で索引にして R2 に置き、Worker は索引を読む (`index/`・`src/search-index.ts`)。列や引き方を変えたら `index/<名前>` で `node ../../node_modules/static-db-builder/dist/cli/main.js build --update` を実行し、`src/index-*.generated.ts` も同じ PR に入れる。PR のブランチで Index を手動で実行し、新しい形の索引を R2 に置いてからマージする (使用中の索引は変わらない)
- 標高だけは data.queria.io からデータセットの名前で Range で読む (読み方は `@queria-io/fdl-files`)
- `pnpm test`・`pnpm typecheck`・`pnpm check` を通してから PR を出す
- `main` への直接コミットはしない。PR にして出し、マージは人間が行う。コミットメッセージは Conventional Commits
