// 会社が出てくるデータの索引。公式サイトと有価証券報告書へのリンクと、会社が出てくる表ごとの件数と上位の行を、法人番号で引く。
// 元の Parquet は tables.py が TABLES_DIR に書く (.github/workflows/index.yml)。
// この API は読まない。公開の URL から読む画面のためのもの
import { exact } from "static-db-builder/engine/sstable";

import { host, output, tables } from "../shared.ts";

export default {
  source: tables({ companies: "select * from companies" }),
  schema: "company_data",
  indexes: { companies: { byId: exact("company_id") } },
  host: host("company_data"),
  output: output("company_data"),
};
