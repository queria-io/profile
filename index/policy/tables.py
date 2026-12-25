# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb", "pyahocorasick", "pyarrow", "queria"]
# ///
"""法令のページと国の事業のページに出す表を作る。

    uv run index/policy/tables.py <フォルダー>

laws.parquet は法令 1 つ、projects.parquet は国の事業 (行政事業レビュー) 1 つごとに 1 行。names.parquet は名前で探す表、
rankings.parquet は発言が多い順の一覧。国会の発言との対応は、発言の本文に名前が出ているかで決める。拾い方は次のとおり。

- 1 か所には、いちばん長く合う名前だけを当てる (「国民健康保険法」は健康保険法に数えない)
- 名前の前か後に語が続き、別の名前の一部になっているときは数えない (「マルチ商法」「医療法人」)
- 略称は、当たる法令が 1 つだけのものを使う
- 法令は公布された年から、事業は始まった年からの発言を数える (前にあった同じ名前の法律を混ぜない)
- 委員長と議長の発言は、議事の進行なので数えない
"""

import os
import re
import sys
import tempfile
from bisect import bisect_right
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from functools import partial
from pathlib import Path

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq
import queria

SPEECHES = 8  # ページに並べる発言 (会議ごとに 1 つ)
LISTED = 20  # ページに並べる事業・支出先・改正
RANKED = 50
FIRST_YEAR, LAST_YEAR = 1947, 2100

SOURCES = {
    "laws": "select * from e_gov.laws.laws",
    "revisions": "select * from e_gov.laws.revisions",
    "projects": "select * from rssystem.review.projects",
    "budgets": "select * from rssystem.review.budgets",
    "legal_bases": "select * from rssystem.review.legal_bases",
    "policies": "select * from rssystem.review.policies",
    "related_plans": "select * from rssystem.review.related_plans",
    "expenditures": "select * from rssystem.review.expenditures",
    "block_flows": "select * from rssystem.review.block_flows",
    "companies": "select company_id from company_profile.profile.company_pages where country = 'JP'",
}
# 委員長と議長は、本文の先頭の「○今枝委員長　」で見分ける
CHAIR = "^○[^　]*(委員長|議長|会長|主査)(（[^）]*）|代理)?　"
SPOKEN = f"""
    select speech_id, meeting_id, date, year(date) as year, house, meeting_name, speech_order, speaker, speaker_group,
        speaker_position, speech, source_url
    from kokkai.minutes.speeches
    where speech_order > 0 and speaker is not null and not regexp_matches(speech, '{CHAIR}')"""

# 事業の名前のうち、制度や事業そのものを指すもの。「施設整備費」や機関の名前は、別のことを話した発言にも出るので使わない
SCHEME = "(交付金|助成金|補助金|給付金|支援金|負担金|拠出金|分担金|手当|基金|制度|プログラム|事業|調査)$"
KANJI = r"[一-龠々ァ-ヶー]"
# 名前の前に漢字が続いていても、名前の一部ではない語
BEFORE = re.compile(
    rf"(?:^|[^一-龠々ァ-ヶー])(?:現行|改正|新|旧|現在|当然|今回|今度|今|又|昨年|従来|他|本|今後|一体|結局|大体|一応|本来|際|先般|別途"
    r"|今日|全部|後|現|将来|最近|一方|当時|間|直接|同|各|戦後|例|前|以上|以外|実際|逆)$"
)
# 「医療法人」「内閣法制局」「刑事法廷」。「法制定」は名前の後に語が続いただけ
AFTER = re.compile(r"人|制(?!定)|学|廷|曹")


def read_sources(work: Path) -> None:
    def write(item: tuple[str, str]) -> None:
        name, sql = item
        queria.connect().execute(f"copy ({sql}) to '{work}/{name}.parquet' (format parquet)")

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(write, SOURCES.items()))
    con = queria.connect()
    con.execute("set preserve_insertion_order = false")
    con.execute(f"copy ({SPOKEN}) to '{work}/speeches' (format parquet, partition_by (year))")


