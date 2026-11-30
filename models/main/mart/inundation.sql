-- 洪水・内水・高潮・津波の浸水想定区域を 1 つの表にし、3 次メッシュで切り分けた表。
-- Worker は点のメッシュの行だけを読み、点を含む行を hazard ごとにまとめる
WITH zones AS (
  SELECT 'flood' AS hazard, river_name, depth_label, depth_min_m, depth_max_m, '2025' AS as_of, geometry
  FROM {{ ref('stg_flood_inundation') }}
  UNION ALL
  SELECT 'pluvial_flood', NULL, depth_label, depth_min_m, depth_max_m, data_year::VARCHAR, geometry
  FROM {{ ref('stg_pluvial_flood_inundation') }}
  UNION ALL
  SELECT 'storm_surge', NULL, depth_label, depth_min_m, depth_max_m, data_year::VARCHAR, geometry
  FROM {{ ref('stg_storm_surge_inundation') }}
  UNION ALL
  SELECT 'tsunami', NULL, depth_label, depth_min_m, depth_max_m, data_year::VARCHAR, geometry
  FROM {{ ref('stg_tsunami_inundation') }}
),
{{ clip_to_mesh('zones', ['hazard', 'river_name', 'depth_label', 'depth_min_m', 'depth_max_m', 'as_of']) }}
ORDER BY mesh1_code, mesh_code, hazard
