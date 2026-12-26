import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { CITY, indicators, SMALL } from "../src/indicators";

const BASE = "https://profile.test/v1";

const get = (path: string) => exports.default.fetch(`${BASE}${path}`);
const post = (path: string, body: unknown) =>
  exports.default.fetch(`${BASE}${path}`, { method: "POST", body: JSON.stringify(body) });

type Value = {
  value: unknown;
  as_of: string | null;
  source: string;
  percentile?: Record<string, number | null>;
};
type Profile = {
  area?: Record<string, unknown>;
  company?: Record<string, unknown>;
  indicators: Record<string, Value>;
  source: { dataset: string; version: string; attribution: string };
};

describe("同じパラメータの繰り返し", () => {
  it.each([
    ["include", "/crops/cabbages/jp?include=seasons&include=cities"],
    ["relation", "/companies/1180301018771/relations?relation=subsidiary&relation=affiliate"],
    ["as_of", "/companies/1180301018771/financials?as_of=2025-06-30&as_of=2020-01-01"],
    ["limit", "/areas/13101008002/similar?limit=5&limit=10"],
    ["latitude", "/points?latitude=36&latitude=35&longitude=140"],
  ])("%s を 2 回渡すと 400", async (name, path) => {
    const response = await get(path);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "invalid_request", message: `Pass ${name} only once` },
    });
  });
});

describe("未定義のパラメータ", () => {
  it.each([
    "/areas/08220",
    "/companies/1180301018771",
    "/companies/1180301018771/financials?country=JP",
    "/companies/1180301018771/relations",
    "/points?latitude=36&longitude=140",
  ])("GET %s で未知のクエリを拒否する", async (path) => {
    const response = await get(`${path}${path.includes("?") ? "&" : "?"}extra=1`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "invalid_request", message: "Unknown parameter: extra" },
    });
  });

  const point = { latitude: 36, longitude: 140 };
  it.each([
    { path: "/areas/batch?extra=1", body: { codes: ["08220"] } },
    { path: "/companies/batch", body: { codes: ["1180301018771"], extra: true } },
    { path: "/points/batch", body: { points: [point], extra: true } },
    { path: "/points/batch", body: { points: [point, { ...point, extra: true }] } },
  ])("POST $path で未知のパラメータを拒否する ($body)", async ({ path, body }) => {
    const response = await post(path, body);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "invalid_request", message: "Unknown parameter: extra" },
    });
  });

  it("共通のクエリ key を受け付ける", async () => {
    expect((await get("/areas/08220?key=test")).status).toBe(200);
    expect((await post("/areas/batch?key=test", { codes: ["08220"] })).status).toBe(200);
  });
});

describe("指標の単位", () => {
  it("市区町村と小地域の面積を m² に換算し、距離と地価は元の値を返す", async () => {
    const codes = ["08220", "082200020", "08220001000", "082200360"];
    const { results } = await (
      await post("/areas/batch", { codes })
    ).json<{ results: Profile[] }>();
    for (const [i, code] of codes.entries()) {
      const single = await (await get(`/areas/${code}`)).json<Profile>();
      expect(results[i].indicators).toEqual(single.indicators);
      expect(Object.keys(single.indicators).filter((key) => /_(m|m2|km2|yen)$/.test(key))).toEqual(
        [],
      );
    }
    expect(results[0].indicators.area).toMatchObject({ value: 283_720_000, as_of: "2025" });
    expect(results[1].indicators.area).toMatchObject({ value: 595_000, as_of: "2020" });
    expect(results[1].indicators.nearest_station_distance).toMatchObject({
      value: 3317,
      percentile: { national: 80.5 },
    });
    expect(results[2].indicators.residential_price_median.value).toBe(22600);
    expect(results[3].indicators.commercial_price_median.value).toBe(87800);
  });

  it("面積の欠損と 0 を区別する", () => {
    for (const defs of [CITY, SMALL]) {
      expect(indicators(defs, { area_km2: null }).area.value).toBeNull();
      expect(indicators(defs, { area_km2: 0 }).area.value).toBe(0);
    }
  });

  it("法人の金額は単件とバッチで同じ円の値を返す", async () => {
    const code = "1180301018771";
    const single = await (await get(`/companies/${code}`)).json<Profile>();
    const { results } = await (
      await post("/companies/batch", { codes: [code] })
    ).json<{ results: Profile[] }>();
    expect(results[0].indicators).toEqual(single.indicators);
    expect(single.indicators.capital_stock.value).toBe(635402000000);
    expect(single.indicators.average_annual_salary.value).toBe(10060464);
    expect(Object.keys(single.indicators).filter((key) => key.endsWith("_yen"))).toEqual([]);
  });
});

