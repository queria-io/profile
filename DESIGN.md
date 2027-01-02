# プロファイル API

ID を渡すと、そのエンティティ (地域・会社・野菜) の数字とつながりを返す API の設計。座標を渡すと、その地点の土地の属性 (用途地域・浸水想定区域・土砂災害警戒区域・液状化の傾向・標高) を返す。
ジオコーダー (geocoder.queria.io) と法人名寄せ (company-resolver.queria.io) と同じく、独立した Worker として profile.queria.io で出す。

## 何を返すか

| パス | キー | 中身 (データセット) |
| --- | --- | --- |
| `GET /v1/areas/{code}` | 市区町村コード (5 桁)・全国地方公共団体コード (6 桁)・小地域コード (9 桁・11 桁) | `queria/area_profile` の `profile.indicators_by_city` か `profile.indicators_by_small_area` の 1 行 |
| `POST /v1/areas/batch` | 上と同じコードを 100 件まで | 同じ形の配列 |
| `GET /v1/areas/{code}/similar?by=&country=&limit=` | 小地域コード (9 桁・11 桁) | 指標の組が近い町丁目を、近い順に。`by` で切り口を、`country` で探す国を選べる。下の「似た町丁目」を参照 |
| `GET /v1/companies/{legal_entity_number}` | 法人番号 (13 桁) | `queria/company_profile` の `profile.companies` の 1 行 |
| `POST /v1/companies/batch` | 法人番号を 100 件まで | 同じ形の配列 |
| `GET /v1/companies/{id}/financials?country=&as_of=` | 会社の ID (`country` が JP なら法人番号、US なら CIK) と時点 | JP は `queria/company_profile` の `profile.financials`、US は `queria/us_filings` の `filings.company_financial_history` の、時点で公表済みだった行 |
| `GET /v1/companies/{legal_entity_number}/relations?role=&relation=&min_ratio=` | 法人番号 (13 桁) と絞り込み | `queria/company_profile` の `profile.company_relations` の、その法人が出資する側か出資される側にある行 |
| `GET /v1/crops/{id}/{country}?include=` | 野菜の ID と国 (`jp`) | `queria/e_stat` の統計から作った、野菜 1 つ・国 1 つの行。下の「野菜」を参照 |
| `GET /v1/points?latitude=&longitude=` | 緯度・経度 | `queria/point_profile` の、点を含む区域・メッシュの行 |
| `POST /v1/points/batch` | 緯度・経度を 50 件まで、共通の `include` は任意 | 同じ形の配列 |

- 返すのはデータセットの 1 行だけ。API は単位の換算だけを行う。指標を増やすときはデータセットに列を足す
- 任意のテーブルを引く汎用の API は作らない。索引を作った引き方でしか速く引けないため。自由な集計は MCP の query と CLI で行う
- 住所や企業名からの引き当ては、ジオコーダーと法人名寄せの役目。プロファイル API は ID (地域コード・法人番号) と座標を受けるだけにし、名前や住所の検索は持たない
- 座標から地域コードを出すのはジオコーダーの逆引き (`/v1/reverse`)、座標の周りの駅や施設を探すのは場所の検索 (places-search の `/v1/nearby`) の役目。`/v1/points` は点を含む区域・メッシュの行を返すだけにし、地域コード・周りの地点・半径での集計は返さない

## 応答の形

`snake_case`。エラーは `{"error": {"code": "...", "message": "..."}}` で、`code` は機械が分岐に使う値として一度出したら意味を変えない。

```json
{
  "area": {
    "code": "08220",
    "level": "city",
    "name": "つくば市",
    "local_government_code": "082201",
    "prefecture_code": "08",
    "parent_code": null
  },
  "indicators": {
    "census_population": { "value": 268832, "as_of": "2025", "source": "e_stat.census.population_and_households_by_city_2025" },
    "fiscal_capacity_index": { "value": 1.1, "as_of": "2024", "source": "e_stat.local_finance.fiscal_capacity_by_city_annual" }
  },
  "source": {
    "dataset": "queria/area_profile",
    "version": "01a1c830-…",
    "attribution": "出典：「国勢調査」（総務省統計局、令和2年・令和7年）、…を Queria が加工して作成"
  }
}
```

- 単件とバッチで同じ指標 ID を使い、単位は OpenAPI の説明に書く。`src/indicators.ts` の `name` は応答のキー、`column` は元の列名、`scale` は値に掛ける倍率。パーセンタイルは元の列名で取得し、換算しない
  - 市区町村と小地域の `area_km2` は 1,000,000 倍して `indicators.area.value`（m²）にする。欠損は null のまま返す。人口密度は人/km²
  - `nearest_station_distance` は m、`residential_price_median` と `commercial_price_median` は円/m²。法人の金額指標は円
  - 標高は `elevation.value.elevation`、浸水深の下限と上限は河川別も含めて `depth_min` と `depth_max`。いずれも m
- 値ごとに `as_of` (時点) と `source` (元のテーブル) を付ける。統計ごとに時点が違い、並べただけでは比べ間違えるため
  - `as_of` は、データセットに時点の列 (`fiscal_year` など) があればその値、無ければ列の説明に書いた時点 (Worker の対応表)
  - `source` は Queria のテーブル名 (`<dataset>.<schema>.<table>`)。利用者は同じテーブルを SQL で引いて確かめられる
