// 病気の索引。病気と国の組で患者数・死亡数・健診・薬の統計を、国でその国の病気の一覧を引く。
// 元の Parquet は tables.py が TABLES_DIR に書く (.github/workflows/index.yml)。公開の URL から読む画面が使う
import { exact } from "static-db-builder/engine/sstable";

import { host, output, tables } from "../shared.ts";

export default {
  source: tables({ diseases: "select * from diseases", lists: "select * from lists" }),
  schema: "disease",
  indexes: { diseases: { byPage: exact("page_key") }, lists: { byCountry: exact("list_key") } },
  host: host("disease"),
  output: output("disease"),
};
