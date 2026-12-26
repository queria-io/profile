// 野菜の索引。野菜と国の組で産地・価格・輸入を、地域でその地域の野菜の一覧を引く。
// 元の Parquet は tables.py が TABLES_DIR に書く (.github/workflows/index.yml)。
// API (src/crops.ts) と、公開の URL から読む画面が使う
import { exact } from "static-db-builder/engine/sstable";

import { host, output, tables } from "../shared.ts";

export default {
  source: tables({ crops: "select * from crops", areas: "select * from areas" }, "crop"),
  schema: "crop",
  indexes: { crops: { byPage: exact("page_key") }, areas: { byArea: exact("area_key") } },
  host: host("crop"),
  output: output("crop"),
};
