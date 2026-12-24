// 指標ごとの出典と時点。面積は応答の単位に合わせて km² から m² に換算する。

/** 時点。列の名前 ({ column }) ならその行の値、文字列ならその値、null は時点を決められない値 */
type AsOf = string | { column: string } | null;
/**
 * name は応答のキー。データセットの列の名前が違うときは column に書く。
 * percentile: データセットに <列>_pct_national・_pct_prefecture・_pct_city の列がある指標
 */
export type Indicator = {
  name: string;
  column?: string;
  scale?: number;
  source: string;
  as_of: AsOf;
  percentile?: true;
};

/** 全国・都道府県・市区町村の中のパーセンタイル (値がこの地域より小さい地域の割合、0〜100) */
export type Percentile = {
  national: number | null;
  prefecture: number | null;
  city: number | null;
};

export type Value = {
  value: unknown;
  as_of: string | null;
  source: string;
  percentile?: Percentile;
};

export const PERCENTILE_SCOPES = ["national", "prefecture", "city"] as const;

const CENSUS_2025 = "e_stat.census.population_and_households_by_city_2025";
const CENSUS_2025_AGE = "e_stat.census.population_by_age_and_city_2025";
const CENSUS_2020_SMALL = "e_stat.census.population_by_age_and_small_area";
const SMALL_AREA = "e_stat.boundary.small_area_boundaries";
const PLACES = "overturemaps.places.place";

const each = (source: string, as_of: AsOf, names: string[]): Indicator[] =>
  names.map((name) => ({ name, source, as_of }));

const FACILITIES = [
  "facility_count",
  "food_count",
  "grocery_count",
  "shopping_count",
  "medical_count",
  "education_count",
];

const area = (source: string, as_of: string): Indicator => ({
  name: "area",
  column: "area_km2",
  scale: 1_000_000,
  source,
  as_of,
});

/** area_profile.profile.indicators_by_city の列 */
export const CITY: Indicator[] = [
  area(CENSUS_2025, "2025"),
  ...each(CENSUS_2025, "2025", [
    "census_population",
    "census_households",
    "census_population_density",
    "census_population_change_rate_5y",
  ]),
  ...each(CENSUS_2025, "2020", ["census_population_2020"]),
  ...each(CENSUS_2025_AGE, "2025", [
    "census_population_under_15",
    "census_population_15_64",
    "census_population_65_over",
    "census_population_75_over",
    "census_aged_65_over_rate",
  ]),
  ...each("e_stat.resident_registry.population_by_city_annual", { column: "registry_date" }, [
    "registry_population",
    "registry_households",
  ]),
  ...each("e_stat.census.daytime_population_by_city", "2020", [
    "daytime_population",
    "daytime_population_ratio",
  ]),
  ...each("ipss.regional_projection.population_by_city", "2050", [
    "projected_population_2050",
    "projected_change_rate_2050",
  ]),
  ...each("e_stat.migration.movers_by_city_annual", { column: "net_migration_year" }, [
    "net_migration",
  ]),
  ...each(
    "e_stat.vital_statistics.vital_events_by_city_annual",
    { column: "vital_statistics_year" },
    ["births", "deaths"],
  ),
  ...each("e_stat.local_finance.fiscal_capacity_by_city_annual", { column: "fiscal_year" }, [
    "fiscal_capacity_index",
  ]),
  ...each("e_stat.economic_census.establishments_by_industry_and_city", "2021", [
    "establishments",
    "employees",
  ]),
  ...each(
    "e_stat.medical_facility.medical_facilities_by_city_annual",
    { column: "medical_facility_year" },
    ["hospitals", "hospital_beds", "general_clinics", "dental_clinics"],
  ),
  ...each(PLACES, null, FACILITIES),
];

/** names の指標に、パーセンタイルの列があることを付ける */
const withPercentile = (defs: Indicator[], names: string[]): Indicator[] =>
  defs.map((d) => (names.includes(d.name) ? { ...d, percentile: true } : d));

/** area_profile.profile.indicators_by_small_area の列 */
export const SMALL: Indicator[] = withPercentile(
  [
    area(SMALL_AREA, "2020"),
    ...each(SMALL_AREA, "2020", [
      "census_population",
      "census_households",
      "census_population_density",
    ]),
    ...each(CENSUS_2020_SMALL, "2020", [
      "census_population_under_15",
      "census_population_15_64",
      "census_population_65_over",
      "census_population_75_over",
      "census_aged_65_over_rate",
    ]),
    ...each(PLACES, null, FACILITIES),
    ...each("nlftp.railway.passengers_by_station_annual", null, ["nearest_station_name"]),
    {
      name: "nearest_station_distance",
      column: "nearest_station_distance_m",
      source: "nlftp.railway.passengers_by_station_annual",
      as_of: null,
    },
    ...each("nlftp.railway.passengers_by_station_annual", { column: "station_passenger_year" }, [
      "nearest_station_passenger_count",
    ]),
    {
      name: "residential_price_median",
      column: "residential_price_median_yen_per_m2",
      source: "area_stats.land_price.price_by_small_area_annual",
      as_of: { column: "residential_price_year" },
    },
    {
      name: "commercial_price_median",
      column: "commercial_price_median_yen_per_m2",
      source: "area_stats.land_price.price_by_small_area_annual",
      as_of: { column: "commercial_price_year" },
    },
  ],
  [
    "census_population",
    "census_population_density",
    "census_aged_65_over_rate",
    "facility_count",
    "nearest_station_distance",
    "residential_price_median",
    "commercial_price_median",
  ],
);

