# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb", "queria"]
# ///
"""会社のページに出す「この会社が出てくるデータ」と、公式サイト・有価証券報告書へのリンクの表を作る。

    uv run index/company_data/tables.py <フォルダー>

company_profile の会社 (日本) ごとに 1 行の companies.parquet を書く。sections は会社が出てくる表ごとに 1 つで、
件数・時点・上位の行を持つ。どの表の行も label・detail・place・value・url の同じ形にそろえるので、
読む側は表の列を知らなくてよい。表を足すときは SECTIONS に 1 つ足す。
"""

import re
import sys
import tempfile
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import duckdb
import queria

ID = "legal_entity_number"
ROWS = 5
YEN, PERSON = "jpy", "person"
EDINET_PDF = "'https://disclosure2dl.edinet-fsa.go.jp/searchdocument/pdf/' || document_id || '.pdf'"
# 期が複数ある表は、会社ごとに最新の期の行だけにする
LATEST = "qualify {0} = max({0}) over (partition by legal_entity_number)"


def section(key, table, label, order, *, id=ID, where="true", latest=None, as_of=None, detail=None,
            place=None, area=None, value=None, unit=None, url=None):
    period = latest or as_of
    return key, f"""
        select {id} as company_id, {f"{period}::varchar" if period else "null::varchar"} as as_of,
            {label}::varchar as label, {detail or "null"}::varchar as detail, {place or "null"}::varchar as place,
            {f"left({area}, 5)" if area else "null"}::varchar as area_code,
            ({value or "null"})::double as value, {f"'{unit}'" if unit else "null"}::varchar as unit,
            {url or "null"}::varchar as url,
            row_number() over (partition by {id} order by {order}) as position
        from (select * from {table} where {where} {LATEST.format(latest) if latest else ""})
        where {label} is not null""", table


def facts(key, table, as_of, columns, *, id=ID, url=None):
    """1 社 1 行の表。列を 1 つずつ行にする。label は列の名前 (読む側が見出しに替える)"""
    values = ", ".join(f"{{label: '{c}', value: ({c})::double, unit: '{u}'}}" for c, u in columns)
    return key, f"""
        select company_id, as_of, fact.label, null::varchar as detail, null::varchar as place, null::varchar as area_code,
            fact.value, fact.unit, url, position
        from (
            select {id} as company_id, {as_of}::varchar as as_of, {url or "null"}::varchar as url,
                unnest([{values}]) as fact, generate_subscripts([{values}], 1) as position
            from (select * from {table} qualify row_number() over (partition by {id} order by {as_of} desc) = 1)
        ) where fact.value is not null""", table


