-- 洪水の浸水継続時間 (想定最大規模) の区域を 3 次メッシュで切り分けた表。
-- 河川ごとの区域が同じ場所に重なるので、Worker は点を含む行を全部読み、duration_rank の大きい行を先頭にする
WITH zones AS (
  SELECT *, '2025' AS as_of FROM {{ ref('stg_flood_duration') }}
),
{{ clip_to_mesh('zones', ['river_name', 'duration_rank', 'duration_label', 'as_of']) }}
ORDER BY mesh1_code, mesh_code, duration_rank DESC
