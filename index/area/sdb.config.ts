import { exact } from "static-db-builder/engine/sstable";

import { CITY, columnsOf, FACILITIES, SMALL } from "../../src/indicators.ts";
import { CITY_KEYS, SMALL_KEYS } from "../../src/columns.ts";
import { dataset, host, output, select } from "../shared.ts";

export default {
  source: dataset("area_profile", {
    cities: `select ${select(columnsOf(CITY, CITY_KEYS), ["fiscal_capacity_index"])} from indicators_by_city`,
    // 全国地方公共団体コードの無い行があるので、コードのある行だけの表を別に作る
    cities_with_local_government_code: `select ${select(columnsOf(CITY, CITY_KEYS), ["fiscal_capacity_index"])}
      from indicators_by_city where local_government_code is not null`,
    // 町丁目の施設の件数は、飲食店を営業している見込みの合計で数えた小数なので、整数に丸める
    small_areas: `select * replace (${FACILITIES.map((c) => `${c}::bigint as ${c}`).join(", ")})
      from (select ${select(columnsOf(SMALL, SMALL_KEYS))} from indicators_by_small_area)`,
    // 人口と世帯数の推移。1 行が地域と出典 (国勢調査・住民基本台帳) の 1 組で、出典ごとに別の系列にする
    population_history: `select area_code, any_value(area_level) as area_level, source,
        list({ reference_date: reference_date, population: population, households: households } order by reference_date) as history
      from population_by_area group by area_code, source`,
  }),
  schema: "profile",
  indexes: {
    cities: { byCode: exact("city_code") },
    cities_with_local_government_code: { byCode: exact("local_government_code") },
    small_areas: { byCode: exact("key_code") },
    population_history: { byArea: exact("area_code") },
  },
  host: host("area"),
  output: output("area"),
};
