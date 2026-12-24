# プロファイル API

地域コードか法人番号を渡すと、その地域・法人のよく使う指標を 1 回で返す API の設計。座標を渡すと、その地点の土地の属性 (用途地域・浸水想定区域・土砂災害警戒区域・液状化の傾向・標高) を返す。
ジオコーダー (geocoder.queria.io) と法人名寄せ (company-resolver.queria.io) と同じく、独立した Worker として profile.queria.io で出す。

## 何を返すか

| パス | キー | 中身 (データセット) |
| --- | --- | --- |
| `GET /v1/areas/{code}` | 市区町村コード (5 桁)・全国地方公共団体コード (6 桁)・小地域コード (9 桁・11 桁) | `queria/area_profile` の `profile.indicators_by_city` か `profile.indicators_by_small_area` の 1 行 |
| `POST /v1/areas/batch` | 上と同じコードを 100 件まで | 同じ形の配列 |
| `GET /v1/companies/{legal_entity_number}` | 法人番号 (13 桁) | `queria/company_profile` の `profile.companies` の 1 行 |
| `POST /v1/companies/batch` | 法人番号を 100 件まで | 同じ形の配列 |
| `GET /v1/companies/{id}/financials?country=&as_of=` | 会社の ID (`country` が JP なら法人番号、US なら CIK) と時点 | JP は `queria/company_profile` の `profile.financials`、US は `queria/us_filings` の `filings.company_financial_history` の、時点で公表済みだった行 |
| `GET /v1/points?latitude=&longitude=` | 緯度・経度 | `queria/point_profile` の、点を含む区域・メッシュの行 |
| `POST /v1/points/batch` | 緯度・経度を 50 件まで、共通の `include` は任意 | 同じ形の配列 |

- 返すのはデータセットの 1 行だけ。API は単位の換算だけを行う。指標を増やすときはデータセットに列を足す
- 任意のテーブルを引く汎用の API は作らない。キーの順に並べ、行グループを小さく書いたテーブルしか Range で速く引けないため。自由な集計は MCP の query と CLI で行う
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
- 未定義のクエリパラメータや POST 本文のキーは、`points` の各要素のキーも含めて、リクエスト全体を 400 (`invalid_request`) にする。地点ごとの値の検証はその後に行う
- エラーの `code` は、ほかの API と同じく `invalid_request` (400、どの項目が悪いかは `message` に書く)・`not_found` (404)・`method_not_allowed` (405)・`rate_limited` (429)・`internal` (500)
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
- 収録は `coverage` の表 (用途地域・内水は市区町村、高潮・津波・土砂災害は都道府県) と、点の市区町村・都道府県で判定する。点の市区町村・都道府県は、ジオコーダーの逆引きと同じ境界タイル (R2 の `queria-assets` の `boundaries/`) を同じ読み方で読んで出す (`src/boundary.ts`)。応答には出さない (地域コードはジオコーダーの役目)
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
| `main.liquefaction` | 液状化の発生傾向 (250m メッシュ) | 1 次メッシュごとのファイル、250m メッシュコードの順 |
| `main.coverage` | 区域のデータを収録している地域 | 1 ファイル (丸ごと読む) |

- 土砂災害・液状化は指定したときだけ表を読む。浸水は洪水と指定した種類のファイルを読む。`hazard` で分けていないファイルは洪水のために読み、点を含むか判定する前に対象の種類に絞る。収録状況の `coverage` は用途地域にも使う
- Worker は点の 3 次メッシュのコードを出し、そのメッシュのファイルの行グループだけを読んで、点が多角形に入るかを JS で判定する。区域をメッシュで切っておくと、1 行の多角形が小さくなり、点のメッシュの行だけを読めば済む
- PMTiles にしないのは、tippecanoe の作成と R2 へのアップロードを Sync の外で行うことになり、FDL の `refs/heads/main` に従って読む先が切り替わらないため。Parquet なら他の表と同じく、Sync で main が進めば読む先も切り替わる
- メッシュコードの式は `macros/mesh.sql` と `src/mesh.ts` で同じにする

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

- 元は国ごとの表。どちらも 1 書類 1 行で、`disclosed_at` (書類の公表日時) と `superseded_at` (同じ決算期の次の書類の公表日時) を持ち、ID の下 3 桁 (`shard`) ごとのファイルに分けてある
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

## データの読み方

ジオコーダー・法人名寄せと同じく、DuckDB もカタログも使わず、Parquet を Range で読む。データセットは data.queria.io の `datasets/queria/<名前>/` を、data-gateway へのサービスバインディング (`GATEWAY`、entrypoint は `Internal`) で読む。この入口は同じ Cloudflare アカウントの Worker 用で、トークンなしで公開データを読める。R2 のバインディングでデータセットを読まない。

Queria のほかの API の Worker は、この API を service binding (entrypoint は `Internal`) で呼ぶ。`Internal` は API キーを照合しない。呼んだ側が自分の入口でキーを照合して回数を数えているため。service binding は同じ Cloudflare アカウントの Worker からしか呼べない。

