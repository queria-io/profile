// 地点の標高と、傾斜・比高。Queria の elevation データセットの標高タイル (国土地理院の DEM10B、ズーム 14 の約 10m の画素) と、
// そこから計算した地形タイルの、点を含む画素の値をそのまま返す。補間しない (DESIGN.md)。アーカイブは 2GB ずつのファイルに
// 分かれていて、一覧 (main.tiles) のタイル ID の範囲で読むファイルを決める
import { PMTiles, ResolvedValueCache, type Source, zxyToTileId } from "pmtiles";

import { readAll, type ReadLog } from "./parquet";
import type { Share } from "./share";
import { ELEVATION_TABLE, filesOf, type Index } from "./source";
import { elevationOf, pixelRgb, type Rgb, terrainOf, TILE_SIZE } from "./png";

const ZOOM = 14;

type Part = { archive: string; key: string; first: number; last: number };

const sourceOf = (index: Index, key: string, log: ReadLog, share: Share<ArrayBuffer>): Source => ({
  getKey: () => key,
  getBytes: async (offset, length) => ({
    data: await share(`${key}:${offset}-${length}`, async () => {
      const data = await index.store.range(key, offset, length);
      log.reads += 1;
      log.bytes += data.byteLength;
      return data;
    }),
  }),
});

// 一覧は 10 行ほどなので、バージョンごとに 1 回読む。PMTiles のディレクトリもここに覚える
const cache = new ResolvedValueCache(25, undefined);
const parts = new Map<string, Promise<Part[]>>();

const partsOf = (index: Index, log: ReadLog): Promise<Part[]> => {
  const hit = parts.get(index.version);
  if (hit) return hit;
  const loaded = Promise.all(
    filesOf(index, ELEVATION_TABLE).map((ref) => readAll<Record<string, unknown>>(index, ref, log)),
  ).then((rows) =>
    rows.flat().map((r) => ({
      archive: String(r.name),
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
 * archive (main.tiles の name) の、点を含む画素の値を読む関数を作る。covered は点のタイルを収録しているか。
 * 海の上など、収録したタイルの中でデータの無い画素は value を null、covered を true にする
 */
const readerOf =
  <T>(archive: string, valueOf: (rgb: Rgb) => T | null) =>
  async (
    index: Index,
    lng: number,
    lat: number,
    log: ReadLog,
    share: Share<ArrayBuffer>,
  ): Promise<{ value: T | null; covered: boolean }> => {
    const { x, y } = pixelOf(lng, lat);
    const [tx, ty] = [Math.floor(x / TILE_SIZE), Math.floor(y / TILE_SIZE)];
    // メルカトルの範囲の外 (南北の端) と経度 180 度の点には、タイルが無い
    const inGrid = [tx, ty].every((t) => t >= 0 && t < 2 ** ZOOM);
    if (!inGrid) return { value: null, covered: false };
    const id = zxyToTileId(ZOOM, tx, ty);
    const part = (await partsOf(index, log)).find(
      (p) => p.archive === archive && id >= p.first && id <= p.last,
    );
    if (!part) return { value: null, covered: false };
    // ディレクトリだけを共有し、読み取りは今回のリクエストに計上する。
    const tile = await new PMTiles(sourceOf(index, part.key, log, share), cache).getZxy(
      ZOOM,
      tx,
      ty,
    );
    if (!tile) return { value: null, covered: false };
    const rgb = await pixelRgb(new Uint8Array(tile.data), x % TILE_SIZE, y % TILE_SIZE);
    return { value: valueOf(rgb), covered: true };
  };

/** 点を含む画素の標高 (m) */
export const elevationAt = readerOf("dem10b", elevationOf);

/** 点を含む画素の傾斜 (度) と比高 (m) */
export const terrainAt = readerOf("terrain", terrainOf);
