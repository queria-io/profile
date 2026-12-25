import { exact } from "static-db-builder/engine/sstable";

import { COMPANY_KEYS, ITEMS, RELATION_KEYS, REPORT_KEYS } from "../../src/columns.ts";
import { columnsOf, COMPANY } from "../../src/indicators.ts";
import { dataset, host, output, select } from "../shared.ts";

const INTEGERS = ["number_of_employees", "total_issued_shares"];

/** One side of a relation row: the company the row is indexed by, and the other company */
const side = (self: "holder" | "investee", other: "holder" | "investee") =>
  `select ${self}_legal_entity_number as company, ${self}_name as name, '${other}' as role,
    ${other}_legal_entity_number as other_id, ${other}_name as other_name, ${RELATION_KEYS.join(", ")}
  from company_relations where ${self}_legal_entity_number is not null`;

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
    // Each relation is indexed twice, by the holder and by the investee
    relations: `${side("holder", "investee")} union all ${side("investee", "holder")}`,
  }),
  schema: "profile",
  indexes: {
    companies: { byNumber: exact("legal_entity_number") },
    financials: { byId: exact("legal_entity_number") },
    relations: { byCompany: exact("company") },
  },
  host: host("company"),
  output: output("company"),
};
