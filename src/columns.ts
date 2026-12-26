// データセットから索引にする列のうち、指標 (src/indicators.ts) でないもの。
// 索引の設定 (index/) と Worker の両方が使う

export const CITY_KEYS = [
  "city_code",
  "local_government_code",
  "prefecture_code",
  "city_and_county",
  "area_level",
  "parent_city_code",
];
export const SMALL_KEYS = [
  "key_code",
  "prefecture_code",
  "city_code",
  "city_and_county",
  "area_name",
];
export const COMPANY_KEYS = [
  "legal_entity_number",
  "name",
  "company_kind",
  "prefecture_code",
  "city_code",
  "local_government_code",
  "city_and_county",
  "assignment_date",
];

/** Columns of a relation between two companies, besides the two companies themselves */
export const RELATION_KEYS = [
  "relation",
  "category",
  "voting_rights_ratio",
  "shareholding_ratio",
  "ratio",
  "is_trust_account",
  "match_method",
  "period_end",
  "holder_document_id",
  "investee_document_id",
];

/** Columns of the reports that both countries have */
export const REPORT_KEYS = [
  "fiscal_year",
  "period_start",
  "period_end",
  "disclosed_at",
  "superseded_at",
  "is_amendment",
  "accounting_standard",
  "source_url",
];

/** The values of a period, as the dataset has them. An item a country's table lacks is null */
export const ITEMS = [
  "revenue",
  "cost_of_sales",
  "gross_profit",
  "sga_expenses",
  "operating_income",
  "ordinary_income",
  "profit_before_tax",
  "net_income",
  "total_assets",
  "current_assets",
  "total_liabilities",
  "current_liabilities",
  "net_assets",
  "owners_equity",
  "cash_and_equivalents",
  "operating_cash_flow",
  "investing_cash_flow",
  "financing_cash_flow",
  "capital_expenditure",
  "depreciation",
  "research_and_development_expenses",
  "number_of_employees",
  "total_issued_shares",
  "basic_eps",
  "bps",
  "dividend_per_share",
  "operating_margin",
  "roe",
  "roa",
  "equity_ratio",
  "revenue_growth",
] as const;

/** profile.small_area_features の features の並び (area_profile の表の説明と同じ) */
const FEATURES = [
  "population_density",
  "under_15_share",
  "aged_65_over_share",
  "aged_75_over_share",
  "household_size",
  "food_per_1000",
  "grocery_per_1000",
  "shopping_per_1000",
  "medical_per_1000",
  "education_per_1000",
  "nearest_station_distance",
] as const;

/** 国をまたぐ features の並び (world_area_profile の表の説明と同じ)。医療の施設が無いほかは FEATURES と同じ */
const WORLD_FEATURES = FEATURES.filter((name) => name !== "medical_per_1000");

/** 似た地域の切り口ごとに比べる指標が、features の中のどこにあるか */
const aspectsIn = (features: readonly (typeof FEATURES)[number][]) => {
  const positions = (...names: (typeof FEATURES)[number][]) =>
    names.map((name) => features.indexOf(name));
  return {
    people: positions(
      "under_15_share",
      "aged_65_over_share",
      "aged_75_over_share",
      "household_size",
    ),
    shops: positions(
      "population_density",
      "food_per_1000",
      "grocery_per_1000",
      "shopping_per_1000",
    ),
    access: positions("population_density", "education_per_1000", "nearest_station_distance"),
  };
};

/** 日本の町丁目から探すとき (/v1/areas/{code}/similar の by) */
export const SIMILAR_BY = aspectsIn(FEATURES);
/** ほかの国の地域から探すとき (by と country) */
export const SIMILAR_WORLD_BY = aspectsIn(WORLD_FEATURES);
