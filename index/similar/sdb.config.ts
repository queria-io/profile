import { exact } from "static-db-builder/engine/sstable";
import { nearest } from "static-db-builder/engine/vector";

import { SMALL_KEYS } from "../../src/columns.ts";
import { dataset, host, output } from "../shared.ts";

export default {
  source: dataset("area_profile", {
    // 似た町丁目 (/v1/areas/{code}/similar)。ベクトルのある町丁目だけの表に、応答の area に要る列を足す
    similar_areas: `select ${SMALL_KEYS.map((c) => `s.${c}`).join(", ")}, f.features
      from small_area_features f join indicators_by_small_area s using (key_code)
      order by key_code`,
  }),
  schema: "profile",
  indexes: {
    similar_areas: {
      byCode: exact("key_code"),
      nearest: nearest("features", { metric: "euclidean" }),
    },
  },
  host: host("similar"),
  output: output("similar"),
};