- 応答の頂上の `source` は、ジオコーダー・法人名寄せ・場所の検索と同じ `{dataset, version, attribution}` の形にする。`dataset` は読んだデータセット (所有者/名前)、`version` は読んだ FDL のバージョンで、同じバージョンを指定して SQL で再現できる。`attribution` は元のデータの出典の表示 (複数は「 / 」でつないだ 1 つの文字列) で、結果を公開するときは一緒に表示してもらう (文言はデータセットの tabledoc.yml の出典と同じ、`src/attribution.ts`)
- 未定義のクエリパラメータや POST 本文のキーは、`points` の各要素のキーも含めて、リクエスト全体を 400 (`invalid_request`) にする。同じクエリパラメータの繰り返しも、どの値を使うか決められないので 400 にする。地点ごとの値の検証はその後に行う
- エラーの `code` は、ほかの API と同じく `invalid_request` (400、どの項目が悪いかは `message` に書く)・`not_found` (404)・`method_not_allowed` (405)・キーのエラー (`invalid_key`・`key_expired` は 401、`key_suspended`・`origin_not_allowed`・`api_not_allowed` は 403、`rate_limited`・`quota_exceeded` は 429)・`internal` (500)
- 仕様書は `/openapi.json`、それを読むページは `/docs` (`src/openapi.ts`)。`/` は `/docs` へ転送する
- 値が無い指標は `value: null` で返し、キーは省かない。項目の有無で分岐させないため
- 町丁目の主な指標 (人口・人口密度・高齢化率・店舗・施設の数・最寄り駅までの距離・住宅地と商業地の地価) には `percentile: {national, prefecture, city}` を付ける。全国・同じ都道府県・同じ市区町村 (政令指定都市は区) の町丁目の中で、値がこの町丁目より小さい町丁目の割合 (0〜100) で、比較の基準になる。データセットの `<列>_pct_national` などの列をそのまま返し、API では計算しない。最寄り駅までの距離は、10 km 以内に駅の無い町丁目もどの駅よりも遠い町丁目として比較の対象に含める。`percentile` を付ける指標は決まっていて、行によって有無は変わらない
- バッチは入力の順に並べ、見つからないキーは `{"code": "...", "error": {"code": "not_found", ...}}` の要素にする。1 件の不正で全体を失敗させない。地点のバッチは、不正な座標を `invalid_request`、読み出しに失敗した点を `internal` の要素にする

## 地点の属性 (`/v1/points`)

既定では `point`・`source` と用途地域 (`use_district`)・洪水 (`inundation.flood`)・標高 (`elevation`) を返す。GET はクエリ、POST は JSON のトップレベルの `include` に追加項目をカンマ区切りで指定する。空の名前や未定義の名前があればリクエスト全体を 400 (`invalid_request`) にする。指定した項目に該当する値がないときは、土砂災害も含めて `value: null` とし、収録状況を残す。

以下は `include=pluvial_flood,storm_surge,tsunami,landslide,liquefaction` で全項目を指定した例。

```json
{
  "point": { "latitude": 35.679165, "longitude": 139.831455 },
  "use_district": {
    "value": { "use_district": "準工業地域", "use_district_code": 11, "floor_area_ratio": 200, "building_coverage_ratio": 60 },
    "covered": true, "as_of": "2025", "source": "reinfolib.urban_planning.use_districts"
  },
  "inundation": {
    "flood": {
      "value": {
        "depth_label": "3m以上5m未満", "depth_min": 3, "depth_max": 5,
        "rivers": [
          { "river_name": "荒川", "depth_label": "3m以上5m未満", "depth_min": 3, "depth_max": 5 },
          { "river_name": "旧中川", "depth_label": "0.5m以上3m未満", "depth_min": 0.5, "depth_max": 3 }
        ]
      },
      "covered": true, "as_of": "2025", "source": "nlftp.hazard.flood_inundation_areas"
    },
    "pluvial_flood": { "value": null, "covered": false, "as_of": null, "source": "nlftp.hazard.pluvial_flood_inundation_areas" },
    "storm_surge": { "value": { "depth_label": "5m以上10m未満", "depth_min": 5, "depth_max": 10 }, "covered": true, "as_of": "2023", "source": "nlftp.hazard.storm_surge_inundation_areas" },
    "tsunami": { "value": null, "covered": false, "as_of": null, "source": "nlftp.hazard.tsunami_inundation_areas" }
  },
  "landslide": { "value": null, "covered": true, "as_of": "2025", "source": "nlftp.hazard.landslide_hazard_areas" },
  "liquefaction": {
    "value": { "mesh_code": "5339461644", "landform": "埋立地", "liquefaction_level": 5, "liquefaction_note": "液状化しやすい" },
    "covered": true, "as_of": null, "source": "reinfolib.disaster.liquefaction_tendency_by_mesh_250m"
  },
  "elevation": { "value": { "elevation": -1.61 }, "covered": true, "as_of": null, "source": "elevation.main.tiles" },
  "source": { "dataset": "queria/point_profile", "version": "…", "attribution": "出典：「国土数値情報（…）」（国土交通省）、…を Queria が加工して作成 / 出典：国土地理院（標高タイル）" }
}
```

- 項目はどれも `value`・`covered`・`as_of`・`source` の形。`value` は元のテーブルの行の値で、API で計算しない
- `covered` は、その地域の区域のデータを収録しているか。`value` が null のとき、`covered` が true なら区域の外、false なら収録していない地域で分からない、null なら判定できない (洪水は河川ごとに作られていて、地域で収録を数えられない)。区域のデータは提供元がオープンデータとした地域だけなので、「区域の外」と「収録していない」を分けないと、収録の無い地域が安全に見える
- 収録は `coverage` の表 (用途地域・内水は市区町村、高潮・津波・土砂災害は都道府県) と、点の市区町村・都道府県で判定する。点の市区町村・都道府県は、ジオコーダーの逆引きと同じ境界タイル (R2 の `queria-assets` の `boundaries/`) を同じ読み方で読んで出す (`src/boundary.ts`)。市区町村は今の区域で判定する。小地域は令和 2 年の区域なので、そのあとに再編された市区町村 (2024 年の浜松市の区) では、点が入る今の市区町村を境界から取る。応答には出さない (地域コードはジオコーダーの役目)
- 浸水は種類ごとに、点を含む区域のうち浸水深の下限の最も大きいものを返す。洪水は河川ごとに区域が重なるので、河川ごとの浸水深も深い順に `rivers` で返す
- 土砂災害は警戒区域と特別警戒区域が重なるので、点を含む区域を全部返す
- `as_of` は元のデータの年度。点を含む区域があればその行の年度、区域の外なら `coverage` の表の、その地域のデータの年度を返す。区域の外という結果も、その年度のデータで判定したものだから
  - 用途地域は令和 7 年度の都市計画決定 GIS データで 2025。洪水 (A31a) と土砂災害 (A33) は国土数値情報の 2025 年度版で 2025。内水 (A51)・高潮 (A49)・津波 (A40) は地域ごとに整備年度が違うので、元のテーブルの `data_year` (区域の外なら地域ごとの最新)
  - 液状化は null。元のテーブル (`reinfolib.disaster.liquefaction_tendency_by_mesh_250m`) に時点の列が無く、説明にも作成・公開の時点が書かれていないため。元のデータセットに時点が入ったら `coverage` と同じく列で持つ
  - 洪水の区域の外は null。洪水は地域で収録を数えられず (`covered` が null)、区域の外と判定できないため
