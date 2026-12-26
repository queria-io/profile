# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb", "queria"]
# ///
"""会社のページのグラフに出す、決算期ごとの数字の推移の表を作る。

    uv run index/company_trends/tables.py <フォルダー>

company_profile の会社ごとに 1 行の companies.parquet を書く。periods は決算期の古い順で、最新の期と通貨・連結か単体かが
同じ期だけを持つ。日本と米国は同じ列にし、国に無い数字は NULL にする。支出の符号は国で違うので、正の値にそろえる。
"""

import sys
import tempfile
from pathlib import Path

import duckdb
import queria

COMPANIES = "company_profile.profile.company_pages"
FILINGS = "edinet.filings"

# (列の名前, 日本の式, 米国の式)。f は company_financials、m は company_metrics、h は human_capital。
# 日本で net_income や有利子負債が無い会社は、有報に項目が無い
PERIODS = [
    ("revenue", "f.revenue", "f.revenue"),
    ("operating_income", "f.operating_income", "f.operating_income"),
    ("net_income", "f.net_income", "f.net_income"),
    ("operating_margin", "f.operating_margin", "f.operating_margin"),
    ("roe", "f.roe", "f.roe"),
    ("total_assets", "f.total_assets", "f.total_assets"),
    ("owners_equity", "f.owners_equity", "f.owners_equity"),
    ("equity_ratio", "f.equity_ratio", "f.equity_ratio"),
    ("interest_bearing_debt", "f.interest_bearing_debt", "null"),
    ("cash_and_equivalents", "f.cash_and_equivalents", "f.cash_and_equivalents"),
    ("operating_cash_flow", "f.operating_cash_flow", "f.operating_cash_flow"),
    ("investing_cash_flow", "f.investing_cash_flow", "f.investing_cash_flow"),
    ("financing_cash_flow", "f.financing_cash_flow", "f.financing_cash_flow"),
    ("capital_expenditure", "abs(f.capital_expenditure)", "abs(f.capital_expenditure)"),
    ("depreciation", "f.depreciation", "f.depreciation"),
    ("research_and_development_expenses", "f.research_and_development_expenses", "f.research_and_development_expenses"),
    ("dividends_paid", "abs(f.dividends_paid)", "null"),
    ("market_cap", "m.market_cap", "null"),
    ("per", "m.per", "null"),
    ("pbr", "m.pbr", "null"),
    ("dividend_yield", "m.dividend_yield", "null"),
    ("number_of_employees", "f.number_of_employees", "null"),
    ("average_annual_salary", "h.average_annual_salary", "null"),
    ("average_age", "h.average_age", "null"),
    ("average_length_of_service", "h.average_length_of_service", "null"),
    ("female_manager_ratio", "h.female_manager_ratio", "null"),
]  # fmt: skip
# 業種の中央値を添える比率。上場会社の、同じ業種・同じ会計年度の中央値
MEDIANS = ["operating_margin", "roe", "equity_ratio", "per", "pbr"]


def struct(columns: list[tuple[str, str]]) -> str:
    """数字の列を DOUBLE の STRUCT にする。割り算の結果の NaN と無限大は NULL にする"""
    return ", ".join(f"'{name}': if(isfinite(({sql})::double), ({sql})::double, null)" for name, sql in columns)


# 画面で選べる通貨。金額に掛けると、報告された通貨からこの通貨になる率を期ごとに添える。
# average は期間の値 (売上高・利益) に使う期間の月平均の平均、closing は期末の値 (資産・時価総額) に使う期末の月の月末の率
CURRENCIES = ["jpy", "usd", "eur", "gbp", "inr"]
# 超インフレの国の財務諸表は期末の貨幣価値で書かれるので、期間の値も期末の率で換算する (IAS 21 の 42 項)
HYPERINFLATION = ["ARS", "TRY", "VES"]


