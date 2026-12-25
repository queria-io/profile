// テストの索引・境界タイル・標高を、テストごとの R2 に置く
import { env } from "cloudflare:workers";
import { beforeAll } from "vitest";

import { assets, data } from "virtual:fixture";

beforeAll(async () => {
  await Promise.all([
    ...Object.entries(assets).map(([key, body]) =>
      env.ASSETS.put(
        key === "boundaries.pmtiles" ? `boundaries/${env.BOUNDARY_TILES_FILE}` : key,
        body,
      ),
    ),
    ...Object.entries(data).map(([key, body]) => env.DATA.put(key, body)),
  ]);
});
