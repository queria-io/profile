// 仕様書 (/openapi.json) と、それを人が読める形で出すページ (/docs)。応答の形を変えたら、ここも同じ PR で直す
// (test/openapi.test.ts が、経路と仕様書のパスがそろっていることを確かめる)。指標の名前は src/indicators.ts から作る
import { ITEMS } from "./columns";
import { CROP_COUNTRIES, CROP_IDS, CROP_INCLUDE } from "./crops";
import { COUNTRIES } from "./financials";
import { DEFAULT_LIMIT, MAX_LIMIT, RELATIONS, ROLES } from "./relations";
import * as similar from "./similar";
import { MAX_POINT_BATCH, POINT_GROUPS } from "./point-options";
import { CITY, COMPANY, type Indicator, SMALL } from "./indicators";

/** API のバージョン。1.0.0 より前は互換性を約束しない */
export const API_VERSION = "0.1.0";

/** 地点の属性の使い方の注意。仕様書の全体の説明と /v1/points・/v1/points/batch の説明に書く */
const POINT_NOTE =
  "既定では用途地域・洪水・標高を返します。include で指定した項目は値がない場合も value を null にして返します。区域の範囲は概ねの位置で、不動産の重要事項説明や建築確認申請の根拠には使えません。";

const pointIncludeSchema = {
  type: "string",
  description: `追加する項目をカンマ区切りで指定します（${POINT_GROUPS.join("、")}）。未定義の名前は 400 invalid_request になります。`,
  example: "storm_surge,landslide",
};

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const nullable = (type: string, description?: string) => ({
  type: [type, "null"],
  ...(description ? { description } : {}),
});
const json = (schema: object, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const error = (description: string) => json(ref("Error"), description);
const object = (properties: Record<string, object>, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
});

const inputObject = (properties: Record<string, object>, required?: string[]) => ({
  ...object(properties, required),
  additionalProperties: false,
});

const ERRORS = {
  400: error(
    "入力が不正 (code: invalid_request)。未定義のクエリパラメータや JSON のキー（入れ子を含む）がある場合も、該当する名前を message に返します。同じクエリパラメータを 2 回以上渡した場合も同じです。",
  ),
  401: error(
    "API キーが正しくない (code: invalid_key) か、有効期限が切れている (code: key_expired)",
  ),
  403: error(
    "キーが止められている (code: key_suspended)、キーに登録していない Origin から呼んだ (code: origin_not_allowed)、キーでこの API を許可していない (code: api_not_allowed)",
  ),
  429: error(
    "回数の上限を超えた (code: rate_limited)。無料のキーは 1 分に 300 回・1 日 5 万回、Pro のキーは 1 分に 3,000 回。アカウントの月間枠を使い切ったときは code: quota_exceeded。Retry-After に次に呼べるまでの秒数",
  ),
  500: error("サーバーの問題 (code: internal)"),
};

const indicatorDescriptions: Record<string, string> = {
  area: "面積（m²）",
  census_population: "人口（人）",
  census_population_2020: "2020 年の人口（人）",
  census_households: "世帯数（世帯）",
  census_population_under_15: "15 歳未満の人口（人）",
  census_population_15_64: "15〜64 歳の人口（人）",
  census_population_65_over: "65 歳以上の人口（人）",
  census_population_75_over: "75 歳以上の人口（人）",
  census_aged_65_over_rate: "65 歳以上の人口の割合（%）",
  registry_population: "住民基本台帳の人口（人）",
  registry_households: "住民基本台帳の世帯数（世帯）",
  daytime_population: "昼間人口（人）",
  daytime_population_ratio: "昼夜間人口比率（%）",
  projected_population_2050: "2050 年の推計人口（人）",
  projected_change_rate_2050: "2050 年の推計人口の増減率（%）",
  net_migration: "転入超過数（人）",
  births: "出生数（人）",
  deaths: "死亡数（人）",
  fiscal_capacity_index: "財政力指数（無次元）",
  establishments: "事業所数（か所）",
  employees: "従業者数（人）",
  hospitals: "病院数（施設）",
  hospital_beds: "病床数（床）",
  general_clinics: "一般診療所数（施設）",
  dental_clinics: "歯科診療所数（施設）",
  facility_count: "施設数（件）",
  food_count: "飲食施設数（件）",
  grocery_count: "食料品店数（件）",
  shopping_count: "買い物施設数（件）",
  medical_count: "医療施設数（件）",
  education_count: "教育施設数（件）",
  nearest_station_passenger_count: "最寄り駅の乗降客数（人/日）",
  employee_number: "従業員数（人）",
  average_age: "平均年齢（歳）",
  female_manager_ratio: "女性管理職の割合（%）",
  subsidy_count: "補助金の件数（件）",
  procurement_count: "調達の件数（件）",
  census_population_density: "人口密度（人/km²）",
  census_population_change_rate_5y: "5 年間の人口増減率（%）",
  nearest_station_distance: "最寄り駅までの距離（m）",
  residential_price_median: "住宅地の地価の中央値（円/m²）",
  commercial_price_median: "商業地の地価の中央値（円/m²）",
  capital_stock: "資本金（円）",
  latest_net_sales: "直近の売上高（円）",
  average_annual_salary: "平均年間給与（円）",
  subsidy_total_amount: "補助金の合計額（円）",
  procurement_total_amount: "調達の合計額（円）",
};

