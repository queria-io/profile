"""地点の標高のテストのデータ (test/fixture/assets/<sha256>・elevation/tiles.parquet・elevation.json) を作る。

Queria の elevation データセットから、POINTS を含むズーム 14 の標高と地形のタイルを取り出してそれぞれ 1 つの PMTiles にし、
データセットと同じ形の一覧 (main.tiles) を書く。目録 (elevation.json) は src/source.ts の fromManifest が読む形。

    uv run --with duckdb --with pmtiles python test/make-elevation-fixture.py
"""

import hashlib
import json
import math
import urllib.request
from pathlib import Path

import duckdb
from pmtiles.reader import Reader
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer

ROOT = Path(__file__).parent.parent
OUT = ROOT / "test" / "fixture"
DATASET = "https://data.queria.io/datasets/queria/elevation"
ZOOM = 14

# 経度・緯度。つくば駅、江東区 (point の試験と同じ点)、東京湾の海の上
POINTS = [(140.1114, 36.0825), (139.831455, 35.679165), (139.85, 35.6)]


def tile_of(lng: float, lat: float) -> tuple[int, int]:
    n = 2**ZOOM
    s = math.sin(math.radians(lat))
    return int((lng + 180) / 360 * n), int((0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * n)


def reader(sha256: str) -> Reader:
    def get(offset: int, length: int) -> bytes:
        req = urllib.request.Request(
            f"{DATASET}/assets/{sha256}",
            headers={"Range": f"bytes={offset}-{offset + length - 1}", "User-Agent": "profile-test"},
        )
        with urllib.request.urlopen(req) as res:
            return res.read()

    return Reader(get)


def archive(con: duckdb.DuckDBPyConnection, name: str) -> tuple[str, int, str, int]:
    """name のアーカイブから POINTS のタイルだけを取り出して書き、一覧の行 (name, last_tile_id, sha256, 枚数) を返す"""
    parts = con.execute(
        "SELECT sha256, first_tile_id, last_tile_id FROM elevation.main.tiles WHERE name = ?", [name]
    ).fetchall()
    tiles = {}
    for lng, lat in POINTS:
        x, y = tile_of(lng, lat)
        tid = zxy_to_tileid(ZOOM, x, y)
        sha = next(s for s, first, last in parts if first <= tid <= last)
        data = reader(sha).get(ZOOM, x, y)
        if data:
            tiles[tid] = data
    path = OUT / "assets" / "tmp.pmtiles"
    with open(path, "wb") as f:
        w = Writer(f)
        for tid in sorted(tiles):
            w.write_tile(tid, tiles[tid])
        w.finalize(
            {"tile_type": TileType.PNG, "tile_compression": Compression.NONE, "min_zoom": ZOOM, "max_zoom": ZOOM},
            {"attribution": "国土地理院"},
        )
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    path.replace(path.parent / digest)
    return name, max(tiles), digest, len(tiles)


def main() -> None:
    con = duckdb.connect()
    con.sql(f"ATTACH 'ducklake:{DATASET}/metadata.db' AS elevation (READ_ONLY)")
    (OUT / "assets").mkdir(parents=True, exist_ok=True)
    rows = [archive(con, name) for name in ("dem10b", "terrain")]
    for old in (OUT / "assets").iterdir():
        if old.name not in {digest for _, _, digest, _ in rows}:
            old.unlink()
    (OUT / "elevation").mkdir(exist_ok=True)
    values = ", ".join(f"('{name}', 1, 0::BIGINT, {last}::BIGINT, '{digest}')" for name, last, digest, _ in rows)
    con.sql(
        f"""COPY (SELECT * FROM (VALUES {values}) AS t(name, part, first_tile_id, last_tile_id, sha256))
        TO '{OUT / "elevation" / "tiles.parquet"}'"""
    )
    (OUT / "elevation.json").write_text(
        json.dumps({"version": "fixture", "tables": {"main.tiles": ["elevation/tiles.parquet"]}}, indent=2) + "\n"
    )
    print(*rows, sep="\n")


if __name__ == "__main__":
    main()
