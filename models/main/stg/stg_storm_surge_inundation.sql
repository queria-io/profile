-- 高潮浸水想定区域 (国土数値情報 A49)
SELECT prefecture_code, data_year, depth_label, depth_min_m, depth_max_m, geometry
FROM nlftp.hazard.storm_surge_inundation_areas
