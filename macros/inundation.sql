{#
  浸水想定区域 (洪水・内水・高潮・津波) を 3 次メッシュで切り分けた行のうち、1 次メッシュの緯度の帯
  (mesh1_code の先頭 2 桁) が lo 以上 hi 未満のもの。mesh1_code・mesh_code・hazard の順に並べる。

  全国の行 (約 3,000 万行・WKB で 12GB) を 1 回で並べ替えると、メモリの上限に達して止まることがあった。
  models/main/mart/inundation.sql は帯ごとにこのマクロを呼び、最初の帯で表を作り、残りの帯を post-hook で足す。
  帯は 1 次メッシュの境で分けるので、1 つの 1 次メッシュのファイルは 1 つの帯から書かれ、メッシュコードの順に並ぶ。

  post-hook では ephemeral の stg を参照できないので、元のテーブルを直接読む
#}
{% macro inundation_band(lo, hi) %}
SELECT * FROM (
WITH zones AS (
  -- 洪水 (想定最大規模、A31a 2025 年度)。浸水深のランクを他の浸水と同じ下限・上限 (m) にする
  SELECT
    'flood' AS hazard,
    river_name,
    depth_label,
    CASE depth_rank WHEN 1 THEN NULL WHEN 2 THEN 0.5 WHEN 3 THEN 3.0 WHEN 4 THEN 5.0 WHEN 5 THEN 10.0 WHEN 6 THEN 20.0 END AS depth_min_m,
    CASE depth_rank WHEN 1 THEN 0.5 WHEN 2 THEN 3.0 WHEN 3 THEN 5.0 WHEN 4 THEN 10.0 WHEN 5 THEN 20.0 WHEN 6 THEN NULL END AS depth_max_m,
    '2025' AS as_of,
    geometry
  FROM nlftp.hazard.flood_inundation_areas
  -- 帯にかかる区域だけを切る。外接矩形の列で先に絞る
  WHERE ymax >= {{ lo }} / 1.5 AND ymin < {{ hi }} / 1.5
  UNION ALL
  SELECT 'pluvial_flood', NULL, depth_label, depth_min_m, depth_max_m, data_year::VARCHAR, geometry
  FROM nlftp.hazard.pluvial_flood_inundation_areas
  WHERE ST_YMax(geometry) >= {{ lo }} / 1.5 AND ST_YMin(geometry) < {{ hi }} / 1.5
  UNION ALL
  SELECT 'storm_surge', NULL, depth_label, depth_min_m, depth_max_m, data_year::VARCHAR, geometry
  FROM nlftp.hazard.storm_surge_inundation_areas
  WHERE ST_YMax(geometry) >= {{ lo }} / 1.5 AND ST_YMin(geometry) < {{ hi }} / 1.5
  UNION ALL
  SELECT 'tsunami', NULL, depth_label, depth_min_m, depth_max_m, data_year::VARCHAR, geometry
  FROM nlftp.hazard.tsunami_inundation_areas
  WHERE ST_YMax(geometry) >= {{ lo }} / 1.5 AND ST_YMin(geometry) < {{ hi }} / 1.5
),
{{ clip_to_mesh('zones', ['hazard', 'river_name', 'depth_label', 'depth_min_m', 'depth_max_m', 'as_of']) }}
)
WHERE left(mesh1_code, 2)::INTEGER >= {{ lo }} AND left(mesh1_code, 2)::INTEGER < {{ hi }}
ORDER BY mesh1_code, mesh_code, hazard
{% endmacro %}
