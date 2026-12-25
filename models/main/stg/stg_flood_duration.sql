-- 洪水の浸水継続時間 (国土数値情報 A31a、想定最大規模)
SELECT river_name, duration_rank, duration_label, geometry
FROM nlftp.hazard.flood_duration_areas
