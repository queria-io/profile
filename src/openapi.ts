// 仕様書 (/openapi.json) と、それを人が読める形で出すページ (/docs)。応答の形を変えたら、ここも同じ PR で直す
// (test/openapi.test.ts が、経路と仕様書のパスがそろっていることを確かめる)。指標の名前は src/indicators.ts から作る
import { CITY, COMPANY, type Indicator, SMALL } from "./indicators";

/** API のバージョン。1.0.0 より前は互換性を約束しない */
export const API_VERSION = "0.1.0";

/** 地点の属性の使い方の注意。仕様書の全体の説明と /v1/points・/v1/points/batch の説明に書く */
const POINT_NOTE =
  "区域の範囲は概ねの位置で、不動産の重要事項説明や建築確認申請の根拠には使えません。";

const STATS_NOTE =
  "人口と世帯は令和2年国勢調査の 250m メッシュを範囲が重なる面積の割合で按分して合計する (メッシュの中では人が一様に住んでいると仮定する)。施設は範囲に入る店舗・施設の件数。円は球面上で中心から 64 方位に半径だけ進んだ点を結んだ多角形。到達圏 (routes.queria.io/v1/isochrone) の stats と同じ計算。";
const STATS_PARAM =
  "カンマ区切り。既定は census。census: 人口・男女・年齢区分・世帯の人員と種類。facilities: 施設の件数。meshes: 重なる 250m メッシュごとの割合と値";
/** 範囲の統計の応答。中身は properties.stats の census・facilities・meshes */
const STATS_FEATURE = {
  type: "object",
  properties: {
    type: { const: "Feature" },
    geometry: { type: "object", description: "数えた範囲 (MultiPolygon)" },
    properties: {
      type: "object",
      properties: {
        center: { type: "object", description: "円のときだけ。中心" },
        radius_m: { type: "number", description: "円のときだけ。半径 (m)" },
        stats: {
          type: "object",
          description:
            "census は人口・世帯の合計と meshes (値のあるメッシュの数)、facilities は施設の件数、meshes はメッシュごとの割合と値",
        },
      },
    },
    source: { type: "object", description: "読んだデータセット・バージョン・出典の表示" },
  },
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
const geojson = (schema: object, description: string) => ({
  description,
  content: { "application/geo+json": { schema } },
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
    "回数の上限を超えた (code: rate_limited)。無料のキーは 1 分に 300 回・1 日 5 万回、Pro のキーは 1 分に 3,000 回、キーなしは IP アドレスごとに 1 分に 10 回・1 日 100 回",
  ),
  500: error("サーバーの問題 (code: internal)"),
};

const STATS_ERRORS = {
  ...ERRORS,
  502: error("250m メッシュの表を読めない (code: internal)"),
};

const indicators = (list: Indicator[]) =>
  object(Object.fromEntries(list.map((i) => [i.name, ref("Value")])));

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

const range = (name: string, description: string, minimum: number, maximum: number) => ({
  name,
  in: "query",
  required: true,
  description,
  schema: { type: "number", minimum, maximum },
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
      "地域コードか法人番号を渡すと、その地域・法人のよく使う指標を返します。座標を渡すと、その地点の用途地域・浸水想定区域・土砂災害警戒区域・液状化の傾向を返します。円や多角形を渡すと、その中の人口・世帯・施設を返します。値ごとに時点 (as_of) と元のテーブル (source) を付けます。API キーを key のクエリか Authorization: Bearer で渡してください。キーは queria.io の設定 (https://queria.io/settings/developer-keys) でログインして発行します。ブラウザから呼ぶときは、呼び出し元の Origin をキーに登録します。無料のキーで結果を公開するときは source.attribution を一緒に表示してください。地点の属性の区域の範囲は概ねの位置で、不動産の重要事項説明や建築確認申請の根拠には使えません。",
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
    "/v1/companies/{corporate_number}": {
      get: {
        summary: "法人の指標",
        parameters: [pathParam("corporate_number", "法人番号 (13 桁)")],
        responses: {
          200: json(ref("Company"), "法人と指標"),
          404: error("法人が無い (code: not_found)"),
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
        parameters: [coordinate("lat", "緯度", 90), coordinate("lng", "経度", 180)],
        responses: { 200: json(ref("Point"), "地点の属性"), ...ERRORS },
      },
    },
    "/v1/stats": {
      get: {
        summary: "円の中の人口・世帯・施設",
        description: STATS_NOTE,
        parameters: [
          range("lng", "円の中心の経度 (122〜154)", 122, 154),
          range("lat", "円の中心の緯度 (20〜46)", 20, 46),
          {
            name: "radius_m",
            in: "query",
            required: true,
            description: "円の半径 (m)。10,000 まで",
            schema: { type: "number", exclusiveMinimum: 0, maximum: 10000, example: 1000 },
          },
          {
            name: "stats",
            in: "query",
            required: false,
            description: STATS_PARAM,
            schema: { type: "string", example: "census,facilities" },
          },
        ],
        responses: {
          200: geojson(STATS_FEATURE, "円と、その中の値 (GeoJSON の Feature)"),
          ...STATS_ERRORS,
        },
      },
      post: {
        summary: "多角形・円の中の人口・世帯・施設",
        description: `${STATS_NOTE}本文の area に GeoJSON の Polygon か MultiPolygon (Feature に包んでもよい) を渡すか、center ({lng, lat}) と radius_m で円を渡す。座標は経度 122〜154・緯度 20〜46 の範囲で渡す。多角形は外接矩形が 250m メッシュ 20,000 個 (約 1,250km²) まで、頂点は 20,000 個まで。`,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  area: { type: "object", description: "GeoJSON の Polygon か MultiPolygon" },
                  center: object({ lng: { type: "number" }, lat: { type: "number" } }),
                  radius_m: { type: "number", exclusiveMinimum: 0, maximum: 10000 },
                  stats: {
                    type: "array",
                    items: { type: "string", enum: ["census", "facilities", "meshes"] },
                  },
                },
              },
            },
          },
        },
        responses: {
          200: geojson(STATS_FEATURE, "範囲と、その中の値 (GeoJSON の Feature)"),
          ...STATS_ERRORS,
        },
      },
    },
    "/v1/points/batch": batch(
      "points",
      { type: "array", items: object({ lat: { type: "number" }, lng: { type: "number" } }) },
      20,
      "地点の属性 (20 件まで)",
      POINT_NOTE,
    ),
  },
  security: [{ ApiKeyQuery: [] }, { ApiKeyBearer: [] }, {}],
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
          type: "array",
          items: { type: "string" },
          description: "出典の表示。結果を公開するときは一緒に表示する",
        },
      }),
      Value: object({
        value: {},
        as_of: nullable("string", "時点"),
        source: { type: "string", description: "元のテーブル (<dataset>.<schema>.<table>)" },
      }),
      Area: object({
        area: object({
          code: { type: "string" },
          level: { type: "string", enum: ["city", "ward", "town_village", "small_area"] },
          name: { type: "string" },
          lg_code: nullable("string"),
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
          corporate_number: { type: "string" },
          name: { type: "string" },
          kind: nullable("string"),
          prefecture_code: nullable("string"),
          city_code: nullable("string"),
          lg_code: nullable("string"),
          city_name: nullable("string"),
          assignment_date: nullable("string"),
        }),
        indicators: indicators(COMPANY),
        source: ref("Source"),
      }),
      Point: object({
        point: object({ lat: { type: "number" }, lng: { type: "number" } }),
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