- 範囲は概ねの位置で、不動産の重要事項説明や建築確認申請の根拠には使えない (元のテーブルの説明と同じ)。仕様書の全体の説明と `/v1/points`・`/v1/points/batch` の説明に書く。応答には注記の項目を置かない。毎回同じ文を返すだけで、表示する側が載せるのは出典 (`source.attribution`) と同じく仕様書の案内に従うため
- 標高は `queria/elevation` (国土地理院の標高タイル DEM10B を PMTiles にしたもの、ズーム 14 の約 10m の画素) の、点を含む画素の値をそのまま返す。周りの画素から補間しない。浸水の説明に使う値で、補間すると元のデータに無い値になるため
  - アーカイブは 2GB ずつのファイルに分かれている。一覧 (`main.tiles`) のタイル ID の範囲で読むファイルを決め、PMTiles のタイルを Range で読んで PNG を戻す (`src/elevation.ts`・`src/png.ts`)
  - `covered` は点のタイルを収録しているか。国土地理院は海だけのタイルを配っていないので、沖の点は false。収録したタイルの中のデータの無い画素 (海・湖) は value が null で covered が true
  - `as_of` は null。DEM10B は測量の時点が地域ごとに違い、タイルに時点が無いため
  - 応答の `source` は point_profile のものだけを置き、出典 (`attribution`) に国土地理院を足す

### 索引 (`queria/point_profile`)

このリポジトリの直下の dbt で作る (`models/`・`scripts/build.sh`)。元は Queria の公開データセット (nlftp・reinfolib) で、取得はしない。毎月 `.github/workflows/sync.yml` が作り直す。

| テーブル | 中身 | 分け方・並び |
| --- | --- | --- |
| `main.use_district` | 用途地域の多角形を 3 次メッシュ (1km) で切ったもの | 1 次メッシュごとのファイル、3 次メッシュコードの順、行グループ 2,048 行 |
| `main.inundation` | 洪水・内水・高潮・津波の浸水想定区域を 1 つにし、3 次メッシュで切ったもの | 1 次メッシュと `hazard` ごとのファイル、3 次メッシュコードの順、行グループ 2,048 行 |
| `main.landslide` | 土砂災害警戒区域・特別警戒区域を 3 次メッシュで切ったもの | `main.use_district` と同じ |
| `main.flood_duration` | 洪水の浸水継続時間 (想定最大規模) の区域を 3 次メッシュで切ったもの | `main.use_district` と同じ |
| `main.flood_collapse` | 家屋倒壊等氾濫想定区域 (氾濫流・河岸侵食) を 3 次メッシュで切ったもの | `main.use_district` と同じ |
| `main.liquefaction` | 液状化の発生傾向 (250m メッシュ) | 1 次メッシュごとのファイル、250m メッシュコードの順 |
| `main.coverage` | 区域のデータを収録している地域 | 1 ファイル (丸ごと読む) |

- Worker はこの表を直接読まない。下の「データの読み方」の索引にしてから読む。索引では浸水を種類ごとの表に分け、指定されなかった種類・土砂災害・液状化は読まない。収録状況の `coverage` は用途地域にも使う
- 多角形をメッシュで切っておくと、索引を作るときの 1 行が小さくなり、重い多角形を何度も切り直さずに済む
- メッシュコードの式は `macros/mesh.sql` と `src/mesh.ts` で同じにする

## 似た町丁目 (`/v1/areas/{code}/similar`)

町丁目を 1 つ渡すと、指標の組が近い町丁目を全国から近い順に返す。出店先や移住先の候補を「この町に似た町」から探す用途を想定する。

```
GET /v1/areas/13101008002/similar?limit=5
GET /v1/areas/13101008002/similar?by=shops
GET /v1/areas/13101008002/similar?country=US
GET /v1/areas/13101008002/similar?country=GB
```

```json
{
  "area": { "code": "13101008002", "level": "small_area", "name": "千代田区平河町二丁目", "local_government_code": null, "prefecture_code": "13", "parent_code": "13101" },
  "results": [
    {
      "area": { "code": "282060320", "level": "small_area", "name": "芦屋市公光町", "local_government_code": null, "prefecture_code": "28", "parent_code": "28206" },
      "distance": 0.746
    }
  ],
  "source": { "dataset": "queria/area_profile", "version": "01a1c830-…", "attribution": "…" }
}
```

- `code` は小地域コード (9 桁・11 桁) だけを受ける。市区町村どうしの比較は、指標の組を別に決めてから足す
- `by` は比べる切り口 (`people`・`shops`・`access`)。指定しないと 11 個の指標すべてで比べる。下の「切り口」を参照
- `country` は探す国 (`JP`・`US`・`GB`)。既定は `JP`。下の「ほかの国から探す」を参照
- `limit` は返す件数。既定 10、上限 20
- `results` は近い順。渡した町丁目そのものは含めない。`area` は `/v1/areas/{code}` の `area` と同じ形で、指標が要るときは `/v1/areas/batch` に `code` を渡して取る
- `distance` は 0 以上で、小さいほど近い。下の指標を並べたベクトルどうしの直線距離。同じバージョン・同じ切り口の中で大小を比べるための値で、バージョンや切り口をまたいで比べない。`by` を指定しないとき、一番近い町丁目までの距離は、半分の町丁目で 0.62 以下、9 割で 1.04 以下、99% で 1.77 以下。人口の少ない繁華街やオフィス街の町丁目は近い相手がおらず、距離が 2 を超えることがある。距離で切る引数は置かず、切るかどうかは呼ぶ側が決める
- 対象の町丁目は、国勢調査の人口が 50 人以上で、年齢別の人口が秘匿されておらず、10 km 以内に駅がある町丁目 (約 17 万件)。対象外の町丁目を渡したときは `results` を空の配列で返す。存在しないコードは `not_found`

