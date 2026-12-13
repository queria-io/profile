// R2 の Parquet を Range で読む。DuckDB もカタログも使わない。読み方 (フッター・削除ファイル・列の改名) は @queria-io/fdl に任せる
import {
  cacheApiFooterCache,
  type OpenOptions,
  openParquet,
  readRows,
  readWhere,
} from "@queria-io/fdl";

import type { FileRef, Index } from "./source";

/** 1 回の問い合わせで R2 から読んだ回数と量 */
export type ReadLog = { reads: number; bytes: number };

/**
 * フッターは Cache API に覚えておき、2 回目からは行グループだけを読む。FDL のデータファイルは名前ごとに中身が
 * 変わらないので古くならない。キーにバージョンを含め、目録で同じパスに置き直したファイルのフッターを引かない
 */
const options = (index: Index, log: ReadLog): OpenOptions => ({
  cache: cacheApiFooterCache(
    caches.default,
    `https://fdl.invalid/footer/${encodeURIComponent(index.version)}/`,
  ),
  onRead: (bytes) => {
    log.reads += 1;
    log.bytes += bytes;
  },
});

/** ファイルを丸ごと読む (小さいファイル用) */
export const readAll = async <T>(index: Index, ref: FileRef, log: ReadLog): Promise<T[]> =>
  readRows<T>(await openParquet(index.store, ref, options(index, log)));

/**
 * ファイルのうち、列 column が keys のどれかに一致する行。行グループの最小・最大で読む行グループを絞る。
 * キーは市区町村コード・小地域コード・法人番号・メッシュコードで、桁数のそろった数字の文字列
 */
export const findRows = async <T extends Record<string, unknown>>(
  index: Index,
  ref: FileRef,
  column: string,
  keys: readonly string[],
  columns: string[],
  log: ReadLog,
): Promise<T[]> =>
  readWhere<T>(
    await openParquet(index.store, ref, options(index, log)),
    column,
    { in: [...keys] },
    columns,
  );
