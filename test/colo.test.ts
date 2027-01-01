import { describe, expect, it, vi } from "vitest";

import { coloOf } from "../src/colo";

describe("coloOf", () => {
  it("途中で切れて置かれた中身は使わず、読み直して置き直す", async () => {
    const kept = new Map<string, Response>();
    const colo = coloOf({
      CACHE: {
        match: async (url) => kept.get(String(url))?.clone(),
        put: async (url, res) => void kept.set(String(url), res),
      },
    });
    const bytes = new Uint8Array([1, 2]).buffer;
    const read = vi.fn<() => Promise<ArrayBuffer>>(async () => bytes);
    await colo("a", read);
    for (const [url, res] of kept)
      kept.set(url, new Response(new ArrayBuffer(0), { headers: res.headers }));
    expect(await colo("a", read)).toEqual(bytes);
    expect(await colo("a", read)).toEqual(bytes);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