### 指標の組

11 個の指標を同じ重みで使う。値が数桁にわたる指標が多いので、どれも `ln(1 + x)` にしてから、全国の対象の町丁目の平均を 0、標準偏差を 1 にそろえる。

| 観点 | 指標 |
| --- | --- |
| 人の多さ | 人口密度 |
| 年齢 | 15 歳未満の割合、65 歳以上の割合、75 歳以上の割合 |
| 世帯 | 1 世帯あたりの人数 |
| 店舗・施設 | 人口 1,000 人あたりの飲食店、食料品店、そのほかの小売店、医療・福祉、教育の施設の数 |
| 駅 | 最寄り駅までの距離 |

- 地価・災害・都市計画の指標は入れない。値の無い町丁目が多く、入れると対象が大きく減るため
- 最寄り駅の乗降客数は入れない。公表されていない駅の町丁目が約 1.9 万件 (北海道・東北が中心) ある。0 などの決まった値で埋めると、その町丁目の上位 10 件の 93% が同じく公表されていない町丁目になった (乗降客数を外すと 19%)
- 重みを利用者が変える引数は置かない。答えを作り置きのベクトルだけで決めるため

### 切り口 (`by`)

何が似ているかで答えは変わる。`by` を指定すると、11 個のうち次の指標だけで比べる。標準化した値は同じものを使う。

| `by` | 指標 |
| --- | --- |
| `people` | 15 歳未満の割合、65 歳以上の割合、75 歳以上の割合、1 世帯あたりの人数 |
| `shops` | 人口密度、人口 1,000 人あたりの飲食店、食料品店、そのほかの小売店の数 |
| `access` | 人口密度、人口 1,000 人あたりの教育の施設の数、最寄り駅までの距離 |

- 医療・福祉の施設の数は、`by` を指定しないときだけ使う
- 切り口ごとの答えはほとんど重ならない。2,000 件の町丁目で上位 100 件を比べると、重なりは平均で `people` と `shops` が 0.15 件、`people` と `access` が 0.14 件、`shops` と `access` が 1.6 件
- 一番近い町丁目までの距離 (半分・9 割・99% の町丁目がこの値以下) は、`people` で 0.06・0.14・0.37、`shops` で 0.02・0.12・0.29、`access` で 0.01・0.05・0.13。指標の数が少ないほど小さくなる
- 飲食店・食料品店・小売店が 1 つも無い町丁目は約 4.5 万件 (27%) ある。`shops` にこの町丁目を渡すと、同じく店が無く、人口密度の近い町丁目が返る。人口密度は整数なので `distance` が 0 で並ぶ町丁目が多く、同じ距離の中では小地域コードの順になる

### ほかの国から探す (`country`)

`country=US` を指定すると、米国の地域 (国勢調査の block group、約 24 万件) だけから近い順に返す。`country=GB` は、イングランドとウェールズの地域 (国勢調査の LSOA、約 3.6 万件) だけから返す。スコットランドと北アイルランドは統計が別の機関なので入っていない。

```json
{
  "area": { "code": "060750615022", "level": "block_group", "name": "San Francisco city, California", "country": "US", "latitude": 37.781584, "longitude": -122.39396 },
  "distance": 0.839
}
```

- 国を混ぜて返さない。混ぜると、日本の町丁目の上位 10 件のうち米国は約 7% しか入らず、海外の候補を探せない
- 比べる指標は、どの国も同じ数え方をした 10 個。`by` なしの 11 個から医療・福祉の施設を除いたもので、Overture に載る割合が国によって大きく違うため。すべての国の地域をまとめて標準化するので、国が増えると値が少し変わる。`country` なしの `distance` とは比べられない
- 駅の出典は、日本と米国が Overture、英国が運輸省の一覧。Overture の英国の駅には廃止された駅が多く、距離が実際より短くなるため
- 一番近い相手までの距離 (半分・9 割の町丁目がこの値以下) は次のとおり。LSOA は人口が約 1,000 人以上で町丁目より広い範囲をならした値になり、件数も少ないので、米国より遠い

  | `country` | `by` なし | `people` | `shops` | `access` |
  | --- | --- | --- | --- | --- |
  | `US` | 0.75・1.30 | 0.07・0.16 | 0.03・0.16 | 0.01・0.06 |
  | `GB` | 1.06・2.05 | 0.14・0.59 | 0.14・0.77 | 0.03・0.13 |

- 米国の区画には町の名前が無いので、`name` は国勢調査局の市や町 (place) と州の名前にする。市や町の外の地域は郡の名前。英国は自治体 (local authority) と、イングランドの地方か Wales の名前。同じ市や自治体の地域は同じ名前になるため、場所は `latitude`・`longitude` (地域の中の点) で示す
- 渡せるのは日本の小地域コードだけ。駅まで 10 km を超える町丁目も対象になる

### データと読み方

- ベクトルは API で計算しない。`queria/area_profile` の `profile.small_area_features` (町丁目コードと実数のリスト、対象の町丁目だけ) が持つ
- 索引は `index/similar`。`profile.small_area_features` に、応答の `area` に要る列を `profile.indicators_by_small_area` から足した表 `similar_areas` で、町丁目コードで引く検索 (sstable) とベクトルの検索 (SDB の `static-db-builder/engine/vector` の `nearest()`、距離は `euclidean`) を持つ。地域の指標の索引 (`index/area`) とは別にして、片方の列を変えてももう片方を作り直さずに済むようにする
- 切り口ごとに、ベクトルをその切り口の指標だけにした表 `similar_people`・`similar_shops`・`similar_access` を持つ。切り口と指標の対応は `src/columns.ts` の `SIMILAR_BY` だけに書き、索引の設定と Worker の両方が読む
- Worker は渡された町丁目の行を引いてベクトルを取り、全件のベクトル (`by` なしで約 7.5 MB、`by` ありで約 2〜3 MB。切り口とバージョンごとに 1 回読む) と比べる。近似はしない。ベクトルの無い町丁目は、`index/area` で存在だけを確かめる
- `country` に `US`・`GB` を指定したときのベクトルは `queria/world_area_profile` の `profile.small_area_features`。索引は `index/similar_world` で、日本の町丁目のベクトルをコードで引く表 `towns` と、国と切り口ごとに分けた表 (`us`・`us_people`・`us_shops`・`us_access` と、同じ形の `gb`) を持つ。町丁目の名前は `index/area` から引く。国を足すときは表を足す
- 実測 (Node.js、手元のファイル): 169,482 件で索引は 37.5 MB。Workers と R2 では未計測

