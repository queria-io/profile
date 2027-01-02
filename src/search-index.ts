// 索引 (index/ の設定から sdb build で作る) を、R2 か公開の URL から読む。
// 索引はデータセットごとに 1 つで、今使うバージョンは索引の current/ が指す。sdb deploy で切り替えると、Worker の
// デプロイなしで読む先が替わる。検索の結果の型は、索引と一緒に作られる src/index-*.generated.ts が決める
import {
  type ClientOptions,
  createClient,
  loadManifest,
  type Manifest,
} from "static-db-builder/client";

import { search as area } from "./index-area.generated";
import { search as company } from "./index-company.generated";
import { search as crop } from "./index-crop.generated";
import { search as point } from "./index-point.generated";
import { search as similar } from "./index-similar.generated";
import { search as similarWorld } from "./index-similar_world.generated";
import { search as us } from "./index-us.generated";
import { type ColoEnv, coloOf } from "./colo";
import type { ReadLog } from "./parquet";
import { shareReads } from "./share";

export type IndexEnv = ColoEnv & {
  /** 索引の置き場 (R2、cloudflare.config.ts) */
  INDEX: R2Bucket;
};

/** 覚えている manifest を読み直すまでの時間 */
const REFRESH_MS = 60_000;

const transport = (env: IndexEnv, root: string, log: ReadLog) => {
  const { INDEX: bucket } = env;
  const colo = coloOf(env);
  // 使用中のバージョンを指す current/ のほかは、書いたあとは変わらない
  const kept = <T extends ArrayBuffer | null>(
    path: string,
    part: string,
    read: () => Promise<T>,
  ) => (path.startsWith("current/") ? read() : colo(`index/${root}${path}${part}`, read));
  const count = async (object: R2ObjectBody) => {
    const data = await object.arrayBuffer();
    log.reads += 1;
    log.bytes += data.byteLength;
    return data;
  };
  const files = shareReads<ArrayBuffer | null>();
  const ranges = shareReads<ArrayBuffer>();
  return {
    files: (path) =>
      files(path, () =>
        kept(path, "", async () => {
          const object = await bucket.get(root + path);
          return object && count(object);
        }),
      ),
    range: (path, offset, length) =>
      ranges(`${path}:${offset}-${length}`, () =>
        kept(path, `?${offset}-${length}`, async () => {
          const object = await bucket.get(root + path, { range: { offset, length } });
          if (!object) throw new Error(`not found: ${root}${path}`);
          return count(object);
        }),
      ),
  } satisfies Pick<ClientOptions, "files" | "range">;
};

/**
 * 索引を開く関数を作る。manifest は覚えているものですぐ答え、古ければ waitUntil で裏で読み直す。
 * 読み直しに失敗したら前のバージョンを使い続ける。ほかの要求が始めた読み取りは Workers では待てないので、
 * 読み終えたものだけを覚える
 */
const opener = <
  const S extends
    | typeof area
    | typeof company
    | typeof us
    | typeof point
    | typeof similar
    | typeof similarWorld
    | typeof crop,
>(
  name: string,
  search: S,
) => {
  const memory = new Map<string, unknown>();
  let loaded: { manifest: Manifest; at: number } | undefined;
  return async (env: IndexEnv, log: ReadLog) => {
    const io = transport(env, `${name}/`, log);
    const load = async () => {
      const manifest = await loadManifest(search, io);
      loaded = { manifest, at: Date.now() };
      return manifest;
    };
    const known = loaded;
    if (known && env.waitUntil && Date.now() - known.at > REFRESH_MS) {
      loaded = { ...known, at: Date.now() };
      env.waitUntil(load().catch(() => console.error("Search index refresh failed")));
    }
    const manifest = known?.manifest ?? (await load());
    const db = await createClient<S["indexes"]>(search, { ...io, manifest, memory });
    return { version: manifest.sourceVersion, db };
  };
};

export const openArea = opener("area", area);
export const openCompany = opener("company", company);
export const openUs = opener("us", us);
export const openPoint = opener("point", point);
export const openSimilar = opener("similar", similar);
export const openSimilarWorld = opener("similar_world", similarWorld);
export const openCrop = opener("crop", crop);

export type AreaIndex = Awaited<ReturnType<typeof openArea>>;
export type CompanyIndex = Awaited<ReturnType<typeof openCompany>>;
export type UsIndex = Awaited<ReturnType<typeof openUs>>;
export type PointIndex = Awaited<ReturnType<typeof openPoint>>;
export type CropIndex = Awaited<ReturnType<typeof openCrop>>;
export type SimilarIndex = Awaited<ReturnType<typeof openSimilar>>;
export type SimilarWorldIndex = Awaited<ReturnType<typeof openSimilarWorld>>;
