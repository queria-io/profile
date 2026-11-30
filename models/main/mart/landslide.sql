-- depends_on: {{ ref('inundation') }}
-- 土砂災害警戒区域・特別警戒区域の多角形を 3 次メッシュで切り分けた表。
-- 警戒区域と特別警戒区域は同じ場所に重なるので、Worker は点を含む行を全部返す
WITH zones AS (
  SELECT *, '2025' AS as_of FROM {{ ref('stg_landslide_hazard_area') }}
),
{{ clip_to_mesh('zones', ['phenomenon_code', 'phenomenon', 'zone_code', 'zone_type', 'is_designated', 'zone_name', 'as_of']) }}
ORDER BY mesh1_code, mesh_code, phenomenon_code, zone_code
