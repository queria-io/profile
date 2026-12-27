# Queria Profile API

ID を渡すと、そのエンティティ（地域・会社・野菜）の数字とつながりを、時点と出典つきで返す API です。

| 種類 | 渡すもの | 返すもの |
| --- | --- | --- |
| 地域 `/v1/areas` | 市区町村コード・小地域コード | 人口や事業所などの指標、似た町丁目 |
| 地点 `/v1/points` | 緯度・経度 | 用途地域・浸水想定・標高など |
| 会社 `/v1/companies` | 法人番号（米国企業は CIK） | 指標、財務、出資の関係 |
| 野菜 `/v1/crops` | 野菜の ID と国 | 収穫量・物価・輸入量、産地 |

地域と会社の指標は Queria の公開データセット `queria/area_profile` と `queria/company_profile` の 1 行、野菜の値は `queria/e_stat` の統計です。法人番号 (米国企業は CIK) を渡すと、ある時点で公表済みだった年次の開示書類の財務の値も返します (`queria/company_profile`・`queria/us_filings`)。

座標を渡すと、既定でその地点の用途地域・洪水浸水想定区域・標高を返します。値は `queria/point_profile` の、点を含む区域・メッシュの行と、`queria/elevation`（国土地理院の標高タイル）の点を含む約 10m の画素の標高です。範囲は概ねの位置で、不動産の重要事項説明や建築確認申請の根拠には使えません。

