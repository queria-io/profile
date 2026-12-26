// テストの索引・境界タイル・標高を、テストごとの R2 に置く
import { env } from "cloudflare:workers";
import { beforeAll } from "vitest";

import { boundaries, data, index } from "virtual:fixture";

beforeAll(async () => {
  await Promise.all([
    env.ASSETS.put(`boundaries/${env.BOUNDARY_TILES_FILE}`, boundaries),
    ...Object.entries(index).map(([key, body]) => env.INDEX.put(key, body)),
    ...Object.entries(data).map(([key, body]) => env.DATA.put(key, body)),
  ]);
});
