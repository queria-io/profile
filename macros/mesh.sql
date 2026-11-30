{#
  標準地域メッシュ (JIS X 0410) のコードを作る DuckDB のマクロ。on-run-start で作る (dbt_project.yml)。
  Worker (src/mesh.ts) も同じ式で点のメッシュコードを出すので、片方だけ変えない。

  - mesh_i(lat)・mesh_j(lng): 1km メッシュ (3 次メッシュ) の行と列の通し番号。緯度 30 秒・経度 45 秒ごと
  - mesh3_code(i, j): 通し番号から 8 桁の 3 次メッシュコード
  - mesh_cell(i, j): 3 次メッシュの範囲の四角形
  - mesh4_code(lng, lat): 250m メッシュ (3 次メッシュの 2 分の 1 の 4 分の 1) の 10 桁のコード
#}
{% macro create_mesh_macros() %}
CREATE OR REPLACE TEMP MACRO mesh_i(lat) AS floor(lat * 120)::BIGINT;
CREATE OR REPLACE TEMP MACRO mesh_j(lng) AS floor((lng - 100) * 80)::BIGINT;
CREATE OR REPLACE TEMP MACRO mesh3_code(i, j) AS
  lpad((i // 80)::VARCHAR, 2, '0') || lpad((j // 80)::VARCHAR, 2, '0')
  || ((i % 80) // 10)::VARCHAR || ((j % 80) // 10)::VARCHAR
  || (i % 10)::VARCHAR || (j % 10)::VARCHAR;
CREATE OR REPLACE TEMP MACRO mesh_cell(i, j) AS
  ST_MakeEnvelope(100 + j / 80, i / 120, 100 + (j + 1) / 80, (i + 1) / 120);
CREATE OR REPLACE TEMP MACRO mesh4_code(lng, lat) AS
  mesh3_code(floor(lat * 480)::BIGINT // 4, floor((lng - 100) * 320)::BIGINT // 4)
  || ((floor(lat * 480)::BIGINT // 2) % 2 * 2 + (floor((lng - 100) * 320)::BIGINT // 2) % 2 + 1)::VARCHAR
  || (floor(lat * 480)::BIGINT % 2 * 2 + floor((lng - 100) * 320)::BIGINT % 2 + 1)::VARCHAR;
{% endmacro %}

{#
  多角形を 3 次メッシュで切り分ける。1 行が 1 つのメッシュの中の部分になり、mesh_code と geometry を持つ。
  1 つのメッシュに収まる多角形は切らずにそのまま残す。relation は geometry 列を持つ表 (ref か CTE の名前)。
  CTE を続けて書いてから SELECT を出すので、呼ぶ側は WITH <relation> AS (...), の後ろに置く
#}
{% macro clip_to_mesh(relation, columns) %}
bounds AS (
  SELECT
    {{ columns | join(', ') }},
    geometry,
    mesh_i(ST_YMin(geometry)) AS i0,
    mesh_i(ST_YMax(geometry)) AS i1,
    mesh_j(ST_XMin(geometry)) AS j0,
    mesh_j(ST_XMax(geometry)) AS j1
  FROM {{ relation }}
  WHERE geometry IS NOT NULL AND NOT ST_IsEmpty(geometry)
),
cells AS (
  SELECT * EXCLUDE (i0, i1, j0, j1), i0 = i1 AND j0 = j1 AS whole, unnest(range(i0, i1 + 1)) AS i, j0, j1
  FROM bounds
),
pieces AS (
  SELECT
    {{ columns | join(', ') }},
    mesh3_code(i, j) AS mesh_code,
    CASE WHEN whole THEN geometry
      ELSE ST_CollectionExtract(ST_Intersection(geometry, mesh_cell(i, j)), 3)
    END AS geometry
  FROM (SELECT * EXCLUDE (j0, j1), unnest(range(j0, j1 + 1)) AS j FROM cells)
)
SELECT
  left(mesh_code, 4) AS mesh1_code,
  mesh_code,
  {{ columns | join(', ') }},
  geometry
FROM pieces
WHERE NOT ST_IsEmpty(geometry)
{% endmacro %}