このリポジトリは、Queria が運用する API（profile.queria.io）のソースです。自分の Cloudflare アカウントで同じ API を動かすこともできます（[セルフホスト](#セルフホスト)）。

## 使い方

```bash
# 市区町村 (5 桁・6 桁) と小地域 (9 桁・11 桁)
curl -H "Authorization: Bearer $QUERIA_API_KEY" https://profile.queria.io/v1/areas/08220
# 法人番号 (13 桁)
curl -H "Authorization: Bearer $QUERIA_API_KEY" https://profile.queria.io/v1/companies/1180301018771
# 法人の財務。as_of の時点で公表済みだった決算 (後の訂正を混ぜない)
curl -H "Authorization: Bearer $QUERIA_API_KEY" "https://profile.queria.io/v1/companies/1180301018771/financials?as_of=2025-06-30"
# 米国企業は country=US と CIK
curl -H "Authorization: Bearer $QUERIA_API_KEY" "https://profile.queria.io/v1/companies/320193/financials?country=US"
# 法人の出資の関係。出資している会社と、出資先の会社 (割合が 20% 以上の子会社と関連会社)
curl -H "Authorization: Bearer $QUERIA_API_KEY" "https://profile.queria.io/v1/companies/1180301018771/relations?relation=subsidiary,affiliate&min_ratio=0.2"
# 指標の組が近い町丁目
curl -H "Authorization: Bearer $QUERIA_API_KEY" "https://profile.queria.io/v1/areas/13101008002/similar?limit=5"
# 店のにぎわいだけで比べる (by は people・shops・access)
curl -H "Authorization: Bearer $QUERIA_API_KEY" "https://profile.queria.io/v1/areas/13101008002/similar?by=shops"
# 米国の地域から探す。名前と、地域の中の点の座標を返す
curl -H "Authorization: Bearer $QUERIA_API_KEY" "https://profile.queria.io/v1/areas/13101008002/similar?country=US&limit=5"
# イングランドとウェールズの地域から探す
curl -H "Authorization: Bearer $QUERIA_API_KEY" "https://profile.queria.io/v1/areas/13101008002/similar?country=GB&limit=5"
# 野菜の収穫量・物価・輸入量と産地。推移や輸入元は include で足す
curl -H "Authorization: Bearer $QUERIA_API_KEY" "https://profile.queria.io/v1/crops/cabbages/jp?include=harvest_history,imports"
# 100 件までまとめて
curl -H "Authorization: Bearer $QUERIA_API_KEY" -X POST https://profile.queria.io/v1/areas/batch -d '{"codes":["08220","13101"]}'
# 地点 (緯度・経度)
curl -H "Authorization: Bearer $QUERIA_API_KEY" "https://profile.queria.io/v1/points?latitude=36.0825&longitude=140.1114"
# 内水と高潮も取得
curl -H "Authorization: Bearer $QUERIA_API_KEY" "https://profile.queria.io/v1/points?latitude=36.0825&longitude=140.1114&include=pluvial_flood,storm_surge"
# バッチでは全地点に同じ追加項目を指定
curl -H "Authorization: Bearer $QUERIA_API_KEY" -H "Content-Type: application/json" -X POST https://profile.queria.io/v1/points/batch -d '{"points":[{"latitude":36.0825,"longitude":140.1114}],"include":"landslide,liquefaction"}'
```

未定義のクエリパラメータや POST の JSON キーがあると、API はリクエスト全体に HTTP 400 (`invalid_request`) を返します。同じクエリパラメータを 2 回以上渡したときも同じです。複数の値は `include=seasons,cities` のようにカンマで区切ります。`points` 配列の各地点のキーも検査します。

API キーは `Authorization: Bearer` で渡します。`key` のクエリで渡せるのは、呼び出し元の Origin を登録したブラウザ用のキーだけです。キーは [queria.io](https://queria.io/settings/developer-keys) でログインして発行します。呼び出しの回数の上限は、無料のキーが 1 分に 300 回・1 日 5 万回、Pro のキーが 1 分に 3,000 回です。無料のキーで結果を公開するときは、応答の `source.attribution` も表示してください。

住所や企業名から ID を引くには、ジオコーダー (geocoder.queria.io) と法人名寄せ API (company-resolver.queria.io) を使います。応答の形とデータの読み方は [DESIGN.md](DESIGN.md) にあります。

### 応答の単位

単件とバッチで同じキーと単位を使います。地域・法人の指標は `indicators` の各項目の `value` に入ります。

| 項目 | 応答のキー | 単位 |
| --- | --- | --- |
| 市区町村・小地域の面積 | `area` | m² |
| 最寄り駅までの距離 | `nearest_station_distance` | m |
| 住宅地・商業地の地価の中央値 | `residential_price_median`・`commercial_price_median` | 円/m² |
| 法人の資本金・売上高・平均年間給与 | `capital_stock`・`latest_net_sales`・`average_annual_salary` | 円 |
| 補助金・調達の合計額 | `subsidy_total_amount`・`procurement_total_amount` | 円 |
| 地点の標高 | `elevation.value.elevation` | m |
| 地点の傾斜・比高 | `terrain.value.slope`・`terrain.value.relative_height` | 度・m |
| 野菜の収穫量・輸入量 | `harvest`・`import_quantity`・`quantity` | t |
| 浸水深の下限・上限 | `inundation` の各種類の `value.depth_min`・`value.depth_max`（洪水の `rivers` の各要素でも同じ） | m |

例えば、面積が 0.595 km² の小地域では `indicators.area.value` は `595000` です。人口密度は人/km² です。法人の財務（`/financials`）の金額は決算期ごとの `currency` で示し、日本は円、米国は開示書類の通貨です。

### 地点の追加項目と件数

`GET /v1/points` はクエリ、`POST /v1/points/batch` は JSON のトップレベルに `include` を指定します。複数の名前はカンマで区切ります。

| 名前 | 追加する項目 | 応答のキー |
| --- | --- | --- |
| `pluvial_flood` | 内水 | `inundation.pluvial_flood` |
| `storm_surge` | 高潮 | `inundation.storm_surge` |
| `tsunami` | 津波 | `inundation.tsunami` |
| `flood_duration` | 洪水の浸水継続時間（想定最大規模） | `inundation.flood_duration` |
| `flood_collapse` | 家屋倒壊等氾濫想定区域（氾濫流・河岸侵食） | `flood_collapse` |
| `landslide` | 土砂災害 | `landslide` |
| `liquefaction` | 液状化 | `liquefaction` |
| `terrain` | 傾斜と比高 | `terrain` |

指定した項目は値がなくても `value: null` と収録状況の `covered` を返します。指定しなかった追加項目のキーは省きます。未定義の名前があるとリクエスト全体が HTTP 400 (`invalid_request`) になります。

地点バッチは `include` にかかわらず 50 件までです。データの読み取りは 1 地点あたり既定で 4〜5 回、全指定で 12 回ほどです。

`inundation.flood_duration.value` は最も長い区分の `duration_label`（元のデータの表記）と `duration_rank`（1〜7、大きいほど長い）で、`rivers` に河川ごとの区分を長い順に並べます。`flood_collapse.value.zones` は点を含む区域で、`river_name`・`hazard_class`（1 は氾濫流、2 は河岸侵食）・`hazard_label` を返します。どちらも区域の外は `value: null`、`covered` は洪水と同じく `null` です。

`terrain.value` は、標高と同じ約 10m の画素の値です。`slope` は画素と周り 8 画素の標高から計算した傾斜（0.5 度刻み）、`relative_height` は画素の標高から半径約 250m の画素の標高の平均を引いた値（0.1m 刻み）です。`relative_height` は台地の縁や尾根で正、谷底で負になり、平らな土地では標高にかかわらず 0 に近い値です。低地かどうかは `elevation` や浸水の項目と合わせて判断してください。

### 野菜の ID と追加項目

野菜の ID は英語の名前です（`cabbages`・`onions` など）。一覧は [API の仕様](https://profile.queria.io/docs) の `/v1/crops/{id}/{country}` にあります。国は `jp` だけです。

既定では、全国の収穫量・消費者物価指数・輸入量の最新の値と、都道府県ごとの収穫量を返します。`include` で次の項目を足します。その野菜の統計が無い項目は `null` です。

| 名前 | 追加する項目 |
| --- | --- |
| `harvest_history` | 全国の収穫量の推移 |
| `seasons` | 出回る季節ごと、都道府県ごとの収穫量 |
| `consumer_prices` | 消費者物価指数の月ごとの推移 |
| `cities` | 都市ごとの小売価格・購入量・支出 |
| `imports` | 輸入量の推移と輸入元の国 |

## セルフホスト

自分の Cloudflare アカウントの Worker として、同じ API を動かせます。Node.js と pnpm を使います。

```bash
pnpm install
pnpm exec cf auth login
pnpm self-host
```

`https://profile.<アカウントのサブドメイン>.workers.dev` で API が動きます。設定は [`cloudflare.config.ts`](cloudflare.config.ts) の `self-host` にあります。

- データセットの索引は `https://profile-index.queria.io/`、境界タイルは `https://assets.queria.io/boundaries/`、標高のデータセットは `https://data.queria.io/datasets/queria/elevation/` から HTTP の Range で読みます。データのコピーもバケットも要りません。索引は Queria の更新にそのまま追従します
- 境界タイルは設定の `BOUNDARY_TILES_FILE` が指すファイルに固定されます。値は本番と同じです。新しい境界を使うときは、このリポジトリを更新してデプロイし直します
- data.queria.io の上限は IP アドレスごとに 1 分 300 回のデータファイルの読みです。足りないときは、Queria の API トークン（`qk_`）を secret の `QUERIA_TOKEN` に入れます。上限がトークンごとに 1 分 3,000 回になります。`read -rs` でトークンを入力すると、シェルの履歴に残りません

  ```bash
  read -rs QUERIA_TOKEN
  pnpm exec cf workers secrets update QUERIA_TOKEN --worker profile --mode self-host --type secret_text --text "$QUERIA_TOKEN"
  unset QUERIA_TOKEN
  ```
- API キーの照合と回数の上限は付けていません。外に公開するときは、Cloudflare の WAF のレート制限などで上限をかけます

## 開発

```bash
pnpm install
pnpm test        # vitest (Workers ランタイム)
pnpm typecheck
pnpm check       # oxlint + oxfmt --check
```

テストのデータは `test/make-fixture.py` (地域・法人) と `test/make-point-fixture.py` (地点) が作ります。

本物のデータで API を手元で動かす方法 (`pnpm dev`) と、開発への参加の手順は [CONTRIBUTING.md](CONTRIBUTING.md) にあります。

## デプロイ

Cloudflare の Workers Builds が、`production` ブランチへの push で本番（`queria-profile`、https://profile.queria.io）に、`main` への push で stg（`queria-profile-stg`、https://profile.stg.queria.io）にデプロイします。main に入った変更は、main → production の PR を「Create a merge commit」でマージすると本番に出ます。

stg は誰でも呼べますが、キーなしの試用はなく、stg の Queria で発行した API キーが要ります。キーは stg の Queria で照合します。索引とデータは本番と同じものを読みます。手でデプロイするときは `pnpm run deploy`（本番）か `pnpm run deploy:stg`（stg）を実行します。

## 地点の索引 (`queria/point_profile`)

このリポジトリの直下が、`/v1/points` の索引の元になるデータセットです。Queria の公開データセット (nlftp・reinfolib) を dbt で読み、区域を 3 次メッシュで切り分けて並べます。毎月 `.github/workflows/sync.yml` が作り直します。

```bash
git clone https://github.com/queria-io/dataset-shared.git shared   # 初回のみ
uv sync
scripts/build.sh     # dbt で作って fdl commit・push
```