const financialUnit = (name: (typeof ITEMS)[number]) => {
  switch (name) {
    case "number_of_employees":
      return "従業員数（人）";
    case "total_issued_shares":
      return "発行済株式数（株）";
    case "basic_eps":
    case "bps":
    case "dividend_per_share":
      return "1 株あたりの金額（日本は円/株、米国は currency の通貨/株）";
    case "operating_margin":
    case "roe":
    case "roa":
    case "equity_ratio":
    case "revenue_growth":
      return "比率（1 は 100%）";
    default:
      return "金額（日本は円、米国は currency の通貨）";
  }
};

const indicators = (list: Indicator[]) =>
  object(
    Object.fromEntries(
      list.map((i) => [
        i.name,
        {
          ...ref(i.percentile ? "ValueWithPercentile" : "Value"),
          description: indicatorDescriptions[i.name],
        },
      ]),
    ),
  );

/** まとめて引く口の数え方 */
const BATCH_COUNT =
  "月の利用量は 1 件を 1 回と数える。1 分あたりの回数の上限は 1 回の呼び出しで 1 回と数える。";

const batch = (
  result: "Area" | "Company" | "Point",
  key: object,
  max: number,
  description: string,
  note?: string,
) => {
  const item = result === "Point" ? "points" : "codes";
  const identifier: Record<string, object> =
    result === "Point" ? { point: {} } : { code: { type: "string" } };
  return {
    post: {
      summary: description,
      description: [note, BATCH_COUNT].filter(Boolean).join(" "),
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: inputObject(
              {
                [item]: { ...key, maxItems: max },
                ...(item === "points" && { include: pointIncludeSchema }),
              },
              [item],
            ),
          },
        },
      },
      responses: {
        200: json(
          object({
            results: {
              type: "array",
              items: {
                oneOf: [
                  result === "Point" ? ref(result) : { allOf: [ref(result), object(identifier)] },
                  object({
                    ...identifier,
                    error: object({ code: { type: "string" }, message: { type: "string" } }),
                  }),
                ],
              },
            },
          }),
          "入力の順の配列。見つからないキーは error を持つ要素になる",
        ),
        ...ERRORS,
      },
    },
  };
};

const pathParam = (name: string, description: string) => ({
  name,
  in: "path",
  required: true,
  description,
  schema: { type: "string" },
});

const coordinate = (name: string, description: string, max: number) => ({
  name,
  in: "query",
  required: true,
  description,
  schema: { type: "number", minimum: -max, maximum: max },
});

const item = (value: object) =>
  object({
    value,
    covered: nullable(
      "boolean",
      "true はデータの範囲内、false は範囲外 (収録していない地域)、null は判定できない",
    ),
    as_of: nullable(
      "string",
      "時点 (年度)。点を含む区域があればその区域のデータの年度、区域の外なら収録している地域のデータの年度。収録していない・判定できないとき (covered が false か null) と、元のテーブルに時点が無いとき (液状化) は null",
    ),
    source: { type: "string", description: "元のテーブル (<dataset>.<schema>.<table>)" },
  });

const depthFields = {
  depth_label: nullable("string", "浸水深の区分"),
  depth_min: nullable("number", "浸水深の下限（m）"),
  depth_max: nullable("number", "浸水深の上限（m）"),
};
const depth = object(depthFields);
const flood = object({
  ...depthFields,
  rivers: { type: "array", items: object({ river_name: nullable("string"), ...depthFields }) },
});

