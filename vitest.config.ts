import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig, type Plugin } from "vitest/config";

import { INDEX_ROOT } from "./src/columns.ts";

const FIXTURE_DIR = join(import.meta.dirname, "test/fixture");
/** index/fixture.ts が作る索引 */
const INDEX_DIR = join(import.meta.dirname, "test/index");
const MODULE_ID = "virtual:fixture";

const bytesOf = (path: string) =>
  `Uint8Array.from(atob("${readFileSync(path).toString("base64")}"), (c) => c.charCodeAt(0)).buffer`;

const filesIn = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => relative(dir, join(f.parentPath, f.name)));

/**
 * テストのデータを { R2 のキー: ArrayBuffer } として import できるようにする。
 * assets は R2 の queria-assets に、data は data.queria.io の代わりの DATA に置く
 */
const fixture: Plugin = {
  name: "fixture",
  resolveId: (id) => (id === MODULE_ID ? `\0${MODULE_ID}` : null),
  load(id) {
    if (id !== `\0${MODULE_ID}`) return null;
    const entries = (dir: string, files: string[], prefix: string) =>
      `{${files.map((f) => `${JSON.stringify(prefix + f)}: ${bytesOf(join(dir, f))}`).join(",\n")}}`;
    const elevation = filesIn(FIXTURE_DIR).filter((f) => /^(elevation|assets)[./]/.test(f));
    return `export const data = ${entries(FIXTURE_DIR, elevation, "fixture/")};
export const assets = {
  ...${entries(INDEX_DIR, filesIn(INDEX_DIR), INDEX_ROOT)},
  ...${entries(FIXTURE_DIR, ["boundaries.pmtiles"], "")},
};`;
  },
};

export default defineConfig({
  plugins: [
    fixture,
    cloudflareTest({
      // cloudflare.config.ts を mode test で読む (本番と同じ互換日付とバインディング)
      config: true,
      // 標高は、本番は data.queria.io を GATEWAY で読む。テストは DATA_URL を空にして R2 の DATA を目録から読む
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
          ELEVATION_SOURCE: "fixture/elevation.json",
        },
      },
    }),
  ],
  // 初めの 1 件は Worker の読み込みを待つので、既定の 5 秒では足りないことがある
  test: { testTimeout: 20_000, globalSetup: "index/fixture.ts", setupFiles: "test/setup.ts" },
});
