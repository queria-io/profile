// 会社のページの索引。会社のカードはキー (JP-<法人番号>・US-<CIK>) で、一覧は名前の一部か証券コードの先頭で、
// 上位 100 社の順位は国・指標・業種 (JP/revenue/ など) で引く。
// この API は読まない。公開の URL から読む画面のためのもの
import { contains, prefix } from "static-db-builder/engine/parquet";
import { exact } from "static-db-builder/engine/sstable";

import { dataset, host, output } from "../shared.ts";

const partOf = (column: string) => contains(column, { normalize: ["nfkc", "lowercase"] });
const LISTED = `page_key, country, company_id, name, name_en, ticker, location, industry, is_listed,
  latest_revenue, latest_revenue_currency`;

export default {
  source: dataset("company_profile", {
    pages: "select * from company_pages",
    names: `select ${LISTED} from company_names`,
    // 名前と同じ英語名 (米国の会社) は names で引けるので、違うものだけにする
    english_names: `select ${LISTED} from company_names where lower(name_en) <> lower(name)`,
    tickers: `select ${LISTED} from company_names where ticker is not null`,
    rankings: "select * from company_rankings",
  }),
  schema: "profile",
  indexes: {
    pages: { byKey: exact("page_key") },
    names: { search: partOf("name") },
    english_names: { search: partOf("name_en") },
    tickers: { byTicker: prefix("ticker") },
    rankings: { byKey: exact("ranking_key") },
  },
  host: host("company_page"),
  output: output("company_page"),
};
