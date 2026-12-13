// プロファイル API (DESIGN.md)。地域コード・法人番号から、area_profile・company_profile の 1 行を返す。
// 座標からは、その地点の属性を point_profile から返す。
// エラーの形・CORS・API キーの照合 (/v1/*) は共通 (@queria-io/api-kit)
import { type ApiBindings, apiApp, fail, reject, waitUntilOf } from "@queria-io/api-kit";
import { WorkerEntrypoint } from "cloudflare:workers";
import type { Context } from "hono";

import { urlBucket } from "./boundary";
import { checkRequest, findFinancials, isCountry } from "./financials";
import { DOCS_HTML, openapi } from "./openapi";
import { type ReadLog } from "./parquet";
import { findPoint, type PointEnv } from "./points";
import { findAreas, findCompanies } from "./profile";
import { loadIndex, storeAt } from "./source";

export type Env = PointEnv &
  ApiBindings & {
    /** area_profile の FDL のリポジトリ (「…/」) か目録 (「….json」)。src/source.ts */
    AREA_PROFILE_SOURCE: string;
    /** company_profile の置き場。同上 */
    COMPANY_PROFILE_SOURCE: string;
    /** us_filings (the financials of US companies). Same as above */
    US_FILINGS_SOURCE: string;
    /** 境界タイルを R2 の BOUNDARIES でなくこの URL から読む (セルフホストと手元の開発、cloudflare.config.ts) */
    ASSETS_URL?: string;
  };

type AppEnv = { Bindings: Env; Variables: { log: ReadLog } };
type C = Context<AppEnv>;

/** バッチで受けるコードの数の上限 (共通の上限) */
const MAX_BATCH = 100;
/** 地点のバッチで受ける点の数の上限。1 地点で R2 を 10 回ほど読むので、共通の 100 より少なくする */
const MAX_POINT_BATCH = 20;

const DOCS_CACHE = { "cache-control": "public, max-age=3600" };

/** 境界タイルの読み先と waitUntil を足した env */
const envOf = (c: C): Env => ({
  ...c.env,
  BOUNDARIES: c.env.ASSETS_URL ? urlBucket(c.env.ASSETS_URL) : c.env.BOUNDARIES,
  waitUntil: waitUntilOf(c),
});

/** 1 件の応答。見つからなければ 404 か 400 (エラーの code で分ける) */
const single = <T extends { code: string }>(
  c: C,
  found: T | { code: string; error: { code: string; message: string } },
) => {
  if ("error" in found) {
    return reject(
      found.error.code === "invalid_request" ? "invalid_request" : "not_found",
      found.error.message,
    );
  }
  return c.json(Object.fromEntries(Object.entries(found).filter(([k]) => k !== "code")));
};

/** 本文の JSON の `name` の配列。無ければ invalid_request */
const listIn = async (c: C, name: string, shape: string): Promise<unknown[]> => {
  const body: unknown = await c.req.json().catch(() => null);
  const list: unknown =
    body !== null && typeof body === "object" && name in body
      ? Object.getOwnPropertyDescriptor(body, name)?.value
      : undefined;
  return Array.isArray(list) ? list : reject("invalid_request", `The body must be ${shape}`);
};

const atMost = (list: unknown[], max: number) =>
  list.length > max ? reject("invalid_request", `At most ${max} per call`) : list;

type Coordinates = { latitude: number; longitude: number };

/** 10 進の小数。Number() は "0x24" や "1e1" も数値にするので、文字列はこの形だけを受ける */
const DECIMAL = /^\s*[+-]?(\d+(\.\d*)?|\.\d+)\s*$/;

const numberOf = (v: unknown) =>
  typeof v === "number" ? v : typeof v === "string" && DECIMAL.test(v) ? Number(v) : NaN;

/** 緯度・経度。数値で範囲に収まれば小数 6 桁 (約 10cm) に丸めて返す */
const coordinates = (latitude: unknown, longitude: unknown): Coordinates | null => {
  const [y, x] = [numberOf(latitude), numberOf(longitude)];
  return Number.isFinite(y) && Number.isFinite(x) && Math.abs(y) <= 90 && Math.abs(x) <= 180
    ? { latitude: Math.round(y * 1e6) / 1e6, longitude: Math.round(x * 1e6) / 1e6 }
    : null;
};

const field = (v: unknown, name: string): unknown =>
  v !== null && typeof v === "object" && name in v
    ? Object.getOwnPropertyDescriptor(v, name)?.value
    : undefined;

const INVALID_POINT = "Pass latitude and longitude as numbers";

