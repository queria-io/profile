// データセットのファイルの置き場を引く。Worker が知るのはデータセットの名前 (data.queria.io の datasets/所有者/名前/) だけにする。
//   - 「…/」: FDL のデータセット。refs/heads/main が指すバージョンの tables.json (テーブルごとのファイル一覧) を
//     fdl-js で引く。毎月の Sync で main が進めば、デプロイなしで読む先が切り替わる。削除ファイルと列の改名も fdl-js が読む
//   - 「….json」: 目録 ({ "version", "tables": { "profile.city": ["profile/city/a.parquet"] } })。パスは目録からの相対。テスト用
import {
  type DataFile,
  httpStore,
  open,
  r2Store,
  refreshing,
  type Store,
  tableFiles,
  tableNames,
} from "@queria-io/fdl-js";

/** プレフィックスの下を読む Store。本番は data.queria.io (httpStore)、テストは手元の R2 (r2Store) */
export type StoreAt = (prefix: string) => Store;

/**
 * データセットの読み先。本番は DATA_URL (data.queria.io) を、Queria の API トークン (QUERIA_TOKEN) を付けて
 * data-gateway へのサービスバインディング (GATEWAY) で読む。同じゾーンの Worker からは data.queria.io を fetch で読めない。
 * テストは DATA_URL を空にして DATA (手元の R2) を読む
 */
export type DataEnv = {
  DATA_URL?: string;
  QUERIA_TOKEN?: string;
  GATEWAY?: Fetcher;
  DATA?: R2Bucket;
};

export const storeAt = ({
  DATA_URL: base,
  QUERIA_TOKEN: token,
  GATEWAY: gateway,
  DATA: bucket,
}: DataEnv): StoreAt => {
  if (base) {
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const f = gateway
      ? (((input: RequestInfo | URL, init?: RequestInit) =>
          gateway.fetch(input, init)) as typeof fetch)
      : undefined;
    return (prefix) => httpStore(base + prefix, { fetch: f, headers });
  }
  if (bucket) return (prefix) => r2Store(bucket, prefix);
  throw new Error("DATA_URL is not set");
};

/** 読むファイル。key は store の中のキー */
export type FileRef = DataFile;
/** バージョンと、置き場と、テーブル (スキーマ.テーブル) ごとのファイル */
export type Index = { version: string; store: Store; tables: Record<string, FileRef[]> };

type Manifest = { version: string; tables: Record<string, string[]> };

const dirOf = (key: string) => key.slice(0, key.lastIndexOf("/") + 1);

/** 目録はファイルの大きさを書かないので、置き場に聞く */
const fromManifest = async (at: StoreAt, key: string): Promise<Index> => {
  const text = await at("").text(key);
  if (text === null) throw new Error(`not found: ${key}`);
  const m = JSON.parse(text) as Manifest;
  const store = at(dirOf(key));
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

const load = async (at: StoreAt, source: string): Promise<Index> => {
  if (source.endsWith(".json")) return fromManifest(at, source);
  const store = at(source);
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
export const loadIndex = (at: StoreAt, source: string): Promise<Index> => {
  let loader = loaders.get(source);
  if (!loader) {
    loader = refreshing(() => load(at, source), TTL_MS, { onError: console.error });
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
