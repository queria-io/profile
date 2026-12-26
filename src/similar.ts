// Towns whose indicators are close to those of a town (/v1/areas/{code}/similar).
// The dataset holds one vector of standardized indicators per town. The API compares the vector of
// the town with every other vector and returns the nearest towns. With `by`, it compares only the
// indicators of one aspect. It calculates no indicator (DESIGN.md)
import { type Source, sourceOf } from "./attribution";
import { SIMILAR_BY } from "./columns";
import { text } from "./indicators";
import type { Area } from "./profile";
import type { AreaIndex, SimilarIndex } from "./search-index";

type Row = Record<string, unknown>;

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 20;

/** The aspects to compare. Without one, all the indicators count */
export type By = keyof typeof SIMILAR_BY;
export const BY = Object.keys(SIMILAR_BY).filter((k): k is By => k in SIMILAR_BY);

export type Similar = {
  area: Area["area"];
  results: { area: Area["area"]; distance: number }[];
  source: Source;
};

export type Failure = { error: { code: "invalid_request" | "not_found"; message: string } };

const invalid = (message: string): Failure => ({ error: { code: "invalid_request", message } });

/** Checks the path and the query before reading. The limit and the aspect, or the problem */
export const checkRequest = (
  code: string,
  limit: string | null,
  by: string | null,
): { limit: number; by: By | null } | Failure => {
  if (!/^(\d{9}|\d{11})$/.test(code))
    return invalid("code must be a small area code of 9 or 11 digits");
  const n = limit === null ? DEFAULT_LIMIT : Number(limit);
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
    return invalid(`limit must be an integer from 1 to ${MAX_LIMIT}`);
  }
  const aspect = by === null ? null : BY.find((k) => k === by);
  if (aspect === undefined) return invalid(`by must be one of ${BY.join(", ")}`);
  return { limit: n, by: aspect };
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
  { limit, by }: { limit: number; by: By | null },
): Promise<Similar | Failure> => {
  const source = sourceOf("queria/area_profile", similar.version);
  const [own]: Row[] = await similar.db.similar_areas.byCode(code);
  if (!own) {
    const [row]: Row[] = await (await areas()).db.small_areas.byCode(code);
    return row
      ? { area: area(row), results: [], source }
      : { error: { code: "not_found", message: "No area has this code" } };
  }
  const { nearest, vector } = searchOf(similar, numbers(own.features), by);
  const hits = await nearest(vector, { limit: limit + 1 });
  return {
    area: area(own),
    results: hits
      .filter((hit) => hit.row.key_code !== code)
      .slice(0, limit)
      .map((hit) => ({ area: area(hit.row), distance: Math.round(hit.distance * 1000) / 1000 })),
    source,
  };
};
