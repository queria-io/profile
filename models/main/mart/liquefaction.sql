-- depends_on: {{ ref('inundation') }}
-- 液状化の発生傾向。250m メッシュのコードの順に並べ、Worker は点のメッシュコードの 1 行を引く
SELECT
  left(mesh_code, 4) AS mesh1_code,
  mesh_code,
  landform_code,
  landform,
  liquefaction_level,
  liquefaction_note
FROM {{ ref('stg_liquefaction_tendency') }}
ORDER BY mesh1_code, mesh_code
