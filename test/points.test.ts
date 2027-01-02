import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";

import * as elevation from "../src/elevation";
import { terrainOf } from "../src/png";
import * as source from "../src/source";
import { findPoint, pointSources } from "../src/points";
import * as searchIndex from "../src/search-index";

const ALL = "pluvial_flood,storm_surge,tsunami,landslide,liquefaction";
const BASE = "https://profile.test/v1/points";

type Item = { value: unknown; covered: boolean | null; as_of: string | null; source: string };
type Depth = { depth_label: string; depth_min: number | null; depth_max: number | null };
type Point = {
  point: { latitude: number; longitude: number };
  use_district: Item & { value: { use_district: string; floor_area_ratio: number } | null };
  inundation: Record<
    "flood" | "pluvial_flood" | "storm_surge" | "tsunami" | "flood_duration",
    Item
  >;
  flood_collapse: Item;
  landslide: Item & { value: { zone_type: string }[] | null };
  liquefaction: Item & { value: { liquefaction_note: string } | null };
  elevation: Item & { value: { elevation: number } | null };
  terrain: Item;
  source: { dataset: string; version: string; attribution: string };
};

const get = async (lng: number, lat: number, include?: string) => {
  const response = await exports.default.fetch(
    `${BASE}?latitude=${lat}&longitude=${lng}${include ? `&include=${include}` : ""}`,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return (await response.json()) as Point;
};

const locations = [
  { latitude: 36.0825, longitude: 140.1114 },
  { latitude: 35.679165, longitude: 139.831455 },
  { latitude: 35.311204, longitude: 139.535635 },
  { latitude: 35.737295, longitude: 139.339938 },
];
const batch = (length: number, include?: unknown) =>
  exports.default.fetch(`${BASE}/batch`, {
    method: "POST",
    body: JSON.stringify({
      points: Array.from({ length }, (_, i) => locations[i % locations.length]),
      include,
    }),
  });

describe("地点", () => {
  it("既定では用途地域・洪水・標高だけを返す", async () => {
    const body = await get(139.831455, 35.679165);
    expect(Object.keys(body).sort()).toEqual([
      "elevation",
      "inundation",
      "point",
      "source",
      "use_district",
    ]);
    expect(Object.keys(body.inundation)).toEqual(["flood"]);
    expect(body.inundation.flood.value).toMatchObject({ depth_min: 3 });
  });

  it.each([[], ["storm_surge"]].map((groups) => ({ groups })))(
    "未指定の層の索引を読まない ($groups)",
    async ({ groups }) => {
      const read = vi.fn<(key: string) => void>();
      const INDEX = new Proxy(env.INDEX, {
        get: (bucket, name) =>
          name === "get"
            ? (key: string, options?: R2GetOptions) => {
                read(key);
                return bucket.get(key, options);
              }
            : Reflect.get(bucket, name),
      });
      const log = { reads: 0, bytes: 0 };
      const sources = pointSources({ ...env, INDEX }, log);
      await findPoint(sources, 139.831455, 35.679165, log, new Set(groups));
      const tables = read.mock.calls.flatMap(
        ([key]) => /\/data\/(?:parquet|sstable)\/([a-z_]+?)(?:_at)?\//.exec(key)?.[1] ?? [],
      );
      expect(new Set(tables.filter((table) => table !== "coverage"))).toEqual(
        new Set(["use_district", "flood", ...groups]),
      );
    },
  );

  it("2 つ目のリクエストは、索引・標高・境界のタイルを拠点のキャッシュから読む", async () => {
    const kept = new Map<string, Response>();
    const CACHE = {
      match: async (url: RequestInfo | URL) => kept.get(String(url))?.clone(),
      put: async (url: RequestInfo | URL, res: Response) => void kept.set(String(url), res),
    };
    const ask = async () => {
      const log = { reads: 0, bytes: 0 };
      const sources = pointSources({ ...env, CACHE }, log);
      const include = new Set(["landslide", "liquefaction", "terrain"]);
      const found = await findPoint(sources, 139.831455, 35.679165, log, include);
      return { found, reads: log.reads };
    };
    const [first, second] = [await ask(), await ask()];
    expect(first.reads).toBeGreaterThan(0);
    expect(second.reads).toBe(0);
    expect(second.found).toEqual(first.found);
    expect([...kept.keys()].some((url) => url.includes("/current/"))).toBe(false);
  });

  it("1 つのリクエストの中で同じファイルを 2 度読まない", async () => {
    const read = vi.fn<(key: string) => void>();
    const counted = (bucket: R2Bucket) =>
      new Proxy(bucket, {
        get: (target, name) =>
          name === "get"
            ? (key: string, options?: R2GetOptions) => {
                read(JSON.stringify([key, options?.range]));
                return target.get(key, options);
              }
            : Reflect.get(target, name),
      });
    const log = { reads: 0, bytes: 0 };
    const sources = pointSources(
      { ...env, INDEX: counted(env.INDEX), ASSETS: counted(env.ASSETS) },
      log,
    );
    const include = new Set(["storm_surge", "landslide", "terrain"]);
    const found = await Promise.all(
      Array.from({ length: 10 }, () => findPoint(sources, 139.831455, 35.679165, log, include)),
    );
    const keys = read.mock.calls.map(([key]) => key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(found.map((p) => JSON.stringify(p))).size).toBe(1);
  });

  it("分けて処理する間に main が進んでも、地点と標高の索引をバッチ内で固定する", async () => {
    const [openPoint, loadIndex] = [searchIndex.openPoint, source.loadIndex];
    let opened = 0;
    let loaded = 0;
    // 索引を引き直すたびに新しいバージョンが返る。
    const points = vi.spyOn(searchIndex, "openPoint").mockImplementation(async (...args) => ({
      ...(await openPoint(...args)),
      version: `point@${++opened}`,
    }));
    const indexes = vi.spyOn(source, "loadIndex").mockImplementation(async (...args) => ({
      ...(await loadIndex(...args)),
      version: `elevation@${++loaded}`,
    }));
    const heights = vi.spyOn(elevation, "elevationAt");
    try {
      for (const version of [1, 2]) {
        const response = await batch(12);
        expect(response.status).toBe(200);
        const { results } = await response.json<{ results: Point[] }>();
        expect(results.map((r) => r.source.version)).toEqual(Array(12).fill(`point@${version}`));
        expect(heights.mock.calls.map(([index]) => index.version)).toEqual(
          Array(12).fill(`elevation@${version}`),
        );
        heights.mockClear();
      }
    } finally {
      heights.mockRestore();
      indexes.mockRestore();
      points.mockRestore();
    }
  });

  it("バッチで一部の組を指定した場合はその組だけを追加する", async () => {
    const response = await batch(2, "storm_surge,landslide");
    expect(response.status).toBe(200);
    const { results } = await response.json<{ results: Point[] }>();
    for (const result of results) {
      expect(Object.keys(result.inundation).sort()).toEqual(["flood", "storm_surge"]);
      expect(result).toHaveProperty("landslide");
      expect(result).not.toHaveProperty("liquefaction");
    }
    expect(results[0].inundation.storm_surge.value).toBeNull();
    expect(results[1].inundation.storm_surge.value).toEqual({
      depth_label: "5m以上10m未満",
      depth_min: 5,
      depth_max: 10,
    });
    expect(results[0].elevation.value).toEqual({ elevation: 24.92 });
  });

  it("未知の組や不正な include をリクエスト全体のエラーにする", async () => {
    for (const query of ["tsunami,unknown", "inland_flood", "tsunami&include=bad", ""]) {
      const response = await exports.default.fetch(
        `${BASE}?latitude=36&longitude=140&include=${query}`,
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
    }
    for (const include of ["landslide,unknown", ["tsunami"], null]) {
      const response = await batch(1, include);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
    }
  });

  it("標高: 点を含む画素の値を補間せずに返す", async () => {
    // 国土地理院の標高タイル (dem_png/14) を直接読んだ値と同じ
    expect((await get(140.1114, 36.0825)).elevation).toEqual({
      value: { elevation: 24.92 },
      covered: true,
      as_of: null,
      source: "elevation.main.tiles",
    });
    expect((await get(139.831455, 35.679165)).elevation.value).toEqual({ elevation: -1.61 });
    // 海だけのタイルは国土地理院が配っていない
    expect((await get(139.85, 35.6)).elevation).toMatchObject({ value: null, covered: false });
  });

  it.each([
    [0, 90],
    [0, -90],
    [139, -86],
    [180, 35],
    [-180, 35],
  ])("経度 %s・緯度 %s: 標高のタイルの範囲の外は covered を false にする", async (lng, lat) => {
    const { elevation: height, terrain } = await get(lng, lat, "terrain");
    expect(height).toMatchObject({ value: null, covered: false });
    expect(terrain).toMatchObject({ value: null, covered: false });
  });

  it("傾斜と比高: 地形タイルの点を含む画素の値を返す", async () => {
    // 国土地理院の標高タイルから直接計算した値を、0.5 度と 0.1m に丸めたものと同じ
    expect((await get(140.1114, 36.0825, "terrain")).terrain).toEqual({
      value: { slope: 1.5, relative_height: 0.4 },
      covered: true,
      as_of: null,
      source: "elevation.main.tiles",
    });
    expect((await get(139.831455, 35.679165, "terrain")).terrain.value).toEqual({
      slope: 0.5,
      relative_height: 0.1,
    });
    expect((await get(139.85, 35.6, "terrain")).terrain).toMatchObject({
      value: null,
      covered: false,
    });
    expect(await get(140.1114, 36.0825)).not.toHaveProperty("terrain");
  });

  it("地形タイルの色: 傾斜と比高に戻し、データの無い画素は null にする", () => {
    expect(terrainOf([2, 127, 236])).toEqual({ slope: 1, relative_height: -2 });
    expect(terrainOf([255, 0, 0])).toBeNull();
  });

  it("つくば駅: 用途地域・液状化を返し、区域の外は value を null にする", async () => {
    const body = await get(140.1114, 36.0825, "storm_surge,landslide,liquefaction");
    expect(body.point).toEqual({ latitude: 36.0825, longitude: 140.1114 });
    expect(body.use_district).toMatchObject({
      value: { use_district: "商業地域" },
      covered: true,
      as_of: "2025",
      source: "reinfolib.urban_planning.use_districts",
    });
    // 洪水は河川ごとに作られていて、収録を地域で判定できない
    expect(body.inundation.flood).toMatchObject({ value: null, covered: null, as_of: null });
    // 茨城県は高潮の区域を収録していない
    expect(body.inundation.storm_surge).toMatchObject({ value: null, covered: false, as_of: null });
    // 茨城県は土砂災害の区域を収録していて、つくば駅は区域の外。時点は収録している地域の表から返す
    expect(body.landslide).toMatchObject({ value: null, covered: true, as_of: "2025" });
    expect(body.liquefaction.value?.liquefaction_note).toEqual(expect.any(String));
    expect(body.source).toMatchObject({
      dataset: "queria/point_profile",
      version: expect.any(String),
    });
    expect(body.source.attribution).toContain("国土数値情報");
  });

  it("浸水継続時間は最も長い区分と河川ごとの区分を、家屋倒壊は点を含む区域を返す", async () => {
    const include = "flood_duration,flood_collapse";
    const koto = await get(139.831455, 35.679165, include);
    expect(koto.inundation.flood_duration).toEqual({
      value: {
        duration_label: "336時間以上672時間未満",
        duration_rank: 6,
        rivers: [
          { river_name: "荒川", duration_label: "336時間以上672時間未満", duration_rank: 6 },
        ],
      },
      covered: true,
      as_of: "2025",
      source: "nlftp.hazard.flood_duration_areas",
    });
    // 区域の外。河川ごとに作られていて、収録を地域で判定できない
    expect(koto.flood_collapse).toEqual({
      value: null,
      covered: null,
      as_of: null,
      source: "nlftp.hazard.flood_collapse_areas",
    });

    const fussa = await get(139.331476, 35.730387, include);
    expect(fussa.inundation.flood_duration.value).toMatchObject({
      duration_rank: 1,
      rivers: [{ river_name: "多摩川" }, { river_name: "大栗川" }, { river_name: "浅川" }],
    });
    expect(fussa.flood_collapse).toMatchObject({
      value: { zones: [{ river_name: "多摩川", hazard_class: 1, hazard_label: "氾濫流" }] },
      covered: true,
      as_of: "2025",
    });

    const base = await get(139.331476, 35.730387);
    expect(Object.keys(base.inundation)).toEqual(["flood"]);
    expect(base).not.toHaveProperty("flood_collapse");
  });

  it("江東区: 重なる浸水の区域から最も深いものを返し、洪水は河川ごとにも返す", async () => {
    const body = await get(139.831455, 35.679165, "storm_surge");
    expect(body.inundation.storm_surge).toMatchObject({
      value: { depth_label: "5m以上10m未満", depth_min: 5, depth_max: 10 },
      covered: true,
      source: "nlftp.hazard.storm_surge_inundation_areas",
    });
    expect(body.inundation.flood.value).toEqual({
      depth_min: 3,
      depth_max: 5,
      depth_label: "3m以上5m未満",
      rivers: [
        { river_name: "荒川", depth_label: "3m以上5m未満", depth_min: 3, depth_max: 5 },
        { river_name: "旧中川", depth_label: "0.5m以上3m未満", depth_min: 0.5, depth_max: 3 },
      ],
    });
    expect(body.inundation.flood).toMatchObject({
      covered: true,
      as_of: "2025",
    });
  });

  it("鎌倉市: 津波を返し、収録していない土砂災害は covered を false にする", async () => {
    const body = await get(139.535635, 35.311204, "tsunami,landslide");
    expect((body.inundation.tsunami.value as Depth).depth_label).toBe("5m以上 〜 10m未満");
    expect(body.landslide).toMatchObject({ value: null, covered: false });
  });

  it("福生市: 内水を返し、用途地域の外は value を null、covered を true にする", async () => {
    const body = await get(139.339938, 35.737295, "pluvial_flood");
    expect(body.inundation.pluvial_flood).toMatchObject({
      value: { depth_label: "0.3m未満" },
      covered: true,
    });
    expect(body.use_district).toMatchObject({ value: null, covered: true, as_of: "2025" });
  });

  it("警戒区域と特別警戒区域が重なる点は両方を返す", async () => {
    const body = await get(139.331476, 35.730387, "landslide");
    expect(body.landslide.value?.map((z) => z.zone_type).sort()).toEqual([
      "土砂災害特別警戒区域",
      "土砂災害警戒区域",
    ]);
  });

  it("バッチは入力の順に返し、不正な点はその要素のエラーにする", async () => {
    const response = await exports.default.fetch(`${BASE}/batch`, {
      method: "POST",
      body: JSON.stringify({
        points: [
          { latitude: 35.311204, longitude: 139.535635 },
          { latitude: "x" },
          { latitude: 36.0825, longitude: 140.1114 },
        ],
      }),
    });
    expect(response.status).toBe(200);
    const { results } = (await response.json()) as { results: (Point | { error: unknown })[] };
    expect(results.map((r) => ("error" in r ? null : r.point.longitude))).toEqual([
      139.535635,
      null,
      140.1114,
    ]);
    expect(results[1]).toMatchObject({ error: { code: "invalid_request" } });
  });

  it("範囲外の座標には範囲を示して 400 を返す", async () => {
    const response = await exports.default.fetch(`${BASE}?latitude=140&longitude=36`);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: {
        code: "invalid_request",
        message:
          "Pass latitude as a number from -90 to 90 and longitude as a number from -180 to 180",
      },
    });
  });

  it("緯度・経度が無ければ 400", async () => {
    const response = await exports.default.fetch(`${BASE}?latitude=36`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  });

  it.each([undefined, ALL])("include=%s で 50 件まで処理し、51 件は拒否する", async (include) => {
    const ok = await batch(50, include);
    expect(ok.status).toBe(200);
    const { results } = await ok.json<{ results: Point[] }>();
    expect(results).toHaveLength(50);
    for (const result of results) {
      expect(Object.keys(result.inundation).sort()).toEqual(
        include ? ["flood", "pluvial_flood", "storm_surge", "tsunami"] : ["flood"],
      );
      expect("landslide" in result).toBe(Boolean(include));
      expect("liquefaction" in result).toBe(Boolean(include));
    }
    if (include) {
      expect(results[0].landslide.value).toBeNull();
      expect(results[1].inundation.storm_surge.value).toMatchObject({ depth_min: 5 });
    }
    const response = await batch(51, include);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  });
});
