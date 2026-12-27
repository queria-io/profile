import { exact } from "static-db-builder/engine/sstable";
import { nearest } from "static-db-builder/engine/vector";

import { SIMILAR_WORLD_BY } from "../../src/columns.ts";
import { dataset, host, output } from "../shared.ts";

/** country の地域。positions を渡すと、その位置の指標だけのベクトルにする */
const areas = (country: "US" | "GB", positions?: number[]) => `
  select area_code, i.locality_name || ', ' || i.region_name as name,
    round(i.latitude, 6) as latitude, round(i.longitude, 6) as longitude,
    ${positions ? `[${positions.map((i) => `f.features[${i + 1}]`).join(", ")}]` : "f.features"} as features
  from small_area_features f join indicators_by_small_area i using (country_code, area_code)
  where country_code = '${country}'
  order by area_code`;

const search = nearest("features", { metric: "euclidean" });

export default {
  // 日本の町丁目に似た、ほかの国の地域 (/v1/areas/{code}/similar の country)。国と切り口 (by) ごとに表を分ける
  source: dataset("world_area_profile", {
    towns:
      "select area_code, features from small_area_features where country_code = 'JP' order by area_code",
    us: areas("US"),
    us_people: areas("US", SIMILAR_WORLD_BY.people),
    us_shops: areas("US", SIMILAR_WORLD_BY.shops),
    us_access: areas("US", SIMILAR_WORLD_BY.access),
    gb: areas("GB"),
    gb_people: areas("GB", SIMILAR_WORLD_BY.people),
    gb_shops: areas("GB", SIMILAR_WORLD_BY.shops),
    gb_access: areas("GB", SIMILAR_WORLD_BY.access),
  }),
  schema: "profile",
  indexes: {
    towns: { byCode: exact("area_code") },
    us: { nearest: search },
    us_people: { nearest: search },
    us_shops: { nearest: search },
    us_access: { nearest: search },
    gb: { nearest: search },
    gb_people: { nearest: search },
    gb_shops: { nearest: search },
    gb_access: { nearest: search },
  },
  host: host("similar_world"),
  output: output("similar_world"),
};
