-- 内水浸水想定区域 (国土数値情報 A51)
SELECT admin_code AS city_code, data_year, depth_label, depth_min_m, depth_max_m, geometry
FROM nlftp.hazard.pluvial_flood_inundation
