-- depends_on: {{ ref('inundation') }}
-- 用途地域の多角形を 3 次メッシュで切り分けた表。Worker は点のメッシュの行だけを読み、点を含む行を探す
WITH districts AS (
  SELECT *, '2025' AS as_of FROM {{ ref('stg_use_district') }}
),
{{ clip_to_mesh('districts', ['city_code', 'use_district_code', 'use_district', 'floor_area_ratio', 'building_coverage_ratio', 'as_of']) }}
ORDER BY mesh1_code, mesh_code, use_district_code