const areaRef = object({
  code: { type: "string" },
  level: { type: "string", enum: ["city", "ward", "town_village", "small_area"] },
  name: { type: "string" },
  local_government_code: nullable("string"),
  prefecture_code: { type: "string" },
  parent_code: nullable("string"),
});

/** country に JP のほかを指定したときの地域 */
const worldAreaRef = object({
  code: {
    type: "string",
    description:
      "米国は block group の FIPS コード (12 桁)、英国は LSOA のコード (英字 1 つと数字 8 桁)",
  },
  level: { type: "string", enum: Object.values(similar.WORLD_LEVELS) },
  name: {
    type: "string",
    description:
      "英語の名前。米国は市や町と州で、市や町の外の地域は郡と州。英国は自治体と、イングランドの地方か Wales。同じ市や自治体の地域は同じ名前になる",
  },
  country: { type: "string", enum: Object.keys(similar.WORLD_LEVELS) },
  latitude: { type: "number", description: "地域の中の点の緯度" },
  longitude: { type: "number", description: "地域の中の点の経度" },
});

const spec = {
  openapi: "3.1.0",
  info: {
    title: "Queria Profile API",
    version: API_VERSION,
    description:
      "ID を渡すと、そのエンティティ (地域・会社・野菜) の数字とつながりを返す API です。地域コードなら人口や事業所などの指標と似た町丁目、法人番号なら指標・財務・出資の関係、野菜の ID なら収穫量・物価・輸入量と産地を返します。座標を渡すと、既定で用途地域・洪水・標高を返します。値ごとに時点 (as_of) と元のテーブル (source) を付けます。API キーを Authorization: Bearer で渡してください (key のクエリは Origin を登録したブラウザ用のキーだけ)。キーは queria.io の設定 (https://queria.io/settings/developer-keys) でログインして発行します。無料のキーで結果を公開するときは source.attribution を一緒に表示してください。地点の属性の区域の範囲は概ねの位置で、不動産の重要事項説明や建築確認申請の根拠には使えません。",
  },
  servers: [{ url: "https://profile.queria.io" }],
  paths: {
    "/v1/areas/{code}": {
      get: {
        summary: "地域の指標",
        parameters: [
          pathParam(
            "code",
            "市区町村コード (5 桁)・全国地方公共団体コード (6 桁)・小地域コード (9 桁・11 桁)",
          ),
        ],
        responses: {
          200: json(ref("Area"), "地域と指標"),
          404: error("地域が無い (code: not_found)"),
          ...ERRORS,
        },
      },
    },
    "/v1/areas/batch": batch(
      "Area",
      { type: "array", items: { type: "string" } },
      100,
      "地域の指標 (100 件まで)",
    ),
    "/v1/companies/{legal_entity_number}": {
      get: {
        summary: "法人の指標",
        parameters: [pathParam("legal_entity_number", "法人番号 (13 桁)")],
        responses: {
          200: json(ref("Company"), "法人と指標"),
          404: error("法人が無い (code: not_found)"),
          ...ERRORS,
        },
      },
    },
    "/v1/companies/{id}/financials": {
      get: {
        summary: "法人の財務 (ある時点で公表済みだった決算)",
        description:
          "年次の開示書類 (日本は有価証券報告書と訂正有価証券報告書、米国は 10-K・20-F・40-F とその訂正) の財務の値を決算期ごとに返します。as_of を渡すと、その時点で公表済みだった書類の値を返し、後の訂正を混ぜません。手元の時系列と組み合わせるときに、その時点では知り得なかった値を使わずに済みます。値はデータセットの行のままです (JP は company_profile.profile.financials、US は us_filings.filings.company_financial_history)。その国の表に無い項目は null。金額は開示書類の通貨のままで、円に換算しません。通貨は決算期ごとの currency で示します",
        parameters: [
          pathParam(
            "id",
            "会社の ID。country が JP (既定) なら法人番号 (13 桁)、US なら CIK (10 桁まで、先頭の 0 は省ける)",
          ),
          {
            name: "country",
            in: "query",
            required: false,
            description: "会社の国 (ISO 3166-1 の 2 文字)。ID の種類は国で決まる。省くと JP",
            schema: { type: "string", enum: Object.keys(COUNTRIES), default: "JP" },
          },
          {
            name: "as_of",
            in: "query",
            required: false,
            description:
              "この時点で公表済みだった書類の値を返す。日付 (2025-06-30) はその国の時間 (JP は日本時間、US は UTC) でその日の終わり、日時はタイムゾーンを付ける (2025-06-30T15:00:00+09:00)。省くと各決算期の最新の書類",
            schema: { type: "string" },
          },
        ],
        responses: {
          200: json(ref("Financials"), "決算期の古い順の財務"),
          404: error("その会社の財務が無い (code: not_found)"),
          ...ERRORS,
        },
      },
    },
    "/v1/companies/{legal_entity_number}/relations": {
      get: {
        summary: "法人の出資の関係 (親会社・子会社・関連会社・大株主)",
        description:
          "その法人に出資している会社と、その法人が出資している会社を返します。有価証券報告書の「大株主の状況」と「関係会社の状況」の最新の年度から作った company_profile.profile.company_relations の行のままです。同じ 2 社の関係は 1 行にまとまっています。返すのは 1 段だけで、2 段先は返ってきた法人番号で呼び直します。相手の法人番号は書類に書かれた名前を商号と照合して付けたもので、付かない相手 (外国の子会社など) は id が null です。日本の法人だけです",
        parameters: [
          pathParam("legal_entity_number", "法人番号 (13 桁)"),
          {
            name: "role",
            in: "query",
            required: false,
            description:
              "相手の会社の立場。holder は相手がこの法人に出資している、investee はこの法人が相手に出資している。省くと両方",
            schema: { type: "string", enum: ROLES },
          },
          {
            name: "relation",
            in: "query",
            required: false,
            description:
              "関係の種類をカンマで区切る。subsidiary は親会社と子会社、affiliate は持分法適用会社とその他の関係会社、shareholder は大株主の一覧にだけ出てくる相手。省くとすべて",
            schema: { type: "string" },
            example: "subsidiary,affiliate",
          },
          {
            name: "min_ratio",
            in: "query",
            required: false,
            description: "ratio がこの値以上の行だけを返す (0〜1)。ratio が null の行は返さない",
            schema: { type: "number", minimum: 0, maximum: 1 },
          },
          {
            name: "include_trust_accounts",
            in: "query",
            required: false,
            description:
              "true で信託口の行も返す。信託口は信託銀行が名義人の株式で、実際の出資者ではない",
            schema: { type: "boolean", default: false },
          },
          {
            name: "limit",
            in: "query",
            required: false,
            description: "返す行数。絞り込んだ後の行数は total に入る",
            schema: { type: "integer", minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT },
          },
        ],
        responses: {
          200: json(ref("Relations"), "関係の強い順、割合の大きい順の関係"),
          404: error("その法人の関係が無い (code: not_found)"),
          ...ERRORS,
        },
      },
    },
    "/v1/crops/{id}/{country}": {
      get: {
        summary: "野菜の収穫量・物価・輸入量と産地",
        description:
          "野菜 1 つの、国 1 つでの数字を返します。indicators は全国の収穫量・消費者物価指数・輸入量の最新の値、prefectures は収穫量が公表された都道府県を多い順に並べたものです。推移や内訳は include で指定します。統計ごとに品目の範囲が少し違います。値は e_stat の表のままで、順位と割合は計算しません。今ある国は日本 (jp) だけです",
        parameters: [
          {
            ...pathParam("id", `野菜の ID。${CROP_IDS.join("・")}`),
            schema: { type: "string", enum: CROP_IDS, example: "cabbages" },
          },
          {
            ...pathParam("country", "国 (ISO 3166-1 の 2 文字の小文字)"),
            schema: { type: "string", enum: CROP_COUNTRIES },
          },
          {
            name: "include",
            in: "query",
            required: false,
            description: `追加する項目をカンマで区切る (${CROP_INCLUDE.join("、")})。harvest_history は全国の収穫量の推移、seasons は出回る季節ごとの収穫量、consumer_prices は消費者物価指数の月ごとの推移、cities は都市ごとの小売価格・購入量・支出、imports は輸入量の推移と輸入元。未定義の名前は 400 invalid_request`,
            schema: { type: "string", example: "harvest_history,imports" },
          },
        ],
        responses: {
          200: json(ref("Crop"), "野菜の数字と産地"),
          404: error("野菜が無い (code: not_found)"),
          ...ERRORS,
        },
      },
    },
    "/v1/areas/{code}/similar": {
      get: {
        summary: "似た町丁目",
        description:
          "町丁目を 1 つ渡すと、指標の組が近い町丁目を全国から近い順に返します。比べる指標は 11 個 (人口密度、15 歳未満・65 歳以上・75 歳以上の割合、1 世帯あたりの人数、人口あたりの飲食店・食料品店・そのほかの小売店・医療と福祉・教育の施設の数、最寄り駅までの距離) で、重みは同じです。by を指定すると、住む人・店・交通や学校のうち 1 つの切り口の指標だけで比べます。対象は、国勢調査の人口が 50 人以上で、年齢別の人口が秘匿されておらず、10 km 以内に駅がある町丁目です。対象外の町丁目を渡すと results は空の配列です。country=US を指定すると、米国の地域 (国勢調査の block group、約 24 万)、country=GB を指定すると、イングランドとウェールズの地域 (国勢調査の LSOA、約 3.6 万) から探します。指標の値は /v1/areas/batch に results の code を渡して取ります",
        parameters: [
          pathParam("code", "小地域コード (9 桁・11 桁)"),
          {
            name: "by",
            in: "query",
            required: false,
            description:
              "比べる切り口。people は住む人 (15 歳未満・65 歳以上・75 歳以上の割合、1 世帯あたりの人数)、shops は店のにぎわい (人口密度、人口あたりの飲食店・食料品店・そのほかの小売店の数)、access は人口密度と、人口あたりの教育の施設の数、最寄り駅までの距離。指定しないと 11 個の指標すべてで比べます。切り口が違う distance どうしは比べられません。shops に店の無い町丁目を渡すと、同じく店が無く、人口密度の近い町丁目を返します",
            schema: { type: "string", enum: similar.BY },
          },
          {
            name: "country",
            in: "query",
            required: false,
            description:
              "探す国。ISO 3166-1 の 2 文字で、大文字と小文字を区別しません。US と GB では、どの国も同じ数え方をした 10 個の指標 (医療と福祉の施設を除く) で比べ、10 km 以内に駅が無い町丁目も渡せます。GB はイングランドとウェールズだけで、スコットランドと北アイルランドは含みません。国が違う distance どうしは比べられません",
            schema: { type: "string", enum: [...similar.COUNTRIES], default: "JP" },
          },
          {
            name: "limit",
            in: "query",
            required: false,
            description: "返す件数",
            schema: {
              type: "integer",
              minimum: 1,
              maximum: similar.MAX_LIMIT,
              default: similar.DEFAULT_LIMIT,
            },
          },
        ],
        responses: {
          200: json(ref("SimilarAreas"), "近い順の町丁目か、country の国の地域"),
          404: error("地域が無い (code: not_found)"),
          ...ERRORS,
        },
      },
    },
    "/v1/companies/batch": batch(
      "Company",
      { type: "array", items: { type: "string" } },
      100,
      "法人の指標 (100 件まで)",
    ),
    "/v1/points": {
      get: {
        summary: "地点の属性",
        description: POINT_NOTE,
        parameters: [
          coordinate("latitude", "緯度", 90),
          coordinate("longitude", "経度", 180),
          { name: "include", in: "query", schema: pointIncludeSchema },
        ],
        responses: { 200: json(ref("Point"), "地点の属性"), ...ERRORS },
      },
    },
    "/v1/points/batch": batch(
      "Point",
      {
        type: "array",
        items: inputObject({ latitude: { type: "number" }, longitude: { type: "number" } }),
      },
      MAX_POINT_BATCH,
      `地点の属性 (${MAX_POINT_BATCH} 件まで)`,
      `include は JSON のトップレベルで全地点に共通です。上限は指定にかかわらず ${MAX_POINT_BATCH} 地点です。テストの 4 地点でキャッシュがないときの読み取りは 1 地点あたり既定で 15〜16 回、全指定で 20〜27 回でした。全指定で 1 地点 7 ファイルのフッターを毎回照合・保存すると ${MAX_POINT_BATCH} 地点で ${MAX_POINT_BATCH * 7 * 2} 回となり、Workers Paid の Cache API 上限（1 リクエスト 1,000 回）に余裕を残せます。${POINT_NOTE}`,
    ),
  },
  security: [{ ApiKeyBearer: [] }, { ApiKeyQuery: [] }],
  components: {
    securitySchemes: {
      ApiKeyQuery: { type: "apiKey", in: "query", name: "key" },
      ApiKeyBearer: { type: "http", scheme: "bearer" },
    },
    schemas: {
      Error: object({
        error: object({
          code: {
            type: "string",
            enum: [
              "invalid_request",
              "invalid_key",
              "key_expired",
              "key_suspended",
              "api_not_allowed",
              "origin_not_allowed",
              "not_found",
              "method_not_allowed",
              "rate_limited",
              "quota_exceeded",
              "internal",
            ],
          },
          message: { type: "string" },
        }),
      }),
      Source: object({
        dataset: { type: "string", description: "読んだデータセット (所有者/名前)" },
        version: { type: "string", description: "読んだデータセットのバージョン" },
        attribution: {
          type: "string",
          description: "出典の表示 (複数は「 / 」でつなぐ)。結果を公開するときは一緒に表示する",
        },
      }),
      Value: object({
        value: {},
        as_of: nullable("string", "時点"),
        source: { type: "string", description: "元のテーブル (<dataset>.<schema>.<table>)" },
      }),
      ValueWithPercentile: object({
        value: {},
        as_of: nullable("string", "時点"),
        source: { type: "string", description: "元のテーブル (<dataset>.<schema>.<table>)" },
        percentile: {
          ...object({
            national: nullable("number", "全国の小地域の中"),
            prefecture: nullable("number", "同じ都道府県の小地域の中"),
            city: nullable("number", "同じ市区町村 (政令指定都市は区) の小地域の中"),
          }),
          description:
            "パーセンタイル (0〜100、小数 1 桁)。この小地域以外の値のある小地域のうち、値がこの小地域より小さいものの割合。同じ値は同じパーセンタイル。値が null のときと、比較する小地域が無いときは null。最寄り駅までの距離は、10 km 以内に駅の無い小地域 (値が null) もどの駅よりも遠い小地域として比較の対象に含める",
        },
      }),
      Area: object({
        area: areaRef,
        indicators: {
          oneOf: [indicators(CITY), indicators(SMALL)],
          description: "市区町村と小地域で指標が違う",
        },
        source: ref("Source"),
      }),
      Company: object({
        company: object({
          legal_entity_number: { type: "string" },
          name: { type: "string" },
          kind: nullable("string"),
          prefecture_code: nullable("string"),
          city_code: nullable("string"),
          local_government_code: nullable("string"),
          city_name: nullable("string"),
          assignment_date: nullable("string"),
        }),
        indicators: indicators(COMPANY),
        source: ref("Source"),
      }),
      Financials: object({
        company: object({
          id: { type: "string" },
          country: { type: "string" },
          name: { type: "string", description: "as_of までに公表された最後の書類の提出者名" },
        }),
        as_of: nullable("string", "受けた as_of をその国の時間で書いたもの。省いたときは null"),
        periods: {
          type: "array",
          items: object({
            fiscal_year: nullable("integer", "決算期末の年"),
            period_start: nullable("string"),
            period_end: { type: "string" },
            disclosed_at: {
              type: "string",
              description:
                "書類が公表された日時 (JP は EDINET の提出日時で日本時間、US は SEC の受付日時で UTC)",
            },
            is_amendment: { type: "boolean", description: "訂正報告書の値か" },
            accounting_standard: nullable("string"),
            is_consolidated: nullable("boolean", "連結の値か (US は null)"),
            currency: nullable("string", "金額の通貨 (JPY・USD など)"),
            values: object(
              Object.fromEntries(ITEMS.map((k) => [k, nullable("number", financialUnit(k))])),
            ),
            document: object({
              id: {
                type: "string",
                description: "書類の ID (JP は EDINET の書類管理番号、US は受付番号)",
              },
              url: nullable("string"),
            }),
          }),
        },
        source: ref("Source"),
      }),
      SimilarAreas: object({
        area: areaRef,
        results: {
          type: "array",
          items: object({
            area: { anyOf: [areaRef, worldAreaRef] },
            distance: {
              type: "number",
              description:
                "指標のベクトルどうしの直線距離。0 以上で、小さいほど近い。同じバージョン・同じ by・同じ country の中で大小を比べるための値。by も country も指定しないとき、一番近い町丁目までの距離は 9 割の町丁目で 1.04 以下で、2 を超える相手は指標の組が遠い",
            },
          }),
        },
        source: ref("Source"),
      }),
      Crop: object(
        {
          crop: object({
            id: { type: "string" },
            country: { type: "string", description: "ISO 3166-1 の 2 文字" },
            name: { type: "string", description: "作物統計の品目の名前" },
            name_en: { type: "string" },
            other_names: { type: "array", items: { type: "string" } },
            agrovoc_id: nullable("string", "FAO の農業の用語集 AGROVOC の ID"),
          }),
          indicators: object({
            harvest: { ...ref("Value"), description: "全国の収穫量（t）" },
            consumer_price_index: {
              ...ref("Value"),
              description: "全国の消費者物価指数（基準の年の平均が 100）。as_of は年月",
            },
            import_quantity: {
              ...ref("Value"),
              description: "12 か月そろった最新の年の輸入量（t）。生鮮と冷蔵だけ",
            },
          }),
          prefectures: {
            type: "array",
            description: "indicators.harvest と同じ年の収穫量が公表された都道府県。多い順",
            items: object({
              prefecture_code: { type: "string" },
              harvest: { type: "number", description: "収穫量（t）" },
            }),
          },
          harvest_history: {
            type: "array",
            items: object({
              year: { type: "integer" },
              harvest: nullable("number", "全国の収穫量（t）"),
            }),
          },
          seasons: {
            type: ["array", "null"],
            description: "indicators.harvest と同じ年の、統計の季節の区分ごとの収穫量",
            items: object({
              season: { type: "string" },
              prefecture_code: nullable("string", "null は全国"),
              harvest: { type: "number", description: "収穫量（t）" },
            }),
          },
          consumer_prices: {
            type: ["array", "null"],
            items: object({
              month: { type: "string", description: "年月 (2026-10)" },
              index: { type: "number", description: "全国の消費者物価指数" },
            }),
          },
          cities: {
            type: ["array", "null"],
            items: object({
              measure: {
                type: "string",
                enum: ["price", "quantity", "expenditure"],
                description:
                  "price は小売物価統計の 1 年の平均価格（円）、quantity と expenditure は家計調査の 2 人以上の 1 世帯あたり 1 年の購入量（g）と支出（円）",
              },
              area_code: { type: "string", description: "市区町村コード (5 桁)。00000 は全国" },
              area_name: { type: "string" },
              year: { type: "integer" },
              value: { type: "number" },
            }),
          },
          imports: {
            ...object({
              item_name: nullable("string", "貿易統計での品目の呼び名"),
              history: {
                type: "array",
                items: object({
                  year: { type: "integer" },
                  last_month: { type: "integer", description: "値に入っている最後の月" },
                  quantity: { type: "number", description: "輸入量（t）" },
                }),
              },
              countries_year: nullable("integer", "countries の年"),
              countries: {
                type: "array",
                description: "輸入量の多い 5 つまでの国と地域",
                items: object({
                  trade_country_code: { type: "string", description: "貿易統計の国の番号" },
                  name: { type: "string" },
                  quantity: { type: "number", description: "輸入量（t）" },
                }),
              },
            }),
            type: ["object", "null"],
          },
          source: ref("Source"),
        },
        ["crop", "indicators", "prefectures", "source"],
      ),
      Relations: object({
        company: object({ id: { type: "string" }, name: { type: "string" } }),
        total: { type: "integer", description: "絞り込んだ後の行数 (limit で切る前)" },
        relations: {
          type: "array",
          items: object({
            role: { type: "string", enum: ROLES, description: "相手の会社の立場" },
            company: object({
              id: nullable("string", "相手の法人番号。照合できなかった相手は null"),
              name: {
                type: "string",
                description: "法人番号があれば現在の商号、無ければ書類に書かれた名称",
              },
            }),
            relation: { type: "string", enum: RELATIONS },
            category: nullable("string", "「関係会社の状況」に書かれた区分。大株主だけの行は null"),
            ratio: nullable("number", "議決権の割合と持株比率の大きいほう (0〜1)"),
            voting_rights_ratio: nullable("number", "「関係会社の状況」の議決権の割合 (0〜1)"),
            shareholding_ratio: nullable("number", "「大株主の状況」の持株比率 (0〜1)"),
            is_trust_account: { type: "boolean", description: "信託口の大株主か" },
            match_method: nullable(
              "string",
              "相手の法人番号の照合の方法。name は同じ商号の現存法人が 1 つだけ、name_and_city は同じ商号の法人のうち書類の住所の市区町村に本店のある法人が 1 つだけ",
            ),
            as_of: nullable("string", "関係が書かれた書類の決算期末"),
            documents: object({
              holder: nullable("string", "出資する側の書類 (EDINET の書類管理番号)"),
              investee: nullable("string", "出資される側の書類 (EDINET の書類管理番号)"),
            }),
          }),
        },
        source: ref("Source"),
      }),
      Point: object(
        {
          point: object({ latitude: { type: "number" }, longitude: { type: "number" } }),
          use_district: item({
            oneOf: [
              { type: "null" },
              object({
                use_district: { type: "string" },
                use_district_code: { type: "integer" },
                floor_area_ratio: nullable("number", "容積率（%）"),
                building_coverage_ratio: nullable("number", "建ぺい率（%）"),
              }),
            ],
          }),
          inundation: object(
            {
              flood: item({ oneOf: [{ type: "null" }, flood] }),
              pluvial_flood: item({ oneOf: [{ type: "null" }, depth] }),
              storm_surge: item({ oneOf: [{ type: "null" }, depth] }),
              tsunami: item({ oneOf: [{ type: "null" }, depth] }),
              flood_duration: item({
                oneOf: [
                  { type: "null" },
                  object({
                    duration_label: nullable("string", "浸水継続時間の区分。元のデータの表記"),
                    duration_rank: nullable("integer", "区分の番号 (1〜7)。大きいほど長い"),
                    rivers: {
                      type: "array",
                      description: "河川ごとの最も長い区分。長い順",
                      items: { type: "object" },
                    },
                  }),
                ],
              }),
            },
            ["flood"],
          ),
          flood_collapse: item({
            oneOf: [
              { type: "null" },
              object({
                zones: {
                  type: "array",
                  description:
                    "点を含む家屋倒壊等氾濫想定区域。river_name と hazard_class (1=氾濫流、2=河岸侵食)・hazard_label",
                  items: { type: "object" },
                },
              }),
            ],
          }),
          landslide: item({ type: ["array", "null"], items: { type: "object" } }),
          liquefaction: item({ oneOf: [{ type: "null" }, { type: "object" }] }),
          elevation: item({
            oneOf: [
              { type: "null" },
              object({
                elevation: {
                  type: "number",
                  description:
                    "標高（m）。国土地理院の標高タイル (DEM10B) から、点を含む約 10 m の画素の値を補間せずに返す",
                },
              }),
            ],
          }),
          terrain: item({
            oneOf: [
              { type: "null" },
              object({
                slope: {
                  type: "number",
                  description:
                    "傾斜（度、0.5 度刻み）。点を含む約 10 m の画素と周り 8 画素の標高から計算した値",
                },
                relative_height: {
                  type: "number",
                  description:
                    "比高（m）。点を含む画素の標高から、半径約 250 m の画素の標高の平均を引いた値。負なら周りより低い",
                },
              }),
            ],
          }),
          source: ref("Source"),
        },
        ["point", "use_district", "inundation", "elevation", "source"],
      ),
    },
  },
};

/** エンティティの種類。パスの資源の名前で決まり、仕様書を読む画面が見出しに使う */
const TAGS = { areas: "地域", points: "地点", companies: "会社", crops: "野菜" };
const isResource = (name: string): name is keyof typeof TAGS => Object.hasOwn(TAGS, name);

const tagOf = (path: string) => {
  const name = path.split("/")[2] ?? "";
  if (!isResource(name)) throw new Error(`No tag for ${path}`);
  return TAGS[name];
};

export const openapi = {
  ...spec,
  tags: Object.values(TAGS).map((name) => ({ name })),
  paths: Object.fromEntries(
    Object.entries(spec.paths).map(([path, methods]) => [
      path,
      Object.fromEntries(
        Object.entries(methods).map(([method, operation]) => [
          method,
          { tags: [tagOf(path)], ...operation },
        ]),
      ),
    ]),
  ),
};

export const DOCS_HTML = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Queria Profile API</title>
</head>
<body>
<script id="api-reference" data-url="/openapi.json"></script>
<script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.74.0"></script>
</body>
</html>`;
