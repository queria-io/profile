import { exact } from "static-db-builder/engine/sstable";

import { CITY, columnsOf, SMALL } from "../../src/indicators.ts";
import { CITY_KEYS, SMALL_KEYS } from "../../src/columns.ts";
import { dataset, host, output, select } from "../shared.ts";

export default {
  source: dataset("area_profile", {
    cities: `select ${select(columnsOf(CITY, CITY_KEYS), ["fiscal_capacity_index"])} from indicators_by_city`,
    // 全国地方公共団体コードの無い行があるので、コードのある行だけの表を別に作る
    cities_with_local_government_code: `select ${select(columnsOf(CITY, CITY_KEYS), ["fiscal_capacity_index"])}
      from indicators_by_city where local_government_code is not null`,
    small_areas: `select ${select(columnsOf(SMALL, SMALL_KEYS))} from indicators_by_small_area`,
  }),
  schema: "profile",
  indexes: {
    cities: { byCode: exact("city_code") },
    cities_with_local_government_code: { byCode: exact("local_government_code") },
    small_areas: { byCode: exact("key_code") },
  },
  host: host("area"),
  output: output("area"),
};
