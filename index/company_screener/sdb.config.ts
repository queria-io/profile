// 会社の絞り込みの索引。最新の決算期の数字を 1 社 1 行で持ち、画面は全部の会社を 1 度に読んで条件で選ぶ。
// この API は読まない。公開の URL から読む画面のためのもの
import { all } from "static-db-builder/engine/parquet";

import { dataset, host, output, select } from "../shared.ts";

// 金額は米ドルで持ち、ほかの通貨は行ごとの率を掛けて出す。average は売上高と利益に、closing は時価総額に使う
const AMOUNTS = [
  ...["market_cap", "revenue", "net_income"].map((name) => `${name}_usd`),
  ...["jpy", "eur", "gbp", "inr"].flatMap((name) => [
    `usd_${name}_average_rate`,
    `usd_${name}_closing_rate`,
  ]),
];
const RATIOS = [
  "operating_margin",
  "roe",
  "equity_ratio",
  "revenue_growth",
  "revenue_growth_3y",
  "per",
  "pbr",
  "dividend_yield",
];

export default {
  source: dataset("company_profile", {
    companies: `select ${select([
      "country",
      "company_id",
      "headquarters_country_code",
      "name",
      "name_en",
      "ticker",
      "industry_group",
      "industry_group_name",
      "industry_group_name_en",
    ])}, period_end::varchar as period_end, ${select([...AMOUNTS, ...RATIOS])},
      number_of_employees::double as number_of_employees, source_url
      from company_comparison`,
  }),
  schema: "profile",
  indexes: { companies: { all: all({ order: ["country", "company_id"] }) } },
  host: host("company_screener"),
  output: output("company_screener"),
};