const app = apiApp<AppEnv>("profile");

app.use("*", async (c, next) => {
  const log: ReadLog = { reads: 0, bytes: 0 };
  c.set("log", log);
  const started = Date.now();
  await next();
  console.log(
    JSON.stringify({
      path: new URL(c.req.url).pathname,
      status: c.res.status,
      ms: Date.now() - started,
      ...log,
    }),
  );
});

app.get("/v1/points", async (c) => {
  const p = coordinates(c.req.query("latitude"), c.req.query("longitude"));
  if (!p) return reject("invalid_request", INVALID_POINT);
  return c.json(await findPoint(envOf(c), p.longitude, p.latitude, c.get("log")));
});

app.post("/v1/points/batch", async (c) => {
  const list = atMost(
    await listIn(c, "points", '{"points": [{"latitude": 0, "longitude": 0}]}'),
    MAX_POINT_BATCH,
  );
  const env = envOf(c);
  const results = await Promise.all(
    list.map((point) => {
      const p = coordinates(field(point, "latitude"), field(point, "longitude"));
      if (!p) return { point, error: { code: "invalid_request", message: INVALID_POINT } };
      // 1 点の読み出しの失敗で、ほかの点の結果まで 500 にしない
      return findPoint(env, p.longitude, p.latitude, c.get("log")).catch((e: unknown) => {
        console.error(e);
        return { point: p, error: { code: "internal", message: "Server error" } };
      });
    }),
  );
  return c.json({ results });
});

/** /v1/companies/{id}/financials?country=&as_of= (src/financials.ts) */
app.get("/v1/companies/:id/financials", async (c) => {
  const country = (c.req.query("country") ?? "JP").toUpperCase();
  if (!isCountry(country)) return reject("invalid_request", "country must be JP or US");
  const checked = checkRequest(c.req.param("id"), country, c.req.query("as_of") ?? null);
  if ("error" in checked) return reject("invalid_request", checked.error.message);
  const env = envOf(c);
  const source = country === "US" ? env.US_FILINGS_SOURCE : env.COMPANY_PROFILE_SOURCE;
  const index = await loadIndex(storeAt(env), source, env.waitUntil);
  const found = await findFinancials(index, checked.id, country, checked.t, c.get("log"));
  return "error" in found ? reject(found.error.code, found.error.message) : c.json(found);
});

const KINDS = {
  areas: { find: findAreas, source: (env: Env) => env.AREA_PROFILE_SOURCE },
  companies: { find: findCompanies, source: (env: Env) => env.COMPANY_PROFILE_SOURCE },
} as const;

for (const [kind, { find, source }] of Object.entries(KINDS)) {
  app.post(`/v1/${kind}/batch`, async (c) => {
    const list = atMost(await listIn(c, "codes", '{"codes": ["..."]}'), MAX_BATCH);
    if (!list.every((code) => typeof code === "string")) {
      return reject("invalid_request", 'The body must be {"codes": ["..."]}');
    }
    const env = envOf(c);
    const index = await loadIndex(storeAt(env), source(env), env.waitUntil);
    return c.json({ results: await find(index, list, c.get("log")) });
  });
  app.all(`/v1/${kind}/batch`, () => fail("method_not_allowed", "Use POST"));
  app.get(`/v1/${kind}/:code`, async (c) => {
    const env = envOf(c);
    const index = await loadIndex(storeAt(env), source(env), env.waitUntil);
    const [found] = await find(index, [c.req.param("code")], c.get("log"));
    return found ? single(c, found) : reject("not_found", "No such code");
  });
}

app.all("/v1/points/batch", () => fail("method_not_allowed", "Use POST"));
app.on(["POST", "PUT", "DELETE", "PATCH"], "/v1/*", () => fail("method_not_allowed", "Use GET"));

app.get("/openapi.json", (c) => c.json(openapi, 200, DOCS_CACHE));
app.get("/docs", (c) => c.html(DOCS_HTML, 200, DOCS_CACHE));
app.get("/", (c) => c.redirect("/docs", 302));

export default app;

/**
 * Queria の Worker (補助金の検索の法人の所在地など) が service binding (entrypoint: "Internal") で呼ぶ口。
 * 呼んだ側が自分の入口でキーを照合して数えているので、ここではキーを照合しない。
 * service binding は同じ Cloudflare のアカウントの Worker からしか呼べない
 */
export class Internal extends WorkerEntrypoint<Env> {
  override fetch(request: Request) {
    return app.fetch(request, { ...this.env, KEYS: undefined }, this.ctx);
  }
}
