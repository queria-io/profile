import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import worker from "../src/index";
import type { KeyCheck } from "../src/keys";

const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

describe("API キー", () => {
  it("照合が断ったら、データを読まずにそのコードと状態で返す", async () => {
    const seen: KeyCheck[] = [];
    const KEYS = {
      check: async (input: KeyCheck) => {
        seen.push(input);
        return { ok: false, status: 403, code: "key_suspended", message: "no" } as const;
      },
    };
    const response = await worker.fetch(
      new Request("https://profile.test/v1/areas/08220?key=qa_x"),
      { ...env, KEYS },
      ctx,
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: { code: "key_suspended", message: "no" } });
    expect(seen).toEqual([{ api: "profile", key: "qa_x", origin: null, referer: null, ip: null }]);
  });

  it("照合の Worker が失敗したら、JSON の 500 で返す", async () => {
    const KEYS = {
      check: async (): Promise<never> => {
        throw new Error("unavailable");
      },
    };
    const response = await worker.fetch(
      new Request("https://profile.test/v1/areas/08220"),
      { ...env, KEYS },
      ctx,
    );
    expect(response.status).toBe(500);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.json()).toEqual({
      error: { code: "internal", message: "サーバーで問題が起きました" },
    });
  });

  it("仕様書は照合しない", async () => {
    const KEYS = {
      check: async () => ({ ok: false, status: 401, code: "invalid_key", message: "no" }) as const,
    };
    const response = await worker.fetch(
      new Request("https://profile.test/openapi.json"),
      { ...env, KEYS },
      ctx,
    );
    expect(response.status).toBe(200);
  });
});
