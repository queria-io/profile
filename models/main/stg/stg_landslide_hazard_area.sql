-- 土砂災害警戒区域・特別警戒区域 (国土数値情報 A33)
SELECT
  prefecture_code,
  phenomenon_code,
  phenomenon,
  zone_code,
  zone_type,
  is_designated,
  zone_name,
  geometry
FROM nlftp.hazard.landslide_hazard_areas
