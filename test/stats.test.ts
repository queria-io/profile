import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import worker from "../src/index";

const BASE = "https://profile.test/v1/stats";

type Echo = { method: string; url: string; type: string | null; body: string };

describe("範囲の統計", () => {
  it("GET の問い合わせをそのまま routes の Worker に渡す", async () => {
    const response = await exports.default.fetch(`${BASE}?lng=139.39&lat=35.67&radius_m=1000`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/geo+json");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    const echo = (await response.json()) as Echo;
    expect(echo.method).toBe("GET");
    expect(new URL(echo.url).pathname).toBe("/v1/stats");
    expect(new URL(echo.url).search).toBe("?lng=139.39&lat=35.67&radius_m=1000");
  });

  it("POST の本文を Content-Type によらず JSON として渡す", async () => {
    const body = JSON.stringify({ center: { lng: 139.39, lat: 35.67 }, radius_m: 500 });
    const response = await exports.default.fetch(BASE, {
      method: "POST",
      body,
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    const echo = (await response.json()) as Echo;
    expect(echo.method).toBe("POST");
    expect(echo.type).toBe("application/json");
    expect(echo.body).toBe(body);
  });

  it("routes の Worker が無ければ 404", async () => {
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    const response = await worker.fetch(new Request(BASE), { ...env, ROUTES: undefined }, ctx);
    expect(response.status).toBe(404);
  });
});