def database(work: Path) -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    for name in SOURCES:
        con.execute(f"create view {name} as select * from '{work}/{name}.parquet'")
    con.execute(f"""create view speeches as
        select * from read_parquet('{work}/speeches/*/*.parquet', hive_partitioning = true)""")
    return con


NAMES = f"""
with titles as (
    -- 同じ題の法律が後から公布されたときは、次の公布の前の年までを前の法律とする
    select law_title as name, 'law' as kind, law_id as id, year(promulgation_date) as first_year,
        coalesce(lead(year(promulgation_date)) over (partition by law_title order by promulgation_date, law_id) - 1,
            {LAST_YEAR}) as last_year
    from laws where promulgation_date is not null
), abbreviations as (
    select name, 'law' as kind, any_value(law_id) as id, any_value(year(promulgation_date)) as first_year,
        {LAST_YEAR} as last_year
    from (select law_id, promulgation_date, trim(unnest(string_split(abbreviation, ','))) as name from laws)
    where length(name) > 1 and name not in (select name from titles)
    group by name having count(distinct law_id) = 1
), schemes as (
    select name, 'project' as kind, any_value(project_id) as id,
        coalesce(min(start_year), {FIRST_YEAR}) as first_year, {LAST_YEAR} as last_year
    from (select project_id, start_year, trim(project_name) as name from projects)
    where regexp_matches(name, '{SCHEME}') and length(name) > 3
        and name not in (select name from titles union all select name from abbreviations)
    group by name having count(distinct project_id) = 1
)
from titles union all from abbreviations union all from schemes"""


def is_name(text: str, start: int, end: int) -> bool:
    """text[start:end] が、別の名前の一部でないか"""
    if AFTER.match(text, end):
        return False
    return not re.match(KANJI, text[start - 1 : start]) or bool(BEFORE.search(text[max(0, start - 8) : start]))


def excerpt(text: str, start: int, end: int) -> str:
    """名前が出てくる所の前後。文の先頭から始められるときは文の先頭から"""
    head = max(text.rfind(mark, max(0, start - 70), start) for mark in "。　\n") + 1 or max(0, start - 40)
    tail = text.find("。", end, end + 90)
    cut = tail + 1 if tail > 0 else end + 70
    body = re.sub(r"\s+", " ", text[head:cut]).strip()
    return body + ("" if tail > 0 or cut >= len(text) else "…")


def match_year(work: Path, names: list[tuple[str, list[tuple[str, str, int, int]]]], year: int) -> None:
    """1 年分の発言から名前を拾い、発言 × 法令か事業ごとに、出た回数と前後の文を書く"""
    import ahocorasick

    automaton = ahocorasick.Automaton()
    for number, (name, _) in enumerate(names):
        automaton.add_word(name, number)
    automaton.make_automaton()
    rows = duckdb.connect().execute(
        f"select speech_id, speech from read_parquet('{work}/speeches/year={year}/*.parquet')"
    )
    found: list[tuple[str, str, str, bool, int, str]] = []
    while batch := rows.fetchmany(2000):
        # 発言を 1 つの文字列につないで 1 回で走査する
        text = "\n".join(speech for _, speech in batch)
        starts = [0]
        for _, speech in batch:
            starts.append(starts[-1] + len(speech) + 1)
        hits: dict[tuple[int, str, str, bool], list[int]] = {}
        for last, number in automaton.iter_long(text):
            name, targets = names[number]
            start, end = last - len(name) + 1, last + 1
            if not is_name(text, start, end):
                continue
            at = bisect_right(starts, start) - 1
            for kind, id_, first_year, last_year in targets:
                # 公布より前の発言は、前にあった同じ名前の法律として数だけ残す
                earlier = year < first_year
                if year <= last_year:
                    hits.setdefault((at, kind, id_, earlier), [start, end, 0])[2] += 1
        found += [
            (batch[at][0], kind, id_, earlier, count, "" if earlier else excerpt(text, start, end))
            for (at, kind, id_, earlier), (start, end, count) in hits.items()
        ]
    columns = ["speech_id", "kind", "id", "is_earlier", "mentions", "excerpt"]
    types = [pa.string(), pa.string(), pa.string(), pa.bool_(), pa.int64(), pa.string()]
    values = zip(*found) if found else [()] * len(columns)
    table = pa.table({c: pa.array(v, t) for c, t, v in zip(columns, types, values)})
    pq.write_table(table, work / "mentions" / f"{year}.parquet")


