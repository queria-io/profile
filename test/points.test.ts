import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

// test/make-point-fixture.py が point_profile のモデルを数か所に絞って作った表と、境界タイルの一部
import files from "virtual:fixture";

const BASE = "https://profile.test/v1/points";

beforeAll(async () => {
  await Promise.all(
    Object.entries(files).map(([path, body]) =>
      path === "boundaries.pmtiles"
        ? env.BOUNDARIES.put(`boundaries/${env.BOUNDARY_TILES_FILE}`, body)
        : env.DATA.put(`fixture/${path}`, body),
    ),
  );
});

type Item = { value: unknown; covered: boolean | null; as_of: string | null; source: string };
type Depth = { depth_label: string; depth_min_m: number | null; depth_max_m: number | null };
type Point = {
  point: { latitude: number; longitude: number };
  use_district: Item & { value: { use_district: string; floor_area_ratio: number } | null };
  inundation: Record<"flood" | "pluvial_flood" | "storm_surge" | "tsunami", Item>;
  landslide: Item & { value: { zone_type: string }[] };
  liquefaction: Item & { value: { liquefaction_note: string } | null };
  elevation: Item & { value: { elevation_m: number } | null };
  source: { dataset: string; version: string; attribution: string };
};

const get = async (lng: number, lat: number) => {
  const response = await exports.default.fetch(`${BASE}?latitude=${lat}&longitude=${lng}`);
  expect(response.status).toBe(200);
  return (await response.json()) as Point;
};

describe("地点", () => {
  it("標高: 点を含む画素の値を補間せずに返す", async () => {
    // 国土地理院の標高タイル (dem_png/14) を直接読んだ値と同じ
    expect((await get(140.1114, 36.0825)).elevation).toEqual({
      value: { elevation_m: 24.92 },
      covered: true,
      as_of: null,
      source: "elevation.main.tiles",
    });
    expect((await get(139.831455, 35.679165)).elevation.value).toEqual({ elevation_m: -1.61 });
    // 海だけのタイルは国土地理院が配っていない
    expect((await get(139.85, 35.6)).elevation).toMatchObject({ value: null, covered: false });
  });

  it("つくば駅: 用途地域・液状化を返し、区域の外は value を null にする", async () => {
    const body = await get(140.1114, 36.0825);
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
    expect(body.landslide).toMatchObject({ value: [], covered: true, as_of: "2025" });
    expect(body.liquefaction.value?.liquefaction_note).toEqual(expect.any(String));
    expect(body.source).toMatchObject({ dataset: "queria/point_profile", version: "fixture" });
    expect(body.source.attribution).toContain("国土数値情報");
  });

  it("江東区: 重なる浸水の区域から最も深いものを返し、洪水は河川ごとにも返す", async () => {
    const body = await get(139.831455, 35.679165);
    expect(body.inundation.storm_surge).toMatchObject({
      value: { depth_label: "5m以上10m未満", depth_min_m: 5, depth_max_m: 10 },
      covered: true,
      source: "nlftp.hazard.storm_surge_inundation_areas",
    });
    expect(body.inundation.flood).toMatchObject({
      value: {
        depth_label: "3m以上5m未満",
        rivers: [
          { river_name: "荒川", depth_label: "3m以上5m未満" },
          { river_name: "旧中川", depth_label: "0.5m以上3m未満" },
        ],
      },
      covered: true,
      as_of: "2025",
    });
  });

  it("鎌倉市: 津波を返し、収録していない土砂災害は covered を false にする", async () => {
    const body = await get(139.535635, 35.311204);
    expect((body.inundation.tsunami.value as Depth).depth_label).toBe("5m以上 〜 10m未満");
    expect(body.landslide).toMatchObject({ value: [], covered: false });
  });

  it("福生市: 内水を返し、用途地域の外は value を null、covered を true にする", async () => {
    const body = await get(139.339938, 35.737295);
    expect(body.inundation.pluvial_flood).toMatchObject({
      value: { depth_label: "0.3m未満" },
      covered: true,
    });
    expect(body.use_district).toMatchObject({ value: null, covered: true, as_of: "2025" });
  });

  it("警戒区域と特別警戒区域が重なる点は両方を返す", async () => {
    const body = await get(139.331476, 35.730387);
    expect(body.landslide.value.map((z) => z.zone_type).sort()).toEqual([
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

  it("緯度・経度が無ければ 400", async () => {
    const response = await exports.default.fetch(`${BASE}?latitude=36`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  });

  it("バッチの上限を超えたら 400", async () => {
    const response = await exports.default.fetch(`${BASE}/batch`, {
      method: "POST",
      body: JSON.stringify({
        points: Array.from({ length: 21 }, () => ({ latitude: 36, longitude: 140 })),
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  });
});
