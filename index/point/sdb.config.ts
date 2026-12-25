import { all, covers } from "static-db-builder/engine/parquet";
import { exact } from "static-db-builder/engine/sstable";

import { dataset, host, output } from "../shared.ts";

// covers() は GeoJSON の文字列を受ける
const GEOMETRY = "ST_AsGeoJSON(geometry)::varchar as geometry";

/** 浸水は種類ごとに索引を分け、指定されなかった種類を読まずに済ませる */
const inundation = (hazard: string, columns = "") =>
  `select ${columns} depth_label, depth_min_m, depth_max_m, as_of, ${GEOMETRY}
   from inundation where hazard = '${hazard}'`;

const at = { at: covers("geometry") };

export default {
  source: dataset("point_profile", {
    use_district: `select use_district_code, use_district, floor_area_ratio, building_coverage_ratio, as_of, ${GEOMETRY}
      from use_district`,
    flood: inundation("flood", "river_name,"),
    pluvial_flood: inundation("pluvial_flood"),
    storm_surge: inundation("storm_surge"),
    tsunami: inundation("tsunami"),
    landslide: `select phenomenon_code, phenomenon, zone_code, zone_type, is_designated, zone_name, as_of, ${GEOMETRY}
      from landslide`,
    liquefaction:
      "select mesh_code, landform, liquefaction_level, liquefaction_note from liquefaction",
  }),
  schema: "main",
  indexes: {
    use_district: at,
    flood: at,
    pluvial_flood: at,
    storm_surge: at,
    tsunami: at,
    landslide: at,
    liquefaction: { byMesh: exact("mesh_code") },
    coverage: { all: all({ order: ["layer", "area_code", "as_of"] }) },
  },
  // 高潮と津波は一部の地域に偏り、自動の分け方では 1 回に読む量が上限の 64 KiB を超えるファイルが出る
  tables: {
    storm_surge_at: { layout: { buckets: 8_192 } },
    tsunami_at: { layout: { buckets: 32_768 } },
  },
  host: host("point"),
  output: output("point"),
};
