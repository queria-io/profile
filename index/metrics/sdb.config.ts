// 数字 (データセットの説明ファイルの metrics と annotations.queria.metrics) の索引。
// 数字は名前の一部 (題と別名) で探し、値は数字と軸の値のキーで引く。
// 元の Parquet は dataset-shared の scripts/metric_values.py write が METRICS_DIR に書く (.github/workflows/metrics.yml)。
// この API は読まない。公開の URL から読む画面のためのもの
import { contains } from "static-db-builder/engine/parquet";
import { exact } from "static-db-builder/engine/sstable";
import { folder } from "static-db-builder/source/folder";
import { views } from "static-db-builder/source/views";

import { host, output } from "../shared.ts";

const { METRICS_DIR } = process.env;
if (!METRICS_DIR) throw new Error("METRICS_DIR is not set");

export default {
  source: views(folder(METRICS_DIR), {
    metrics: "select * from metrics",
    names: "select * from names",
    values: "select * from values",
    // 順位と地図のための一覧。数字ごとに全部の行を読むので、推移 (series) は持たない
    lists: "select metric_key, value_key, axes, value, period from values",
  }),
  schema: "metrics",
  indexes: {
    metrics: { byKey: exact("metric_key") },
    names: { search: contains("term", { normalize: ["nfkc", "lowercase"] }) },
    values: { byKey: exact("value_key") },
    lists: { byMetric: exact("metric_key") },
  },
  host: host("metrics"),
  output: output("metrics"),
};
