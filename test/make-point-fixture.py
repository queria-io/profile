"""地点の属性のテストのデータ (test/fixture/point/ と point_profile.json) を作る。

dbt compile で組み立てた point_profile のモデルの SQL を、元のデータセットを数か所の範囲に絞って流し、
データセットと同じ分け方 (mesh1_code、浸水はさらに hazard) と行グループ (2,048 行) で Parquet に書く。
目録 (point_profile.json) は src/source.ts の fromManifest が読む形。

    uv run dbt compile
    uv run --with duckdb --with pmtiles python test/make-point-fixture.py

範囲 (BOXES) は、つくば駅の周り (用途地域・液状化)、江東区 (洪水・高潮)、
鎌倉市 (津波)、福生市 (内水・土砂災害) の 4 か所
"""

import json
import shutil
from pathlib import Path

import duckdb

ROOT = Path(__file__).parent.parent
OUT = ROOT / "test" / "fixture"
COMPILED = ROOT / "target" / "compiled" / "point_profile" / "models" / "main" / "mart"
DATA = "ducklake:https://data.queria.io/datasets/queria/{}/metadata.db"

# 経度・緯度の範囲 (西, 南, 東, 北)
BOXES = [
    (140.09, 36.07, 140.13, 36.09),
    (139.79, 35.65, 139.83, 35.68),
    (139.53, 35.30, 139.57, 35.33),
    (139.31, 35.73, 139.35, 35.75),
]


def within(geometry: str) -> str:
    return " OR ".join(
        f"ST_Intersects({geometry}, ST_MakeEnvelope({w}, {s}, {e}, {n}))" for w, s, e, n in BOXES
    )


# 元の表を範囲で絞る条件。洪水は行が多いので、外接矩形の列で先に絞る
FILTERS = {
    "nlftp.hazard.flood_inundation_areas": " OR ".join(
        f"(xmax >= {w} AND xmin <= {e} AND ymax >= {s} AND ymin <= {n})" for w, s, e, n in BOXES
    ),
    "nlftp.hazard.pluvial_flood_inundation_areas": within("geometry"),
    "nlftp.hazard.storm_surge_inundation_areas": within("geometry"),
    "nlftp.hazard.tsunami_inundation_areas": within("geometry"),
    "reinfolib.urban_planning.use_districts": within("geom"),
    "reinfolib.disaster.liquefaction_tendency_by_mesh_250m": within("geom"),
    "nlftp.hazard.landslide_hazard_areas": within("geometry"),
}

con = duckdb.connect()
con.execute("INSTALL spatial; LOAD spatial; INSTALL ducklake; LOAD ducklake; INSTALL httpfs; LOAD httpfs")
for name in ["nlftp", "reinfolib"]:
    con.execute(f"ATTACH '{DATA.format(name)}' AS {name} (READ_ONLY)")


def model(name: str) -> str:
    sql = (COMPILED / f"{name}.sql").read_text()
    if name == "inundation":
        # 浸水のモデルの本体は最初の緯度の帯 (mesh1_code の先頭 2 桁が 51 未満) だけで、残りの帯は post-hook が足す。
        # テストの範囲は狭いので、帯の上限を外して 1 回で作る
        sql = sql.replace("< 51", "< 100")
    for table, where in FILTERS.items():
        sql = sql.replace(f"FROM {table}\n", f"FROM (SELECT * FROM {table} WHERE {where})\n")
    return sql


def write(name: str, partition: str | None) -> list[str]:
    target = OUT / "point" / name
    options = "FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE 2048"
    if partition:
        con.execute(
            f"COPY ({model(name)}) TO '{target}' ({options}, PARTITION_BY ({partition}), WRITE_PARTITION_COLUMNS true)"
        )
        return sorted(p.relative_to(OUT).as_posix() for p in target.rglob("*.parquet"))
    con.execute(f"COPY ({model(name)}) TO '{target}.parquet' ({options})")
    return [f"point/{name}.parquet"]


shutil.rmtree(OUT / "point", ignore_errors=True)
(OUT / "point").mkdir(parents=True)
tables = {
    f"main.{name}": write(name, partition)
    for name, partition in [
        ("use_district", "mesh1_code"),
        ("inundation", "mesh1_code, hazard"),
        ("liquefaction", "mesh1_code"),
        ("landslide", "mesh1_code"),
        ("coverage", None),
    ]
}
(OUT / "point_profile.json").write_text(json.dumps({"version": "fixture", "tables": tables}, indent=2) + "\n")

# 境界タイル (geocoder と同じファイル) から、テストの点の入るタイルだけを取り出して
# test/fixture/boundaries.pmtiles にする。src/boundary.ts が読むズーム (都道府県 10・市区町村 12・小地域 13)
import gzip  # noqa: E402
import math  # noqa: E402
import urllib.request  # noqa: E402

from pmtiles.reader import Reader  # noqa: E402
from pmtiles.tile import Compression, TileType, zxy_to_tileid  # noqa: E402
from pmtiles.writer import Writer  # noqa: E402

BOUNDARIES = "https://assets.queria.io/boundaries/boundaries-20261027.pmtiles"
# test/index.test.ts の点 (つくば駅・江東区・鎌倉市・福生市の 2 点)
POINTS = [
    (140.1114, 36.0825),
    (139.831455, 35.679165),
    (139.535635, 35.311204),
    (139.339938, 35.737295),
    (139.331476, 35.730387),
]


def get_bytes(offset: int, length: int) -> bytes:
    request = urllib.request.Request(BOUNDARIES, headers={"Range": f"bytes={offset}-{offset + length - 1}", "User-Agent": "queria-profile-fixture"})
    with urllib.request.urlopen(request) as response:
        return response.read()


def tile_of(lng: float, lat: float, z: int) -> tuple[int, int, int]:
    n = 2**z
    x = int((lng + 180) / 360 * n)
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)
    return z, x, y


reader = Reader(get_bytes)
wanted = sorted({tile_of(lng, lat, z) for lng, lat in POINTS for z in (10, 12, 13)})
entries = sorted(
    (zxy_to_tileid(*t), data) for t in wanted if (data := reader.get(*t)) is not None
)
with open(OUT / "boundaries.pmtiles", "wb") as f:
    writer = Writer(f)
    for tile_id, data in entries:
        writer.write_tile(tile_id, data)
    header = reader.header()
    writer.finalize(
        {
            "tile_type": TileType.MVT,
            "tile_compression": header["tile_compression"],
            "min_zoom": 10,
            "max_zoom": 13,
            "min_lon_e7": int(139 * 1e7),
            "min_lat_e7": int(35 * 1e7),
            "max_lon_e7": int(141 * 1e7),
            "max_lat_e7": int(37 * 1e7),
            "center_zoom": 13,
            "center_lon_e7": int(POINTS[0][0] * 1e7),
            "center_lat_e7": int(POINTS[0][1] * 1e7),
        },
        {"vector_layers": []},
    )