describe("地域", () => {
  it("市区町村コードで市区町村の指標を返す", async () => {
    const response = await get("/areas/08220");
    expect(response.status).toBe(200);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const body = (await response.json()) as Profile;
    expect(body.area).toMatchObject({
      code: "08220",
      level: "city",
      name: "つくば市",
      local_government_code: "082201",
    });
    expect(body.source).toMatchObject({
      dataset: "queria/area_profile",
      version: expect.any(String),
    });
    expect(body.source.attribution).toContain("国勢調査");
    expect(body.indicators.census_population).toMatchObject({
      as_of: "2025",
      source: "e_stat.census.population_and_households_by_city_2025",
    });
    expect(typeof body.indicators.census_population.value).toBe("number");
    // 時点を行の列から取る指標
    expect(body.indicators.fiscal_capacity_index.as_of).toMatch(/^\d{4}$/);
    // 住民基本台帳は調査期日を時点にする
    expect(body.indicators.registry_population).toMatchObject({
      source: "e_stat.resident_registry.population_by_city_annual",
    });
    expect(body.indicators.registry_population.as_of).toMatch(/^\d{4}-01-01$/);
  });

  it("全国地方公共団体コード (6 桁) でも引ける", async () => {
    const body = (await (await get("/areas/082201")).json()) as Profile;
    expect(body.area).toMatchObject({ code: "08220" });
  });

  it("政令指定都市の区は親の市のコードを持つ", async () => {
    const body = (await (await get("/areas/14101")).json()) as Profile;
    expect(body.area).toMatchObject({ level: "ward", parent_code: "14100" });
  });

  it("小地域コードで町丁目の指標を返す", async () => {
    const body = (await (await get("/areas/082200020")).json()) as Profile;
    expect(body.area).toMatchObject({
      code: "082200020",
      level: "small_area",
      name: "つくば市羽成",
      parent_code: "08220",
    });
    expect(body.indicators.census_population.source).toBe("e_stat.boundary.small_area_boundaries");
  });

  it("町丁目の主な指標に全国・都道府県・市区町村の中のパーセンタイルを付ける", async () => {
    const body = (await (await get("/areas/082200020")).json()) as Profile;
    const { percentile } = body.indicators.census_population_density;
    expect(Object.keys(percentile ?? {})).toEqual(["national", "prefecture", "city"]);
    for (const v of Object.values(percentile ?? {})) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(100);
    }
    // パーセンタイルの列の無い指標には付けない
    expect(body.indicators.food_count.percentile).toBeUndefined();
  });

  it("店舗・施設の数の出典は Queria の poi", async () => {
    for (const code of ["08220", "082200020"]) {
      const body = (await (await get(`/areas/${code}`)).json()) as Profile;
      expect(body.indicators.facility_count.source).toBe("poi.places.places");
      expect(body.source.attribution).toContain("Queria の poi");
    }
  });

  it("市区町村の指標にはパーセンタイルを付けない", async () => {
    const body = (await (await get("/areas/08220")).json()) as Profile;
    expect(body.indicators.census_population.percentile).toBeUndefined();
  });

  it("無い地域は 404、形の違うコードは 400", async () => {
    expect((await get("/areas/99999")).status).toBe(404);
    const bad = await get("/areas/abc");
    expect(bad.status).toBe(400);
    expect((await bad.json<{ error: { code: string } }>()).error.code).toBe("invalid_request");
  });
});

describe("バッチ", () => {
  it("入力の順に返し、無いキーはエラーの要素にする", async () => {
    const response = await post("/areas/batch", { codes: ["13101", "99999", "08220"] });
    expect(response.status).toBe(200);
    const { results } = (await response.json()) as {
      results: ({ code: string } & Partial<Profile> & { error?: { code: string } })[];
    };
    expect(results.map((r) => r.code)).toEqual(["13101", "99999", "08220"]);
    expect(results[1].error?.code).toBe("not_found");
    expect(results[2].area).toMatchObject({ name: "つくば市" });
  });

  it("上限を超えたら 400", async () => {
    const codes = Array.from({ length: 101 }, () => "08220");
    expect((await post("/areas/batch", { codes })).status).toBe(400);
  });

  it("本文の形が違えば 400", async () => {
    expect((await post("/areas/batch", { code: "08220" })).status).toBe(400);
  });
});

describe("法人", () => {
  it("法人番号で法人の指標を返し、出典を行の列から取る", async () => {
    const response = await get("/companies/1180301018771");
    expect(response.status).toBe(200);
    const body = (await response.json()) as Profile;
    expect(body.company).toMatchObject({ legal_entity_number: "1180301018771" });
    expect(body.indicators.is_listed.value).toBe(true);
    expect(body.indicators.average_annual_salary.source).toBe("edinet.filings.human_capital");
    expect(body.source.dataset).toBe("queria/company_profile");
    expect(body.source.attribution).toContain("国税庁法人番号公表サイト");
  });

  it("13 桁でなければ 400、無ければ 404", async () => {
    expect((await get("/companies/123")).status).toBe(400);
    expect((await get("/companies/9999999999771")).status).toBe(404);
  });
});

it("知らないパスは 404", async () => {
  expect((await get("/unknown/1")).status).toBe(404);
});

it.each([
  ["GET", "/areas/batch", "POST"],
  ["GET", "/points/batch", "POST"],
  ["POST", "/points", "GET"],
])("%s %s は 405 で、使える方法を Allow に書く", async (method, path, allow) => {
  const response = await exports.default.fetch(`https://profile.test/v1${path}`, { method });
  expect(response.status).toBe(405);
  expect(response.headers.get("Allow")).toBe(allow);
});
