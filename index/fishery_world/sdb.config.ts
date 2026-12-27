// 水産物の世界と国ごとの索引。品目の ID で世界の合計と国の順位を、品目と国の組で推移を引く。
// 値は全部 FAO の FishStat のもの。国の統計から作る索引 (../fishery_forestry) の値とは混ぜない。
// この API は読まない。公開の URL から読む画面のためのもの
import { exact } from "static-db-builder/engine/sstable";

import { dataset, host, output } from "../shared.ts";

// 水産物の ID (../fishery_forestry/tables.py の FISHERY) と、数える種。学名の先頭に当てる正規表現で書く。
// 統計の品目が「さば類」のようなまとまりなら同じ属の種を、1 つの種ならその種だけを数える。
// 日本が種を分けずに FAO へ報告していて、範囲が国の統計とそろわない品目 (まだい・かれい・いかなど) は入れない。
// まぐろ・かつお・かじき・さけは、種は同じでも FAO の日本の値が国の統計と違う年がある。画面で断って入れる
const ITEMS = {
  abalones: "Haliotis",
  "alaska-pollock": "Gadus chalcogrammus",
  albacore: "Thunnus alalunga",
  "asari-clams": "Ruditapes philippinarum",
  ayu: "Plecoglossus altivelis",
  "bigeye-tuna": "Thunnus obesus",
  "bluefin-tuna": "Thunnus (orientalis|thynnus)",
  cods: "Gadus",
  "coho-salmon": "Oncorhynchus kisutch",
  "common-carp": "Cyprinus carpio",
  eels: "Anguilla",
  "freshwater-clams": "Corbicula",
  "horse-mackerels": "(Trachurus|Decapterus)",
  "japanese-anchovy": "Engraulis japonicus",
  "japanese-flying-squid": "Todarodes pacificus",
  "japanese-jack-mackerel": "Trachurus japonicus",
  "japanese-sardine": "Sardinops",
  kelps: "(Saccharina|Laminaria)",
  "kuruma-prawn": "Penaeus japonicus",
  "largehead-hairtail": "Trichiurus",
  mackerels: "Scomber ",
  "neon-flying-squid": "Ommastrephes bartramii",
  nori: "(Pyropia|Porphyra)",
  octopuses: "(Octopodidae|Octopus|Enteroctopus|Eledone)",
  "okhotsk-atka-mackerel": "Pleurogrammus azonus",
  "olive-flounder": "Paralichthys olivaceus",
  oysters: "(Ostreidae|Crassostrea|Magallana|Ostrea|Saccostrea)",
  "pacific-cod": "Gadus macrocephalus",
  "pacific-herring": "Clupea pallasii",
  "pacific-saury": "Cololabis saira",
  pufferfishes: "(Tetraodontidae|Takifugu)",
  "rainbow-trout": "Oncorhynchus mykiss",
  "round-herring": "Etrumeus",
  salmons: "(Oncorhynchus (keta|kisutch|nerka|tshawytscha)|Salmo salar)",
  scallops: "Mizuhopecten yessoensis",
  "sea-cucumbers":
    "(Holothuroidea|Holothuria|Apostichopus|Stichopus|Isostichopus|Parastichopus|Cucumaria|Actinopyga|Thelenota|Bohadschia)",
  "sea-squirts": "Halocynthia",
  "sea-urchins":
    "(Echinoidea|Strongylocentrotus|Mesocentrotus|Loxechinus|Paracentrotus|Echinus|Evechinus|Heliocidaris|Sphaerechinus)",
  "skipjack-tuna": "Katsuwonus pelamis",
  "snow-crab": "Chionoecetes (opilio|bairdi|spp)",
  "southern-bluefin-tuna": "Thunnus maccoyii",
  "spanish-mackerels": "Scomberomorus niphonius",
  "striped-marlin": "Kajikia audax",
  "swimming-crabs": "Portunus trituberculatus",
  swordfish: "Xiphias gladius",
  tunas: "Thunnus",
  wakame: "Undaria pinnatifida",
  "yellowfin-tuna": "Thunnus albacares",
  yellowtails: "Seriola",
};

// 日本の値の範囲が今の品目とそろうのは、あかいかは 2007 年から
const BREAKS = `values ('neon-flying-squid', 'JP', 2007)`;

const items = Object.entries(ITEMS)
  .map(([id, pattern]) => `('${id}', '^${pattern}')`)
  .join(", ");

const AMOUNTS = `sum(production_t) as production_t,
      coalesce(sum(production_t) filter (production_source = 'capture'), 0) as capture_t,
      coalesce(sum(production_t) filter (production_source <> 'capture'), 0) as farmed_t`;

// 元の表は種・水域・生産方法ごとの行で、世界の合計の行は無い。国の値も世界の値も足して作る。
// 国の値の種類 (status) は、量の最も多い種類にする
const BASE = `
  items(product_id, pattern) as (values ${items}),
  breaks(product_id, country, first_year) as (${BREAKS}),
  species_items as (
    select product_id, species_code from items
    join (select distinct species_code, scientific_name from production_by_country_annual)
      on regexp_matches(scientific_name, pattern)
  ),
  catches as (
    select product_id, species_code, species_name, scientific_name, iso2_code as country, year,
      production_source, production_t, production_status as status
    from production_by_country_annual join species_items using (species_code)
    where production_t is not null
  ),
  amounts as (
    select product_id, country, year, ${AMOUNTS}, arg_max(status, production_t) as status
    from catches left join breaks using (product_id, country)
    where country is not null and year >= coalesce(first_year, 0)
    group by product_id, country, year
  ),
  ranked as (
    select *, rank() over (partition by product_id, year order by production_t desc) as rank
    from amounts where production_t > 0
  ),
  world as (select product_id, year, ${AMOUNTS} from catches group by product_id, year)`;

export default {
  source: dataset("fao", {
    worlds: `
      with ${BASE},
      totals as (
        select product_id, max(year) as year,
          list({year: year, production_t: production_t, capture_t: capture_t, farmed_t: farmed_t} order by year) as harvests
        from world group by product_id
      ),
      kinds as (
        select product_id, list({code: species_code, name: species_name, scientific_name: scientific_name,
          production_t: production_t} order by production_t desc, species_code) as species
        from (
          select product_id, species_code, any_value(species_name) as species_name,
            any_value(scientific_name) as scientific_name, sum(production_t) as production_t
          from catches join totals using (product_id, year) group by product_id, species_code
        ) where production_t > 0 group by product_id
      ),
      ranking as (
        select product_id, list({country: country, production_t: production_t, capture_t: capture_t, farmed_t: farmed_t,
          status: status, rank: rank} order by rank, country) as countries
        from ranked join totals using (product_id, year) group by product_id
      )
      select t.*, species, countries
      from totals t join kinds using (product_id) join ranking using (product_id) order by product_id`,
    nations: `
      with ${BASE}
      select a.product_id || '/' || a.country as page_key, a.product_id, a.country,
        list({year: a.year, production_t: a.production_t, capture_t: a.capture_t, farmed_t: a.farmed_t,
          status: a.status, rank: r.rank} order by a.year) as harvests
      from amounts a left join ranked r using (product_id, country, year)
      group by a.product_id, a.country having sum(a.production_t) > 0 order by page_key`,
  }),
  schema: "fisheries",
  indexes: {
    worlds: { byProduct: exact("product_id") },
    nations: { byPage: exact("page_key") },
  },
  host: host("fishery_world"),
  output: output("fishery_world"),
};
