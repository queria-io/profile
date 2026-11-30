-- depends_on: {{ ref('inundation') }}
-- 区域のデータを収録している地域。Worker は点が区域の外のとき、この表で「区域の外」と「収録していない」を分ける。
-- 市区町村は区のコード (境界タイルの city と同じ) で持つ。政令指定都市のコードで収録している区域は、その市の区すべてに広げる
-- as_of は、その地域で区域のデータを作った年度 (内水・高潮・津波は地域ごとの整備年度の最新、用途地域・土砂災害は版の年度)。
-- 点が区域の外のとき、Worker は「区域の外」の時点としてこの値を返す
WITH listed AS (
  SELECT 'use_district' AS layer, city_code AS area_code, '2025' AS as_of FROM {{ ref('stg_use_district') }} GROUP BY ALL
  UNION
  SELECT 'pluvial_flood', city_code, max(data_year)::VARCHAR FROM {{ ref('stg_pluvial_flood_inundation') }} GROUP BY ALL
  UNION
  SELECT 'storm_surge', prefecture_code, max(data_year)::VARCHAR FROM {{ ref('stg_storm_surge_inundation') }} GROUP BY ALL
  UNION
  SELECT 'tsunami', prefecture_code, max(data_year)::VARCHAR FROM {{ ref('stg_tsunami_inundation') }} GROUP BY ALL
  UNION
  SELECT 'landslide', prefecture_code, '2025' FROM {{ ref('stg_landslide_hazard_area') }} GROUP BY ALL
)
SELECT layer, area_code, as_of FROM listed
UNION
SELECT l.layer, m.city_code, l.as_of
FROM listed AS l
JOIN {{ ref('stg_municipality') }} AS m ON m.designated_city_code = l.area_code
ORDER BY layer, area_code