def match(work: Path) -> None:
    targets: dict[str, list[tuple[str, str, int, int]]] = {}
    for name, *target in database(work).execute(NAMES).fetchall():
        targets.setdefault(name, []).append(tuple(target))
    (work / "mentions").mkdir()
    years = sorted((int(p.name.split("=")[1]) for p in (work / "speeches").iterdir()), reverse=True)
    with ProcessPoolExecutor(os.cpu_count()) as pool:
        list(pool.map(partial(match_year, work, list(targets.items())), years))


# 法令と事業に共通の、国会の発言の列
SPOKEN_ABOUT = f"""
create table spoken as
with hits as (
    select m.*, s.* exclude (speech_id, speech), max(s.date) over () as latest
    from mentions m join speeches s using (speech_id)
), current as (
    select * from hits where not is_earlier
), years as (
    select kind, id, list({{year: year, speeches: n}} order by year) as years, sum(n)::bigint as speech_count
    from (select kind, id, year, count(*) as n from current group by all) group by all
), recent as (
    select kind, id, count(*) as recent_count from current where date > latest - interval 1 year group by all
), party_counts as (
    select kind, id, speaker_group, count(*) as n,
        row_number() over (partition by kind, id order by count(*) desc, speaker_group) as position
    from current where date > latest - interval 5 year and speaker_group is not null
    group by kind, id, speaker_group
), parties as (
    select kind, id, list({{name: speaker_group, speeches: n}} order by position) as parties
    from party_counts where position <= 10 group by kind, id
), meetings as (
    -- 会議ごとに、名前がいちばん多く出た発言
    select * from current
    qualify row_number() over (partition by kind, id, meeting_id order by mentions desc, speech_order) = 1
), latest_speeches as (
    select *, row_number() over (partition by kind, id order by date desc, meeting_id) as position from meetings
), listed as (
    select kind, id, list({{date: date, house: house, meeting_name: meeting_name, speaker: speaker,
        speaker_group: speaker_group, speaker_position: speaker_position, excerpt: excerpt, url: source_url}}
        order by position) as speeches
    from latest_speeches where position <= {SPEECHES} group by kind, id
), earlier as (
    select kind, id, count(*) as earlier_count from hits where is_earlier group by all
)
select kind, id, years, coalesce(speech_count, 0) as speech_count, coalesce(recent_count, 0) as recent_count, parties, speeches,
    coalesce(earlier_count, 0) as earlier_count
from years full join earlier using (kind, id) left join recent using (kind, id) left join parties using (kind, id)
left join listed using (kind, id)"""

LATEST_PROJECTS = """
create table latest_projects as
select p.*, b.initial_budget, b.budget_year
from (select * from projects qualify row_number() over (partition by project_id order by review_year desc) = 1) p
left join budgets b on b.project_id = p.project_id and b.review_year = p.review_year and b.budget_year = p.review_year"""

