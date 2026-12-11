import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

import files from "virtual:fixture";

import { findRows } from "../src/parquet";
import { filesOf, loadIndex, storeAt } from "../src/source";

// 本番と同じ FDL のリポジトリの形 (fdl.json・refs・versions/<ID>/tables.json) を R2 に置いて、fdl-js で読めるか確かめる。
// _tabledoc は説明を直すたびに削除ファイルができるが、読まないテーブルなので一覧の読み込みを止めない
const ROOT = "repo/";
const ID = "01a21528-e027-797d-8275-97ae1edd1729";
const city = files["area/indicators_by_city.parquet"];

beforeAll(async () => {
  const put = (key: string, body: string | ArrayBuffer) => env.DATA.put(ROOT + key, body);
  await Promise.all([
    put("fdl.json", JSON.stringify({ fdl: "0.1", id: "repo", data_dir: "tables/" })),
    put("refs/heads/main", ID),
    put(`versions/${ID}/version.json`, JSON.stringify({ fdl: "0.1", id: ID })),
    put(
      `versions/${ID}/tables.json`,
      JSON.stringify({
        tables: {
          "profile.indicators_by_city": {
            // 列の定義を書かないと、fdl-js は列を名前で探す (テストの Parquet は field_id を持たない)
            files: [
              { path: "profile/indicators_by_city/a.parquet", rows: 3, bytes: city.byteLength },
            ],
          },
          "_tabledoc.columns": {
            files: [
              {
                path: "_tabledoc/columns/b.parquet",
                rows: 1,
                bytes: 1,
                deletes: { path: "_tabledoc/columns/c.parquet", rows: 1, bytes: 1 },
              },
            ],
            columns: [],
          },
        },
      }),
    ),
    put("tables/profile/indicators_by_city/a.parquet", city),
  ]);
});

describe("FDL のリポジトリ", () => {
  it("refs/heads/main が指すバージョンの tables.json からテーブルのファイルを引いて読む", async () => {
    const index = await loadIndex(storeAt(env), ROOT);
    expect(index.version).toBe(ID);
    const [ref] = filesOf(index, "profile.indicators_by_city");
    const log = { reads: 0, bytes: 0 };
    const rows = await findRows(
      index,
      ref,
      "city_code",
      ["08220"],
      ["city_code", "city_and_county"],
      log,
    );
    expect(rows).toEqual([{ city_code: "08220", city_and_county: "つくば市" }]);
    expect(log.reads).toBeGreaterThan(0);
  });
});
