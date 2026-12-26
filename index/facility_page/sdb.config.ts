// 学校・駅・病院のページの索引。ID で 1 件を、種類と地域で一覧を引く。
// 元の Parquet は tables.py が TABLES_DIR に書く (.github/workflows/index.yml)。
// この API は読まない。公開の URL から読む画面のためのもの
import { exact } from "static-db-builder/engine/sstable";

import { host, output, tables } from "../shared.ts";

export default {
  source: tables({
    schools: "select * from schools",
    stations: "select * from stations",
    hospitals: "select * from hospitals",
    lists: "select * from lists",
  }),
  schema: "facility_page",
  indexes: {
    schools: { byId: exact("id") },
    stations: { byId: exact("id") },
    hospitals: { byId: exact("id") },
    lists: { byKey: exact("key") },
  },
  host: host("facility_page"),
  output: output("facility_page"),
};