FILINGS = "edinet.filings"
GBIZ = "gbizinfo.corporate_activities"
SECTIONS = [
    facts("employees", f"{FILINGS}.human_capital", "period_end",
          [("number_of_employees", PERSON), ("average_age", "age"), ("average_annual_salary", YEN)], url=EDINET_PDF),
    section("segments", f"{FILINGS}.company_segments", "segment_name", "revenue desc nulls last, segment_name",
            where="segment_type = 'segment'", latest="period_end", value="revenue", unit=YEN, url=EDINET_PDF),
    section("cross_shareholdings", f"{FILINGS}.company_cross_shareholdings", "security_name",
            "book_value desc nulls last, security_name", latest="period_end", value="book_value", unit=YEN, url=EDINET_PDF),
    section("customers", f"{FILINGS}.company_main_customers", "customer_name", "revenue desc nulls last, customer_name",
            latest="period_end", value="revenue", unit=YEN, url=EDINET_PDF),
    section("facilities", f"{FILINGS}.company_facilities", "facility_name", "total_book_value desc nulls last, facility_name",
            latest="period_end", place="location", value="total_book_value", unit=YEN, url=EDINET_PDF),
    section("greenhouse_gas_facilities", "env.greenhouse_gas.facility_emissions", "facility_name",
            "emissions_tco2 desc nulls last, facility_name", latest="fiscal_year", place="city_and_county",
            value="emissions_tco2", unit="tco2", url="url"),
    section("chemical_facilities", "env.prtr.facilities", "facility_name", "substance_count desc nulls last, facility_name",
            latest="fiscal_year", place="city_and_county", value="substance_count", unit="substance"),
    section("care_services", "mhlw.long_term_care.establishments", "name", "capacity desc nulls last, name, service_type",
            detail="service_type", place="prefecture || city", area="local_government_code",
            value="nullif(capacity, 0)", unit=PERSON),
    section("disability_services", "mhlw.disability_welfare.establishments", "name",
            "capacity desc nulls last, name, service_type", detail="service_type", place="address_city",
            area="local_government_code", value="nullif(capacity, 0)", unit=PERSON),
    section("places", "poi.places.places", "name", "name, poi_id", id="operator_legal_entity_number",
            where="is_open is distinct from false", detail="industry_detail_name", place="full_address",
            area="local_government_code"),
    section("patents", f"{GBIZ}.patents", "title", "application_date desc nulls last, registration_number",
            detail="concat_ws(' ', rights_type, application_date)"),
    section("bids", "mlit.bid.results", "project_name", "bid_date desc, bid_id", detail="concat_ws(' ', office, bid_date)",
            value="round1_amount", unit=YEN, url="source_url"),
    section("certifications", f"{GBIZ}.certifications", "title", "certification_date desc nulls last, title",
            detail="concat_ws(' ', issuer, certification_date)"),
    section("commendations", f"{GBIZ}.commendations", "title", "certification_date desc nulls last, title",
            detail="concat_ws(' ', issuer, certification_date)"),
    section("administrative_actions", "mlit.disposition.administrative_actions", "action_type",
            "action_date desc, record_number", detail="concat_ws(' ', authority, action_date)", url="detail_url"),
    facts("women_and_childcare", "positive_ryouritsu.josei_katsuyaku.company", "last_updated",
          [("women_in_management_pct", "percent"), ("gender_wage_gap_all_pct", "percent"),
           ("childcare_leave_male_pct", "percent")], id="corporate_number"),
]  # fmt: skip

COMPANIES = "company_profile.profile.company_pages"

# 会社の公式サイト。有報の公告掲載方法に書かれたサイト、Wikidata、gBizINFO の順に選ぶ。
# 3 社以上が同じサイトに公告を載せていたら代行会社のサイトなので使わない
NARROW = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789:/.-"
WIDE = "".join(chr(ord(c) + 0xFEE0) for c in NARROW)
WEBSITES = f"""
with notices as (
    select {ID} as company_id, regexp_extract(lower(translate(regexp_extract(
        regexp_replace(value, '<[^>]+>|&nbsp;', ' ', 'g'), '公告掲載方法(.*?)(株主に対する特典|$)', 1, 's'
    ), '{WIDE}', '{NARROW}')), '(https?)\\s*:?\\s*/+\\s*([a-z0-9-]+(?:\\.[a-z0-9-]+)+)', ['scheme', 'host']) as site
    from edinet.filings.financial_facts
    where element_id = 'jpcrp_cor:OverviewOfOperationalProceduresForSharesTextBlock'
        and submit_date >= current_date - interval 2 year
    qualify row_number() over (partition by {ID} order by submit_date desc, document_id desc) = 1
), candidates as (
    select company_id, site.scheme || '://' || site.host || '/' as url, 0 as priority
    from notices where site.host <> '' qualify count(*) over (partition by site.host) < 3
    union all
    select e.value, trim(s.value), if(s.rank = 'preferred', 1, 2)
    from wikidata.items.external_ids e join wikidata.items.statements s using (id)
    where e.property = 'P3225' and s.property = 'P856' and s.rank <> 'deprecated'
    union all
    select {ID}, trim(company_url), 3 from gbizinfo.corporate_activities.companies
)
select company_id, first(url order by priority, url) as website_url
from candidates where regexp_matches(url, '^https?://[^\\s]+$') group by company_id"""

# リンクの前に連絡か許可を求めている会社。no_link.txt は、公式サイトの利用規約にそう書いてある上場会社の法人番号
# (2026 年 12 月に確認)。グループで同じ規約を使う会社は名前で見分ける
NO_LINK = frozenset(Path(__file__).with_name("no_link.txt").read_text().split())
NO_LINK_NAMES = re.compile(r"^(株式会社)?GMO")

