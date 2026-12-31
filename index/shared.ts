// 索引の設定 (index/<名前>/sdb.config.ts) で共通に使うもの
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// 既存の SSTable 形式を保つため、SDB 0.27 は FDL の読み込みにだけ使う。CLI は static-db-builder を直接指定する。
import { fdl } from "sdb-fdl/source/fdl";
import type { SourcePlugin } from "static-db-builder/build";
import { local } from "static-db-builder/host/local";
import { r2 } from "static-db-builder/host/r2";
import { folder } from "static-db-builder/source/folder";
import { views } from "static-db-builder/source/views";

const { DATA_URL = "https://data.queria.io/", FIXTURE_DIR, FIXTURE_INDEX_DIR } = process.env;

/** データセット queria/<name> の schema の表から、SQL で索引の表を作る。テストは FIXTURE_DIR/<name>/ の Parquet を読む */
export const dataset = (
  name: string,
  schema: string,
  queries: Record<string, string>,
): SourcePlugin =>
  views(
    FIXTURE_DIR
      ? folder(join(FIXTURE_DIR, name))
      : fdl(`${DATA_URL}datasets/queria/${name}/`, { schema }),
    queries,
  );

/** フォルダーの表を読む。VERSION のファイルがあれば、索引の sourceVersion をその中身 (元のデータセットのバージョン) にする */
const versioned = (dir: string): SourcePlugin => {
  const source = folder(dir);
  const file = join(dir, "VERSION");
  if (!existsSync(file)) return source;
  return {
    snapshot: async (context) => ({
      ...(await source.snapshot(context)),
      version: readFileSync(file, "utf8").trim(),
    }),
  };
};

/** tables.py が TABLES_DIR に書いた Parquet から、SQL で索引の表を作る。テストで使う索引は FIXTURE_DIR のフォルダーの名前を fixture に渡す */
export const tables = (queries: Record<string, string>, fixture?: string): SourcePlugin => {
  const dir = FIXTURE_DIR && fixture ? join(FIXTURE_DIR, fixture) : process.env.TABLES_DIR;
  if (!dir) throw new Error("TABLES_DIR is not set");
  return views(versioned(dir), queries);
};

/**
 * 索引を置く R2 (cloudflare.config.ts の INDEX)。sdb deploy は環境変数 R2_ACCESS_KEY_ID と R2_SECRET_ACCESS_KEY も読む。
 * テスト (index/fixture.ts) は手元のフォルダーに置く
 */
export const host = (name: string) =>
  FIXTURE_INDEX_DIR
    ? local(join(FIXTURE_INDEX_DIR, name), { versioned: true })
    : r2({
        accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? "",
        bucket: "profile-index",
        prefix: `${name}/`,
      });

export const output = (name: string) =>
  resolve(import.meta.dirname, `../src/index-${name}.generated.ts`);

/** 列の一覧を SELECT の並びにする。索引は DECIMAL の列を持てないので、decimals の列は DOUBLE にする */
export const select = (columns: readonly string[], decimals: readonly string[] = []): string =>
  columns.map((c) => (decimals.includes(c) ? `${c}::double as ${c}` : c)).join(", ");