def rates(periods: str) -> str:
    """periods (currency, period_start, period_end) ごとの率。52〜53 週の決算期は、月の半分より多く入る月を期間に数える。
    率の無い期 (BIS の統計より前の期や、まだ公表されていない月で終わる期) は NULL にする"""
    average, closing = [
        ", ".join(f"max({value}) filter (where target = '{name.upper()}') as {name}_{kind}" for name in CURRENCIES)
        for value, kind in [("target_average / flow", "average"), ("target_closing / closing", "closing")]
    ]
    return f"""monthly as (
    select currency_code as code, period_start as month,
        any_value(value order by area_code) filter (where collection = 'average') as average,
        any_value(value order by area_code) filter (where collection = 'end_of_period') as closing
    from bis.statistics.us_dollar_exchange_rates
    where frequency = 'monthly' and (currency_code <> 'EUR' or area_code = 'XM')
    group by all
    union all
    select distinct 'USD', period_start, 1, 1 from bis.statistics.us_dollar_exchange_rates where frequency = 'monthly'
), span as (
    select distinct currency, period_start, period_end,
        date_trunc('month', period_start + interval 15 day) as first_month,
        date_trunc('month', period_end - interval 7 day) as last_month
    from ({periods}) where period_end is not null
), coded as (
    select s.*, code from span s, unnest(list_distinct(['{"', '".join(CURRENCIES).upper()}', s.currency])) as c(code)
), dollar as (
    select c.*, avg(m.average) as average, max(m.closing) filter (where m.month = c.last_month) as closing
    from coded c left join monthly m on m.code = c.code and m.month between c.first_month and c.last_month
    group by all
), rate as (
    select currency, period_start, period_end, {average}, {closing}
    from (
        select t.currency, t.period_start, t.period_end, t.code as target,
            t.average as target_average, t.closing as target_closing, o.closing,
            if(t.currency in ('{"', '".join(HYPERINFLATION)}'), o.closing, o.average) as flow
        from dollar t join dollar o
            on o.code = t.currency and o.currency = t.currency
            and o.period_start = t.period_start and o.period_end = t.period_end
    ) group by all
)"""


RATE_COLUMNS = [(f"{name}_{kind}", f"x.{name}_{kind}") for kind in ("average", "closing") for name in CURRENCIES]
# 期間の値を書いていない書類は開始日が無いので、1 年とみなす
START = "coalesce(f.period_start, (f.period_end - interval 1 year + interval 1 day)::date)"

HEAD = """'period_end': f.period_end, 'accounting_standard': {standard}, 'source_url': f.source_url"""

JP = f"""
with latest as (
    select * from {FILINGS}.company_financials where legal_entity_number is not null
    qualify last_value(is_consolidated) over (
        partition by legal_entity_number order by period_end, submit_date
        rows between unbounded preceding and unbounded following) = is_consolidated
      and row_number() over (partition by legal_entity_number, period_end, is_consolidated order by submit_date desc) = 1
), people as (
    select * from {FILINGS}.human_capital
    qualify row_number() over (partition by edinet_code, period_end order by submit_date desc) = 1
), medians as (
    select industry, fiscal_year, {", ".join(f"median({name}) as {name}" for name in MEDIANS)}
    from {FILINGS}.company_metrics where securities_code is not null group by industry, fiscal_year
), {rates(f"select 'JPY' as currency, {START} as period_start, period_end from latest f")}
select 'JP-' || f.legal_entity_number as page_key, 'JPY' as currency, bool_or(f.is_consolidated) as is_consolidated,
    list({{{HEAD.format(standard="f.accounting_standard")},
        {struct([(name, jp) for name, jp, _ in PERIODS])},
        {struct([(f"{name}_median", f"b.{name}") for name in MEDIANS])},
        {struct(RATE_COLUMNS)}
    }} order by f.period_end) as periods
from latest f
left join {FILINGS}.company_metrics m using (document_id)
left join people h on h.edinet_code = f.edinet_code and h.period_end = f.period_end
left join medians b on b.industry = m.industry and b.fiscal_year = f.fiscal_year
left join rate x on x.period_start = {START} and x.period_end = f.period_end
group by f.legal_entity_number"""