## 地点の追加項目: 浸水継続時間・家屋倒壊等氾濫想定区域・比高・傾斜

`/v1/points` の `include` の 3 つの名前。既定の応答 (用途地域・洪水・標高) と読み取りの回数は変えない。

| 名前 | 追加する項目 | 応答のキー | 元のデータ |
| --- | --- | --- | --- |
| `flood_duration` | 洪水の浸水継続時間 (想定最大規模) | `inundation.flood_duration` | `nlftp.hazard.flood_duration_areas` |
| `flood_collapse` | 家屋倒壊等氾濫想定区域 (氾濫流・河岸侵食) | `flood_collapse` | `nlftp.hazard.flood_collapse_areas` |
| `terrain` | 傾斜と比高 | `terrain` | `queria/elevation` の地形タイル |

```json
{
  "inundation": {
    "flood_duration": {
      "value": {
        "duration_label": "12時間以上24時間未満", "duration_rank": 2,
        "rivers": [{ "river_name": "荒川", "duration_label": "12時間以上24時間未満", "duration_rank": 2 }]
      },
      "covered": null, "as_of": "2025", "source": "nlftp.hazard.flood_duration_areas"
    }
  },
  "flood_collapse": {
    "value": { "zones": [{ "river_name": "荒川", "hazard_class": 1, "hazard_label": "氾濫流" }] },
    "covered": null, "as_of": "2025", "source": "nlftp.hazard.flood_collapse_areas"
  },
  "terrain": {
    "value": { "slope": 1.8, "relative_height": -2.4 },
    "covered": true, "as_of": null, "source": "elevation.main.tiles"
  }
}
```

- 浸水継続時間は洪水 (`inundation.flood`) と同じ形にする。点を含む区域が複数の河川にあるときは、`duration_rank` が最大の行を `value` の先頭に置き、河川ごとの行を `rivers` に並べる。`duration_label` と `duration_rank` は元の表の値をそのまま返す。時間の下限と上限を数値で返すかは、元の表に数値の列が入ってから決める
- 家屋倒壊等氾濫想定区域は、点を含む区域の行を `zones` に並べる。`hazard_class` と `hazard_label` は元の表の値をそのまま返す。氾濫流と河岸侵食の両方に入る点は 2 行になる
- どちらも区域の外は `value: null`、`covered` は洪水と同じく null (地域ごとの収録を数えられないため)
- `terrain.value.slope` は度、`relative_height` は m。`relative_height` は点の画素の標高から周りの平均の標高を引いた値で、負なら周りより低い
- 傾斜と比高は API で計算しない。標高タイルから前もって計算した地形タイルが `queria/elevation` にあり、Worker は標高と同じ読み方で点を含む画素の値を返す。傾斜は Horn の方法で計算し、色は `slope = 0.5 × R`、`relative_height = 0.1 × (G × 2^8 + B − 2^15)`、`(255, 0, 0)` はデータなし (`src/png.ts`)

### 索引

`main.flood_duration` と `main.flood_collapse` を `main.inundation` と同じ作り (3 次メッシュで切る、1 次メッシュごとのファイル、3 次メッシュコードの順) で足し、索引も 1 表ずつ分ける。指定されなかった表は読まない。読み取りは `flood_duration`・`flood_collapse` がそれぞれ 1 回、`terrain` は標高と同じタイルの範囲なら 1 回増える。

### 傾斜と比高の範囲

- 比高の「周り」は半径約 250m。100m では台地の縁や谷底が平らな土地と区別できず、500m では山あいの値が谷全体の深さになる
- 傾斜は点の画素とその周り 8 画素 (約 10m の画素なので、約 30m 四方の傾き)

## 法人の財務 (`/v1/companies/{id}/financials`)

年次の開示書類 (日本は有価証券報告書と訂正有価証券報告書、米国は 10-K・20-F・40-F とその訂正) の財務の値を、決算期ごとに返す。`as_of` を渡すと、その時点で公表済みだった書類の値を返し、後の訂正を混ぜない。手元の時系列 (株価など) と組み合わせて検証するときに、その時点では知り得なかった値を使わずに済む。

```json
{
  "company": { "id": "1180301018771", "country": "JP", "name": "トヨタ自動車株式会社" },
  "as_of": "2025-06-30T23:59:59+09:00",
  "periods": [
    {
      "fiscal_year": 2025, "period_start": "2024-04-01", "period_end": "2025-03-31",
      "disclosed_at": "2025-06-18T15:30:00+09:00", "is_amendment": false,
      "accounting_standard": "IFRS", "is_consolidated": true, "currency": "JPY",
      "values": { "revenue": 48036704000000, "…": null },
      "document": { "id": "S100VWVY", "url": "https://disclosure2.edinet-fsa.go.jp/…" }
    }
  ],
  "source": { "dataset": "queria/company_profile", "version": "…", "attribution": "…" }
}
```

- 元は国ごとの表。どちらも 1 書類 1 行で、`disclosed_at` (書類の公表日時) と `superseded_at` (同じ決算期の次の書類の公表日時) を持ち
  - JP: `company_profile.profile.financials` (`edinet.filings.company_financial_history` を法人番号で分けたもの)。時刻は EDINET の提出日時で、タイムゾーンの無い日本時間
  - US: `us_filings.filings.company_financial_history`。ID は CIK (表では 10 桁に 0 で埋めたもの。パスでは先頭の 0 を省ける)。時刻は SEC の受付日時で、UTC
