// 地点の標高。Queria の elevation データセット (国土地理院の標高タイル DEM10B、ズーム 14 の約 10m の画素) の、
// 点を含む画素の値をそのまま返す。補間しない (DESIGN.md)。アーカイブは 2GB ずつのファイルに分かれていて、
// 一覧 (main.tiles) のタイル ID の範囲で読むファイルを決める
import { PMTiles, ResolvedValueCache, type Source, zxyToTileId } from "pmtiles";

import { readAll, type ReadLog } from "./parquet";
import { filesOf, type Index } from "./source";
import { decodeTile, TILE_SIZE } from "./png";

const ZOOM = 14;
/** DEM10B のアーカイブの名前 (main.tiles の name) */
const ARCHIVE = "dem10b";

type Part = { key: string; first: number; last: number };

const sourceOf = (index: Index, key: string, log: ReadLog): Source => ({
  getKey: () => key,
  getBytes: async (offset, length) => {
    const data = await index.store.range(key, offset, length);
    log.reads += 1;
    log.bytes += data.byteLength;
    return { data };
  },
});

// 一覧は 5 行ほどなので、バージョンごとに 1 回読む。PMTiles のディレクトリもここに覚える
const cache = new ResolvedValueCache(25, undefined);
const parts = new Map<string, Promise<Part[]>>();

const partsOf = (index: Index, log: ReadLog): Promise<Part[]> => {
  const hit = parts.get(index.version);
  if (hit) return hit;
  const loaded = Promise.all(
    filesOf(index, "main.tiles").map((ref) => readAll<Record<string, unknown>>(index, ref, log)),
  ).then((rows) =>
    rows
      .flat()
      .filter((r) => r.name === ARCHIVE)
      .map((r) => ({
        key: `assets/${String(r.sha256)}`,
        first: Number(r.first_tile_id),
        last: Number(r.last_tile_id),
      })),
  );
  parts.clear();
  parts.set(index.version, loaded);
  loaded.catch(() => parts.delete(index.version));
  return loaded;
};

/** 点を含む画素の、ズーム 14 での全体の画素の座標 */
export const pixelOf = (lng: number, lat: number): { x: number; y: number } => {
  const n = TILE_SIZE * 2 ** ZOOM;
  const s = Math.sin((lat * Math.PI) / 180);
  return {
    x: Math.floor(((lng + 180) / 360) * n),
    y: Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n),
  };
};

/**
 * 点を含む画素の標高 (m)。covered は点のタイルを収録しているか。海の上など、収録したタイルの中で
 * データの無い画素は value を null、covered を true にする
 */
export const elevationAt = async (
  index: Index,
  lng: number,
  lat: number,
  log: ReadLog,
): Promise<{ value: { elevation: number } | null; covered: boolean }> => {
  const { x, y } = pixelOf(lng, lat);
  const [tx, ty] = [Math.floor(x / TILE_SIZE), Math.floor(y / TILE_SIZE)];
  const id = zxyToTileId(ZOOM, tx, ty);
  const part = (await partsOf(index, log)).find((p) => id >= p.first && id <= p.last);
  if (!part) return { value: null, covered: false };
  // ディレクトリだけを共有し、読み取りは今回のリクエストに計上する。
  const archive = new PMTiles(sourceOf(index, part.key, log), cache);
  const tile = await archive.getZxy(ZOOM, tx, ty);
  if (!tile) return { value: null, covered: false };
  const h = (await decodeTile(new Uint8Array(tile.data)))[
    (y % TILE_SIZE) * TILE_SIZE + (x % TILE_SIZE)
  ];
  return {
    value: Number.isNaN(h) ? null : { elevation: Math.round(h * 100) / 100 },
    covered: true,
  };
};
