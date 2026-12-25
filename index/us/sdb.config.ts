import { exact } from "static-db-builder/engine/sstable";

import { REPORT_KEYS, ITEMS } from "../../src/columns.ts";
import { dataset, host, output, select } from "../shared.ts";

// 米国の表に無い項目。応答では null にする (src/financials.ts)
const MISSING = ["ordinary_income", "number_of_employees", "bps"];

export default {
  source: dataset("us_filings", {
    financials: `select ${select([
      "cik",
      "name",
      "accession_number",
      "currency",
      ...REPORT_KEYS,
      ...ITEMS.filter((item) => !MISSING.includes(item)),
    ])} from company_financial_history`,
  }),
  schema: "filings",
  indexes: { financials: { byId: exact("cik") } },
  host: host("us"),
  output: output("us"),
};
