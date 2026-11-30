{#
  標準地域メッシュ (JIS X 0410) のコードの式。引数の SQL の式をそのまま埋め込む。
  DuckDB の TEMP MACRO は接続ごとに消えて、モデルを流す接続から見えないことがあるので、dbt のマクロで展開する。
  Worker (src/mesh.ts) も同じ式で点のメッシュコードを出すので、片方だけ変えない。

  - mesh_i(lat)・mesh_j(lng): 1km メッシュ (3 次メッシュ) の行と列の通し番号。緯度 30 秒・経度 45 秒ごと
  - mesh3_code(i, j): 通し番号から 8 桁の 3 次メッシュコード
  - mesh_cell(i, j): 3 次メッシュの範囲の四角形
  - mesh4_code(lng, lat): 250m メッシュ (3 次メッシュの 2 分の 1 の 4 分の 1) の 10 桁のコード
#}
{% macro mesh_i(lat) %}floor(({{ lat }}) * 120)::BIGINT{% endmacro %}

{% macro mesh_j(lng) %}floor((({{ lng }}) - 100) * 80)::BIGINT{% endmacro %}

{% macro mesh3_code(i, j) -%}
(lpad((({{ i }}) // 80)::VARCHAR, 2, '0') || lpad((({{ j }}) // 80)::VARCHAR, 2, '0')
  || ((({{ i }}) % 80) // 10)::VARCHAR || ((({{ j }}) % 80) // 10)::VARCHAR
  || (({{ i }}) % 10)::VARCHAR || (({{ j }}) % 10)::VARCHAR)
{%- endmacro %}

{% macro mesh_cell(i, j) -%}
ST_MakeEnvelope(100 + ({{ j }}) / 80, ({{ i }}) / 120, 100 + (({{ j }}) + 1) / 80, (({{ i }}) + 1) / 120)
{%- endmacro %}

{% macro mesh4_code(lng, lat) -%}
{%- set i4 = "floor((" ~ lat ~ ") * 480)::BIGINT" -%}
{%- set j4 = "floor(((" ~ lng ~ ") - 100) * 320)::BIGINT" -%}
({{ mesh3_code(i4 ~ " // 4", j4 ~ " // 4") }}
  || (({{ i4 }} // 2) % 2 * 2 + ({{ j4 }} // 2) % 2 + 1)::VARCHAR
  || ({{ i4 }} % 2 * 2 + {{ j4 }} % 2 + 1)::VARCHAR)
{%- endmacro %}

{#
  多角形を 3 次メッシュで切り分ける。1 行が 1 つのメッシュの中の部分になり、mesh_code と geometry を持つ。
  1 つのメッシュに収まる多角形は切らずにそのまま残す。relation は geometry 列を持つ表 (ref か CTE の名前)。
  CTE を続けて書いてから SELECT を出すので、呼ぶ側は WITH <relation> AS (...), の後ろに置く。

  マルチポリゴンと GeometryCollection は多角形ごとに分け、多角形でない部分は捨てる。ST_Subdivide は
  GeometryCollection を受けず、失敗すると接続ごと使えなくなるため。
  頂点の多い多角形は、先に頂点 1,024 個以下の部分に分けてから切る。分けないと、多くのメッシュにまたがる
  大きな多角形 (洪水の区域など) を、メッシュの数だけ複製してから切ることになり、メモリが足りなくなる。
  部分を合わせた範囲は元の多角形と同じなので、点を含むかどうかの結果は変わらない
#}
{% macro clip_to_mesh(relation, columns) %}
bounds AS (
  SELECT
    {{ columns | join(', ') }},
    geometry,
    {{ mesh_i('ST_YMin(geometry)') }} AS i0,
    {{ mesh_i('ST_YMax(geometry)') }} AS i1,
    {{ mesh_j('ST_XMin(geometry)') }} AS j0,
    {{ mesh_j('ST_XMax(geometry)') }} AS j1
  FROM (
    SELECT * EXCLUDE (part), unnest(ST_Dump(ST_Subdivide(part, 1024))).geom AS geometry
    FROM (
      SELECT * EXCLUDE (geometry), unnest(ST_Dump(geometry)).geom AS part
      FROM {{ relation }}
      WHERE geometry IS NOT NULL AND NOT ST_IsEmpty(geometry)
    )
    WHERE ST_GeometryType(part) = 'POLYGON'
  )
),
cells AS (
  SELECT * EXCLUDE (i0, i1, j0, j1), i0 = i1 AND j0 = j1 AS whole, unnest(range(i0, i1 + 1)) AS i, j0, j1
  FROM bounds
),
pieces AS (
  SELECT
    {{ columns | join(', ') }},
    {{ mesh3_code('i', 'j') }} AS mesh_code,
    CASE WHEN whole THEN geometry
      ELSE ST_CollectionExtract(ST_Intersection(geometry, {{ mesh_cell('i', 'j') }}), 3)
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
