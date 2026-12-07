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
      "/v1/companies/batch",
      "/v1/companies/{corporate_number}",
      "/v1/companies/{id}/financials",
      "/v1/points",
      "/v1/points/batch",
    ]);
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
    expect(spec.paths["/v1/points/batch"].post.description).toContain(note);
  });

  it("/docs は仕様書を読むページ、/ は /docs へ転送する", async () => {
    const docs = await get("/docs");
    expect(docs.headers.get("content-type")).toContain("text/html");
    expect(await docs.text()).toContain('data-url="/openapi.json"');
    const root = await get("/");
    expect(root.status).toBe(302);
    expect(root.headers.get("location")).toBe("https://profile.test/docs");
  });
});
