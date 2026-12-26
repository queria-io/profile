import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const get = (path: string) =>
  exports.default.fetch(`https://profile.test${path}`, { redirect: "manual" });

describe("仕様書", () => {
  it("/openapi.json に API のパスをすべて載せる", async () => {
    const response = await get("/openapi.json");
    expect(response.status).toBe(200);
    const spec = await response.json<{ paths: Record<string, unknown> }>();
    expect(Object.keys(spec.paths).sort()).toEqual([
      "/v1/areas/batch",
      "/v1/areas/{code}",
      "/v1/areas/{code}/similar",
      "/v1/companies/batch",
      "/v1/companies/{id}/financials",
      "/v1/companies/{legal_entity_number}",
      "/v1/companies/{legal_entity_number}/relations",
      "/v1/crops/{id}/{country}",
      "/v1/points",
      "/v1/points/batch",
    ]);
  });

  it("すべての口に、エンティティの種類のタグを 1 つ付ける", async () => {
    const spec = await (
      await get("/openapi.json")
    ).json<{
      tags: { name: string }[];
      paths: Record<string, Record<string, { tags: string[] }>>;
    }>();
    const names = spec.tags.map((tag) => tag.name);
    expect(names).toEqual(["地域", "地点", "会社", "野菜"]);
    for (const operation of Object.values(spec.paths).flatMap((path) => Object.values(path))) {
      expect(operation.tags).toHaveLength(1);
      expect(names).toContain(operation.tags[0]);
    }
  });

  it("地点の属性の使い方の注意を、全体の説明と /v1/points の説明に書く", async () => {
    const spec = await (
      await get("/openapi.json")
    ).json<{
      info: { description: string };
      paths: Record<string, Record<string, { description?: string }>>;
    }>();
    const note = "不動産の重要事項説明や建築確認申請の根拠には使えません";
    expect(spec.info.description).toContain(note);
    expect(spec.paths["/v1/points"].get.description).toContain(note);
    const description = spec.paths["/v1/points/batch"].post.description;
    expect(description).toContain(note);
    expect(description).toContain("15〜16 回");
    expect(description).toContain("50 地点");
  });

  it("地点の include は任意で、バッチは全地点に共通の指定を受ける", async () => {
    const spec = await (
      await get("/openapi.json")
    ).json<{
      paths: {
        "/v1/points": { get: { parameters: { name: string }[] } };
        "/v1/points/batch": {
          post: { requestBody: { content: { "application/json": { schema: unknown } } } };
        };
      };
      components: { schemas: { Point: unknown } };
    }>();
    expect(spec.paths["/v1/points"].get.parameters).toContainEqual(
      expect.objectContaining({ name: "include" }),
    );
    expect(
      spec.paths["/v1/points/batch"].post.requestBody.content["application/json"].schema,
    ).toMatchObject({
      required: ["points"],
      properties: { points: { maxItems: 50 }, include: { type: "string" } },
    });
    expect(spec.components.schemas.Point).toMatchObject({
      required: ["point", "use_district", "inundation", "elevation", "source"],
      properties: { inundation: { required: ["flood"] } },
    });
  });

  it("単件とバッチで同じ指標名と単位を公開する", async () => {
    const spec = await (
      await get("/openapi.json")
    ).json<{
      components: { schemas: Record<string, unknown> };
      paths: Record<string, unknown>;
    }>();
    const schemas = spec.components.schemas;
    expect(JSON.stringify(schemas)).not.toMatch(/_(m|m2|km2|yen)"/);
    const area = { description: expect.stringContaining("m²") };
    const price = { description: expect.stringContaining("円/m²") };
    expect(schemas.Area).toMatchObject({
      properties: {
        indicators: {
          oneOf: [
            { properties: { area } },
            {
              properties: {
                area,
                nearest_station_distance: { description: expect.stringContaining("（m）") },
                residential_price_median: price,
                commercial_price_median: price,
              },
            },
          ],
        },
      },
    });
    expect(schemas.Company).toHaveProperty(
      "properties.indicators.properties.capital_stock.description",
      expect.stringContaining("円"),
    );
    const point = "properties.inundation.properties.flood.properties.value.oneOf.1.properties";
    for (const path of [point, `${point}.rivers.items.properties`]) {
      for (const key of ["depth_min", "depth_max"]) {
        expect(schemas.Point).toHaveProperty(
          `${path}.${key}.description`,
          expect.stringContaining("（m）"),
        );
      }
    }
    expect(schemas.Point).toHaveProperty(
      "properties.elevation.properties.value.oneOf.1.properties.elevation.description",
      expect.stringContaining("（m）"),
    );
    for (const [route, schema] of Object.entries({
      areas: "Area",
      companies: "Company",
      points: "Point",
    })) {
      expect(JSON.stringify(spec.paths[`/v1/${route}/batch`])).toContain(
        `#/components/schemas/${schema}`,
      );
    }
  });

  it("/docs は仕様書を読むページ、/ は /docs へ転送する", async () => {
    const docs = await get("/docs");
    expect(docs.headers.get("content-type")).toContain("text/html");
    expect(await docs.text()).toContain('data-url="/openapi.json"');
    const root = await get("/");
    expect(root.status).toBe(302);
    expect(root.headers.get("location")).toBe("/docs");
  });
});
