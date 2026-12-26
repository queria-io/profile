// 書き換わらないファイルの範囲を、拠点の Cache API に置いて読む。isolate をまたいで残るので、
// 新しい isolate や 2 回目からの問い合わせが R2 と data-gateway まで取りに行かない

/** key の中身を返す。read は拠点に無いときの読み取りで、null (無いファイル) は置かない。key は中身ごとに違う名前にする */
export type Colo = <T extends ArrayBuffer | null>(
  key: string,
  read: () => Promise<T>,
) => Promise<T | ArrayBuffer>;

export type ColoEnv = {
  /** 拠点の Cache API (caches.default)。無ければ毎回読む */
  CACHE?: Pick<Cache, "match" | "put">;
  /** 応答のあとも裏の処理を続ける (ctx.waitUntil) */
  waitUntil?: (p: Promise<unknown>) => void;
};

/** 置く期間 (1 日) */
const CACHE_CONTROL = "public, max-age=86400";

/** 置いた中身のバイト数。書き込みの途中で切れたものを、読むときに見分ける */
const SIZE = "x-size";

/** 拠点のキャッシュから中身を読む。無いか、途中で切れていれば undefined */
const hitOf = async (
  cache: Pick<Cache, "match">,
  url: string,
): Promise<ArrayBuffer | undefined> => {
  const hit = await cache.match(url).catch(() => undefined);
  const data = await hit?.arrayBuffer().catch(() => undefined);
  return data && hit?.headers.get(SIZE) === String(data.byteLength) ? data : undefined;
};

/** キャッシュは読み取りを減らすだけで、読み書きに失敗したら read の結果で答える。書き込みは応答を待たせない */
export const coloOf =
  ({ CACHE: cache, waitUntil }: ColoEnv): Colo =>
  async (key, read) => {
    if (!cache) return read();
    const url = `https://profile.invalid/${key}`;
    const hit = await hitOf(cache, url);
    if (hit) return hit;
    const data = await read();
    if (!data) return data;
    const headers = { "cache-control": CACHE_CONTROL, [SIZE]: String(data.byteLength) };
    const put = cache.put(url, new Response(data.slice(0), { headers })).catch(() => {});
    waitUntil?.(put);
    return data;
  };
