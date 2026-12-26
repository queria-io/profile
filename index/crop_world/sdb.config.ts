// 野菜の世界と国ごとの索引。野菜の ID で世界の合計と国の順位・輸出入を、野菜と国の組で推移を引く。
// 値は全部 FAOSTAT のもの。国の統計から作る索引 (../crop) の値とは混ぜない。
// この API は読まない。公開の URL から読む画面のためのもの
import { exact } from "static-db-builder/engine/sstable";

import { dataset, host, output } from "../shared.ts";

// 野菜の ID (../crop/tables.py の CROPS) と FAO の品目の番号。
// 日本の値が作物統計と一致する品目だけを結び付ける。FAO の品目の方が広い野菜 (かぶ・はくさい・ねぎなど) は入れない。
// broccoli (カリフラワーを含む) と cabbages (国によってはくさいやケールを含む) だけは、範囲を画面で断って入れる
const ITEMS = {
  asparagus: "367",
  "broad-beans": "420",
  broccoli: "393",
  cabbages: "358",
  carrots: "426",
  cucumbers: "397",
  eggplants: "399",
  garlic: "406",
  ginger: "720",
  lettuces: "372",
  melons: "568",
  onions: "403",
  potatoes: "116",
  pumpkins: "394",
  spinach: "373",
  strawberries: "544",
  "sweet-corn": "446",
  "sweet-peppers": "401",
  taro: "136",
  tomatoes: "388",
  watermelons: "567",
  yams: "137",
};

// 日本の生産は、キャベツが 2011 年まではくさいを、にんじんが 2006 年までかぶを含む。範囲がそろった年からだけを出す
const BREAKS = `values ('358', 'JP', 2012), ('426', 'JP', 2007)`;

const TOP_TRADERS = 10;

const items = Object.entries(ITEMS)
  .map(([id, code]) => `('${id}', '${code}')`)
  .join(", ");

const BASE = `
  items(crop_id, item_code) as (values ${items}),
  breaks(item_code, country, first_year) as (${BREAKS}),
  production as (
    select crop_id, p.item_code, item_name, area_type, area_name, iso2_code as country, year,
      production_t, area_harvested_ha, yield_kg_per_ha, production_status as status
    from crop_production_by_country_annual p join items using (item_code)
    left join breaks b on b.item_code = p.item_code and b.country = p.iso2_code
    where production_t is not null and year >= coalesce(first_year, 0)
  ),
  nations as (select * from production where area_type = 'country' and country is not null),
  world as (select * from production where area_type = 'aggregate' and area_name = 'World'),
  ranked as (
    select *, rank() over (partition by crop_id, year order by production_t desc) as rank
    from nations where production_t > 0
  ),
  trade as (
    select crop_id, iso2_code as country, year, import_quantity_t, export_quantity_t
    from trade_by_country_annual join items using (item_code)
    where area_type = 'country' and iso2_code is not null
  )`;

// 最新の年の輸入か輸出が多い国
const traders = (flow: "import" | "export") => `
  ${flow}ers as (
    select crop_id, list({country: country, quantity_t: quantity_t} order by quantity_t desc, country) as ${flow}ers
    from (
      select crop_id, country, ${flow}_quantity_t as quantity_t from trade join trade_years using (crop_id)
      where year = trade_year and ${flow}_quantity_t > 0
      qualify row_number() over (partition by crop_id order by ${flow}_quantity_t desc, country) <= ${TOP_TRADERS}
    ) group by crop_id
  )`;

export default {
  source: dataset("fao", {
    worlds: `
      with ${BASE},
      trade_years as (select crop_id, max(year) as trade_year from trade group by crop_id),
      ${traders("import")},
      ${traders("export")},
      totals as (
        select crop_id, any_value(item_code) as item_code, any_value(item_name) as item_name, max(year) as year,
          list({year: year, production_t: production_t, area_harvested_ha: area_harvested_ha,
            yield_kg_per_ha: yield_kg_per_ha} order by year) as harvests
        from world group by crop_id
      ),
      ranking as (
        select crop_id, list({country: country, production_t: production_t, area_harvested_ha: area_harvested_ha,
          yield_kg_per_ha: yield_kg_per_ha, status: status, rank: rank} order by rank, country) as countries
        from ranked join totals using (crop_id, year) group by crop_id
      )
      select t.*, countries, trade_year, importers, exporters
      from totals t join ranking using (crop_id) join trade_years using (crop_id)
      left join importers using (crop_id) left join exporters using (crop_id)
      order by crop_id`,
    nations: `
      with ${BASE},
      trades as (
        select crop_id, country, list({year: year, import_t: import_quantity_t, export_t: export_quantity_t} order by year) as trades
        from trade group by crop_id, country
      )
      select n.crop_id || '/' || n.country as page_key, n.crop_id, n.country,
        list({year: n.year, production_t: n.production_t, area_harvested_ha: n.area_harvested_ha,
          yield_kg_per_ha: n.yield_kg_per_ha, status: n.status, rank: r.rank} order by n.year) as harvests,
        any_value(t.trades) as trades
      from nations n left join ranked r using (crop_id, country, year) left join trades t using (crop_id, country)
      group by n.crop_id, n.country order by page_key`,
  }),
  schema: "agriculture",
  indexes: {
    worlds: { byCrop: exact("crop_id") },
    nations: { byPage: exact("page_key") },
  },
  host: host("crop_world"),
  output: output("crop_world"),
};