- 項目 (`values`) のキーは国によらず同じにし、その国の表に無い項目 (US の経常利益・BPS・従業員数など) は null。通貨は期ごとに `currency` (US は書類ごとに通貨が違う)
- ある時点 t に公表済みだった行は `disclosed_at <= t` かつ (`superseded_at` が null か `> t`)。`as_of` を省くと `superseded_at` が null の行 (各決算期の最新)。API は行を選ぶだけで、値を計算しない
- 会社の ID の種類は国で決まるので、`country` (ISO 3166-1 の 2 文字、既定 JP) で分ける。ID の桁数で見分けると、国を足したときに重なる (英国の会社番号と米国の CIK はどちらも数字)。パスは国で分けない
- `as_of` は日付か、タイムゾーン付きの日時。日付はその国の時間でその日の終わり (その日に公表された書類を含む)。タイムゾーンの無い日時は受けない。どの時間か決まらないため
- 時刻は国の時間で返す (JP は +09:00、US は UTC の Z)。`as_of` の日付もこの時間で読む
- `superseded_at` は返さない。`as_of` より後の訂正があることが分かってしまうため
- 会社名は `as_of` までに公表された最後の書類の提出者名 (後の商号の変更を見せない。最初の書類より前なら最初の書類の名前)。US の表は会社の今の名前しか持たないので、どの行も同じ
- エラーの `message` は英語 (公開する API のコードは英語で書く)

## 法人の出資の関係 (`/v1/companies/{legal_entity_number}/relations`)

ある法人に出資している会社 (親会社・大株主) と、その法人が出資している会社 (子会社・関連会社・株を持つ先) を返す。取引先の背後にいる親会社を確かめる、グループ会社を一覧にする、同じ株主を持つ会社を探す、といった用途に使う。

```json
{
  "company": { "id": "1180301018771", "name": "トヨタ自動車株式会社" },
  "total": 103,
  "relations": [
    {
      "role": "investee",
      "company": { "id": "9180301014251", "name": "株式会社デンソー" },
      "relation": "affiliate", "category": "その他の関係会社",
      "ratio": 0.223, "voting_rights_ratio": 0.223, "shareholding_ratio": 0.222,
      "is_trust_account": false, "match_method": "name",
      "as_of": "2026-03-31",
      "documents": { "holder": null, "investee": "S100Y9T1" }
    }
  ],
  "source": { "dataset": "queria/company_profile", "version": "…", "attribution": "…" }
}
```

- 元は `company_profile.profile.company_relations`。1 行が出資する側 (holder) と出資される側 (investee) の 1 組で、有価証券報告書の「大株主の状況」と「関係会社の状況」の最新の年度から作る。同じ 2 社の関係が複数の箇所にあるとき (大株主と「その他の関係会社」、親会社の書類と子会社の書類) は、データセットで 1 行にまとめてある。API は行を選ぶだけで、まとめ直さない
- `role` は相手の会社の立場。`holder` は相手がこの法人に出資している、`investee` はこの法人が相手に出資している
- `relation` は `subsidiary` (親会社と子会社)・`affiliate` (持分法適用会社と、その他の関係会社)・`shareholder` (大株主の一覧にだけ出てくる) の 3 つ。1 行にまとめるときは、この順に強いものを残す。書類に書かれた区分は `category` にそのまま入れる
- 割合は 0〜1。`voting_rights_ratio` は「関係会社の状況」の議決権の割合、`shareholding_ratio` は「大株主の状況」の持株比率で、`ratio` はその大きいほう。2 つは分母が違う (議決権と発行済株式) ので、足したり平均したりしない
- 絞り込みはクエリで受け、どれも省ける
  - `role`: `holder` か `investee`。省くと両方
  - `relation`: `subsidiary`・`affiliate`・`shareholder` をカンマで区切る。省くとすべて
  - `min_ratio`: 0〜1。`ratio` がこの値以上の行だけ。`ratio` が null の行は、指定したときは返さない
  - `include_trust_accounts`: `true` で信託口の行も返す。既定は返さない。信託口は信託銀行が名義人の株式で、実際の出資者ではなく、1 つの信託銀行が 2,000 社を超える会社の大株主に出てくるため
  - `limit`: 既定 100、上限 500。絞り込んだ後の件数は `total` に入れる
- 並びは、`relation` の強い順、`ratio` の大きい順 (null は最後)、相手の法人番号の順。ページ送りは持たない。行の多い法人 (100 行を超えるのは 42 社) は絞り込みで減らしてもらう
- 相手に法人番号が付かない行 (外国の子会社など) は `company.id` を null にして名前で返す。法人番号は書類に書かれた名前を商号と照合して付けたもので、方法を `match_method` に入れる (`name` は同じ商号の現存法人が 1 つだけ、`name_and_city` は同じ商号の法人のうち書類の住所の市区町村に本店のある法人が 1 つだけ)
- 返すのは 1 段だけ。2 段先 (親会社の親会社、株主の持つほかの会社) は、返ってきた法人番号で呼び直してもらう。段数を受けると、大きな会社から 2 段で数百社、3 段で数千社に広がり、応答の大きさも読み取りの回数も法人によって大きく変わるため
- 時点は行ごとの `as_of` (書類の決算期末)。提出者ごとに最新の年度だけを持つので、過去の時点の関係は引けない。提出をやめた会社の関係は、古い `as_of` のまま残る
- `documents` は EDINET の書類管理番号で、関係を書いた側 (`holder`・`investee`) ごとに入れる。書類の URL は返さない (元の表に URL の列が無いため)
- 索引は `index/company` の `relations`。`company_relations` の行を、出資する側の法人番号と出資される側の法人番号の両方をキーにして並べ (1 行が 2 回入る)、キーで引く (SDB の sstable の `exact()`)。全件 (約 12 万行) の索引は 3.8 MB で、1 社を引く読み取りは 1 回 (約 21 KB。行の最も多い法人の 2,109 行で 74 KB)
- 日本の法人だけ。米国の会社を足すときは、財務と同じく `country` で分ける

## 野菜 (`/v1/crops/{id}/{country}`)

```
GET /v1/crops/cabbages/jp?include=imports
```

