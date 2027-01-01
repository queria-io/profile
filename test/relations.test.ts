import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const BASE = "https://profile.test/v1/companies";
const TOYOTA = "1180301018771";
const DENSO = "9180301014251";

type Relation = {
  role: string;
  company: { id: string | null; name: string };
  relation: string;
  category: string | null;
  ratio: number | null;
  voting_rights_ratio: number | null;
  shareholding_ratio: number | null;
  is_trust_account: boolean;
  as_of: string | null;
  documents: { holder: string | null; investee: string | null };
};
type Body = {
  company: { id: string; name: string };
  total: number;
  relations: Relation[];
  source: { dataset: string };
};

const get = (query = "", id = TOYOTA) => exports.default.fetch(`${BASE}/${id}/relations${query}`);
const body = async (query = "", id = TOYOTA) => (await (await get(query, id)).json()) as Body;

describe("relations", () => {
  it("returns both sides, strongest relation first and then the larger ratio", async () => {
    const b = await body("?limit=500");
    expect(b.company).toEqual({ id: TOYOTA, name: "トヨタ自動車株式会社" });
    expect(b.source.dataset).toBe("queria/company_profile");
    expect(b.total).toBe(b.relations.length);
    expect(new Set(b.relations.map((r) => r.role))).toEqual(new Set(["holder", "investee"]));
    const order = ["subsidiary", "affiliate", "shareholder"];
    const ranks = b.relations.map((r) => order.indexOf(r.relation));
    expect(ranks).toEqual([...ranks].sort((x, y) => x - y));
    const affiliates = b.relations.filter((r) => r.relation === "affiliate").map((r) => r.ratio);
    expect(affiliates).toEqual([...affiliates].sort((x, y) => (y ?? -1) - (x ?? -1)));
  });

  it("merges a pair written as a major shareholder and as an affiliated company into one row", async () => {
    // Denso also holds shares of Toyota, which is a separate row in the other direction
    const rows = (await body("?limit=500")).relations.filter(
      (r) => r.company.id === DENSO && r.role === "investee",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      role: "investee",
      company: { id: DENSO, name: "株式会社デンソー" },
      relation: "affiliate",
      category: "その他の関係会社",
      voting_rights_ratio: 0.2225,
      shareholding_ratio: 0.2224,
      ratio: 0.2225,
      as_of: "2026-03-31",
      documents: { holder: null, investee: "S100Y9T1" },
    });
  });

  it("filters by role, relation and ratio", async () => {
    const holders = await body("?role=holder");
    expect(holders.relations.length).toBeGreaterThan(0);
    expect(holders.relations.every((r) => r.role === "holder")).toBe(true);
    const kinds = await body("?relation=subsidiary,affiliate&limit=500");
    expect(kinds.relations.every((r) => r.relation !== "shareholder")).toBe(true);
    expect(await body("?relation=subsidiary,%20affiliate&limit=500")).toEqual(kinds);
    const large = await body("?min_ratio=0.2&limit=500");
    expect(large.total).toBeGreaterThan(0);
    expect(large.relations.every((r) => r.ratio !== null && r.ratio >= 0.2)).toBe(true);
    expect(large.total).toBeLessThan((await body("?limit=500")).total);
  });

  it("cuts at limit and reports the number of rows before the cut", async () => {
    const b = await body("?limit=3");
    expect(b.relations).toHaveLength(3);
    expect(b.total).toBeGreaterThan(3);
  });

  it("leaves trust accounts out unless asked", async () => {
    // A company in the fixture whose major shareholders include trust accounts
    const id = "5010001008771";
    const without = await body("?limit=500", id);
    const all = await body("?include_trust_accounts=true&limit=500", id);
    expect(without.relations.some((r) => r.is_trust_account)).toBe(false);
    expect(all.relations.some((r) => r.is_trust_account)).toBe(true);
    expect(all.total).toBeGreaterThan(without.total);
  });

  it.each([
    ["?role=parent", "role must be holder or investee"],
    [
      "?relation=owner",
      "relation must be a comma-separated list of subsidiary, affiliate, shareholder",
    ],
    ["?min_ratio=2", "min_ratio must be a number from 0 to 1"],
    ["?min_ratio=", "min_ratio must be a number from 0 to 1"],
    ["?include_trust_accounts=1", "include_trust_accounts must be true or false"],
    ["?limit=0", "limit must be an integer from 1 to 500"],
    ["?limit=501", "limit must be an integer from 1 to 500"],
  ])("rejects %s", async (query, message) => {
    const response = await get(query);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: { code: "invalid_request", message } });
  });

  it("rejects an ID that is not a corporate number, and returns 404 for a company without relations", async () => {
    expect((await get("", "123")).status).toBe(400);
    const missing = await get("", "1000000000771");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: "not_found" } });
  });
});
