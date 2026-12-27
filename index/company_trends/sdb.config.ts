// 会社の数字の推移の索引。決算期ごとの業績・財務・現金の動き・投資・従業員・株価の指標と、事業ごとの売上高を、国と会社の ID で引く。
// 元の Parquet は tables.py が TABLES_DIR に書く (.github/workflows/index.yml)。
// この API は読まない。公開の URL から読む画面のためのもの
import { exact } from "static-db-builder/engine/sstable";

import { host, output, tables } from "../shared.ts";

export default {
  source: tables({ companies: "select * from companies" }),
  schema: "company_trends",
  indexes: { companies: { byKey: exact("page_key") } },
  host: host("company_trends"),
  output: output("company_trends"),
};
