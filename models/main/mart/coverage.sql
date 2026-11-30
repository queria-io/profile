-- depends_on: {{ ref('inundation') }}
-- 区域のデータを収録している地域。Worker は点が区域の外のとき、この表で「区域の外」と「収録していない」を分ける。
-- 市区町村は区のコード (境界タイルの city と同じ) で持つ。政令指定都市のコードで収録している区域は、その市の区すべてに広げる
WITH listed AS (
  SELECT DISTINCT 'use_district' AS layer, city_code AS area_code FROM {{ ref('stg_use_district') }}
  UNION
  SELECT DISTINCT 'pluvial_flood', city_code FROM {{ ref('stg_pluvial_flood_inundation') }}
  UNION
  SELECT DISTINCT 'storm_surge', prefecture_code FROM {{ ref('stg_storm_surge_inundation') }}
  UNION
  SELECT DISTINCT 'tsunami', prefecture_code FROM {{ ref('stg_tsunami_inundation') }}
  UNION
  SELECT DISTINCT 'landslide', prefecture_code FROM {{ ref('stg_landslide_hazard_area') }}
)
SELECT layer, area_code FROM listed
UNION
SELECT l.layer, m.city_code
FROM listed AS l
JOIN {{ ref('stg_municipality') }} AS m ON m.designated_city_code = l.area_code
ORDER BY layer, area_code
