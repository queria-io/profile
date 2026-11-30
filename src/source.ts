// データセットのファイルの置き場を引く。Worker が知るのはデータセットの名前 (data.queria.io の datasets/所有者/名前/) だけにする。
//   - 「…/」: FDL のデータセット。refs/heads/main が指すバージョンの tables.json (テーブルごとのファイル一覧) を
//     fdl-js で引く。毎月の Sync で main が進めば、デプロイなしで読む先が切り替わる。削除ファイルと列の改名も fdl-js が読む
//   - 「….json」: 目録 ({ "version", "tables": { "profile.city": ["profile/city/a.parquet"] } })。パスは目録からの相対。テスト用
import {
  type DataFile,
  httpStore,
  openRef,
  r2Store,
  type Ref,
  type Store,
  tableFiles,
  tableNames,
} from "@queria-io/fdl-js";

/** プレフィックスの下を読む Store。本番は data.queria.io (httpStore)、テストは手元の R2 (r2Store) */
export type StoreAt = (prefix: string) => Store;

/**
 * データセットの読み先。本番は DATA_URL (data.queria.io) を、data-gateway へのサービスバインディング
 * (GATEWAY、entrypoint は Internal) で読む。同じゾーンの Worker からは data.queria.io を fetch で読めない。
 * テストは DATA_URL を空にして DATA (手元の R2) を読む
 */
export type DataEnv = {
  DATA_URL?: string;
  GATEWAY?: Fetcher;
  DATA?: R2Bucket;
  /** 応答のあとも裏の処理を続ける (ctx.waitUntil) */
  waitUntil?: (p: Promise<unknown>) => void;
};

export const storeAt = ({ DATA_URL: base, GATEWAY: gateway, DATA: bucket }: DataEnv): StoreAt => {
  if (base) {
    const f = gateway
      ? (((input: RequestInfo | URL, init?: RequestInit) =>
          gateway.fetch(input, init)) as typeof fetch)
      : undefined;
    return (prefix) => httpStore(base + prefix, { fetch: f });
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

const manifests = new Map<string, Promise<Index>>();
const mains = new Map<string, { ref: Ref; last?: { id: string; index: Index } }>();

/**
 * 置き場の索引のファイル一覧。覚えている refs/heads/main のバージョンですぐ答え、refs は waitUntil で裏で読み直す。
 * Sync で main が進めば次の問い合わせから新しいバージョンを読み、読み直しに失敗したら前の一覧を使い続ける。
 * 目録 (….json) はテストで使い、中身は変わらないので isolate の中で 1 回だけ読む
 */
export const loadIndex = async (
  at: StoreAt,
  source: string,
  waitUntil: (p: Promise<unknown>) => void = () => {},
): Promise<Index> => {
  if (source.endsWith(".json")) {
    let found = manifests.get(source);
    if (!found) {
      const read = fromManifest(at, source);
      read.catch(() => manifests.delete(source));
      manifests.set(source, read);
      found = read;
    }
    return found;
  }
  let entry = mains.get(source);
  if (!entry) {
    entry = { ref: openRef(at(source), "refs/heads/main") };
    mains.set(source, entry);
  }
  const main = entry;
  const v = await main.ref.current();
  waitUntil(main.ref.refresh().catch(console.error));
  if (main.last?.id === v.record.id) return main.last.index;
  const index = {
    version: v.record.id,
    store: at(source),
    tables: Object.fromEntries(tableNames(v).map((t) => [t, tableFiles(v, t) ?? []])),
  };
  main.last = { id: v.record.id, index };
  return index;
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
