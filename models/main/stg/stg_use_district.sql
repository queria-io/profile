-- 用途地域 (令和7年度の都市計画決定GISデータ)
SELECT
  city_code,
  use_district_code,
  use_district,
  floor_area_ratio,
  building_coverage_ratio,
  geom AS geometry
FROM reinfolib.urban_planning.mart_use_districts
