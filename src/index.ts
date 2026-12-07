// プロファイル API (DESIGN.md)。地域コード・法人番号から、area_profile・company_profile の 1 行を返す。
// 座標からは、その地点の属性を point_profile から返す。/v1/* は API キーを照合してから処理する (src/keys.ts)
import { WorkerEntrypoint } from "cloudflare:workers";

import { urlBucket } from "./boundary";
import { checkRequest, findFinancials, isCountry } from "./financials";
import { checkKey, type KeyService } from "./keys";
import { DOCS_HTML, openapi } from "./openapi";
import { type ReadLog } from "./parquet";
import { findPoint, type PointEnv } from "./points";
import { findAreas, findCompanies } from "./profile";
import { loadIndex, storeAt } from "./source";

export type Env = PointEnv & {
  /** area_profile の FDL のリポジトリ (「…/」) か目録 (「….json」)。src/source.ts */
  AREA_PROFILE_SOURCE: string;
  /** company_profile の置き場。同上 */
  COMPANY_PROFILE_SOURCE: string;
  /** us_filings (the financials of US companies). Same as above */
  US_FILINGS_SOURCE: string;
  /** API キーの照合と回数の上限 (src/keys.ts)。無ければ照合しない (セルフホスト・手元) */
  KEYS?: KeyService;
  /** 境界タイルを R2 の BOUNDARIES でなくこの URL から読む (セルフホストと手元の開発、wrangler.self-host.jsonc) */
  ASSETS_URL?: string;
};

/** バッチで受けるキーの数の上限 */
const MAX_BATCH = 100;
/** 地点のバッチで受ける点の数の上限。1 地点で R2 を 10 回ほど読むので、地域・法人より少なくする */
const MAX_POINT_BATCH = 20;

const HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "Authorization, Content-Type",
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...headers } });

const error = (status: number, code: string, message: string) =>
  json({ error: { code, message } }, status);

/** 1 件の応答。見つからなければ 404 か 400 (エラーの code で分ける) */
const single = <T extends { code: string }>(
  found: T | { code: string; error: { code: string; message: string } },
) =>
  "error" in found
    ? error(
        found.error.code === "invalid_request" ? 400 : 404,
        found.error.code,
        found.error.message,
      )
    : json(Object.fromEntries(Object.entries(found).filter(([k]) => k !== "code")));

/** バッチの本文 ({ "codes": [...] }) を読む。不正なら null */
const readCodes = async (request: Request): Promise<string[] | null> => {
  const body: unknown = await request.json().catch(() => null);
  const codes = (body as { codes?: unknown } | null)?.codes;
  return Array.isArray(codes) && codes.every((c) => typeof c === "string") ? codes : null;
};

type Coordinates = { lat: number; lng: number };

/** 10 進の小数。Number() は "0x24" や "1e1" も数値にするので、文字列はこの形だけを受ける */
const DECIMAL = /^\s*[+-]?(\d+(\.\d*)?|\.\d+)\s*$/;

/** 緯度・経度。数値で範囲に収まれば小数 6 桁 (約 10cm) に丸めて返す */
const coordinates = (lat: unknown, lng: unknown): Coordinates | null => {
  const [y, x] = [lat, lng].map((v) =>
    typeof v === "number" ? v : typeof v === "string" && DECIMAL.test(v) ? Number(v) : NaN,
  );
  return Number.isFinite(y) && Number.isFinite(x) && Math.abs(y) <= 90 && Math.abs(x) <= 180
    ? { lat: Math.round(y * 1e6) / 1e6, lng: Math.round(x * 1e6) / 1e6 }
    : null;
};

const INVALID_POINT = "lat (緯度) と lng (経度) を数値で渡してください";

/** バッチの本文 ({ "points": [{ "lat", "lng" }] }) を読む。不正なら null */
const readPoints = async (request: Request): Promise<unknown[] | null> => {
  const body: unknown = await request.json().catch(() => null);
  const points = (body as { points?: unknown } | null)?.points;
  return Array.isArray(points) ? points : null;
};

const points = async (request: Request, env: Env, key: string | undefined, log: ReadLog) => {
  if (key === "batch") {
    if (request.method !== "POST") return error(405, "method_not_allowed", "POST で呼んでください");
    const list = await readPoints(request);
    if (!list) {
      return error(
        400,
        "invalid_request",
        '本文は {"points": [{"lat": 0, "lng": 0}]} の形にしてください',
      );
    }
    if (list.length > MAX_POINT_BATCH) {
      return error(400, "invalid_request", `1 回に ${MAX_POINT_BATCH} 件までです`);
    }
    const results = await Promise.all(
      list.map((p) => {
        const c = coordinates((p as Partial<Coordinates>)?.lat, (p as Partial<Coordinates>)?.lng);
        if (!c) return { point: p, error: { code: "invalid_request", message: INVALID_POINT } };
        // 1 点の読み出しの失敗で、ほかの点の結果まで 500 にしない
        return findPoint(env, c.lng, c.lat, log).catch((e: unknown) => {
          console.error(e);
          return { point: c, error: { code: "internal", message: "サーバーで問題が起きました" } };
        });
      }),
    );
    return json({ results });
  }
  if (key !== undefined) return error(404, "not_found", "このパスはありません");
  if (request.method !== "GET") return error(405, "method_not_allowed", "GET で呼んでください");
  const params = new URL(request.url).searchParams;
  const c = coordinates(params.get("lat"), params.get("lng"));
  if (!c) return error(400, "invalid_request", INVALID_POINT);
  return json(await findPoint(env, c.lng, c.lat, log));
};

