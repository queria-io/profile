import iceberg from "./iceberg.json";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

import { data } from "virtual:fixture";

import { readAll } from "../src/parquet";
import { filesOf, loadIndex, storeAt } from "../src/source";

// 本番と同じ FDL のデータセットの形 (datapackage.json・commits/<ID>.json) を R2 に置いて、fdl-js で読めるか確かめる
const ROOT = "repo/";
const ID = "01a21528-e027-797d-8275-97ae1edd1729";
const COMMIT = `commits/${ID}.json`;
const tiles = data["fixture/elevation/tiles.parquet"];

beforeAll(async () => {
  const put = (key: string, body: string | ArrayBuffer) => env.DATA.put(ROOT + key, body);
  await Promise.all([
    put(
      "datapackage.json",
      JSON.stringify({ resources: [{ path: COMMIT, "fdl:version": "1.0.0", "fdl:commit": ID }] }),
    ),
    put(
      COMMIT,
      JSON.stringify({
        $schema: "https://fdl.queria.io/profiles/2/datapackage.json",
        "fdl:commit": ID,
        created: "2026-12-25T00:00:00Z",
        resources: [
          {
            name: "main.tiles",
            // テストの Parquet は field_id を持たないので、fdl-js は列を名前で探す
            schema: { fields: [{ name: "name", "fdl:id": 1, "fdl:type": "varchar" }] },
            "fdl:files": [
              { path: "tables/main/tiles/a.parquet", rows: 2, bytes: tiles.byteLength },
            ],
          },
        ],
      }),
    ),
    put("tables/main/tiles/a.parquet", tiles),
  ]);
});

describe("FDL のデータセット", () => {
  it("最新のバージョンの目録からテーブルのファイルを引いて読む", async () => {
    const index = await loadIndex(storeAt(env), ROOT);
    expect(index.version).toBe(ID);
    const [ref] = filesOf(index, "main.tiles");
    const log = { reads: 0, bytes: 0 };
    const rows = await readAll<{ name: string }>(index, ref, log);
    expect(rows.map((r) => r.name)).toContain("dem10b");
    expect(log.reads).toBeGreaterThan(0);
  });
});

// FDL bcc0182. main.tiles と main.other のうち、標高で使う表だけを保存した。
// main.tiles の2行のうち old は DuckLake で削除した。
it("ファイル一覧のない目録から標高だけを読み、削除行を除く", async () => {
  const prefix = "iceberg/";
  for (const [key, value] of Object.entries(iceberg)) {
    await env.DATA.put(
      prefix + key,
      Uint8Array.from(atob(value), (c) => c.charCodeAt(0)),
    );
  }
  const index = await loadIndex(storeAt(env), prefix);
  const [ref] = filesOf(index, "main.tiles");
  const rows = await readAll<{ name: string }>(index, ref, { reads: 0, bytes: 0 });
  expect(rows.map((row) => row.name)).toEqual(["basemap"]);
});
