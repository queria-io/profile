import iceberg from "./iceberg.json";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { data } from "virtual:fixture";

import { readAll } from "../src/parquet";
import { follow } from "../src/snapshot";
import { filesOf, loadIndex, storeAt } from "../src/source";

// 本番と同じ FDL のデータセットの形 (datapackage.json・commits/<ID>.json) を R2 に置いて、fdl-js で読めるか確かめる
const ROOT = "repo/";
const ID = "01a21528-e027-797d-8275-97ae1edd1729";
const COMMIT = `commits/${ID}.json`;
const tiles = data["fixture/elevation/tiles.parquet"];

const sha256 = async (bytes: Uint8Array) =>
  `sha256:${Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("")}`;

beforeAll(async () => {
  const put = (key: string, body: string | ArrayBuffer | Uint8Array) =>
    env.DATA.put(ROOT + key, body);
  const manifest = new TextEncoder().encode(
    JSON.stringify({
      $schema: "https://fdl.queria.io/profiles/2/datapackage.json",
      name: "elevation",
      "fdl:id": "01a21528-0000-7000-8000-000000000000",
      "fdl:commit": ID,
      created: "2026-12-25T00:00:00Z",
      resources: [
        {
          name: "main.tiles",
          // テストの Parquet は field_id を持たないので、fdl-js は列を名前で探す
          schema: { fields: [{ name: "name", "fdl:id": 1, "fdl:type": "varchar" }] },
          "fdl:files": [{ path: "tables/main/tiles/a.parquet", rows: 2, bytes: tiles.byteLength }],
        },
      ],
    }),
  );
  await Promise.all([
    put(
      "datapackage.json",
      JSON.stringify({
        name: "elevation",
        resources: [
          {
            name: "1.0.0",
            path: COMMIT,
            hash: await sha256(manifest),
            "fdl:version": "1.0.0",
            "fdl:commit": ID,
          },
        ],
      }),
    ),
    put(COMMIT, manifest),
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

// 新しい形式は、バージョンの一覧に fdl:version が無く (name がバージョン)、列の一覧に fdl:id が無い
it("fdl:version と fdl:id のない新しい形式の目録を読む", async () => {
  const prefix = "iceberg-v2/";
  const bytes = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
  const files = new Map<string, Uint8Array>(
    Object.entries(iceberg).map(([key, value]) => [key, bytes(value)]),
  );
  const without = (key: string, ...names: string[]) =>
    new TextEncoder().encode(
      JSON.stringify(JSON.parse(new TextDecoder().decode(files.get(key))), (name, value) =>
        names.includes(name) ? undefined : value,
      ),
    );
  const list = JSON.parse(
    new TextDecoder().decode(without("datapackage.json", "fdl:version", "fdl:catalog")),
  );
  const [release] = list.resources;
  const manifest = without(release.path, "fdl:id");
  release.hash = await sha256(manifest);
  files.set(release.path, manifest);
  files.set("datapackage.json", new TextEncoder().encode(JSON.stringify(list)));
  await Promise.all([...files].map(([key, value]) => env.DATA.put(prefix + key, value)));

  const index = await loadIndex(storeAt(env), prefix);
  const [ref] = filesOf(index, "main.tiles");
  const rows = await readAll<{ name: string }>(index, ref, { reads: 0, bytes: 0 });
  expect(rows.map((row) => row.name)).toEqual(["basemap"]);
});

it("読み込んだ後に取り下げられたバージョンは、覚えた内容を捨てる", async () => {
  const prefix = "withdrawn/";
  const store = storeAt(env)(prefix);
  const copy = async (key: string) =>
    env.DATA.put(prefix + key, (await storeAt(env)(ROOT).text(key)) ?? "");
  await Promise.all(["datapackage.json", COMMIT].map(copy));
  const read = follow(store, (version) => version.commit, "latest", []);
  expect((await read()).value).toBe(ID);

  const list = JSON.parse((await store.text("datapackage.json")) ?? "");
  list.resources[0]["fdl:withdrawn"] = "誤ったデータ";
  await env.DATA.put(`${prefix}datapackage.json`, JSON.stringify(list));
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
  const pending: Promise<unknown>[] = [];
  await read((p) => pending.push(p));
  vi.restoreAllMocks();
  await expect(Promise.all(pending)).rejects.toThrow("version withdrawn");
  await expect(read()).rejects.toThrow("version withdrawn");
});