LAW_PROJECTS = f"""
create table law_projects as
select law_id, count(*) as project_count, list({{project_id: project_id, name: project_name, ministry: ministry,
        article: article, budget_year: budget_year, initial_budget: initial_budget}}
        order by initial_budget desc nulls last, project_id) filter (position <= {LISTED}) as projects
from (
    select *, row_number() over (partition by law_id order by initial_budget desc nulls last, project_id) as position
    from (
        select l.law_id, p.project_id, project_name, ministry, p.budget_year, initial_budget,
            string_agg(distinct l.article, '・') as article
        from legal_bases l join latest_projects p using (review_year, project_id)
        where l.law_id is not null and review_year = (select max(review_year) from projects)
        group by all
    )
) group by law_id"""

# 改正は、施行日と改正法令の組ごとに 1 つ。新しく作られたときの履歴は改正に数えない
REVISIONS = f"""
create table law_revisions as
with amendments as (
    select law_id, amendment_enforcement_date as enforcement_date, amendment_law_id, amendment_law_number,
        amendment_law_title, amendment_promulgate_date as promulgation_date,
        current_revision_status = 'UnEnforced' as is_upcoming
    from revisions where amendment_type = '3' and amendment_law_id is not null
)
select law_id, count(*) filter (not is_upcoming) as amendment_count,
    list({{enforcement_date: enforcement_date, law_id: amendment_law_id, law_number: amendment_law_number,
        title: amendment_law_title, is_upcoming: is_upcoming}}
        order by enforcement_date desc, amendment_law_id) filter (position <= {LISTED}) as amendments
from (select *, row_number() over (partition by law_id order by enforcement_date desc, amendment_law_id) as position
      from amendments) group by law_id"""

LAWS = """
select l.law_id, law_title as title, law_number, law_type, category, abbreviation, promulgation_date,
    nullif(repeal_status, 'None') as repeal_status, repeal_date, amendment_enforcement_date as enforcement_date,
    'https://laws.e-gov.go.jp/law/' || l.law_id as url,
    coalesce(amendment_count, 0) as amendment_count, amendments, coalesce(project_count, 0) as project_count, projects,
    (select max(review_year) from projects) as review_year, coalesce(speech_count, 0) as speech_count,
    coalesce(recent_count, 0) as recent_count, coalesce(earlier_count, 0) as earlier_count, years, parties, speeches,
    (select date from speeches_seen) as speeches_as_of
from laws l left join law_revisions using (law_id) left join law_projects using (law_id)
left join spoken s on s.kind = 'law' and s.id = l.law_id
order by l.law_id"""

# 支出先は、府省庁から直接受け取ったブロックの、法人番号のある団体。再委託を足すと同じお金を二重に数えるため。
# 個人や番号のない相手は名前を出さない
RECIPIENTS = f"""
create table project_recipients as
with direct as (
    select review_year, project_id, payee_block_number as block_number from block_flows
    group by all having bool_or(from_ministry) and count(payer_block_number) = 0
), latest as (
    select e.* from expenditures e semi join direct using (review_year, project_id, block_number)
    join latest_projects p using (review_year, project_id)
), totals as (
    select project_id, sum(amount)::bigint as payment_total from latest group by project_id
), recipients as (
    select project_id, legal_entity_number as id, arg_max(supplier_name, amount) as name, sum(amount)::bigint as amount,
        arg_max(contract_summary, amount) as summary, arg_max(contract_method, amount) as contract_method
    from latest where regexp_matches(legal_entity_number, '^[0-9]{{13}}$') and legal_entity_number <> '9999999999999'
        and not other_suppliers
    group by all
)
select project_id, any_value(payment_total) as payment_total, count(id) as recipient_count,
    list({{id: id, name: name, amount: amount, summary: summary, contract_method: contract_method,
        has_page: id in (select company_id from companies)}}
        order by amount desc nulls last, id) filter (id is not null and position <= {LISTED}) as recipients
from totals left join (select *, row_number() over (partition by project_id order by amount desc nulls last, id) as position
                       from recipients) using (project_id)
group by project_id"""

