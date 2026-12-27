// 座標 → 都道府県・市区町村・小地域のコード。queria-io/geocoder の逆引き (worker/src/lookup.ts) と同じ境界タイル
// (R2 の queria-assets の boundaries/) を同じ読み方で読む。タイルの作り方とズームを変えたら両方を直す
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import {
  EtagMismatch,
  PMTiles,
  type RangeResponse,
  ResolvedValueCache,
  type Source,
} from "pmtiles";

import type { Colo } from "./colo";
import { contains } from "./geometry";
import { type ReadLog } from "./parquet";
import { shareReads } from "./share";

type Level = "prefecture" | "city" | "small_area";

/** レイヤーごとに読むズーム。境界タイルを作るスクリプトの -z (最大ズーム) と同じ */
const LEVEL_ZOOM: Record<Level, number> = { prefecture: 10, city: 12, small_area: 13 };

type TilePoint = { z: number; x: number; y: number; fx: number; fy: number };

/** Web メルカトルで点が入るタイルと、タイルの中の位置 (0〜1) */
const tilePoint = (lng: number, lat: number, z: number): TilePoint => {
  const n = 2 ** z;
  const rad = (lat * Math.PI) / 180;
  const gx = ((lng + 180) / 360) * n;
  const gy = ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * n;
  // メルカトルの範囲の外は端のタイルに寄せる。fy が 0〜1 を外れ、どの多角形にも入らない
  const x = Math.min(Math.max(Math.floor(gx), 0), n - 1);
  const y = Math.min(Math.max(Math.floor(gy), 0), n - 1);
  return { z, x, y, fx: gx - x, fy: gy - y };
};

/** タイルの layer から、点 (タイル内 0〜1) を含む地物の code。無ければ null */
const codeAt = (tile: ArrayBuffer, layer: Level, fx: number, fy: number): string | null => {
  const found = new VectorTile(new PbfReader(tile)).layers[layer];
  if (!found) return null;
  const x = fx * found.extent;
  const y = fy * found.extent;
  for (let i = 0; i < found.length; i++) {
    const feature = found.feature(i);
    if (feature.type !== 3) continue;
    const [x1, y1, x2, y2] = feature.bbox();
    if (x < x1 || x > x2 || y < y1 || y > y2) continue;
    const rings = feature.loadGeometry().map((ring) => ring.map((p) => [p.x, p.y]));
    if (contains({ type: "Polygon", coordinates: rings }, x, y)) {
      return String(feature.properties.code);
    }
  }
  return null;
};

export type Areas = {
  prefecture_code: string | null;
  /** 今の市区町村コード (5 桁)。政令指定都市は区のコード */
  city_code: string | null;
  /** 国勢調査 (令和 2 年) の小地域コード。頭 5 桁は調査の年の市区町村 */
  small_area_code: string | null;
};

/** R2 のオブジェクトを PMTiles の Source として読む */
class R2Source implements Source {
  private readonly share = shareReads<RangeResponse>();

  constructor(
    private readonly bucket: R2Bucket,
    private readonly key: string,
    private readonly log: ReadLog,
    private readonly colo?: Colo,
  ) {}

  getKey(): string {
    return this.key;
  }

  getBytes(offset: number, length: number, _signal?: AbortSignal, etag?: string) {
    return this.share(`${offset}-${length}-${etag}`, async () => {
      if (!this.colo) return this.read(offset, length, etag);
      // ファイル名に日付が入り、同じ名前で中身を替えないので、範囲だけで引く
      const read = async () => (await this.read(offset, length)).data;
      return { data: await this.colo(`${this.key}?${offset}-${length}`, read) };
    });
  }

  private async read(offset: number, length: number, etag?: string) {
    const object = await this.bucket.get(this.key, {
      range: { offset, length },
      onlyIf: etag ? { etagMatches: etag } : undefined,
    });
    if (!object) throw new Error(`not found: ${this.key}`);
    if (!("body" in object)) throw new EtagMismatch();
    const data = await object.arrayBuffer();
    this.log.reads += 1;
    this.log.bytes += data.byteLength;
    return { data, etag: object.etag } satisfies RangeResponse;
  }
}

/**
 * 境界タイルを R2 でなく URL から HTTP の Range で読むバケット (セルフホストと手元の開発、cloudflare.config.ts の ASSETS_URL)。
 * R2Source が使う get (range つき) だけを持つ
 */
export const urlBucket = (base: string): R2Bucket =>
  ({
    get: async (key: string, options?: { range?: { offset: number; length: number } }) => {
      const headers = new Headers();
      const range = options?.range;
      if (range) headers.set("Range", `bytes=${range.offset}-${range.offset + range.length - 1}`);
      const res = await fetch(base + key, { headers });
      if (res.status === 404) return null;
      if (!res.ok || (range && res.status !== 206)) throw new Error(`${res.status} ${base}${key}`);
      return Object.assign(res, { etag: res.headers.get("ETag") ?? undefined });
    },
  }) as unknown as R2Bucket;

// ヘッダとディレクトリは isolate の中で使い回す。問い合わせごとに読み直すと R2 の往復が増える。
// キャッシュはファイルのキーで引くので、PMTiles は問い合わせごとに作り、読んだ回数をその問い合わせの log に数える
const cache = new ResolvedValueCache(25, undefined);

/** 境界タイルを開く。1 つのリクエストの中で使い回す */
export const openBoundaries = (bucket: R2Bucket, key: string, log: ReadLog, colo?: Colo) =>
  new PMTiles(new R2Source(bucket, key, log, colo), cache);

/** 市区町村のタイルに載っている code の全部 */
const codesIn = (tile: ArrayBuffer, layer: Level): ReadonlySet<string> => {
  const found = new VectorTile(new PbfReader(tile)).layers[layer];
  return new Set(
    Array.from({ length: found?.length ?? 0 }, (_, i) => String(found.feature(i).properties.code)),
  );
};

/**
 * 小地域のコードの頭 5 桁は、国勢調査の年の市区町村。そのあとに再編された市区町村 (2024 年の浜松市の区) では
 * 今のコードと合わないので、市区町村の境界に載っているときだけ使い、載っていなければ点が入る市区町村を使う
 */
const currentCity = (small: string | null, tile: ArrayBuffer | null, t: TilePoint) => {
  const surveyed = small?.slice(0, 5) ?? null;
  if (tile === null) return surveyed;
  if (surveyed !== null && codesIn(tile, "city").has(surveyed)) return surveyed;
  return codeAt(tile, "city", t.fx, t.fy) ?? surveyed;
};

/** 点の入る都道府県・市区町村・小地域。どちらにも入らない点だけ、都道府県のタイルも読む */
export const resolveAreas = async (
  archive: Pick<PMTiles, "getZxy">,
  lng: number,
  lat: number,
): Promise<Areas> => {
  const read = async ({ z, x, y }: TilePoint) => (await archive.getZxy(z, x, y))?.data ?? null;
  const at = async (level: Level) => {
    const t = tilePoint(lng, lat, LEVEL_ZOOM[level]);
    const tile = await read(t);
    return tile ? codeAt(tile, level, t.fx, t.fy) : null;
  };
  const t = tilePoint(lng, lat, LEVEL_ZOOM.city);
  const [small, cityTile] = await Promise.all([at("small_area"), read(t)]);
  const city = currentCity(small, cityTile, t);
  return {
    prefecture_code: city?.slice(0, 2) ?? (await at("prefecture")),
    city_code: city,
    small_area_code: small,
  };
};
