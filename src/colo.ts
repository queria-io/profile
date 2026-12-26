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
const HEADERS = { "cache-control": "public, max-age=86400" };

/** キャッシュは読み取りを減らすだけで、読み書きに失敗したら read の結果で答える。書き込みは応答を待たせない */
export const coloOf =
  ({ CACHE: cache, waitUntil }: ColoEnv): Colo =>
  async (key, read) => {
    if (!cache) return read();
    const url = `https://profile.invalid/${key}`;
    const hit = await cache.match(url).catch(() => undefined);
    if (hit) return hit.arrayBuffer();
    const data = await read();
    if (!data) return data;
    const put = cache.put(url, new Response(data.slice(0), { headers: HEADERS })).catch(() => {});
    waitUntil?.(put);
    return data;
  };
