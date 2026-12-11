// Financial statements of a company as they were known at a point in time (/v1/companies/{id}/financials).
// Each country has a table with one row per filed annual report, the time it was made public
// (disclosed_at) and the time a later report for the same period replaced it (superseded_at).
// The API only picks rows; it computes no values (DESIGN.md)
import { type Source, sourceOf } from "./attribution";
import { plain, text } from "./indicators";
import { findRows, type ReadLog } from "./parquet";
import { type Index, partitionFiles } from "./source";

type Row = Record<string, unknown>;

/** How a country's companies are looked up and how its table names the columns */
type CountryDef = {
  /** The dataset and the table of the reports */
  dataset: "queria/company_profile" | "queria/us_filings";
  table: string;
  /** The ID the path takes, its column, and its form in the table */
  id: RegExp;
  idName: string;
  normalize: (id: string) => string;
  idColumn: string;
  nameColumn: string;
  docColumn: string;
  urlColumn: string;
  /** The time zone of dates in as_of and of the times returned */
  offsetMinutes: number;
  /** The table writes times without a zone, in the country's time (otherwise with one) */
  localTimes: boolean;
  /** The currency of the amounts, or null if the table has a currency column */
  currency: string | null;
};

/** Countries whose companies have financials. The ID kind is fixed by the country */
export const COUNTRIES: Record<"JP" | "US", CountryDef> = {
  // corporate number (法人番号). EDINET times are Japan Standard Time, without a zone
  JP: {
    dataset: "queria/company_profile",
    table: "profile.financials",
    id: /^\d{13}$/,
    idName: "a 13-digit corporate number",
    normalize: (id) => id,
    idColumn: "legal_entity_number",
    nameColumn: "filer_name",
    docColumn: "document_id",
    urlColumn: "source_url",
    offsetMinutes: 9 * 60,
    localTimes: true,
    currency: "JPY",
  },
  // CIK, zero-padded to 10 digits in the table. Acceptance times are stored in UTC
  US: {
    dataset: "queria/us_filings",
    table: "filings.company_financial_history",
    id: /^\d{1,10}$/,
    idName: "a CIK of up to 10 digits",
    normalize: (id) => id.padStart(10, "0"),
    idColumn: "cik",
    nameColumn: "name",
    docColumn: "accession_number",
    urlColumn: "source_url",
    offsetMinutes: 0,
    localTimes: false,
    currency: null,
  },
};

export type Country = keyof typeof COUNTRIES;

export const isCountry = (s: string): s is Country => Object.hasOwn(COUNTRIES, s);

/** The values of a period, as the dataset has them. An item a country's table lacks is null */
export const ITEMS = [
  "revenue",
  "cost_of_sales",
  "gross_profit",
  "sga_expenses",
  "operating_income",
  "ordinary_income",
  "profit_before_tax",
  "net_income",
  "total_assets",
  "current_assets",
  "total_liabilities",
  "current_liabilities",
  "net_assets",
  "owners_equity",
  "cash_and_equivalents",
  "operating_cash_flow",
  "investing_cash_flow",
  "financing_cash_flow",
  "capital_expenditure",
  "depreciation",
  "research_and_development_expenses",
  "number_of_employees",
  "total_issued_shares",
  "basic_eps",
  "bps",
  "dividend_per_share",
  "operating_margin",
  "roe",
  "roa",
  "equity_ratio",
  "revenue_growth",
] as const;

const COMMON = [
  "fiscal_year",
  "period_start",
  "period_end",
  "disclosed_at",
  "superseded_at",
  "is_amendment",
  "accounting_standard",
  "is_consolidated",
  "currency",
];

export type Period = {
  fiscal_year: number | null;
  period_start: string | null;
  period_end: string;
  disclosed_at: string;
  is_amendment: boolean;
  accounting_standard: string | null;
  is_consolidated: boolean | null;
  currency: string | null;
  values: Record<(typeof ITEMS)[number], unknown>;
  document: { id: string; url: string | null };
};

export type Financials = {
  company: { id: string; country: Country; name: string };
  as_of: string | null;
  periods: Period[];
  source: Source;
};

export type Failure = { error: { code: "invalid_request" | "not_found"; message: string } };

const MINUTE = 60_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** A date and time with a time zone (Z or ±hh:mm), as in RFC 3339 */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * as_of as milliseconds since the epoch. A date alone means the end of that day in the
 * country's time zone, so reports filed during the day count as known. null if not valid
 */