- 読むファイルは、FDL のリポジトリの `refs/heads/main` が指すバージョンの `tables.json` から引く。読み方はジオコーダー・法人名寄せと同じく `@queria-io/fdl` に任せ、FDL の形が変わっても `@queria-io/fdl` を上げれば読めるようにする。毎月の Sync で main が進めば、デプロイなしで読む先が切り替わる。問い合わせには覚えているバージョンの一覧ですぐ答え、`refs/heads/main` は応答のあとに裏で読み直す (`@queria-io/fdl` の `openRef`)。読み直しに失敗したら前の一覧を使い続ける
- データセット側で、テーブルをキーで分けて書き、行グループを小さくする。Worker は 1 件の問い合わせで、フッター 1 回と行グループ 1 つだけを読む

| テーブル | ファイルの分け方 | 行グループ | 1 ファイルの行数 |
| --- | --- | --- | --- |
| `area_profile.profile.indicators_by_small_area` | 都道府県コード (`prefecture_code=08/`) | 1,024 行 | 約 4,700 |
| `area_profile.profile.indicators_by_city` | 分けない | 既定 | 約 1,900 (丸ごと読む) |
| `company_profile.profile.companies` | 法人番号の下 3 桁 (`shard=123/`) | 2,048 行 | 約 5,000 |
| `company_profile.profile.financials` | 法人番号の下 3 桁 (`shard=123/`) | 2,048 行 | 数十 (丸ごと読む) |

- 表はまるごと作り直す。削除ファイルと列の改名は `@queria-io/fdl` が読むので正しい行を返すが、削除ファイルがあると読む回数が増える
- 実測 (法人名寄せの逆引き): R2 の Parquet で中央値 約 450 ms。速さはバッチと、Cache API に覚えたフッターの使い回しで出す。キャッシュは測ってから決める

## Worker

- Cloudflare Workers の 1 本 (queria-profile) で、profile.queria.io で受ける。DuckDB もデータベースも使わない
- `/v1/*` は API キーを照合してから処理する (`src/api`)。キーは `Authorization: Bearer` で受け (`key` のクエリは Origin を登録したブラウザ用のキーだけ)、照合と回数の上限は queria.io の照合の Worker (`queria-api-keys`) を service binding (`KEYS`) で呼んで決める。無料のキーは 1 分 300 回・1 日 5 万回、Pro のキーは 1 分 3,000 回。キーなしと無効なキーは 401、止めたキーと登録していない Origin は 403、上限を超えると 429 で、どれもデータを読む前に返す。`KEYS` が無いとき (セルフホスト・`pnpm dev`) は照合しない
- 地点バッチは最初の有効な地点で `point_profile` と `elevation` の索引をそれぞれ 1 回だけ取得し、全地点で共有する。処理中に `main` が進んでも、各データセットの参照バージョンは変わらない。成功した各要素の `source.version` は共通の `point_profile` のバージョンを返す
- バッチの上限は地域・法人が 100 件、地点が一律 50 件。多角形を同時に展開する量を抑えるため、地点は 2 件ずつ処理する。テストの各地点で Worker を起動し直し、最初の `findPoint` の `ReadLog.reads`（Parquet、境界・標高タイルの読み取り。目録と認証は除く）を測った。

  | 地点 | 既定 | 全指定 |
  | --- | --- | --- |
  | つくば | 15 | 20 |
  | 江東 | 16 | 27 |
  | 鎌倉 | 15 | 24 |
  | 福生 | 15 | 27 |

  各地点を初回と同じ回数で見積もると、50 地点で既定は 750〜800 回、全指定は 1,000〜1,350 回になる。実際の回数は地域とキャッシュによって変わる。[Workers Paid の制限](https://developers.cloudflare.com/workers/platform/limits/) はサブリクエストが既定で 10,000 回、そのうち Cache API は 1,000 回。全指定で用途地域・浸水 4 種・土砂災害・液状化を各 1 ファイル開き、フッターが毎回未保存なら、照合と保存で 1 地点 14 回、100 地点で 1,400 回になる。50 地点なら 700 回で、収録状況や標高の一覧、複数ファイルに分かれた地域にも余裕を残せる。
- CORS は全開 (`Access-Control-Allow-Origin: *`)。cookie を読まない
- area_profile・company_profile は別のリポジトリに置く。列・並び・ファイルの分け方はデータセットの `dbt_project.yml` が決めるので、片方を変えるときはもう片方も直す。point_profile はこの API だけが読む索引なので、このリポジトリの直下に置く

## 決めたこと

- パスは `/v1/areas/{code}`・`/v1/companies/{legal_entity_number}`・`/v1/points` の 3 本とバッチ、法人の財務 `/v1/companies/{id}/financials`
- 財務は国 (`country`) で ID の種類を分け、パスは増やさない (UD 12/7)
- 地点の属性は、点を含む区域・メッシュの行を返すだけにする。最寄り駅・避難場所など周りの地点は場所の検索 (places-search) に、地域の統計は `/v1/areas` に置く
- 値ごとに時点と出典を返す
- データセットは分けたまま (引き当て = geocoder・company_resolver、属性 = area_profile・company_profile) にし、ID だけでつなぐ

## 未決

1. **公的なお金の明細** (`/v1/companies/{legal_entity_number}/public-funds`)。件数の多い法人があるので、ページ送りの形を決めてから足す
