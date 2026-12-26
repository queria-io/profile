// 1 つのリクエストの中で、同じ範囲の読み取りを 1 回にまとめる。近い地点は同じファイルに入るので、まとめないと同じファイルを何度も読む。
// Workers ではほかのリクエストが始めた読み取りを待てないので、リクエストごとに作る

/** key が同じなら、先に始めた読み取りの結果を返す */
export type Share<T> = (key: string, read: () => Promise<T>) => Promise<T>;

export const shareReads = <T>(): Share<T> => {
  const reads = new Map<string, Promise<T>>();
  return (key, read) => {
    const known = reads.get(key);
    if (known) return known;
    const started = read();
    // 失敗した読み取りは覚えない。あとの地点が読み直す
    started.catch(() => reads.delete(key));
    reads.set(key, started);
    return started;
  };
};