export const parseAsOf = (s: string, offsetMinutes: number): number | null => {
  const d = DATE.exec(s);
  if (d) {
    const [y, m, day] = [Number(d[1]), Number(d[2]), Number(d[3])];
    const start = new Date(Date.UTC(y, m - 1, day));
    const valid = start.getUTCDate() === day && start.getUTCMonth() === m - 1;
    return valid ? Date.UTC(y, m - 1, day + 1) - offsetMinutes * MINUTE - 1 : null;
  }
  if (!DATE_TIME.test(s)) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
};

/** A time from the table. Times written without a zone come back as if they were UTC */
const instant = (v: unknown, def: CountryDef): number | null =>
  v instanceof Date ? v.getTime() - (def.localTimes ? def.offsetMinutes * MINUTE : 0) : null;

const pad = (n: number) => String(n).padStart(2, "0");

/** A time in the country's time zone, as 2025-06-18T15:30:00+09:00 (Z for UTC) */
const local = (ms: number, offsetMinutes: number): string => {
  const wall = new Date(ms + offsetMinutes * MINUTE).toISOString().slice(0, 19);
  if (offsetMinutes === 0) return `${wall}Z`;
  const abs = Math.abs(offsetMinutes);
  return `${wall}${offsetMinutes < 0 ? "-" : "+"}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
};

/** Known at t: made public by t and not yet replaced. Without t, the latest report of each period */
const knownAt =
  (t: number | null, def: CountryDef) =>
  (row: Row): boolean => {
    const superseded = instant(row.superseded_at, def);
    if (t === null) return superseded === null;
    const disclosed = instant(row.disclosed_at, def);
    return disclosed !== null && disclosed <= t && (superseded === null || superseded > t);
  };

const period = (row: Row, def: CountryDef): Period => ({
  fiscal_year:
    row.fiscal_year === null || row.fiscal_year === undefined ? null : Number(row.fiscal_year),
  period_start: text(row.period_start),
  period_end: text(row.period_end) ?? "",
  disclosed_at: local(instant(row.disclosed_at, def) ?? 0, def.offsetMinutes),
  is_amendment: row.is_amendment === true,
  accounting_standard: text(row.accounting_standard),
  is_consolidated: typeof row.is_consolidated === "boolean" ? row.is_consolidated : null,
  currency: def.currency ?? text(row.currency),
  values: Object.fromEntries(ITEMS.map((k) => [k, plain(row[k] ?? null)])) as Period["values"],
  document: { id: text(row[def.docColumn]) ?? "", url: text(row[def.urlColumn]) },
});

const byPeriod = (a: Row, b: Row) =>
  (text(a.period_end) ?? "").localeCompare(text(b.period_end) ?? "");

/** Checks id and as_of before reading. The normalized ID and the as_of time, or the problem */
export const checkRequest = (
  id: string,
  country: Country,
  asOf: string | null,
): { id: string; t: number | null } | Failure => {
  const def = COUNTRIES[country];
  if (!def.id.test(id)) {
    return { error: { code: "invalid_request", message: `id must be ${def.idName}` } };
  }
  const t = asOf === null ? null : parseAsOf(asOf, def.offsetMinutes);
  if (asOf !== null && t === null) {
    return {
      error: {
        code: "invalid_request",
        message:
          "as_of must be a date (2025-06-30) or a date and time with a time zone (2025-06-30T15:00:00+09:00)",
      },
    };
  }
  return { id: def.normalize(id), t };
};

/** The financials of a company known at t (or the latest), oldest period first */
export const findFinancials = async (
  index: Index,
  id: string,
  country: Country,
  t: number | null,
  log: ReadLog,
): Promise<Financials | Failure> => {
  const def = COUNTRIES[country];
  const columns = [def.idColumn, def.nameColumn, def.docColumn, def.urlColumn, ...COMMON, ...ITEMS];
  const files = partitionFiles(index, def.table, "shard", id.slice(-3));
  const rows = (
    await Promise.all(files.map((f) => findRows<Row>(index, f, def.idColumn, [id], columns, log)))
  ).flat();
  if (rows.length === 0) {
    return { error: { code: "not_found", message: "No financial statements for this company" } };
  }
  const known = rows.filter(knownAt(t, def)).sort(byPeriod);
  // The name on the last report made public by as_of, so a later change of name does not show
  // through. Before the first report, the name on the first one
  const byTime = [...rows].sort(
    (a, b) => (instant(a.disclosed_at, def) ?? 0) - (instant(b.disclosed_at, def) ?? 0),
  );
  const named =
    byTime.filter((r) => t === null || (instant(r.disclosed_at, def) ?? 0) <= t).at(-1) ??
    byTime[0];
  return {
    company: { id, country, name: text(named[def.nameColumn]) ?? "" },
    as_of: t === null ? null : local(t, def.offsetMinutes),
    periods: known.map((r) => period(r, def)),
    source: sourceOf(def.dataset, index.version),
  };
};
