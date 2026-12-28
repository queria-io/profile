// 会社のページの索引。会社のカードはキー (JP-<法人番号>・US-<CIK>) で、一覧は名前の一部か証券コードの先頭で、
// 上位 100 社の順位は国・指標・業種 (JP/revenue/ など) で、本社がある上場企業は地域のコードで引く。
// この API は読まない。公開の URL から読む画面のためのもの
import { contains, prefix } from "static-db-builder/engine/parquet";
import { exact } from "static-db-builder/engine/sstable";

import { dataset, host, output } from "../shared.ts";

const partOf = (column: string) => contains(column, { normalize: ["nfkc", "lowercase"] });
// 表に列が増えても索引の形が変わらないよう、画面が使う列を挙げる。列を足すときは sdb build --update で生成ファイルも直す
const PAGE = `page_key, country, company_id, name, name_en, company_kind, location, industry, is_listed,
  ticker, exchanges, same_as, financial_count, financials, investment_metrics,
  major_shareholders, subsidy_count, subsidy_total_amount, subsidies, procurement_count,
  procurement_total_amount, procurement_awards, government_payment_fiscal_year,
  government_payment_count, government_payment_total_amount, government_payments, filing_count,
  filings`;
const RANKING = `ranking_key, country, metric, industry, currency, company_count, companies`;
const LISTED = `page_key, country, company_id, name, name_en, ticker, location, industry, is_listed,
  latest_revenue, latest_revenue_currency`;

// 地域に本社がある上場企業。売上高の大きい順に 100 社までと、全部の数。地域のコードは都道府県 (2 桁) か市区町村 (5 桁)。
// 会社の表のコードは政令指定都市だと区のものなので、市の行も作る。市のコードは、区のうち最小のコードの末尾を 0 にしたもの
// (横浜市は 14101 から 14100)
const LISTED_BY_AREA = `
  with listed as (
    select *, prefecture_code || regexp_extract(city_and_county, '^(.+?市).+区$', 1) as ward_of
    from companies where is_listed
  ),
  cities as (
    select prefecture_code || regexp_extract(city_and_county, '^(.+?市).+区$', 1) as ward_of,
      left(min(city_code), 4) || '0' as city_code
    from companies where regexp_matches(city_and_county, '^.+?市.+区$') group by all
  ),
  areas as (
    select prefecture_code as area_code, * from listed
    union all select city_code, * from listed
    union all select cities.city_code, listed.* from listed join cities using (ward_of)
  ),
  ranked as (
    select *, row_number() over (partition by area_code order by latest_net_sales desc nulls last, legal_entity_number) as position,
      count(*) over (partition by area_code) as company_count
    from areas where area_code is not null
  )
  select area_code, any_value(company_count) as company_count,
    list({
      legal_entity_number: legal_entity_number,
      name: ranked.name,
      name_en: company_names.name_en,
      latest_net_sales: latest_net_sales::bigint,
      latest_net_sales_period: latest_net_sales_period,
      latest_net_sales_is_consolidated: latest_net_sales_is_consolidated
    } order by position) as companies
  from ranked left join company_names on company_names.country = 'JP' and company_names.company_id = legal_entity_number
  where position <= 100
  group by area_code`;

export default {
  source: dataset("company_profile", "profile", {
    pages: `select ${PAGE} from company_pages`,
    names: `select ${LISTED} from company_names`,
    // 名前と同じ英語名 (米国の会社) は names で引けるので、違うものだけにする
    english_names: `select ${LISTED} from company_names where lower(name_en) <> lower(name)`,
    tickers: `select ${LISTED} from company_names where ticker is not null`,
    rankings: `select ${RANKING} from company_rankings`,
    listed: LISTED_BY_AREA,
  }),
  indexes: {
    pages: { byKey: exact("page_key") },
    names: { search: partOf("name") },
    english_names: { search: partOf("name_en") },
    tickers: { byTicker: prefix("ticker", { normalize: [] }) },
    rankings: { byKey: exact("ranking_key") },
    listed: { byArea: exact("area_code") },
  },
  host: host("company_page"),
  output: output("company_page"),
};
