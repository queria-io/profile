import { exact } from "static-db-builder/engine/sstable";
import { nearest } from "static-db-builder/engine/vector";

import { SIMILAR_BY, SMALL_KEYS } from "../../src/columns.ts";
import { dataset, host, output } from "../shared.ts";

/** ベクトルのある町丁目だけの表に、応答の area に要る列を足す。positions を渡すと、その位置の指標だけのベクトルにする */
const areas = (positions?: number[]) => `
  select ${SMALL_KEYS.map((c) => `s.${c}`).join(", ")},
    ${positions ? `[${positions.map((i) => `f.features[${i + 1}]`).join(", ")}]` : "f.features"} as features
  from small_area_features f join indicators_by_small_area s using (key_code)
  order by key_code`;

const search = nearest("features", { metric: "euclidean" });

export default {
  // 似た町丁目 (/v1/areas/{code}/similar)。切り口 (by) ごとに表を分ける
  source: dataset("area_profile", {
    similar_areas: areas(),
    similar_people: areas(SIMILAR_BY.people),
    similar_shops: areas(SIMILAR_BY.shops),
    similar_access: areas(SIMILAR_BY.access),
  }),
  schema: "profile",
  indexes: {
    similar_areas: { byCode: exact("key_code"), nearest: search },
    similar_people: { nearest: search },
    similar_shops: { nearest: search },
    similar_access: { nearest: search },
  },
  host: host("similar"),
  output: output("similar"),
};