/** /v1/companies/{id}/financials?country=&as_of= (src/financials.ts) */
const financials = async (request: Request, env: Env, id: string, log: ReadLog) => {
  if (request.method !== "GET") return error(405, "method_not_allowed", "Use GET");
  const params = new URL(request.url).searchParams;
  const country = (params.get("country") ?? "JP").toUpperCase();
  if (!isCountry(country)) return error(400, "invalid_request", "country must be JP or US");
  const checked = checkRequest(id, country, params.get("as_of"));
  if ("error" in checked) return error(400, checked.error.code, checked.error.message);
  const source = country === "US" ? env.US_FILINGS_SOURCE : env.COMPANY_PROFILE_SOURCE;
  const index = await loadIndex(storeAt(env), source, env.waitUntil);
  const found = await findFinancials(index, checked.id, country, checked.t, log);
  return "error" in found
    ? error(
        found.error.code === "invalid_request" ? 400 : 404,
        found.error.code,
        found.error.message,
      )
    : json(found);
};

const DOCS_CACHE = { "cache-control": "public, max-age=3600" };

const route = async (request: Request, env: Env, log: ReadLog): Promise<Response> => {
  const { pathname } = new URL(request.url);
  if (pathname === "/openapi.json") return json(openapi, 200, DOCS_CACHE);
  if (pathname === "/docs") {
    return new Response(DOCS_HTML, {
      headers: { "content-type": "text/html; charset=utf-8", ...DOCS_CACHE },
    });
  }
  if (pathname === "/") return Response.redirect(new URL("/docs", request.url).toString(), 302);
  const [, v1, kind, key, ...rest] = pathname.split("/");
  if (v1 === "v1" && kind === "points" && rest.length === 0) {
    return points(request, env, key || undefined, log);
  }
  if (v1 === "v1" && kind === "companies" && key && rest.length === 1 && rest[0] === "financials") {
    return financials(request, env, decodeURIComponent(key), log);
  }
  if (v1 !== "v1" || rest.length > 0 || (kind !== "areas" && kind !== "companies") || !key) {
    return error(404, "not_found", "このパスはありません");
  }
  const find = kind === "areas" ? findAreas : findCompanies;
  const source = kind === "areas" ? env.AREA_PROFILE_SOURCE : env.COMPANY_PROFILE_SOURCE;
  if (key === "batch") {
    if (request.method !== "POST") return error(405, "method_not_allowed", "POST で呼んでください");
    const codes = await readCodes(request);
    if (!codes)
      return error(400, "invalid_request", '本文は {"codes": ["..."]} の形にしてください');
    if (codes.length > MAX_BATCH) {
      return error(400, "invalid_request", `1 回に ${MAX_BATCH} 件までです`);
    }
    const index = await loadIndex(storeAt(env), source, env.waitUntil);
    return json({ results: await find(index, codes, log) });
  }
  if (request.method !== "GET") return error(405, "method_not_allowed", "GET で呼んでください");
  const index = await loadIndex(storeAt(env), source, env.waitUntil);
  const [found] = await find(index, [decodeURIComponent(key)], log);
  return single(found);
};

const handle = async (request: Request, rawEnv: Env, ctx: ExecutionContext): Promise<Response> => {
  const env = {
    ...rawEnv,
    BOUNDARIES: rawEnv.ASSETS_URL ? urlBucket(rawEnv.ASSETS_URL) : rawEnv.BOUNDARIES,
    waitUntil: (p: Promise<unknown>) => ctx.waitUntil(p),
  };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS });
  const log: ReadLog = { reads: 0, bytes: 0 };
  const started = Date.now();
  try {
    // API キーと Origin を照合し、回数の上限を数える。データを読む前に断る。
    // 照合の Worker が落ちたときも、ほかの失敗と同じ JSON の 500 で返す
    const checked = new URL(request.url).pathname.startsWith("/v1/")
      ? await checkKey(env.KEYS, "profile", request)
      : null;
    const response =
      checked && !checked.ok
        ? json({ error: { code: checked.code, message: checked.message } }, checked.status, {
            "cache-control": "no-store",
          })
        : await route(request, env, log);
    console.log(
      JSON.stringify({
        path: new URL(request.url).pathname,
        status: response.status,
        ms: Date.now() - started,
        ...log,
      }),
    );
    return response;
  } catch (e) {
    console.error(e);
    return error(500, "internal", "サーバーで問題が起きました");
  }
};

export default { fetch: handle } satisfies ExportedHandler<Env>;

/**
 * Queria の Worker (補助金の検索の法人の所在地など) が service binding (entrypoint: "Internal") で呼ぶ口。
 * 呼んだ側が自分の入口でキーを照合して数えているので、ここではキーを照合しない。
 * service binding は同じ Cloudflare のアカウントの Worker からしか呼べない
 */
export class Internal extends WorkerEntrypoint<Env> {
  override fetch(request: Request) {
    return handle(request, { ...this.env, KEYS: undefined }, this.ctx);
  }
}
