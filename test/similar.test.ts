import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const BASE = "https://profile.test/v1/areas";
// 千代田区平河町二丁目 (11 digits) and 千代田区日比谷公園 (9 digits, no vector in the fixture)
const HIRAKAWACHO = "13101008002";
const HIBIYA_PARK = "131010130";

type AreaRef = { code: string; level: string; name: string; parent_code: string | null };
type Body = {
  area: AreaRef;
  results: { area: AreaRef; distance: number }[];
  source: { dataset: string };
};

const get = (code: string, query = "") => exports.default.fetch(`${BASE}/${code}/similar${query}`);
const body = async (code: string, query = "") => (await (await get(code, query)).json()) as Body;

describe("similar areas", () => {
  it("returns the nearest towns first, without the town itself", async () => {
    const b = await body(HIRAKAWACHO);
    expect(b.area).toMatchObject({
      code: HIRAKAWACHO,
      level: "small_area",
      name: "千代田区平河町二丁目",
      parent_code: "13101",
    });
    expect(b.source.dataset).toBe("queria/area_profile");
    expect(b.results).toHaveLength(10);
    expect(b.results.map((r) => r.area.code)).not.toContain(HIRAKAWACHO);
    const distances = b.results.map((r) => r.distance);
    expect(distances).toEqual([...distances].sort((x, y) => x - y));
    expect(distances[0]).toBeGreaterThan(0);
    expect(b.results[0].area.level).toBe("small_area");
  });

  it("returns as many towns as limit", async () => {
    const [three, twenty] = await Promise.all([
      body(HIRAKAWACHO, "?limit=3"),
      body(HIRAKAWACHO, "?limit=20"),
    ]);
    expect(three.results).toHaveLength(3);
    expect(twenty.results).toHaveLength(20);
    expect(twenty.results.slice(0, 3)).toEqual(three.results);
  });

  it("is symmetric: the distance from a result back to the town is the same", async () => {
    const [first] = (await body(HIRAKAWACHO, "?limit=1")).results;
    const back = await body(first.area.code, "?limit=20");
    expect(back.results.find((r) => r.area.code === HIRAKAWACHO)?.distance).toBe(first.distance);
  });

  it("compares only the indicators of the aspect given in by", async () => {
    const all = await body(HIRAKAWACHO);
    const aspects = await Promise.all(
      ["people", "shops", "access"].map((by) => body(HIRAKAWACHO, `?by=${by}`)),
    );
    const codes = (b: Body) => b.results.map((r) => r.area.code).join();
    expect(new Set([all, ...aspects].map(codes)).size).toBe(4);
    for (const b of aspects) {
      expect(b.area).toEqual(all.area);
      expect(b.results).toHaveLength(10);
      expect(b.results.map((r) => r.area.code)).not.toContain(HIRAKAWACHO);
      // A part of the indicators is never farther than all of them
      expect(b.results[0].distance).toBeLessThanOrEqual(all.results[0].distance);
    }
  });

  it("returns no results for a town that has no vector", async () => {
    const b = await body(HIBIYA_PARK);
    expect(b.area).toMatchObject({ code: HIBIYA_PARK, name: "千代田区日比谷公園" });
    expect(b.results).toEqual([]);
  });

  it("answers 404 for a code that no town has", async () => {
    const response = await get("13101999999");
    expect(response.status).toBe(404);
  });

  it("rejects a code that is not a small area code, a bad limit and unknown parameters", async () => {
    for (const [code, query] of [
      ["13101", ""],
      [HIRAKAWACHO, "?limit=0"],
      [HIRAKAWACHO, "?limit=21"],
      [HIRAKAWACHO, "?limit=x"],
      [HIRAKAWACHO, "?weights=1"],
      [HIRAKAWACHO, "?by=shop"],
      [HIRAKAWACHO, "?by="],
      [HIRAKAWACHO, "?by=toString"],
    ]) {
      expect((await get(code, query)).status).toBe(400);
    }
  });
});
