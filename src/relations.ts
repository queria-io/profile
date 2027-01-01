// Companies that hold a company, and companies it holds (/v1/companies/{legal_entity_number}/relations).
// The dataset has one row per pair of a holder and an investee, already merged across the places
// a securities report writes the pair. The API only picks and orders rows (DESIGN.md)
import { type Source, sourceOf } from "./attribution";
import { text } from "./indicators";
import type { CompanyIndex } from "./search-index";

type Row = Record<string, unknown>;

/** The side the other company is on: it holds this company, or this company holds it */
export const ROLES = ["holder", "investee"] as const;
/** Strongest first. A pair written in more than one place keeps the strongest */
export const RELATIONS = ["subsidiary", "affiliate", "shareholder"] as const;

export type Role = (typeof ROLES)[number];
export type RelationKind = (typeof RELATIONS)[number];

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 500;

export type Filter = {
  role: Role | null;
  relations: readonly RelationKind[] | null;
  minRatio: number | null;
  includeTrustAccounts: boolean;
  limit: number;
};

export type Relation = {
  role: Role;
  company: { id: string | null; name: string };
  relation: RelationKind;
  category: string | null;
  ratio: number | null;
  voting_rights_ratio: number | null;
  shareholding_ratio: number | null;
  is_trust_account: boolean;
  match_method: string | null;
  as_of: string | null;
  documents: { holder: string | null; investee: string | null };
};

export type Relations = {
  company: { id: string; name: string };
  total: number;
  relations: Relation[];
  source: Source;
};

export type Failure = { error: { code: "invalid_request" | "not_found"; message: string } };

const invalid = (message: string): Failure => ({ error: { code: "invalid_request", message } });

const isRole = (s: string): s is Role => ROLES.some((r) => r === s);
const isRelation = (s: string): s is RelationKind => RELATIONS.some((r) => r === s);

/** Checks the path and the query before reading. The filter, or the problem */
export const checkRequest = (
  id: string,
  query: Record<
    "role" | "relation" | "min_ratio" | "include_trust_accounts" | "limit",
    string | null
  >,
): Filter | Failure => {
  if (!/^\d{13}$/.test(id)) return invalid("legal_entity_number must be 13 digits");
  if (query.role !== null && !isRole(query.role)) {
    return invalid(`role must be ${ROLES.join(" or ")}`);
  }
  const kinds =
    query.relation === null ? null : query.relation.split(",").map((kind) => kind.trim());
  if (kinds !== null && !kinds.every(isRelation)) {
    return invalid(`relation must be a comma-separated list of ${RELATIONS.join(", ")}`);
  }
  const minRatio = query.min_ratio === null ? null : Number(query.min_ratio);
  if (minRatio !== null && !(query.min_ratio?.trim() && minRatio >= 0 && minRatio <= 1)) {
    return invalid("min_ratio must be a number from 0 to 1");
  }
  const trust = query.include_trust_accounts ?? "false";
  if (trust !== "true" && trust !== "false") {
    return invalid("include_trust_accounts must be true or false");
  }
  const limit = query.limit === null ? DEFAULT_LIMIT : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return invalid(`limit must be an integer from 1 to ${MAX_LIMIT}`);
  }
  return {
    role: query.role,
    relations: kinds,
    minRatio,
    includeTrustAccounts: trust === "true",
    limit,
  };
};

const number = (v: unknown): number | null => (typeof v === "number" ? v : null);

const relation = (row: Row): Relation => ({
  role: row.role === "holder" ? "holder" : "investee",
  company: { id: text(row.other_id), name: text(row.other_name) ?? "" },
  relation: RELATIONS.find((r) => r === row.relation) ?? "shareholder",
  category: text(row.category),
  ratio: number(row.ratio),
  voting_rights_ratio: number(row.voting_rights_ratio),
  shareholding_ratio: number(row.shareholding_ratio),
  is_trust_account: row.is_trust_account === true,
  match_method: text(row.match_method),
  as_of: text(row.period_end),
  documents: { holder: text(row.holder_document_id), investee: text(row.investee_document_id) },
});

const keeps =
  (f: Filter) =>
  (r: Relation): boolean =>
    (f.role === null || r.role === f.role) &&
    (f.relations === null || f.relations.includes(r.relation)) &&
    (f.minRatio === null || (r.ratio !== null && r.ratio >= f.minRatio)) &&
    (f.includeTrustAccounts || !r.is_trust_account);

/** Strongest relation first, then the larger ratio (null last), then the other company */
const byStrength = (a: Relation, b: Relation) =>
  RELATIONS.indexOf(a.relation) - RELATIONS.indexOf(b.relation) ||
  (b.ratio ?? -1) - (a.ratio ?? -1) ||
  (a.company.id ?? "~").localeCompare(b.company.id ?? "~") ||
  a.company.name.localeCompare(b.company.name) ||
  a.role.localeCompare(b.role);

/** The relations of a company that pass the filter, one step away */
export const findRelations = async (
  { db, version }: CompanyIndex,
  id: string,
  filter: Filter,
): Promise<Relations | Failure> => {
  const rows: Row[] = await db.relations.byCompany(id);
  if (rows.length === 0) {
    return { error: { code: "not_found", message: "No relations for this company" } };
  }
  const kept = rows.map(relation).filter(keeps(filter)).sort(byStrength);
  return {
    company: { id, name: text(rows[0].name) ?? "" },
    total: kept.length,
    relations: kept.slice(0, filter.limit),
    source: sourceOf("queria/company_profile", version),
  };
};
