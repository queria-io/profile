import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { parseAsOf } from "../src/financials";
const BASE = "https://profile.test/v1/companies";
const TOYOTA = "1180301018771";
/** 2026 年 3 月期の有価証券報告書を 2026-06-18 に訂正した会社 (同じ shard の実在の行) */
const AMENDED = "5010001008771";

type Period = {
  period_end: string;
  disclosed_at: string;
  is_amendment: boolean;
  currency: string | null;
  values: Record<string, unknown>;
  document: { id: string; url: string | null };
};
type Body = {
  company: { id: string; country: string; name: string };
  as_of: string | null;
  periods: Period[];
  source: { dataset: string };
};

const get = (query = "", id = TOYOTA) => exports.default.fetch(`${BASE}/${id}/financials${query}`);
const body = async (query = "") => (await (await get(query)).json()) as Body;
const last = (b: Body) => b.periods.at(-1);

describe("financials", () => {
  it("returns the latest report of each period, oldest first", async () => {
    const b = await body();
    expect(b.company).toEqual({ id: TOYOTA, country: "JP", name: "トヨタ自動車株式会社" });
    expect(b.as_of).toBeNull();
    expect(b.source.dataset).toBe("queria/company_profile");
    const ends = b.periods.map((p) => p.period_end);
    expect(ends).toEqual([...ends].sort());
    expect(new Set(ends).size).toBe(ends.length);
    expect(last(b)).toMatchObject({
      period_end: "2026-03-31",
      is_amendment: false,
      currency: "JPY",
      disclosed_at: "2026-06-10T15:33:00+09:00",
      values: { revenue: 50684952000000 },
    });
  });

  it("returns the amended report, and the original one before the amendment was made public", async () => {
    const latest = async (query = "") => last((await (await get(query, AMENDED)).json()) as Body);
    expect(await latest()).toMatchObject({
      period_end: "2026-03-31",
      is_amendment: true,
      disclosed_at: "2026-06-18T11:38:00+09:00",
      document: { id: "S100YDK3" },
    });
    expect(await latest("?as_of=2026-06-17")).toMatchObject({
      period_end: "2026-03-31",
      is_amendment: false,
      disclosed_at: "2026-06-12T14:20:00+09:00",
      document: { id: "S100YB25" },
    });
  });

  it("counts a report as known from the minute it was made public", async () => {
    const before = await body("?as_of=2025-06-18T15:29:00%2B09:00");
    expect(last(before)?.period_end).toBe("2024-03-31");
    const at = await body("?as_of=2025-06-18T06:30:00Z");
    expect(last(at)?.period_end).toBe("2025-03-31");
    const day = await body("?as_of=2025-06-18");
    expect(last(day)?.period_end).toBe("2025-03-31");
  });

  it("returns no periods before the first report", async () => {
    expect((await body("?as_of=1990-01-01")).periods).toEqual([]);
  });

  it("rejects a bad id, as_of or country with 400, and an unknown company with 404", async () => {
    expect((await get("", "123")).status).toBe(400);
    expect((await get("?as_of=2025-02-30")).status).toBe(400);
    expect((await get("?as_of=2025-06-18T15:00:00")).status).toBe(400);
    expect((await get("?country=XX")).status).toBe(400);
    expect((await get("?country=US", "12345678901")).status).toBe(400);
    expect((await get("", "9999999999771")).status).toBe(404);
  });
});

describe("US financials (country=US, CIK)", () => {
  const apple = async (query = "") =>
    (await (await get(`?country=US${query}`, "320193")).json()) as Body;
  const fy2009 = (b: Body) => b.periods.find((p) => p.period_end === "2009-09-26");

  it("takes a CIK without the leading zeros and returns times in UTC", async () => {
    const b = await apple();
    expect(b.company).toEqual({ id: "0000320193", country: "US", name: "Apple Inc." });
    expect(b.source.dataset).toBe("queria/us_filings");
    expect(fy2009(b)).toMatchObject({
      is_amendment: true,
      currency: "USD",
      disclosed_at: "2010-01-25T21:25:58Z",
      values: { revenue: 42905000000, ordinary_income: null },
      document: { id: "0001193125-10-012091" },
    });
  });

  it("returns the report as first filed before the restatement", async () => {
    const b = await apple("&as_of=2009-12-31");
    expect(b.as_of).toBe("2009-12-31T23:59:59Z");
    expect(last(b)).toMatchObject({
      period_end: "2009-09-26",
      is_amendment: false,
      values: { revenue: 36537000000 },
    });
  });
});

describe("parseAsOf", () => {
  it("reads a date as the end of that day in the given time zone", () => {
    expect(parseAsOf("2025-06-30", 540)).toBe(Date.parse("2025-06-30T23:59:59.999+09:00"));
    expect(parseAsOf("2025-06-30T15:00:00+09:00", 540)).toBe(Date.parse("2025-06-30T06:00:00Z"));
    expect(parseAsOf("2025-6-30", 540)).toBeNull();
  });

  it("rejects a day the calendar does not have, with or without a time", () => {
    for (const day of ["2025-02-29", "2025-02-30", "2025-06-31", "2025-13-01", "2025-00-10"]) {
      expect(parseAsOf(day, 540), day).toBeNull();
      expect(parseAsOf(`${day}T00:00:00+09:00`, 540), day).toBeNull();
    }
    expect(parseAsOf("2024-02-29T00:00:00Z", 540)).toBe(Date.UTC(2024, 1, 29));
  });

  it("does not read the year 50 as 1950", () => {
    expect(parseAsOf("0050-01-01", 0)).toBe(Date.parse("0050-01-01T23:59:59.999Z"));
  });
});
