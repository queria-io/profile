import { describe, expect, it } from "vitest";

import { filesOf, fromFileList } from "../src/source";

// FDL の versions/<ID>/tables.json と同じ形。_tabledoc は説明を直すたびに削除ファイルができる
const list = {
  tables: {
    "profile.city": {
      files: [{ path: "profile/city/a.parquet", rows: 10, bytes: 100, footer_bytes: 50 }],
      columns: [],
    },
    "_tabledoc.columns": {
      files: [
        { path: "_tabledoc/columns/b.parquet", deletes: { path: "_tabledoc/columns/c.parquet" } },
      ],
      columns: [],
    },
    "profile.renamed": { files: [], columns: [], renamed_columns: true },
  },
};

describe("tables.json", () => {
  const index = fromFileList("root/tables/", "v1", list);

  it("読むテーブルのファイルを data_dir の下のキーで引く", () => {
    expect(filesOf(index, "profile.city")).toEqual([
      { key: "root/tables/profile/city/a.parquet", footer: 50 },
    ]);
  });

  it("削除ファイルや列の改名があるテーブルは、読むときだけエラーにする", () => {
    expect(() => filesOf(index, "_tabledoc.columns")).toThrow("deletes or renamed columns");
    expect(() => filesOf(index, "profile.renamed")).toThrow("deletes or renamed columns");
  });
});
