// 会社が出てくるデータの索引。公式サイトと有価証券報告書へのリンクと、会社が出てくる表ごとの件数と上位の行を、法人番号で引く。
// 元の Parquet は tables.py が COMPANY_DATA_DIR に書く (.github/workflows/index.yml)。
// この API は読まない。公開の URL から読む画面のためのもの
import { exact } from "static-db-builder/engine/sstable";
import { folder } from "static-db-builder/source/folder";
import { views } from "static-db-builder/source/views";

import { host, output } from "../shared.ts";

const { COMPANY_DATA_DIR } = process.env;
if (!COMPANY_DATA_DIR) throw new Error("COMPANY_DATA_DIR is not set");

export default {
  source: views(folder(COMPANY_DATA_DIR), { companies: "select * from companies" }),
  schema: "company_data",
  indexes: { companies: { byId: exact("company_id") } },
  host: host("company_data"),
  output: output("company_data"),
};