PROJECTS = """
with yearly as (
    -- 年度ごとの額は、いちばん新しいシートに書かれたもの
    select project_id, list({budget_year: budget_year, initial_budget: initial_budget, supplementary_budget: supplementary_budget,
        current_appropriation: current_appropriation, execution_amount: execution_amount, execution_rate: execution_rate}
        order by budget_year) as budgets
    from (select * from budgets qualify row_number() over (partition by project_id, budget_year order by review_year desc) = 1)
    group by project_id
), bases as (
    select project_id, list({law_id: laws.law_id, title: title, law_number: law_num, article: article} order by number) as legal_bases
    from (
        select project_id, law_id, law_title as title, law_num, string_agg(distinct article, '・') as article,
            min(legal_basis_number) as number
        from legal_bases join latest_projects using (review_year, project_id) group by all
    ) b left join laws using (law_id) group by project_id
), measures as (
    select project_id, list({policy: policy, measure: measure, url: policy_url} order by policy_number) as policies
    from policies join latest_projects using (review_year, project_id) group by project_id
), plans as (
    select project_id, list({title: plan_title, url: plan_url} order by plan_number) as plans
    from related_plans join latest_projects using (review_year, project_id) where plan_title is not null group by project_id
)
select p.project_id, project_name as name, p.review_year, ministry, bureau, division, purpose, issues, overview, start_year, end_year,
    source_url as url, budgets, legal_bases, policies, plans, payment_total, coalesce(recipient_count, 0) as recipient_count,
    recipients, trim(project_name) in (select name from names where kind = 'project') as is_name_matched,
    coalesce(speech_count, 0) as speech_count, coalesce(recent_count, 0) as recent_count, years, parties, speeches,
    (select date from speeches_seen) as speeches_as_of
from latest_projects p left join yearly using (project_id) left join bases using (project_id)
left join measures using (project_id) left join plans using (project_id) left join project_recipients using (project_id)
left join spoken s on s.kind = 'project' and s.id = p.project_id
order by p.project_id"""

SEARCHED = """
select 'law' as kind, law_id as id, title as name, concat_ws(',', title, abbreviation) as search_text, law_number as detail,
    speech_count, null::bigint as amount from laws_out
union all
select 'project', project_id, name, name, ministry, speech_count, list_last(budgets).initial_budget from projects_out"""

RANKINGS = f"""
with candidates as (
    select 'laws/speeches' as ranking_key, law_id as id, title as name, law_number as detail, recent_count as value from laws_out
    union all
    select 'laws/projects', law_id, title, law_number, project_count from laws_out
    union all
    select 'projects/speeches', project_id, name, ministry, recent_count from projects_out
    union all
    select 'projects/budget', project_id, name, ministry, list_last(budgets).initial_budget from projects_out
    where review_year = (select max(review_year) from projects_out)
), ranked as (
    select * from candidates where value > 0
    qualify row_number() over (partition by ranking_key order by value desc, id) <= {RANKED}
)
select ranking_key, list({{id: id, name: name, detail: detail, value: value}} order by value desc, id) as rows
from ranked group by ranking_key"""


def summarize(work: Path, folder: Path) -> None:
    con = database(work)
    con.execute(f"create view mentions as select * from '{work}/mentions/*.parquet'")
    con.execute("create table speeches_seen as select max(date) as date from speeches")
    con.execute(f"create table names as {NAMES}")
    for sql in (SPOKEN_ABOUT, LATEST_PROJECTS, LAW_PROJECTS, REVISIONS, RECIPIENTS):
        con.execute(sql)
    con.execute(f"create table laws_out as {LAWS}")
    con.execute(f"create table projects_out as {PROJECTS}")
    for name, sql in {
        "laws": "from laws_out",
        "projects": "from projects_out",
        "names": SEARCHED,
        "rankings": RANKINGS,
    }.items():
        con.execute(f"copy ({sql}) to '{folder}/{name}.parquet' (format parquet, compression zstd)")


def main(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        read_sources(work)
        match(work)
        summarize(work, folder)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