/**
 * company_profile.profile.companies の列。出典と時点は行の列 (<名前>_source・<名前>_as_of など) にあり、
 * source は行の値が無いときの既定
 */
export const COMPANY: (Indicator & { source_column: string })[] = [
  ["capital_stock", "capital_stock_source", "capital_stock_as_of"],
  ["employee_number", "employee_number_source", "employee_number_as_of"],
  ["establishment_date", "establishment_source", "establishment_as_of"],
  ["industry", "industry_source", "industry_as_of"],
  ["is_listed", "listing_source", "listing_as_of"],
  ["market_segment", "market_segment_source", "market_segment_as_of"],
  ["securities_code", "securities_code_source", "securities_code_as_of"],
  ["latest_net_sales", "latest_net_sales_source", "latest_net_sales_period"],
  ["average_annual_salary", "average_annual_salary_source", "average_annual_salary_as_of"],
  ["average_age", "average_age_source", "average_age_as_of"],
  ["female_manager_ratio", "female_manager_ratio_source", "female_manager_ratio_as_of"],
  ["subsidy_count", "subsidy_source", "subsidy_as_of"],
  ["subsidy_total_amount", "subsidy_source", "subsidy_as_of"],
  ["procurement_count", "procurement_source", "procurement_as_of"],
  ["procurement_total_amount", "procurement_source", "procurement_as_of"],
].map(([name, source_column, as_of]) => ({
  name,
  source: "company_profile.profile.companies",
  source_column,
  as_of: { column: as_of },
}));

/** セルの値を文字列にする。日付は YYYY-MM-DD、値が無ければ null */
export const text = (v: unknown): string | null =>
  v === null || v === undefined
    ? null
    : v instanceof Date
      ? v.toISOString().slice(0, 10)
      : typeof v === "string"
        ? v
        : typeof v === "number" || typeof v === "bigint" || typeof v === "boolean"
          ? String(v)
          : JSON.stringify(v);

/** BigInt は JSON にできないので、安全な範囲なら number にする */
export const plain = (v: unknown): unknown =>
  typeof v === "bigint"
    ? Number.isSafeInteger(Number(v))
      ? Number(v)
      : String(v)
    : v instanceof Date
      ? v.toISOString().slice(0, 10)
      : v;

const percentileColumns = (name: string) =>
  PERCENTILE_SCOPES.map((scope) => `${name}_pct_${scope}`);

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

const percentileOf = (column: string, row: Record<string, unknown>): Percentile => ({
  national: num(row[`${column}_pct_national`]),
  prefecture: num(row[`${column}_pct_prefecture`]),
  city: num(row[`${column}_pct_city`]),
});

const asOfOf = (as_of: AsOf, row: Record<string, unknown>): string | null =>
  as_of === null ? null : typeof as_of === "string" ? as_of : text(row[as_of.column]);

/** 行から、指標ごとの値・時点・出典を作る */
export const indicators = (
  defs: readonly (Indicator & { source_column?: string })[],
  row: Record<string, unknown>,
): Record<string, Value> =>
  Object.fromEntries(
    defs.map((d) => {
      const column = d.column ?? d.name;
      const value = row[column] ?? null;
      return [
        d.name,
        {
          value: d.scale !== undefined && value !== null ? Number(value) * d.scale : plain(value),
          as_of: asOfOf(d.as_of, row),
          source: (d.source_column ? text(row[d.source_column]) : null) ?? d.source,
          ...(d.percentile && { percentile: percentileOf(column, row) }),
        },
      ];
    }),
  );

/** 指標の列と、時点・出典の列 (読む列の一覧) */
export const columnsOf = (
  defs: readonly (Indicator & { source_column?: string })[],
  keys: string[],
): string[] => [
  ...new Set([
    ...keys,
    ...defs.flatMap((d) => [
      d.column ?? d.name,
      ...(d.as_of && typeof d.as_of === "object" ? [d.as_of.column] : []),
      ...(d.source_column ? [d.source_column] : []),
      ...(d.percentile ? percentileColumns(d.column ?? d.name) : []),
    ]),
  ]),
];