- 国ごとに統計が違うので、国をパスに入れる。国をまたぐ値は混ぜない
- 既定で返すのは、全国の収穫量・消費者物価指数・輸入量の最新の値 (`indicators`) と、同じ年の都道府県ごとの収穫量 (`prefectures`、多い順)。推移や内訳は `include` (`harvest_history`・`seasons`・`consumer_prices`・`cities`・`imports`) で足す。足した項目は、その野菜の統計が無ければ `null`
- 輸入量の指標は、12 か月そろった最新の年の値。途中の年は `imports.history` にだけ入り、`last_month` で分かる
- 順位と全国に占める割合は返さない。`prefectures` と `indicators.harvest` から出せる
- 統計ごとに品目の範囲が違う (例: 輸入のレタスは結球レタスだけ)。貿易統計での呼び名を `imports.item_name` に入れる
- 索引は画面と同じ `index/crop`。`source` は `queria/e_stat` と、索引を作ったときに読んだバージョン。`tables.py` が `VERSION` に書き、索引の `sourceVersion` になる
- 野菜を足すときは `index/crop/tables.py` の `CROPS` と `src/crops.ts` の `CROP_IDS` に足す

## データの読み方

データセットの表は、[SDB](https://github.com/queria-io/static-db-builder) で検索用の索引にして R2 のバケット `profile-index` に置き（本番と stg で共用）、Worker は索引だけを読む (`src/search-index.ts`)。1 つの検索は R2 の読み取り 1 回で終わる。標高 (`queria/elevation`) と境界は地図のタイルで、タイルの位置から直接読めるので索引にしない。標高は data.queria.io の `datasets/queria/elevation/` を、data-gateway へのサービスバインディング (`GATEWAY`、entrypoint は `Internal`) で読む。この入口は同じ Cloudflare アカウントの Worker 用で、トークンなしで公開データを読める。

Queria のほかの API の Worker は、この API を service binding (entrypoint は `Internal`) で呼ぶ。`Internal` は API キーを照合しない。呼んだ側が自分の入口でキーを照合して回数を数えているため。service binding は同じ Cloudflare アカウントの Worker からしか呼べない。

| 索引 (`index/`) | 元のデータセット | 表と引き方 |
| --- | --- | --- |
| `area` | `area_profile` | 市区町村を 5 桁・6 桁のコードで、小地域を 9 桁・11 桁のコードで。人口と世帯数の推移 (`population_history`) を地域コードで |
| `similar` | `area_profile` | 指標のベクトルのある町丁目を 9 桁・11 桁のコードで、ベクトルの近い順で（指標すべてと、切り口ごと） |
| `similar_world` | `world_area_profile` | 日本の町丁目のベクトルを小地域コードで、米国の地域とイングランド・ウェールズの地域をベクトルの近い順で（指標すべてと、切り口ごと） |
| `company` | `company_profile` | 法人・財務・出資の関係を法人番号で |
| `company_page` | `company_profile` | 会社のページをキー (`JP-<法人番号>`・`US-<CIK>`) で、会社の一覧を名前の一部か証券コードの先頭で、上位 100 社の順位を国・指標・業種で、地域に本社がある上場企業を都道府県か市区町村のコードで（売上高の大きい順に 100 社と全部の数） |
| `company_data` | `edinet`・`gbizinfo`・`env`・`mhlw` など | 会社の公式サイトと有価証券報告書へのリンク、会社が出てくる表ごとの件数・時点・上位 5 行を法人番号で。元の表は `index/company_data/tables.py` が作る |
| `company_screener` | `company_profile` | 国の区別なく比べる会社ごとの最新の決算 (円と米ドルに換算した金額・利益率・増収率・株価の指標) の全件。1 つのファイルで返す |
| `company_trends` | `edinet`・`us_filings` | 決算期ごとの業績・財務・現金の動き・投資・従業員・株価の指標、業種の中央値、事業ごとの売上高を国と会社の ID で。元の表は `index/company_trends/tables.py` が作る |
| `crop` | `e_stat` | 野菜の収穫量の推移・都道府県ごとの収穫量・出回る季節・物価・家計の購入量・輸入を、野菜の ID と国の組 (`cabbages/JP`) で。国 (`JP`) か都道府県 (`JP/10`) で、その地域の野菜の一覧。元の表は `index/crop/tables.py` が作る |
| `crop_world` | `fao` | 野菜の世界の生産量・国の順位・輸出入の上位を野菜の ID (`cabbages`) で、1 つの国の生産量・収穫面積・収量・輸出入の推移を野菜と国の組 (`cabbages/KR`) で |
| `disease` | `e_stat`・`mhlw`・`worldbank` | 病気 (ICD-10 の範囲) ごとの患者数・死亡数・健診の割合・処方された薬・都道府県ごとの値・国どうしの比較を、病気の ID・国の組 (`diabetes/JP`) で。国 (`JP`) で病気の一覧。元の表は `index/disease/tables.py` が作る |
| `fishery_world` | `fao` | 水産物の世界の生産量・国の順位・数えている種を品目の ID (`pacific-saury`) で、1 つの国の漁獲と養殖の推移を品目と国の組 (`pacific-saury/KR`) で |
| `fishery_forestry` | `e_stat` | 水産物と林産物 (丸太・きのこ) の生産量の推移・都道府県ごとの生産量・漁業と養殖の別や用途ごとの量・物価・家計の購入量を、種類・品目の ID・国の組 (`fishery/pacific-saury/JP`) で。種類と国 (`fishery/JP`) か都道府県 (`fishery/JP/01`) で、その地域の品目の一覧。元の表は `index/fishery_forestry/tables.py` が作る |
| `policy` | `e_gov`・`kokkai`・`rssystem` | 法令の改正・根拠にする国の事業・国会の発言を法令 ID で、国の事業の予算・支出先・根拠法令・国会の発言を予算事業 ID で。法令と事業の候補を名前の一部で、上位 50 件を順位の種類 (`laws/speeches` など) で。元の表は `index/policy/tables.py` が作る |
| `facility_page` | `mext`・`nlftp`・`mhlw`・`area_profile`・`reinfolib` など | 学校を学校コードで、駅を駅グループコードで、病院を医療機関コードで。1 件に周辺の人口・地価・災害の想定と近くの施設をまとめる。`lists` は種類と地域ごとの一覧と、病院の全件の名前 (`hospitals/names`・`hospitals/names_en`)。元の表は `index/facility_page/tables.py` が作る |
| `housing` | `reinfolib`・`e_stat`・`us_census`・`fhfa`・`bis` | 住宅の価格・家賃・所得と、価格が年収の何年分かを、国 (`US`) か、国と州・都道府県の組 (`US/06`・`JP/13`) で。その下の地域の一覧と、米国は 10 年間の価格の変化と州ごとの推移も持つ。住宅価格・政策金利・返済の負担の推移を国で。大都市の一覧は丸ごと。元の表は `index/housing/tables.py` が作る |
| `wikidata` | `wikidata` | Wikidata の項目の ID を、プロパティと公的な番号の組 (`P3225/<法人番号>` など) で。項目の名前・説明・公式サイト・Wikipedia の記事を、項目の ID で |
| `us` | `us_filings` | 財務を CIK で |
| `point` | `point_profile` | 用途地域・洪水・内水・高潮・津波・土砂災害を点で、液状化を 250m メッシュコードで。`coverage` は丸ごと |

- `population_history`・`company_page`・`company_data`・`company_trends`・`company_screener`・`crop_world`・`disease`・`fishery_world`・`fishery_forestry`・`policy`・`facility_page`・`housing`・`wikidata` は API の応答には使わず、公開の URL (`https://profile-index.queria.io/`) から直接読む画面のために置く
- コードで引く表は、キーの順に並べた 1 つのファイルにする (SDB の sstable)。どの範囲に何があるかの一覧はバージョンごとに 1 回だけ読んで isolate に覚え、2 回目からは行のある所だけを読む
- 点で引く表は、多角形を約 1km の区画に切り、区画の番号で分けたファイルにする (SDB の `covers()`)。点の入る区画のファイルを 1 つ読めば、点を含む区域がすべて分かる
- 索引をデータセットごとに分けるのは、更新の時期が違うため。応答の `source.version` は、索引の元にしたデータセットのバージョン
- 索引には応答に使う列だけを入れる。列は `src/indicators.ts` と `src/columns.ts` から作るので、指標を足したら索引も作り直す。索引は DECIMAL を持てないので DOUBLE にする
- 索引の更新は `.github/workflows/index.yml` が毎日行い、データセットが新しくなった分だけ作り直して切り替える。Worker のデプロイは要らない。Worker は 1 分ごとに今のバージョンを確かめ、確かめている間は覚えているバージョンで答える
- 列や引き方を変えると索引の形 (`src/index-*.generated.ts` の `current`) が変わり、前の形を読む Worker は前の索引を読み続ける。新しい形の索引を先に置いてから Worker をデプロイする。PR への push では索引を置かない。列や引き方を変えた PR では、そのブランチで Index を手動で実行すると、まだ無い形の索引だけを作って置く。使用中の索引は切り替わらない。置き忘れは CI の index のジョブが見つける (`index/missing.ts`)

## Worker

- Cloudflare Workers の 1 本 (queria-profile) で、profile.queria.io で受ける。DuckDB もデータベースも使わない
- `/v1/*` は API キーを照合してから処理する (`src/api`)。キーは `Authorization: Bearer` で受け (`key` のクエリは Origin を登録したブラウザ用のキーだけ)、照合と回数の上限は queria.io の照合の Worker (`queria-api-keys`) を service binding (`KEYS`) で呼んで決める。無料のキーは 1 分 300 回・1 日 5 万回、Pro のキーは 1 分 3,000 回。キーなし・無効なキー・期限切れのキーは 401、止めたキー・登録していない Origin・許可していない API は 403、回数の上限か月間枠を超えると 429 (`Retry-After` つき) で、どれもデータを読む前に返す。`KEYS` が無いとき (セルフホスト・`pnpm dev`) は照合しない
- 地点バッチは最初の有効な地点で `point_profile` の索引と `elevation` の一覧をそれぞれ 1 回だけ開き、全地点で共有する。処理中に新しいバージョンに切り替わっても、各データセットの参照バージョンは変わらない。成功した各要素の `source.version` は共通の `point_profile` のバージョンを返す
- 索引・標高・境界の読んだ範囲は、拠点の Cache API に 1 日置く (`src/colo.ts`)。使用中のバージョンを指す `current/` は置かない。どのファイルも中身ごとに名前が違うので、索引を切り替えると新しい名前で読み直す。境界タイルも、作り直したら日付の違うファイル名で置く。キャッシュへの書き込みは応答を待たせない
- バッチの上限は地域・法人が 100 件、地点が一律 50 件。標高のタイルを同時に展開する量を抑えるため、地点は 10 件ずつ処理する。近い地点は同じファイルに入るので、1 つのリクエストの中で同じ範囲の読み取りは 1 回にまとめる (`src/share.ts`)。1 地点の読み取りは、索引・標高・境界の一覧を覚えたあとで、既定で 4〜5 回、全指定で 9 回ほど (用途地域・浸水の種類ごと・土砂災害・液状化が各 1 回と、標高・境界のタイル)。50 地点の全指定でも 450 回ほどで、[Workers Paid の制限](https://developers.cloudflare.com/workers/platform/limits/) の 10,000 回に収まる
- CORS は全開 (`Access-Control-Allow-Origin: *`)。cookie を読まない
- area_profile・company_profile は別のリポジトリに置く。列の名前と型を変えるときは、この API の索引も作り直す。point_profile はこの API だけが読むので、このリポジトリの直下に置く

## 決めたこと

- パスは `/v1/areas/{code}`・`/v1/companies/{legal_entity_number}`・`/v1/crops/{id}/{country}`・`/v1/points` とバッチ、法人の財務 `/v1/companies/{id}/financials`
- 財務は国 (`country`) で ID の種類を分け、パスは増やさない (UD 12/7)
- 地点の属性は、点を含む区域・メッシュの行を返すだけにする。最寄り駅・避難場所など周りの地点は場所の検索 (places-search) に、地域の統計は `/v1/areas` に置く
- 値ごとに時点と出典を返す
- 出資の関係は 1 段だけ返し、同じ 2 社の関係はデータセットで 1 行にまとめる。信託口は既定で返さない
- データセットは分けたまま (引き当て = geocoder・company_resolver、属性 = area_profile・company_profile) にし、ID だけでつなぐ

## 未決

1. **公的なお金の明細** (`/v1/companies/{legal_entity_number}/public-funds`)。件数の多い法人があるので、ページ送りの形を決めてから足す
