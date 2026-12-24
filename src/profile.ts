// 地域コード・法人番号から、データセットの 1 行を引いて応答の形にする
import { type Source, sourceOf } from "./attribution";
import { CITY, COMPANY, indicators, SMALL, text, type Value } from "./indicators";
import type { AreaIndex, CompanyIndex } from "./search-index";

type Row = Record<string, unknown>;

export type Found<T> = { code: string } & T;
export type Missing = { code: string; error: { code: string; message: string } };

export type Area = {
  area: {
    code: string;
    level: string;
    name: string;
    local_government_code: string | null;
    prefecture_code: string;
    parent_code: string | null;
  };
  indicators: Record<string, Value>;
  source: Source;
};

export type Company = {
  company: {
    legal_entity_number: string;
    name: string;
    kind: string | null;
    prefecture_code: string | null;
    city_code: string | null;
    local_government_code: string | null;
    city_name: string | null;
    assignment_date: string | null;
  };
  indicators: Record<string, Value>;
  source: Source;
};

export type AreaKind = "city" | "lg_code" | "small_area";

/** 市区町村コード (5 桁)・全国地方公共団体コード (6 桁)・小地域コード (9 桁・11 桁) を見分ける */
export const areaKind = (code: string): AreaKind | null =>
  /^\d{5}$/.test(code)
    ? "city"
    : /^\d{6}$/.test(code)
      ? "lg_code"
      : /^(\d{9}|\d{11})$/.test(code)
        ? "small_area"
        : null;

export const isCorporateNumber = (s: string): boolean => /^\d{13}$/.test(s);

const missing = (code: string, message: string, errorCode = "not_found"): Missing => ({
  code,
  error: { code: errorCode, message },
});

const str = text;
/** 必ず値のある列 (キー・名前) */
const req = (v: unknown): string => text(v) ?? "";

/** 行を列 column の値で引けるようにする */
const byKey = (rows: Row[], column: string) => new Map(rows.map((r) => [req(r[column]), r]));

const cityArea = (row: Row, version: string): Area => ({
  area: {
    code: req(row.city_code),
    level: req(row.area_level),
    name: req(row.city_and_county),
    local_government_code: str(row.local_government_code),
    prefecture_code: req(row.prefecture_code),
    parent_code: str(row.parent_city_code),
  },
  indicators: indicators(CITY, row),
  source: sourceOf("queria/area_profile", version),
});

const smallArea = (row: Row, version: string): Area => ({
  area: {
    code: req(row.key_code),
    level: "small_area",
    name: req(row.city_and_county) + req(row.area_name),
    local_government_code: null,
    prefecture_code: req(row.prefecture_code),
    parent_code: str(row.city_code),
  },
  indicators: indicators(SMALL, row),
  source: sourceOf("queria/area_profile", version),
});

/** 地域コードの並びから、入力の順に地域か「無い」を返す */
export const findAreas = async (
  { db, version }: AreaIndex,
  codes: readonly string[],
): Promise<(Found<Area> | Missing)[]> => {
  const kinds = codes.map((c) => [c, areaKind(c)] as const);
  const of = (kind: AreaKind) => kinds.filter(([, k]) => k === kind).map(([c]) => c);
  const [cities, lgCities, smallAreas] = await Promise.all([
    db.cities.byCode.many(of("city")),
    db.cities_with_local_government_code.byCode.many(of("lg_code")),
    db.small_areas.byCode.many(of("small_area")),
  ]);
  const byCity = byKey(cities, "city_code");
  const byLg = byKey(lgCities, "local_government_code");
  const bySmall = byKey(smallAreas, "key_code");
  return kinds.map(([code, kind]): Found<Area> | Missing => {
    if (kind === null) {
      return missing(
        code,
        "Pass a city code (5 or 6 digits) or a small area code (9 or 11 digits)",
        "invalid_request",
      );
    }
    const row = (kind === "city" ? byCity : kind === "lg_code" ? byLg : bySmall).get(code);
    if (!row) return missing(code, "No area has this code");
    return {
      code,
      ...(kind === "small_area" ? smallArea(row, version) : cityArea(row, version)),
    };
  });
};

const company = (row: Row, version: string): Company => ({
  company: {
    legal_entity_number: req(row.legal_entity_number),
    name: req(row.name),
    kind: str(row.company_kind),
    prefecture_code: str(row.prefecture_code),
    city_code: str(row.city_code),
    local_government_code: str(row.local_government_code),
    city_name: str(row.city_and_county),
    assignment_date: str(row.assignment_date),
  },
  indicators: indicators(COMPANY, row),
  source: sourceOf("queria/company_profile", version),
});

/** 法人番号の並びから、入力の順に法人か「無い」を返す */
export const findCompanies = async (
  { db, version }: CompanyIndex,
  numbers: readonly string[],
): Promise<(Found<Company> | Missing)[]> => {
  const found = await db.companies.byNumber.many(numbers.filter(isCorporateNumber));
  const rows = byKey(found, "legal_entity_number");
  return numbers.map((n): Found<Company> | Missing => {
    if (!isCorporateNumber(n))
      return missing(n, "A legal entity number is 13 digits", "invalid_request");
    const row = rows.get(n);
    return row
      ? { code: n, ...company(row, version) }
      : missing(n, "No existing company has this legal entity number");
  });
};
