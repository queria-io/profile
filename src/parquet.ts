// R2 の Parquet を Range で読む。DuckDB もカタログも使わない (法人名寄せ API の worker/src/parquet.ts と同じ)
import { decompress } from "fzstd";
import {
  type AsyncBuffer,
  type Compressors,
  type FileMetaData,
  parquetMetadata,
  parquetReadObjects,
} from "hyparquet";

import type { FileRef } from "./source";

// データセットは zstd で書いている (dbt_project.yml の parquet_compression)。fzstd は純粋な JS なので Workers でそのまま動く
export const compressors: Compressors = { ZSTD: (input) => decompress(input) };

/** 1 回の問い合わせで R2 から読んだ回数と量 */
export type ReadLog = { reads: number; bytes: number };

/** フッターを 1 回の読みで取るために、末尾から読む長さ。tables.json にフッターの長さが無いときに使う */
const TAIL_BYTES = 32 * 1024;

const rangeBuffer = (
  bucket: R2Bucket,
  key: string,
  byteLength: number,
  log: ReadLog,
): AsyncBuffer => ({
  byteLength,
  slice: async (start, end = byteLength) => {
    const object = await bucket.get(key, { range: { offset: start, length: end - start } });
    if (!object) throw new Error(`not found: ${key}`);
    log.reads += 1;
    log.bytes += end - start;
    return object.arrayBuffer();
  },
});

export type ParquetFile = { file: AsyncBuffer; metadata: FileMetaData };

/**
 * ファイルの長さとフッター。末尾を 1 回読んで取る (フッターの長さが分からず、TAIL_BYTES より長ければもう 1 回)。
 * ファイルが無ければ null
 */
const readFooter = async (
  bucket: R2Bucket,
  { key, footer: footerLength }: FileRef,
  log: ReadLog,
): Promise<Footer | null> => {
  // フッターの長さが分かれば (FDL の tables.json)、フッターと末尾の 8 バイトだけを読む
  const tail = await bucket.get(key, {
    range: { suffix: footerLength === undefined ? TAIL_BYTES : footerLength + 8 },
  });
  if (!tail) return null;
  const buffer = await tail.arrayBuffer();
  log.reads += 1;
  log.bytes += buffer.byteLength;
  const length = new DataView(buffer).getUint32(buffer.byteLength - 8, true) + 8;
  const footer =
    length <= buffer.byteLength
      ? buffer.slice(buffer.byteLength - length)
      : await rangeBuffer(bucket, key, tail.size, log).slice(tail.size - length);
  return { size: tail.size, metadata: parquetMetadata(footer), length };
};

/** ファイルの長さ、読んだフッター、フッターのバイト数 */
type Footer = { size: number; metadata: FileMetaData; length: number };

// フッターは isolate の中で使い回す。FDL のデータファイルは名前ごとに中身が変わらないので、古くならない。
// 上限はファイルの数ではなくフッターのバイト数で決める。読んだフッターはバイト数の 10 倍ほどのメモリを使い
// (行グループ 1 つで約 10KB)、浸水の表のように行グループの多いファイルは数で数えると isolate のメモリ (128MB) を超える。
// 超えたら古いものから捨てる
const FOOTERS_MAX_BYTES = 4 * 1024 * 1024;
const footers = new Map<string, Promise<Footer | null>>();
const footerLengths = new Map<string, number>();
let footerBytes = 0;

const forget = (key: string) => {
  footers.delete(key);
  footerBytes -= footerLengths.get(key) ?? 0;
  footerLengths.delete(key);
};

/** ファイルを開く。フッターを覚えていれば R2 を読まない。ファイルが無ければ null */
export const openFile = async (
  bucket: R2Bucket,
  ref: FileRef,
  log: ReadLog,
): Promise<ParquetFile | null> => {
  const hit = footers.get(ref.key);
  const pending = hit ?? readFooter(bucket, ref, log);
  if (!hit) {
    footers.set(ref.key, pending);
    pending.then(
      (found) => {
        // 読んでいるあいだに捨てられたものは数えない
        if (footers.get(ref.key) !== pending) return;
        // 無いものは覚えない (次の問い合わせで読み直す)
        if (!found) return forget(ref.key);
        footerLengths.set(ref.key, found.length);
        footerBytes += found.length;
        for (const key of footers.keys()) {
          if (footerBytes <= FOOTERS_MAX_BYTES || key === ref.key) break;
          forget(key);
        }
      },
      // 失敗したものは覚えない
      () => {
        if (footers.get(ref.key) === pending) forget(ref.key);
      },
    );
  }
  const found = await pending;
  return found && { file: rangeBuffer(bucket, ref.key, found.size, log), metadata: found.metadata };
};

/** ファイルを丸ごと読む (小さいファイル用)。ファイルが無ければ null */
export const readWhole = async <T>(
  bucket: R2Bucket,
  key: string,
  log: ReadLog,
): Promise<T[] | null> => {
  const object = await bucket.get(key);
  if (!object) return null;
  const file = await object.arrayBuffer();
  log.reads += 1;
  log.bytes += file.byteLength;
  return (await parquetReadObjects({ file, compressors })) as T[];
};

type Stats = { min: string; max: string };

/** 行グループごとの列 column の最小・最大 */
export const columnStats = (metadata: FileMetaData, column: string): Stats[] => {
  return metadata.row_groups.map((group) => {
    const stats = group.columns.find((c) => c.meta_data?.path_in_schema.join(".") === column)
      ?.meta_data?.statistics;
    return {
      min: String(stats?.min_value ?? stats?.min ?? ""),
      max: String(stats?.max_value ?? stats?.max ?? "\u{10FFFF}"),
    };
  });
};

/** 行グループの番号を選んで、その行を読む */
export const readGroups = async <T>(
  { file, metadata }: ParquetFile,
  groups: readonly number[],
  columns: string[],
): Promise<T[]> => {
  const starts = metadata.row_groups.reduce<number[]>(
    (acc, group) => [...acc, acc[acc.length - 1] + Number(group.num_rows)],
    [0],
  );
  const rows = await Promise.all(
    groups.map((g) =>
      parquetReadObjects({
        file,
        metadata,
        columns,
        compressors,
        rowStart: starts[g],
        rowEnd: starts[g + 1],
      }),
    ),
  );
  return rows.flat() as T[];
};

/**
 * ファイルのうち、列 column が keys のどれかに一致する行。行グループの最小・最大で読む行グループを絞る。
 * 値は文字列で比べる (キーは市区町村コード・小地域コード・法人番号で、桁数のそろった数字の文字列)
 */
export const findRows = async <T extends Record<string, unknown>>(
  bucket: R2Bucket,
  ref: FileRef,
  column: string,
  keys: readonly string[],
  columns: string[],
  log: ReadLog,
): Promise<T[]> => {
  const file = await openFile(bucket, ref, log);
  if (!file) return [];
  const groups = columnStats(file.metadata, column).flatMap((s, i) =>
    keys.some((k) => s.min <= k && k <= s.max) ? [i] : [],
  );
  const rows = await readGroups<T>(file, groups, columns);
  return rows.filter((r) => keys.includes(String(r[column])));
};
