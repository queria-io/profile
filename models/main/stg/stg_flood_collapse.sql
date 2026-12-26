-- 家屋倒壊等氾濫想定区域 (国土数値情報 A31a)
SELECT river_name, hazard_class, hazard_label, geometry
FROM nlftp.hazard.flood_collapse_areas
