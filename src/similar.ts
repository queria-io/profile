// Towns whose indicators are close to those of a town (/v1/areas/{code}/similar).
// The dataset holds one vector of standardized indicators per town. The API compares the vector of
// the town with every other vector and returns the nearest towns. It calculates no indicator (DESIGN.md)
import { type Source, sourceOf } from "./attribution";
import { text } from "./indicators";
import type { Area } from "./profile";
import type { AreaIndex, SimilarIndex } from "./search-index";

type Row = Record<string, unknown>;

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 20;

export type Similar = {
  area: Area["area"];
  results: { area: Area["area"]; distance: number }[];
  source: Source;
};

export type Failure = { error: { code: "invalid_request" | "not_found"; message: string } };

const invalid = (message: string): Failure => ({ error: { code: "invalid_request", message } });

/** Checks the path and the query before reading. The limit, or the problem */
export const checkRequest = (code: string, limit: string | null): { limit: number } | Failure => {
  if (!/^(\d{9}|\d{11})$/.test(code))
    return invalid("code must be a small area code of 9 or 11 digits");
  const n = limit === null ? DEFAULT_LIMIT : Number(limit);
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
    return invalid(`limit must be an integer from 1 to ${MAX_LIMIT}`);
  }
  return { limit: n };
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

/** The nearest towns, nearest first, without the town itself. A town with no vector gets no results */
export const findSimilar = async (
  similar: SimilarIndex,
  areas: () => Promise<AreaIndex>,
  code: string,
  limit: number,
): Promise<Similar | Failure> => {
  const source = sourceOf("queria/area_profile", similar.version);
  const [own]: Row[] = await similar.db.similar_areas.byCode(code);
  if (!own) {
    const [row]: Row[] = await (await areas()).db.small_areas.byCode(code);
    return row
      ? { area: area(row), results: [], source }
      : { error: { code: "not_found", message: "No area has this code" } };
  }
  const hits = await similar.db.similar_areas.nearest(numbers(own.features), { limit: limit + 1 });
  return {
    area: area(own),
    results: hits
      .filter((hit) => hit.row.key_code !== code)
      .slice(0, limit)
      .map((hit) => ({ area: area(hit.row), distance: Math.round(hit.distance * 1000) / 1000 })),
    source,
  };
};
