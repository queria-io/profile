// 公的な番号から Wikidata の項目を引く索引。
// identifiers はプロパティと番号 (P3225/<法人番号>) で項目の ID を、items は項目の ID で名前・説明・公式サイト・記事を引く。
// この API は読まない。公開の URL から読む画面のためのもの
import { exact } from "static-db-builder/engine/sstable";

import { dataset, host, output } from "../shared.ts";

// 都道府県 (ISO 3166-2)・団体コード・法人番号・学校コード・法令 ID・医療機関コード
const PROPERTIES = ["P300", "P429", "P3225", "P11127", "P8610", "P13179"];

export default {
  source: dataset("wikidata", {
    // 同じ番号の項目が 2 つ以上あることがある。どれが正しいかは決めず、全部を持つ
    identifiers: `
      select property || '/' || value as identifier_key, list(id order by id) as item_ids
      from external_ids
      where property in (${PROPERTIES.map((property) => `'${property}'`).join(", ")})
      group by all order by identifier_key`,
    items: `
      with websites as (
        select id, arg_min(value, (rank <> 'preferred', ordinal)) as website_url
        from statements
        where property = 'P856' and snak_type = 'value' and rank <> 'deprecated'
        group by id
      ),
      articles as (
        select id, any_value(article_url) filter (site = 'jawiki') as wikipedia_ja_url,
          any_value(article_url) filter (site = 'enwiki') as wikipedia_en_url
        from sitelinks where site in ('jawiki', 'enwiki') group by id
      ),
      descriptions as (
        select id, any_value(text) as description_en
        from labels where kind = 'description' and language = 'en' group by id
      )
      select id, label_ja, label_en, description_ja, description_en, website_url, wikipedia_ja_url,
        wikipedia_en_url, modified_at
      from items left join websites using (id) left join articles using (id) left join descriptions using (id)
      order by id`,
  }),
  schema: "items",
  indexes: {
    identifiers: { byKey: exact("identifier_key") },
    items: { byId: exact("id") },
  },
  host: host("wikidata"),
  output: output("wikidata"),
};