US = f"""
with latest as (
    select * from us_filings.filings.company_financials
    qualify last_value(currency) over (
        partition by cik order by period_end, accession_number
        rows between unbounded preceding and unbounded following) = currency
      and row_number() over (partition by cik, period_end, currency order by accession_number desc) = 1
), {rates(f"select currency, {START} as period_start, period_end from latest f")}
select 'US-' || f.cik as page_key, first(f.currency) as currency, null::boolean as is_consolidated,
    list({{{HEAD.format(standard="case f.accounting_standard when 'us-gaap' then 'US GAAP' when 'ifrs-full' then 'IFRS' end")},
        {struct([(name, us) for name, _, us in PERIODS])},
        {struct([(f"{name}_median", "null") for name in MEDIANS])},
        {struct(RATE_COLUMNS)}
    }} order by f.period_end) as periods
from latest f
left join rate x on x.currency = f.currency and x.period_start = {START} and x.period_end = f.period_end
group by f.cik"""

# 1 株当たりの値は、株式分割の前後で単位が変わる。最新の有報の 5 期分の表は同じ単位なので、そこから取る。
# 前の期の決算日は、その期の有報の日付にする
PER_SHARE = f"""
with ends as (
    select edinet_code, period_end, row_number() over (partition by edinet_code order by period_end desc) - 1 as at
    from (select distinct edinet_code, period_end from {FILINGS}.company_financials)
), result as (
    select r.*, coalesce(e.period_end, (r.period_end + to_years(r.year_offset))::date) as year_end
    from {FILINGS}.business_results r
    left join ends e on e.edinet_code = r.edinet_code and e.at = -r.year_offset
    where r.legal_entity_number is not null and coalesce(r.basic_eps, r.net_assets_per_share) is not null
      and r.document_id in (
        select document_id from {FILINGS}.company_financials
        qualify row_number() over (partition by legal_entity_number order by period_end desc, submit_date desc) = 1)
), {rates("select 'JPY' as currency, (year_end - interval 1 year + interval 1 day)::date as period_start, year_end as period_end from result")}
select 'JP-' || r.legal_entity_number as page_key, list({{
    'period_end': r.year_end, 'eps': r.basic_eps::double, 'bps': r.net_assets_per_share::double,
    {struct(RATE_COLUMNS)}
}} order by r.year_offset) as per_share
from result r left join rate x on x.period_end = r.year_end
group by r.legal_entity_number"""

# 事業ごとの売上高と利益。最新の期だけ
SEGMENTS = f"""
select 'JP-' || legal_entity_number as page_key, max(period_end) as segment_period_end,
    any_value(segment_profit_basis) as segment_profit_basis,
    list({{'name': segment_name, 'type': segment_type, 'revenue': revenue::double, 'profit': segment_profit::double}}
        order by segment_type = 'other', revenue desc nulls last, segment_name) as segments
from (
    select * from {FILINGS}.company_segments
    where legal_entity_number is not null
    qualify dense_rank() over (partition by legal_entity_number order by period_end desc) = 1
)
where segment_type in ('segment', 'other') and revenue is not null
group by legal_entity_number"""


def write(sql: str, path: Path) -> None:
    """表ごとに別の接続で読む。データセットどうしが別のバージョンの同じデータセットを読むことがあるため"""
    queria.connect().execute(f"copy ({sql}) to '{path}' (format parquet, compression zstd)")


def main(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        queries = {
            "pages": f"select page_key from {COMPANIES}",
            "jp": JP, "us": US, "per_share": PER_SHARE, "segments": SEGMENTS,
        }  # fmt: skip
        for name, sql in queries.items():
            write(sql, Path(tmp) / f"{name}.parquet")
        duckdb.connect().execute(f"""copy (
            select c.*, per_share, segment_period_end, segment_profit_basis, segments
            from (from '{tmp}/jp.parquet' union all by name from '{tmp}/us.parquet') c
            semi join '{tmp}/pages.parquet' using (page_key)
            left join '{tmp}/per_share.parquet' using (page_key)
            left join '{tmp}/segments.parquet' using (page_key)
            order by page_key
        ) to '{folder}/companies.parquet' (format parquet, compression zstd)""")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
