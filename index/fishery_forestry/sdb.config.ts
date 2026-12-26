// 水産物と林産物の索引。種類・品目・国の組で産地・部門・値段を、種類と地域でその地域の品目の一覧を引く。
// 元の Parquet は tables.py が TABLES_DIR に書く (.github/workflows/index.yml)。公開の URL から読む画面が使う
import { exact } from "static-db-builder/engine/sstable";

import { host, output, tables } from "../shared.ts";

export default {
  source: tables({ products: "select * from products", areas: "select * from areas" }),
  schema: "fishery_forestry",
  indexes: { products: { byPage: exact("page_key") }, areas: { byArea: exact("area_key") } },
  host: host("fishery_forestry"),
  output: output("fishery_forestry"),
};
