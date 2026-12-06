import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig, type Plugin } from "vitest/config";

const FIXTURE_DIR = join(import.meta.dirname, "test/fixture");
const MODULE_ID = "virtual:fixture";

/** テストのデータ (test/fixture/ の Parquet と目録) を { 相対パス: ArrayBuffer } として import できるようにする */
const fixture: Plugin = {
  name: "fixture",
  resolveId: (id) => (id === MODULE_ID ? `\0${MODULE_ID}` : null),
  load(id) {
    if (id !== `\0${MODULE_ID}`) return null;
    const entries = readdirSync(FIXTURE_DIR, { recursive: true, encoding: "utf8" })
      .filter(
        (f) =>
          f.endsWith(".parquet") ||
          f.endsWith(".json") ||
          f.endsWith(".pmtiles") ||
          f.startsWith("assets/"),
      )
      .map(
        (f) =>
          `${JSON.stringify(relative(FIXTURE_DIR, join(FIXTURE_DIR, f)))}: Uint8Array.from(atob("${readFileSync(join(FIXTURE_DIR, f)).toString("base64")}"), (c) => c.charCodeAt(0)).buffer`,
      )
      .join(",\n");
    return `export default {${entries}};`;
  },
};

export default defineConfig({
  plugins: [
    fixture,
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // test/fixture/ (test/make-fixture.py) を R2 の fixture/ に置いて、目録から読む
      // 本番は data.queria.io を GATEWAY で読む。テストは DATA_URL を空にして R2 の DATA を読む
      miniflare: {
        r2Buckets: ["DATA"],
        serviceBindings: {
          GATEWAY: () => new Response(null, { status: 404 }),
          // 範囲の統計を計算する routes の Worker。テストは受けた問い合わせをそのまま返す
          ROUTES: async (request: Request) =>
            Response.json(
              {
                method: request.method,
                url: request.url,
                type: request.headers.get("content-type"),
                body: await request.text(),
              },
              { headers: { "content-type": "application/geo+json" } },
            ),
        },
        // 本番は queria.io の照合の Worker。テストはすべての呼び出しを通す
        // (断る場合は test/keys.test.ts が KEYS を差し替えて試す)
        workers: [
          {
            name: "queria-api-keys",
            modules: true,
            script: `import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  check() { return { ok: true, tier: "free" }; }
}`,
          },
        ],
        bindings: {
          DATA_URL: "",
          AREA_PROFILE_SOURCE: "fixture/area_profile.json",
          COMPANY_PROFILE_SOURCE: "fixture/company_profile.json",
          POINT_PROFILE_SOURCE: "fixture/point_profile.json",
          ELEVATION_SOURCE: "fixture/elevation.json",
        },
      },
    }),
  ],
});
