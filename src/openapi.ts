// 仕様書 (/openapi.json) と、それを人が読める形で出すページ (/docs)。応答の形を変えたら、ここも同じ PR で直す
// (test/openapi.test.ts が、経路と仕様書のパスがそろっていることを確かめる)。指標の名前は src/indicators.ts から作る
import { COUNTRIES, ITEMS } from "./financials";
import { CITY, COMPANY, type Indicator, SMALL } from "./indicators";

/** API のバージョン。1.0.0 より前は互換性を約束しない */
export const API_VERSION = "0.1.0";

/** 地点の属性の使い方の注意。仕様書の全体の説明と /v1/points・/v1/points/batch の説明に書く */
const POINT_NOTE =
  "区域の範囲は概ねの位置で、不動産の重要事項説明や建築確認申請の根拠には使えません。";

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

const ERRORS = {
  400: error("入力が不正 (code: invalid_request)。どの項目が悪いかは message に書く"),
  401: error("API キーが正しくない (code: invalid_key)"),
  403: error(
    "キーが止められている (code: key_suspended) か、キーに登録していない Origin から呼んだ (code: origin_not_allowed)",
  ),
  429: error(
    "回数の上限を超えた (code: rate_limited)。無料のキーは 1 分に 300 回・1 日 5 万回、Pro のキーは 1 分に 3,000 回",
  ),
  500: error("サーバーの問題 (code: internal)"),
};

const indicators = (list: Indicator[]) =>
  object(
    Object.fromEntries(
      list.map((i) => [i.name, ref(i.percentile ? "ValueWithPercentile" : "Value")]),
    ),
  );

const batch = (item: string, key: object, max: number, description: string, note?: string) => ({
  post: {
    summary: description,
    ...(note ? { description: note } : {}),
    requestBody: {
      required: true,
      content: { "application/json": { schema: object({ [item]: { ...key, maxItems: max } }) } },
    },
    responses: {
      200: json(
        object({ results: { type: "array", items: { type: "object" } } }),
        "入力の順の配列。見つからないキーは error を持つ要素になる",
      ),
      ...ERRORS,
    },
  },
});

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

const depth = object({
  depth_label: nullable("string"),
  depth_min_m: nullable("number"),
  depth_max_m: nullable("number"),
});

export const openapi = {
  openapi: "3.1.0",
  info: {
    title: "Queria Profile API",
    version: API_VERSION,
    description:
      "地域コードか法人番号を渡すと、その地域・法人のよく使う指標を返します。座標を渡すと、その地点の用途地域・浸水想定区域・土砂災害警戒区域・液状化の傾向を返します。値ごとに時点 (as_of) と元のテーブル (source) を付けます。API キーを Authorization: Bearer で渡してください (key のクエリは Origin を登録したブラウザ用のキーだけ)。キーは queria.io の設定 (https://queria.io/settings/developer-keys) でログインして発行します。無料のキーで結果を公開するときは source.attribution を一緒に表示してください。地点の属性の区域の範囲は概ねの位置で、不動産の重要事項説明や建築確認申請の根拠には使えません。",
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
      "codes",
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
          "年次の開示書類 (日本は有価証券報告書と訂正有価証券報告書、米国は 10-K・20-F・40-F とその訂正) の財務の値を決算期ごとに返します。as_of を渡すと、その時点で公表済みだった書類の値を返し、後の訂正を混ぜません。手元の時系列と組み合わせるときに、その時点では知り得なかった値を使わずに済みます。値はデータセットの行のままです (JP は company_profile.profile.financials、US は us_filings.filings.company_financial_history)。その国の表に無い項目は null",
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
    "/v1/companies/batch": batch(
      "codes",
      { type: "array", items: { type: "string" } },
      100,
      "法人の指標 (100 件まで)",
    ),
    "/v1/points": {
      get: {
        summary: "地点の属性",
        description: POINT_NOTE,
        parameters: [coordinate("latitude", "緯度", 90), coordinate("longitude", "経度", 180)],
        responses: { 200: json(ref("Point"), "地点の属性"), ...ERRORS },
      },
    },
    "/v1/points/batch": batch(
      "points",
      {
        type: "array",
        items: object({ latitude: { type: "number" }, longitude: { type: "number" } }),
      },
      20,
      "地点の属性 (20 件まで。1 地点でデータを 10 回ほど読むので、地域・法人の 100 件より少ない)",
      POINT_NOTE,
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
              "key_suspended",
              "origin_not_allowed",
              "not_found",
              "method_not_allowed",
              "rate_limited",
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
        area: object({
          code: { type: "string" },
          level: { type: "string", enum: ["city", "ward", "town_village", "small_area"] },
          name: { type: "string" },
          local_government_code: nullable("string"),
          prefecture_code: { type: "string" },
          parent_code: nullable("string"),
        }),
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
            values: object(Object.fromEntries(ITEMS.map((k) => [k, nullable("number")]))),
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
      Point: object({
        point: object({ latitude: { type: "number" }, longitude: { type: "number" } }),
        use_district: item({
          oneOf: [
            { type: "null" },
            object({
              use_district: { type: "string" },
              use_district_code: { type: "integer" },
              floor_area_ratio: nullable("number"),
              building_coverage_ratio: nullable("number"),
            }),
          ],
        }),
        inundation: object({
          flood: item({ oneOf: [{ type: "null" }, depth] }),
          pluvial_flood: item({ oneOf: [{ type: "null" }, depth] }),
          storm_surge: item({ oneOf: [{ type: "null" }, depth] }),
          tsunami: item({ oneOf: [{ type: "null" }, depth] }),
        }),
        landslide: item({ type: "array", items: { type: "object" } }),
        liquefaction: item({ oneOf: [{ type: "null" }, { type: "object" }] }),
        elevation: item({
          oneOf: [
            { type: "null" },
            object({
              elevation_m: {
                type: "number",
                description:
                  "点を含む約 10m の画素の標高 (m)。国土地理院の標高タイル (DEM10B) の値を補間せずに返す",
              },
            }),
          ],
        }),
        source: ref("Source"),
      }),
    },
  },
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
