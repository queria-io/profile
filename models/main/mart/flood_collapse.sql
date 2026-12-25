-- 家屋倒壊等氾濫想定区域 (氾濫流・河岸侵食) を 3 次メッシュで切り分けた表。
-- 氾濫流と河岸侵食、河川ごとの区域は同じ場所に重なるので、Worker は点を含む行を全部返す
WITH zones AS (
  SELECT *, '2025' AS as_of FROM {{ ref('stg_flood_collapse') }}
),
{{ clip_to_mesh('zones', ['river_name', 'hazard_class', 'hazard_label', 'as_of']) }}
ORDER BY mesh1_code, mesh_code, hazard_class
