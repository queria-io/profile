-- 津波浸水想定 (国土数値情報 A40)
SELECT prefecture_code, data_year, depth_label, depth_min_m, depth_max_m, geometry
FROM nlftp.hazard.tsunami_inundation_areas
