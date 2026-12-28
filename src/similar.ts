// Towns whose indicators are close to those of a town (/v1/areas/{code}/similar).
// The dataset holds one vector of standardized indicators per town. The API compares the vector of
// the town with every other vector and returns the nearest towns. With `by`, it compares only the
// indicators of one aspect. With `country`, it compares with the areas of that country, from a second
// dataset that counts the indicators of every country in the same way. It calculates no indicator (DESIGN.md)
import { type Source, sourceOf } from "./attribution";
import { SIMILAR_BY, SIMILAR_WORLD_BY } from "./columns";
import { text } from "./indicators";
import type { Area } from "./profile";
import type { AreaIndex, SimilarIndex, SimilarWorldIndex } from "./search-index";

type Row = Record<string, unknown>;

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 20;

/** The aspects to compare. Without one, all the indicators count */
export type By = keyof typeof SIMILAR_BY;
export const BY = Object.keys(SIMILAR_BY).filter((k): k is By => k in SIMILAR_BY);

/** The countries to look for similar areas in. JP compares towns of Japan with each other */
export const COUNTRIES = ["JP", "US", "GB"] as const;
export type Country = (typeof COUNTRIES)[number];
export type WorldCountry = Exclude<Country, "JP">;

/** The kind of area each country is divided into. GB covers England and Wales */
export const WORLD_LEVELS = { US: "block_group", GB: "lsoa" } as const satisfies Record<
  WorldCountry,
  string
>;

export type Request = { limit: number; by: By | null; country: Country };

/** An area of a country other than Japan */
export type WorldArea = {
  code: string;
  level: (typeof WORLD_LEVELS)[WorldCountry];
  name: string;
  country: WorldCountry;
  latitude: number;
  longitude: number;
};

export type Similar = {
  area: Area["area"];
  results: { area: Area["area"] | WorldArea; distance: number }[];
  source: Source;
};

export type Failure = { error: { code: "invalid_request" | "not_found"; message: string } };

const invalid = (message: string): Failure => ({ error: { code: "invalid_request", message } });

/** Checks the path and the query before reading. The request, or the problem */
export const checkRequest = (
  code: string,
  limit: string | null,
  by: string | null,
  country: string | null,
): Request | Failure => {
  if (!/^(\d{9}|\d{11})$/.test(code))
    return invalid("code must be a small area code of 9 or 11 digits");
  const n = limit === null ? DEFAULT_LIMIT : Number(limit);
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
    return invalid(`limit must be an integer from 1 to ${MAX_LIMIT}`);
  }
  const aspect = by === null ? null : BY.find((k) => k === by);
  if (aspect === undefined) return invalid(`by must be one of ${BY.join(", ")}`);
  const place = country === null ? "JP" : COUNTRIES.find((k) => k === country.toUpperCase());
  if (place === undefined) return invalid(`country must be one of ${COUNTRIES.join(", ")}`);
  return { limit: n, by: aspect, country: place };
};

const area = (row: Row): Area["area"] => ({
  code: text(row.key_code) ?? "",
  level: "small_area",
  name: (text(row.city_and_county) ?? "") + (text(row.area_name) ?? ""),
  local_government_code: null,
  prefecture_code: text(row.prefecture_code) ?? "",
  parent_code: text(row.city_code),
});

const numbers = (v: unknown): number[] =>
  Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : [];

const rounded = (distance: number) => Math.round(distance * 1000) / 1000;

/** The town when it has no vector: no results if it exists */
const withoutVector = async (
  { db }: AreaIndex,
  code: string,
  source: Source,
): Promise<Similar | Failure> => {
  const [row]: Row[] = await db.small_areas.byCode(code);
  return row
    ? { area: area(row), results: [], source }
    : { error: { code: "not_found", message: "No area has this code" } };
};

/** The search that compares the indicators of the aspect, and the numbers of the town it takes */
const searchOf = ({ db }: SimilarIndex, features: number[], by: By | null) =>
  by === null
    ? { nearest: db.similar_areas.nearest, vector: features }
    : {
        nearest: {
          people: db.similar_people.nearest,
          shops: db.similar_shops.nearest,
          access: db.similar_access.nearest,
        }[by],
        vector: SIMILAR_BY[by].map((i) => features[i]),
      };

/** The nearest towns, nearest first, without the town itself. A town with no vector gets no results */
export const findSimilar = async (
  similar: SimilarIndex,
  areas: () => Promise<AreaIndex>,
  code: string,
  { limit, by }: Pick<Request, "limit" | "by">,
): Promise<Similar | Failure> => {
  const source = sourceOf("queria/area_profile", similar.version);
  const [own]: Row[] = await similar.db.similar_areas.byCode(code);
  if (!own) return withoutVector(await areas(), code, source);
  const { nearest, vector } = searchOf(similar, numbers(own.features), by);
  const hits = await nearest(vector, { limit: limit + 1 });
  return {
    area: area(own),
    results: hits
      .filter((hit) => hit.row.key_code !== code)
      .slice(0, limit)
      .map((hit) => ({ area: area(hit.row), distance: rounded(hit.distance) })),
    source,
  };
};

/** The search of the country that compares the indicators of the aspect */
const worldSearchOf = ({ db }: SimilarWorldIndex, country: WorldCountry, by: By | null) =>
  ({
    US: { all: db.us, people: db.us_people, shops: db.us_shops, access: db.us_access },
    GB: { all: db.gb, people: db.gb_people, shops: db.gb_shops, access: db.gb_access },
  })[country][by ?? "all"];

/** The nearest areas of another country, nearest first. A town with no vector gets no results */
export const findSimilarAbroad = async (
  world: SimilarWorldIndex,
  areas: AreaIndex,
  code: string,
  { limit, by, country }: Omit<Request, "country"> & { country: WorldCountry },
): Promise<Similar | Failure> => {
  const source = sourceOf("queria/world_area_profile", world.version);
  const [[own], found] = await Promise.all([
    world.db.towns.byCode(code),
    withoutVector(areas, code, source),
  ]);
  if ("error" in found || !own) return found;
  const features = numbers(own.features);
  const hits = await worldSearchOf(world, country, by).nearest(
    by === null ? features : SIMILAR_WORLD_BY[by].map((i) => features[i]),
    { limit },
  );
  return {
    ...found,
    results: hits.map(({ row, distance }) => ({
      area: {
        code: row.area_code,
        level: WORLD_LEVELS[country],
        name: row.name,
        country,
        latitude: row.latitude,
        longitude: row.longitude,
      },
      distance: rounded(distance),
    })),
  };
};
