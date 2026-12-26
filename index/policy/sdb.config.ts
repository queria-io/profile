// 法令と国の事業 (行政事業レビュー) の索引。ID で 1 件を、名前の一部で候補を、順位の種類で上位 50 件を引く。
// 元の Parquet は tables.py が TABLES_DIR に書く (.github/workflows/index.yml)。
// この API は読まない。公開の URL から読む画面のためのもの
import { contains } from "static-db-builder/engine/parquet";
import { exact } from "static-db-builder/engine/sstable";

import { host, output, tables } from "../shared.ts";

export default {
  source: tables({
    laws: "select * from laws",
    projects: "select * from projects",
    names: "select * from names",
    rankings: "select * from rankings",
  }),
  schema: "policy",
  indexes: {
    laws: { byId: exact("law_id") },
    projects: { byId: exact("project_id") },
    names: { search: contains("search_text", { normalize: ["nfkc", "lowercase"] }) },
    rankings: { byKey: exact("ranking_key") },
  },
  host: host("policy"),
  output: output("policy"),
};
