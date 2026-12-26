import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const get = (path: string) => exports.default.fetch(`https://profile.test/v1/crops/${path}`);

type Value = { value: number | null; as_of: string | null; source: string };
type Body = {
  crop: { id: string; country: string; name: string; agrovoc_id: string | null };
  indicators: Record<"harvest" | "consumer_price_index" | "import_quantity", Value>;
  prefectures: { prefecture_code: string; harvest: number }[];
  harvest_history?: { year: number; harvest: number }[];
  seasons?: { season: string; prefecture_code: string | null; harvest: number }[] | null;
  consumer_prices?: { month: string; index: number }[] | null;
  cities?: { measure: string; area_code: string }[] | null;
  imports?: {
    item_name: string;
    history: { year: number; last_month: number; quantity: number }[];
    countries_year: number;
    countries: { trade_country_code: string; name: string; quantity: number }[];
  } | null;
  source: { dataset: string; version: string };
};
const body = async (path: string) => (await (await get(path)).json()) as Body;
const ALL = "harvest_history,seasons,consumer_prices,cities,imports";

describe("crops", () => {
  it("returns the latest values and the prefectures, largest first", async () => {
    const b = await body("cabbages/jp");
    expect(b.crop).toEqual({
      id: "cabbages",
      country: "JP",
      name: "キャベツ",
      name_en: "Cabbages",
      other_names: [],
      agrovoc_id: "c_1173",
    });
    expect(b.indicators.harvest).toEqual({
      value: 1294000,
      as_of: "2024",
      source: "e_stat.crop.vegetable_production_by_prefecture_annual",
    });
    expect(b.indicators.consumer_price_index.as_of).toMatch(/^\d{4}-\d{2}$/);
    const harvests = b.prefectures.map((p) => p.harvest);
    expect(harvests).toEqual([...harvests].sort((x, y) => y - x));
    expect(harvests.reduce((x, y) => x + y, 0)).toBeLessThanOrEqual(1294000 * 1.01);
    expect(b.source.dataset).toBe("queria/e_stat");
    expect(b.source.version).toMatch(/^[0-9a-f]{8}-[0-9a-f-]{27}$/);
    expect(Object.keys(b)).toEqual(["crop", "indicators", "prefectures", "source"]);
  });

  it("adds the groups named in include", async () => {
    const b = await body(`cabbages/jp?include=${ALL}`);
    expect(b.harvest_history?.at(-1)).toEqual({ year: 2024, harvest: 1294000 });
    expect(b.seasons?.some((s) => s.season === "冬" && s.prefecture_code === null)).toBe(true);
    expect(b.consumer_prices?.at(-1)?.index).toBe(b.indicators.consumer_price_index.value);
    expect(new Set(b.cities?.map((c) => c.measure))).toEqual(
      new Set(["price", "quantity", "expenditure"]),
    );
    expect(b.imports?.item_name).toBe("結球キャベツ");
    expect(b.imports?.countries[0]?.name).toBe("中華人民共和国");
  });

  it("takes the import quantity from the last year that has all 12 months", async () => {
    const b = await body("cabbages/jp?include=imports");
    const year = b.imports?.history.filter((y) => y.last_month === 12).at(-1);
    expect(b.indicators.import_quantity).toMatchObject({
      value: year?.quantity,
      as_of: String(year?.year),
    });
    expect(b.imports?.countries_year).toBe(year?.year);
  });

  it("returns null for a statistic that does not cover the vegetable", async () => {
    const b = await body(`komatsuna/jp?include=${ALL}`);
    expect(b.indicators.harvest.value).toBeGreaterThan(0);
    expect(b.indicators.import_quantity).toMatchObject({ value: null, as_of: null });
    expect(b.indicators.consumer_price_index).toMatchObject({ value: null, as_of: null });
    expect([b.seasons, b.consumer_prices, b.cities, b.imports]).toEqual([null, null, null, null]);
  });

  it("answers 404 for an unknown vegetable and 400 for a bad request", async () => {
    expect((await get("dragons/jp")).status).toBe(404);
    for (const path of [
      "Cabbages/jp",
      "cabbages/JP",
      "cabbages/us",
      "cabbages/jp?include=weather",
      "cabbages/jp?year=2020",
    ]) {
      expect((await get(path)).status, path).toBe(400);
    }
  });
});
