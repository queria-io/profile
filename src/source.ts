// データセットのファイルの置き場を引く。Worker が知るのは置き場 (FDL のリポジトリのプレフィックス) だけにする。
//   - 「…/」: FDL のデータセット。refs/heads/main が指すバージョンの tables.json (テーブルごとのファイル一覧) を
//     fdl-js で引く。毎月の Sync で main が進めば、デプロイなしで読む先が切り替わる。削除ファイルと列の改名も fdl-js が読む
//   - 「….json」: 目録 ({ "version", "tables": { "profile.city": ["profile/city/a.parquet"] } })。パスは目録からの相対。テスト用
import {
  type DataFile,
  open,
  r2Store,
  refreshing,
  type Store,
  tableFiles,
  tableNames,
} from "@queria-io/fdl-js";

/** 読むファイル。key は store の中のキー */
export type FileRef = DataFile;
/** バージョンと、置き場と、テーブル (スキーマ.テーブル) ごとのファイル */
export type Index = { version: string; store: Store; tables: Record<string, FileRef[]> };

type Manifest = { version: string; tables: Record<string, string[]> };

const dirOf = (key: string) => key.slice(0, key.lastIndexOf("/") + 1);

/** 目録はファイルの大きさを書かないので、R2 に聞く */
const fromManifest = async (bucket: R2Bucket, key: string): Promise<Index> => {
  const object = await bucket.get(key);
  if (!object) throw new Error(`not found: ${key}`);
  const m = (await object.json()) as Manifest;
  const store = r2Store(bucket, dirOf(key));
  const sized = async (path: string): Promise<FileRef> => {
    const bytes = await store.size(path);
    if (bytes === null) throw new Error(`not found: ${path}`);
    return { key: path, rows: 0, bytes };
  };
  const tables = await Promise.all(
    Object.entries(m.tables).map(async ([name, paths]) => [
      name,
      await Promise.all(paths.map(sized)),
    ]),
  );
  return { version: m.version, store, tables: Object.fromEntries(tables) };
};

const load = async (bucket: R2Bucket, source: string): Promise<Index> => {
  if (source.endsWith(".json")) return fromManifest(bucket, source);
  const store = r2Store(bucket, source);
  const version = await open(store, "refs/heads/main");
  return {
    version: version.record.id,
    store,
    tables: Object.fromEntries(tableNames(version).map((t) => [t, tableFiles(version, t) ?? []])),
  };
};

/** 読む先を覚えておく時間。Sync のあと、遅くともこれだけたてば新しいバージョンを読む */
const TTL_MS = 5 * 60 * 1000;
const loaders = new Map<string, () => Promise<Index>>();

/**
 * 置き場のファイル一覧。問い合わせのたびに R2 を読まないよう、TTL_MS のあいだ覚えておく。
 * 読み直しに失敗したら前の一覧を使い続ける (refs を読めない一時の失敗で止めない)
 */
export const loadIndex = (bucket: R2Bucket, source: string): Promise<Index> => {
  let loader = loaders.get(source);
  if (!loader) {
    loader = refreshing(() => load(bucket, source), TTL_MS, { onError: console.error });
    loaders.set(source, loader);
  }
  return loader();
};

/** テーブルのファイル。無いテーブルは空 */
export const filesOf = (index: Index, table: string): FileRef[] => index.tables[table] ?? [];

/** テーブルのファイルのうち、パスの「column=value/」が value のもの */
export const partitionFiles = (
  index: Index,
  table: string,
  column: string,
  value: string,
): FileRef[] => filesOf(index, table).filter((f) => f.key.includes(`/${column}=${value}/`));
