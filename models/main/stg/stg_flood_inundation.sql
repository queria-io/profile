-- 洪水浸水想定区域 (想定最大規模、国土数値情報 A31a)。浸水深のランクを他の浸水と同じ下限・上限 (m) にする
SELECT
  river_name,
  depth_label,
  CASE depth_rank WHEN 1 THEN NULL WHEN 2 THEN 0.5 WHEN 3 THEN 3.0 WHEN 4 THEN 5.0 WHEN 5 THEN 10.0 WHEN 6 THEN 20.0 END AS depth_min_m,
  CASE depth_rank WHEN 1 THEN 0.5 WHEN 2 THEN 3.0 WHEN 3 THEN 5.0 WHEN 4 THEN 10.0 WHEN 5 THEN 20.0 WHEN 6 THEN NULL END AS depth_max_m,
  geometry
FROM nlftp.hazard.flood_inundation
