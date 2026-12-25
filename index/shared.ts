// 索引の設定 (index/<名前>/sdb.config.ts) で共通に使うもの
import { join, resolve } from "node:path";

import type { SourcePlugin } from "static-db-builder/build";
import { local } from "static-db-builder/host/local";
import { r2 } from "static-db-builder/host/r2";
import { fdl } from "static-db-builder/source/fdl";
import { folder } from "static-db-builder/source/folder";
import { views } from "static-db-builder/source/views";

import { INDEX_ROOT } from "../src/columns.ts";

const { DATA_URL = "https://data.queria.io/", FIXTURE_DIR, FIXTURE_INDEX_DIR } = process.env;

/** データセット queria/<name> の表から、SQL で索引の表を作る。テストは FIXTURE_DIR/<name>/ の Parquet を読む */
export const dataset = (name: string, queries: Record<string, string>): SourcePlugin =>
  views(
    FIXTURE_DIR ? folder(join(FIXTURE_DIR, name)) : fdl(`${DATA_URL}datasets/queria/${name}/`),
    queries,
  );

/**
 * 索引を置く R2。バケットは INDEX_BUCKET で選ぶ (既定は stg)。sdb deploy は環境変数 R2_ACCESS_KEY_ID と R2_SECRET_ACCESS_KEY も読む。
 * テスト (index/fixture.ts) は手元のフォルダーに置く
 */
export const host = (name: string) =>
  FIXTURE_INDEX_DIR
    ? local(join(FIXTURE_INDEX_DIR, name), { versioned: true, latencyMs: 30 })
    : r2({
        accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? "",
        bucket: process.env.INDEX_BUCKET ?? "profile-index-stg",
        prefix: `${INDEX_ROOT}${name}/`,
        latencyMs: 30,
      });

export const output = (name: string) =>
  resolve(import.meta.dirname, `../src/index-${name}.generated.ts`);

/** 列の一覧を SELECT の並びにする。索引は DECIMAL の列を持てないので、decimals の列は DOUBLE にする */
export const select = (columns: readonly string[], decimals: readonly string[] = []): string =>
  columns.map((c) => (decimals.includes(c) ? `${c}::double as ${c}` : c)).join(", ");
