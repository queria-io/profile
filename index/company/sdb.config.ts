import { exact } from "static-db-builder/engine/sstable";

import { COMPANY_KEYS, REPORT_KEYS, ITEMS } from "../../src/columns.ts";
import { columnsOf, COMPANY } from "../../src/indicators.ts";
import { dataset, host, output, select } from "../shared.ts";

const INTEGERS = ["number_of_employees", "total_issued_shares"];

export default {
  source: dataset("company_profile", {
    companies: `select ${select(columnsOf(COMPANY, COMPANY_KEYS), [
      "latest_net_sales",
      "average_annual_salary",
      "procurement_total_amount",
    ])} from companies`,
    financials: `select ${select(
      [
        "legal_entity_number",
        "filer_name",
        "document_id",
        ...REPORT_KEYS,
        "is_consolidated",
        ...ITEMS,
      ],
      ITEMS.filter((item) => !INTEGERS.includes(item)),
    )} from financials`,
  }),
  schema: "profile",
  indexes: {
    companies: { byNumber: exact("legal_entity_number") },
    financials: { byId: exact("legal_entity_number") },
  },
  host: host("company"),
  output: output("company"),
};
