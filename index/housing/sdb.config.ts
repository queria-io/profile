// 住宅の価格・家賃・所得の索引。国か、国と州・都道府県の組で、その地域の値と下の地域の一覧を引く。
// 元の Parquet は tables.py が TABLES_DIR に書く (.github/workflows/index.yml)。公開の URL から読む画面が使う
import { exact } from "static-db-builder/engine/sstable";

import { host, output, tables } from "../shared.ts";

export default {
  source: tables({
    places: "select * from places",
    countries: "select * from countries",
    cities: "select * from cities",
  }),
  schema: "housing",
  indexes: {
    places: { byPage: exact("page_key") },
    countries: { byCountry: exact("country") },
    cities: { byList: exact("list_key") },
  },
  host: host("housing"),
  output: output("housing"),
};
