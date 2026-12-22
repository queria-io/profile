import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { cloudflareTest } from "@cloudflare/vitest-plugin";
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
      // cloudflare.config.ts を mode test で読む (本番と同じ互換日付とバインディング)
      config: true,
      // test/fixture/ (test/make-fixture.py) を R2 の fixture/ に置いて、目録から読む
      // 本番は data.queria.io を GATEWAY で読む。テストは DATA_URL を空にして R2 の DATA を読む
      miniflare: {
        r2Buckets: ["DATA"],
        serviceBindings: { GATEWAY: () => new Response(null, { status: 404 }) },
        // 本番は queria.io の照合の Worker。テストはすべての呼び出しを通す (断る場合は test/api-app.test.ts が試す)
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
          US_FILINGS_SOURCE: "fixture/us_filings.json",
          POINT_PROFILE_SOURCE: "fixture/point_profile.json",
          ELEVATION_SOURCE: "fixture/elevation.json",
        },
      },
    }),
  ],
  // 初めの 1 件は Worker の読み込みを待つので、既定の 5 秒では足りないことがある
  test: { testTimeout: 20_000 },
});
