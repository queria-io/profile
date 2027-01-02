// プロファイル API (DESIGN.md)。地域コード・法人番号から、area_profile・company_profile の 1 行を返す。
// 座標からは、その地点の属性を point_profile から返す。
// エラーの形・CORS・API キーの照合 (/v1/*) は共通 (src/api)
import { routePath } from "hono/route";
import { type ApiBindings, apiApp, reject, rows, waitUntilOf } from "./api/app";
import { rejectUnknown } from "./api/parameters";
import { WorkerEntrypoint } from "cloudflare:workers";
import type { Context } from "hono";

import { urlBucket } from "./boundary";
import { checkRequest as checkCrop, findCrop } from "./crops";
import { checkRequest, findFinancials, isCountry } from "./financials";
import { DOCS_HTML, openapi } from "./openapi";
import { type ReadLog } from "./parquet";
import { MAX_POINT_BATCH, pointInclude } from "./point-options";
import { findPoint, type PointEnv, pointSources } from "./points";
import { findAreas, findCompanies } from "./profile";
import { checkRequest as checkRelations, findRelations } from "./relations";
import {
  openArea,
  openCompany,
  openCrop,
  openSimilar,
  openSimilarWorld,
  openUs,
} from "./search-index";
import { checkRequest as checkSimilar, findSimilar, findSimilarAbroad } from "./similar";

export type Env = PointEnv &
  ApiBindings & {
    /** 境界タイルと索引を R2 でなくこの URL から読む (セルフホストと手元の開発、cloudflare.config.ts) */
    ASSETS_URL?: string;
    INDEX_URL?: string;
  };

type AppEnv = { Bindings: Env; Variables: { log: ReadLog } };
type C = Context<AppEnv>;

/** バッチで受けるコードの数の上限 (共通の上限) */
const MAX_BATCH = 100;
const DOCS_CACHE = { "cache-control": "public, max-age=3600" };

