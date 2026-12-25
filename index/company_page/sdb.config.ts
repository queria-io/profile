// 会社のページの索引。会社のカードはキー (JP-<法人番号>・US-<CIK>) で、一覧は名前の一部か証券コードの先頭で引く。
// この API は読まない。公開の URL から読む画面のためのもの
import { contains, prefix } from "static-db-builder/engine/parquet";
import { exact } from "static-db-builder/engine/sstable";

import { dataset, host, output } from "../shared.ts";

const search = contains("name", { normalize: ["nfkc", "lowercase"] });
const LISTED =
  "page_key, country, company_id, name, name_en, ticker, location, industry, is_listed";

export default {
  source: dataset("company_profile", {
    pages: "select * from company_pages",
    names: `select ${LISTED}, latest_revenue, latest_revenue_currency from company_names`,
    english_names: `select ${LISTED}, latest_revenue, latest_revenue_currency from company_names where name_en is not null`,
    tickers: `select ${LISTED}, latest_revenue, latest_revenue_currency from company_names where ticker is not null`,
  }),
  schema: "profile",
  indexes: {
    pages: { byKey: exact("page_key") },
    names: { search },
    english_names: { search: contains("name_en", { normalize: ["nfkc", "lowercase"] }) },
    tickers: { byTicker: prefix("ticker") },
  },
  host: host("company_page"),
  output: output("company_page"),
};