REPORTS = f"""
select {ID} as company_id, list({{
    type: if(document_type_code = '120', 'annual', 'semiannual'),
    period_end: period_end, submit_date: submit_date, url: {EDINET_PDF}
}} order by document_type_code) as reports
from (
    select * from edinet.filings.documents
    where document_type_code in ('120', '160') and has_pdf and not is_withdrawn
    qualify row_number() over (partition by {ID}, document_type_code order by submit_date desc, document_id desc) = 1
) group by company_id"""


def normalized(name: str) -> str:
    """会社の種類・空白・記号を除いた名前。同じ会社の書き方の違いをそろえる"""
    name = unicodedata.normalize("NFKC", name)
    return re.sub(r"株式会社|\(株\)|[\s・･,.‐－-]", "", name).lower()


def write(sql: str, path: Path) -> None:
    """表ごとに別の接続で読む。データセットどうしが別のバージョンの同じデータセットを読むことがあるため"""
    queria.connect().execute(f"copy ({sql}) to '{path}' (format parquet, compression zstd)")


def main(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        queries = {
            "companies": f"select company_id, name, is_listed from {COMPANIES} where country = 'JP'",
            "websites": WEBSITES,
            "reports": REPORTS,
        }
        write(queries["companies"], work / "companies.parquet")
        known = f"(select company_id from '{work}/companies.parquet')"
        for key, sql, table in SECTIONS:
            queries[f"section-{key}"] = f"""
                select company_id, '{key}' as section, '{table}' as table_name, max(as_of) as as_of, count(*) as row_count,
                    list({{label: label, detail: detail, place: place, area_code: area_code, value: value, unit: unit, url: url}}
                        order by position) filter (position <= {ROWS}) as rows
                from ({sql}) where company_id in {known} group by company_id"""
        with ThreadPoolExecutor(4) as pool:
            list(pool.map(lambda q: write(q[1], work / f"{q[0]}.parquet"), queries.items()))

        con = duckdb.connect()
        con.execute(f"create table companies as select * from '{work}/companies.parquet'")
        companies = con.execute("select company_id, name, is_listed from companies").fetchall()
        # 株の銘柄は上場会社なので、名前が 1 社だけに合うときに会社のページへつなぐ
        listed: dict[str, list[str]] = {}
        for company_id, name, is_listed in companies:
            if is_listed:
                listed.setdefault(normalized(name), []).append(company_id)
        labels = con.execute(f"""
            select distinct r.label from (select unnest(rows) as r from read_parquet(
                ['{work}/section-cross_shareholdings.parquet', '{work}/section-customers.parquet']))""").fetchall()
        links = [(label, ids[0]) for (label,) in labels if len(ids := listed.get(normalized(label), [])) == 1]
        con.execute("create table links (label varchar, company_id varchar)")
        con.executemany("insert into links values (?, ?)", links)
        con.execute("create table no_link (company_id varchar)")
        con.executemany("insert into no_link values (?)",
                        [(i,) for i, name, _ in companies
                         if i in NO_LINK or NO_LINK_NAMES.match(unicodedata.normalize("NFKC", name))])
        order = ", ".join(f"'{key}'" for key, _, _ in SECTIONS)
        con.execute(f"""copy (
            with sections as (
                select s.company_id, s.section, table_name, as_of, row_count, list({{
                    label: r.label, detail: r.detail, place: r.place, area_code: r.area_code,
                    company_id: if(s.section in ('cross_shareholdings', 'customers'), links.company_id, null),
                    value: r.value, unit: r.unit, url: r.url
                }} order by position) as rows
                from (select *, unnest(rows) as r, generate_subscripts(rows, 1) as position
                      from read_parquet('{work}/section-*.parquet')) as s
                left join links on links.label = r.label
                group by all
            )
            select c.company_id, if(n.company_id is null, website_url, null) as website_url, reports, sections
            from companies c left join '{work}/websites.parquet' using (company_id)
            left join '{work}/reports.parquet' using (company_id)
            left join no_link n on n.company_id = c.company_id
            left join (
                select company_id, list({{section: section, table_name: table_name, as_of: as_of, row_count: row_count,
                    rows: rows}} order by list_position([{order}], section)) as sections
                from sections group by company_id
            ) using (company_id)
            where website_url is not null or reports is not null or sections is not null
            order by c.company_id
        ) to '{folder}/companies.parquet' (format parquet, compression zstd)""")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
