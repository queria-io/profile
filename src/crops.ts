// Production, prices and imports of a vegetable in one country (/v1/crops/{id}/{country}).
// The index holds one row per vegetable and country, joined from the statistics of that country.
// The API only picks and orders values. It calculates no indicator (DESIGN.md)
import { type Source, sourceOf } from "./attribution";
import type { Value } from "./indicators";
import type { Rows } from "./index-crop.generated";
import type { CropIndex } from "./search-index";

/** The IDs the index has. Listed in the API reference. Add an ID here when index/crop/tables.py adds one */
export const CROP_IDS = [
  "asparagus",
  "bok-choy",
  "broad-beans",
  "broccoli",
  "burdock",
  "butterbur",
  "cabbages",
  "carrots",
  "cauliflowers",
  "celery",
  "chinese-cabbages",
  "chinese-chives",
  "cucumbers",
  "edamame",
  "eggplants",
  "garland-chrysanthemum",
  "garlic",
  "ginger",
  "green-beans",
  "green-peas",
  "japanese-bunching-onions",
  "komatsuna",
  "lettuces",
  "lotus-roots",
  "melons",
  "mitsuba",
  "mizuna",
  "onions",
  "potatoes",
  "pumpkins",
  "radishes",
  "snow-peas",
  "spinach",
  "strawberries",
  "sweet-corn",
  "sweet-peppers",
  "taro",
  "tomatoes",
  "turnips",
  "watermelons",
  "yams",
] as const;
/** Countries that have rows, as written in the path */
export const CROP_COUNTRIES = ["jp"] as const;
export const CROP_INCLUDE = [
  "harvest_history",
  "seasons",
  "consumer_prices",
  "cities",
  "imports",
] as const;

type Include = (typeof CROP_INCLUDE)[number];
type Row = Rows["crops"];

export type Request = { id: string; country: string; include: readonly Include[] };
export type Failure = { error: { code: "invalid_request" | "not_found"; message: string } };

export type Crop = {
  crop: {
    id: string;
    country: string;
    name: string;
    name_en: string;
    other_names: string[];
    agrovoc_id: string | null;
  };
  indicators: Record<"harvest" | "consumer_price_index" | "import_quantity", Value>;
  prefectures: { prefecture_code: string; harvest: number }[];
  source: Source;
} & { [K in Include]?: unknown };

const TABLES = {
  harvest: "e_stat.crop.vegetable_production_by_prefecture_annual",
  consumer_price_index: "e_stat.cpi.price_indexes_by_item",
  import_quantity: "e_stat.trade.exports_imports_by_commodity_and_country_monthly",
};

const invalid = (message: string): Failure => ({ error: { code: "invalid_request", message } });
const isInclude = (s: string): s is Include => CROP_INCLUDE.some((name) => name === s);

/** Checks the path and the query before reading. The request, or the problem */
export const checkRequest = (
  id: string,
  country: string,
  include: string | null,
): Request | Failure => {
  if (!/^[a-z]+(-[a-z]+)*$/.test(id)) return invalid("id must be a crop ID such as cabbages");
  if (!CROP_COUNTRIES.some((c) => c === country)) {
    return invalid(`country must be ${CROP_COUNTRIES.join(" or ")}`);
  }
  const names = include === null ? [] : include.split(",").map((name) => name.trim());
  const unknown = names.find((name) => !isInclude(name));
  if (unknown !== undefined) return invalid(`Unknown include group: ${unknown}`);
  return { id, country, include: names.filter(isInclude) };
};

const present = <T>(values: readonly (T | null)[] | null): T[] =>
  (values ?? []).filter((v): v is T => v !== null);

const value = (
  name: keyof typeof TABLES,
  latest: { value: number | null; as_of: string | number | null } | undefined,
): Value => ({
  value: latest?.value ?? null,
  as_of: latest?.as_of == null ? null : String(latest.as_of),
  source: TABLES[name],
});

const indicators = (row: Row): Crop["indicators"] => {
  const price = present(row.prices).at(-1);
  // The current year has only the months published so far, so the indicator is the last full year
  const imports = present(row.imports)
    .filter((y) => y.last_month === 12)
    .at(-1);
  return {
    harvest: value("harvest", {
      value: present(row.harvests).find((h) => h.year === row.year)?.harvest_t ?? null,
      as_of: row.year,
    }),
    consumer_price_index: value(
      "consumer_price_index",
      price && { value: price.value, as_of: price.month },
    ),
    import_quantity: value(
      "import_quantity",
      imports && { value: imports.quantity_t, as_of: imports.year },
    ),
  };
};

/** Prefectures with a published value for the year of the national value, largest first */
const prefectures = (row: Row): Crop["prefectures"] =>
  present(row.prefectures)
    .flatMap(({ prefecture_code, harvests }) => {
      const harvest = present(harvests).find((h) => h.year === row.year)?.harvest_t;
      return prefecture_code !== null && harvest != null ? [{ prefecture_code, harvest }] : [];
    })
    .sort((a, b) => b.harvest - a.harvest || a.prefecture_code.localeCompare(b.prefecture_code));

const GROUPS: Record<Include, (row: Row) => unknown> = {
  harvest_history: (row) =>
    present(row.harvests).map(({ year, harvest_t }) => ({ year, harvest: harvest_t })),
  seasons: (row) =>
    row.seasons &&
    present(row.seasons).map(({ season, prefecture_code, harvest_t }) => ({
      season,
      prefecture_code,
      harvest: harvest_t,
    })),
  consumer_prices: (row) =>
    row.prices && present(row.prices).map(({ month, value: index }) => ({ month, index })),
  cities: (row) => row.cities && present(row.cities),
  imports: (row) =>
    row.imports && {
      item_name: row.trade_name,
      history: present(row.imports).map(({ year, last_month, quantity_t }) => ({
        year,
        last_month,
        quantity: quantity_t,
      })),
      countries_year: row.import_year,
      countries: present(row.import_countries).map((c) => ({
        trade_country_code: c.country_code,
        name: c.country_name,
        quantity: c.quantity_t,
      })),
    },
};

export const findCrop = async (
  { db, version }: CropIndex,
  { id, country, include }: Request,
): Promise<Crop | Failure> => {
  const [row] = await db.crops.byPage(`${id}/${country.toUpperCase()}`);
  if (!row) return { error: { code: "not_found", message: "No crop has this ID" } };
  return {
    crop: {
      id: row.crop_id,
      country: row.country,
      name: row.name_ja,
      name_en: row.name_en,
      other_names: present(row.other_names),
      agrovoc_id: row.agrovoc_id,
    },
    indicators: indicators(row),
    prefectures: prefectures(row),
    ...Object.fromEntries(include.map((name) => [name, GROUPS[name](row)])),
    source: sourceOf("queria/e_stat", version),
  };
};