/** 索引と境界タイルの読み先と waitUntil を足した env */
const envOf = (c: C): Env => ({
  ...c.env,
  ASSETS: c.env.ASSETS_URL ? urlBucket(c.env.ASSETS_URL) : c.env.ASSETS,
  INDEX: c.env.INDEX_URL ? urlBucket(c.env.INDEX_URL) : c.env.INDEX,
  CACHE: caches.default,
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

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const POINT_KEYS = ["latitude", "longitude"];

/** クエリの名前を調べる。未定義の名前と、同じ名前の繰り返し (どの値を使うか決められない) は invalid_request */
const checkQuery = (c: C, allowed: readonly string[]) => {
  const query = new URL(c.req.url).searchParams;
  rejectUnknown(query, allowed);
  const repeated = allowed.find((name) => query.getAll(name).length > 1);
  if (repeated !== undefined) reject("invalid_request", `Pass ${repeated} only once`);
};

/** 地点のバッチで同時に処理する地点の数 */
const POINTS_AT_ONCE = 10;

/** 本文の JSON の `name` の配列。無ければ invalid_request */
const listIn = async (c: C, name: "points" | "codes", shape: string) => {
  rejectUnknown(new URL(c.req.url).searchParams, []);
  const body: unknown = await c.req.json().catch(() => null);
  if (!isObject(body)) return reject("invalid_request", `The body must be ${shape}`);
  rejectUnknown(body, name === "points" ? [name, "include"] : [name]);
  const list = body[name];
  if (!Array.isArray(list)) return reject("invalid_request", `The body must be ${shape}`);
  return { list, include: body.include };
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

const INVALID_POINT =
  "Pass latitude as a number from -90 to 90 and longitude as a number from -180 to 180";

const app = apiApp<AppEnv>("profile", undefined, {
  units: {
    "/v1/points/batch": (body) => rows(body.points, MAX_POINT_BATCH),
    "/v1/areas/batch": (body) => rows(body.codes, MAX_BATCH),
    "/v1/companies/batch": (body) => rows(body.codes, MAX_BATCH),
  },
});

app.use("*", async (c, next) => {
  const log: ReadLog = { reads: 0, bytes: 0 };
  c.set("log", log);
  const started = Date.now();
  await next();
  if (c.req.path === "/v1/points" || c.req.path === "/v1/points/batch")
    c.header("Cache-Control", "no-store");
  console.log(
    JSON.stringify({
      path: routePath(c),
      status: c.res.status,
      ms: Date.now() - started,
      ...log,
    }),
  );
});

app.get("/v1/points", async (c) => {
  checkQuery(c, [...POINT_KEYS, "include"]);
  const include = pointInclude(c.req.query("include"));
  const p = coordinates(c.req.query("latitude"), c.req.query("longitude"));
  if (!p) return reject("invalid_request", INVALID_POINT);
  return c.json(
    await findPoint(
      pointSources(envOf(c), c.get("log")),
      p.longitude,
      p.latitude,
      c.get("log"),
      include,
    ),
  );
});

app.post("/v1/points/batch", async (c) => {
  const body = await listIn(c, "points", '{"points": [{"latitude": 0, "longitude": 0}]}');
  const list = atMost(body.list, MAX_POINT_BATCH);
  const include = pointInclude(body.include);
  for (const point of list) {
    if (isObject(point)) rejectUnknown(point, POINT_KEYS);
  }
  let sources: ReturnType<typeof pointSources> | undefined;
  // 標高のタイルと浸水の多角形を全地点分同時に展開しないよう、数を決めて処理する
  const results = [];
  for (let i = 0; i < list.length; i += POINTS_AT_ONCE) {
    const found = await Promise.all(
      list.slice(i, i + POINTS_AT_ONCE).map((point) => {
        const p = isObject(point) ? coordinates(point.latitude, point.longitude) : null;
        if (!p) return { point, error: { code: "invalid_request", message: INVALID_POINT } };
        // 1 点の読み出しの失敗で、ほかの点の結果まで 500 にしない
        sources ??= pointSources(envOf(c), c.get("log"));
        return findPoint(sources, p.longitude, p.latitude, c.get("log"), include).catch(
          (e: unknown) => {
            console.error(e instanceof TypeError ? "request type error" : "request failed");
            return { point: p, error: { code: "internal", message: "Server error" } };
          },
        );
      }),
    );
    results.push(...found);
  }
  return c.json({ results });
});

/** /v1/companies/{id}/financials?country=&as_of= (src/financials.ts) */
app.get("/v1/companies/:id/financials", async (c) => {
  checkQuery(c, ["country", "as_of"]);
  const country = (c.req.query("country") ?? "JP").toUpperCase();
  if (!isCountry(country)) return reject("invalid_request", "country must be JP or US");
  const checked = checkRequest(c.req.param("id"), country, c.req.query("as_of") ?? null);
  if ("error" in checked) return reject("invalid_request", checked.error.message);
  const open = country === "US" ? openUs : openCompany;
  const index = await open(envOf(c), c.get("log"));
  const found = await findFinancials(index, checked.id, country, checked.t);
  return "error" in found ? reject(found.error.code, found.error.message) : c.json(found);
});

const RELATION_QUERY = [
  "role",
  "relation",
  "min_ratio",
  "include_trust_accounts",
  "limit",
] as const;

/** /v1/companies/{legal_entity_number}/relations (src/relations.ts) */
app.get("/v1/companies/:id/relations", async (c) => {
  checkQuery(c, RELATION_QUERY);
  const query = Object.fromEntries(
    RELATION_QUERY.map((name) => [name, c.req.query(name) ?? null]),
  ) as Record<(typeof RELATION_QUERY)[number], string | null>;
  const filter = checkRelations(c.req.param("id"), query);
  if ("error" in filter) return reject("invalid_request", filter.error.message);
  const found = await findRelations(
    await openCompany(envOf(c), c.get("log")),
    c.req.param("id"),
    filter,
  );
  return "error" in found ? reject(found.error.code, found.error.message) : c.json(found);
});

/** /v1/areas/{code}/similar?by=&country=&limit= (src/similar.ts) */
app.get("/v1/areas/:code/similar", async (c) => {
  checkQuery(c, ["by", "country", "limit"]);
  const code = c.req.param("code");
  const query = (name: string) => c.req.query(name) ?? null;
  const checked = checkSimilar(code, query("limit"), query("by"), query("country"));
  if ("error" in checked) return reject("invalid_request", checked.error.message);
  const [env, log] = [envOf(c), c.get("log")];
  const areas = () => openArea(env, log);
  const found =
    checked.country === "JP"
      ? await findSimilar(await openSimilar(env, log), areas, code, checked)
      : await findSimilarAbroad(await openSimilarWorld(env, log), await areas(), code, {
          ...checked,
          country: checked.country,
        });
  return "error" in found ? reject(found.error.code, found.error.message) : c.json(found);
});

/** /v1/crops/{id}/{country}?include= (src/crops.ts) */
app.get("/v1/crops/:id/:country", async (c) => {
  checkQuery(c, ["include"]);
  const { id, country } = c.req.param();
  const checked = checkCrop(id, country, c.req.query("include") ?? null);
  if ("error" in checked) return reject("invalid_request", checked.error.message);
  const found = await findCrop(await openCrop(envOf(c), c.get("log")), checked);
  return "error" in found ? reject(found.error.code, found.error.message) : c.json(found);
});

type Results = Awaited<ReturnType<typeof findAreas>> | Awaited<ReturnType<typeof findCompanies>>;

const KINDS: Record<string, (c: C, codes: string[]) => Promise<Results>> = {
  areas: async (c, codes) => findAreas(await openArea(envOf(c), c.get("log")), codes),
  companies: async (c, codes) => findCompanies(await openCompany(envOf(c), c.get("log")), codes),
};

/** ほかの方法で呼ばれたときの 405。使える方法を Allow にも書く */
const methodNotAllowed = (allow: "GET" | "POST") => () =>
  reject("method_not_allowed", `Use ${allow}`, { Allow: allow });

for (const [kind, find] of Object.entries(KINDS)) {
  app.post(`/v1/${kind}/batch`, async (c) => {
    const list = atMost((await listIn(c, "codes", '{"codes": ["..."]}')).list, MAX_BATCH);
    if (!list.every((code) => typeof code === "string")) {
      return reject("invalid_request", 'The body must be {"codes": ["..."]}');
    }
    return c.json({ results: await find(c, list) });
  });
  app.all(`/v1/${kind}/batch`, methodNotAllowed("POST"));
  app.get(`/v1/${kind}/:code`, async (c) => {
    rejectUnknown(new URL(c.req.url).searchParams, []);
    const [found] = await find(c, [c.req.param("code")]);
    return found ? single(c, found) : reject("not_found", "No such code");
  });
}

app.all("/v1/points/batch", methodNotAllowed("POST"));
app.on(["POST", "PUT", "DELETE", "PATCH"], "/v1/*", methodNotAllowed("GET"));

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
