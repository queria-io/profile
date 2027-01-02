# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb", "queria"]
# ///
"""学校・駅・病院のページに出す表を作る。1 行が 1 件で、ID で引く。

    uv run index/facility_page/tables.py <フォルダー>

- schools.parquet: 学校コード (文部科学省) ごと。廃止した学校も含む
- stations.parquet: 駅グループコード (国土数値情報 N02) ごと。乗換駅は 1 件
- hospitals.parquet: 医療機関コード (10 桁) ごと。医科の病院だけ
- lists.parquet: 種類と地域 (全国 JP・都道府県 2 桁・市区町村 5 桁) ごとの上位の一覧と件数。
  hospitals/names は全国の病院の名前、
  hospitals/names_en は英語の名前 (名前で探す画面のためのもの)

周辺の人口は、中心が範囲に入る 250m メッシュの値の合計。範囲は半径 1km と、公立小中学校の通学区域。
"""

import re
import sys
import tempfile
import unicodedata
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import duckdb
import queria

RADIUS_M = 1000
# 全国と都道府県の一覧に並べる件数。市区町村は全部並べる
LISTED = 100
HAZARDS = ("flood", "pluvial_flood", "storm_surge", "tsunami")
LEGAL = re.compile(
    r"^.*?(法人財団|法人社団|医療法人|財団法人|社団法人|社会福祉法人|地方独立行政法人|独立行政法人|国立大学法人|学校法人|生活協同組合)"
)

# 住所の先頭の都道府県名
PREFECTURE = "^(北海道|東京都|京都府|大阪府|.{2,3}県)"

# 元の表。データセットどうしが別のバージョンの同じデータセットを読むことがあるので、表ごとに別の接続で読む
SOURCES = {
    "school": """select school_code, name, school_type_code, school_type_name, establishment, campus, prefecture_code, address,
        postal_code, valid_from, valid_to, is_active, successor_school_codes, as_of_date from mext.school_codes.schools""",
    "school_point": """select school_code, any_value(city_code) as city_code, avg(st_x(geometry)) as lng, avg(st_y(geometry)) as lat
        from nlftp.facility.schools group by school_code""",
    "district": """select school_code, geometry from nlftp.education.elementary_school_districts
        union all select school_code, geometry from nlftp.education.junior_high_school_districts""",
    "station": """select station_group_code, station_code, station_name, operator, line_name, railway_class,
        st_x(geometry) as lng, st_y(geometry) as lat from nlftp.railway.stations""",
    "passenger": """select station_code, station_name, operator, line_name, year, passenger_count, data_availability_code,
        duplicate_code, note from nlftp.railway.passengers_by_station_annual""",
    "net": """select id, name, name_en, city_code, prefecture_code, address, latitude as lat, longitude as lng, website_url,
        general_beds, long_term_care_beds, psychiatric_beds, tuberculosis_beds, infectious_beds, total_beds, as_of
        from mhlw.medical_facilities.facilities where facility_type = '病院'""",
    "speciality": """select id, list(speciality_name order by speciality_code) as specialities
        from mhlw.medical_facilities.specialities group by id""",
    "dpc": """select fiscal_year, notification_number, serial_number, hospital_name, city_code, months_submitted
        from mhlw.hospital_discharges.hospitals""",
    "discharge": """select fiscal_year, notification_number, serial_number, major_diagnostic_category_code as code,
        major_diagnostic_category_name as name, sum(patients) as patients,
        sum(patients) filter (has_surgery) as surgery_patients
        from mhlw.hospital_discharges.discharges_by_hospital group by all""",
    "insured": """select medical_institution_code as id, name, prefecture_code, address, latitude as lat, longitude as lng,
        full_time_doctors, as_of from mhlw.health_insurance.insured_institutions
        where institution_type = '病院' and fee_schedule = '医科' and status = '現存'""",
    "mesh": f"""select mesh_code, city_code, latitude as lat, longitude as lng, census_population as population,
        census_population_under_15 as under_15, census_population_65_over as aged_65_over, census_households as households,
        {", ".join(f"{h}_depth_min_m, {h}_depth_max_m, {h}_share" for h in HAZARDS)},
        landslide_warning_share, liquefaction_level, nearest_evacuation_site_distance_m
        from area_profile.profile.indicators_by_mesh_250m""",
    "future": """select mesh_code, sum(population_2025) as population_2025, sum(population_2035) as population_2035,
        sum(population_2050) as population_2050 from nlftp.population.future_population_by_mesh_250m group by mesh_code""",
    "land": """select year, use_category, current_price as price, latitude as lat, longitude as lng
        from reinfolib.real_estate.land_prices where use_category in ('住宅地', '商業地') and current_price > 0
        qualify year = max(year) over ()""",
    "pupil": """select city_code, area_code, area_level, school_type, year, sum(students) as students
        from e_stat.school.students_by_grade_and_city_annual
        where area_level <> 'prefecture' and grade <> 0 and sex_code in ('1', '2') group by all""",
    "place": """select source, source_id, name_en, websites, wikidata_id from places.search.places
        where source in ('station', 'school')""",
}  # fmt: skip


def compact(name: str) -> str:
    """空白・記号と字の幅をそろえた名前"""
    return re.sub(r"[\s・･,.‐－()-]", "", unicodedata.normalize("NFKC", name))


def address_key(address: str) -> str:
    """都道府県と、丁目・番地の書き方をそろえた住所"""
    text = re.sub(r"\s", "", unicodedata.normalize("NFKC", address))
    text = re.sub(r"^(北海道|東京都|京都府|大阪府|.{2,3}県)", "", text)
    text = re.sub(r"[一二三四五六七八九十]+(?=丁目)", lambda m: str(kanji_number(m[0])), text)
    text = re.sub(r"丁目|番地の?|番(?=\d|$)|号|(?<=\d)の(?=\d)|[-‐－―ーｰ−](?=\d|$)", "-", text)
    return re.sub(r"大字|字", "", re.sub(r"-+", "-", text)).strip("-")


def kanji_number(text: str) -> int:
    """丁目に使う 1〜99 の漢数字"""
    tens, _, ones = text.rpartition("十")
    digit = "一二三四五六七八九".index
    return (10 * (digit(tens) + 1 if tens else 1) if "十" in text else 0) + (digit(ones) + 1 if ones else 0)


def unique(pairs: list[tuple[tuple, set[str]]]) -> list[tuple]:
    """相手が 1 つに決まり、その相手も 1 回だけ選ばれた組。キーの先頭 (年度など) ごとに数える"""
    single = [(key, *ids) for key, ids in pairs if len(ids) == 1]
    count = Counter((key[0], id_) for key, id_ in single)
    return [(*key, id_) for key, id_ in single if count[(key[0], id_)] == 1]


def match(rows: list[tuple], hospitals: list[tuple]) -> list[tuple]:
    """(キー, 名前, 地域) の行を、同じ地域の病院 (ID, 名前, 地域) に対応させる。1 つの病院に名前が 2 つあってもよい。

    名前が一致するか、片方が法人名を付けただけのもの (もう片方で終わる) を採る。相手が 1 つに決まらない行は除く。
    """
    by_area: dict[str, list[tuple[str, str]]] = {}
    for id_, name, area in hospitals:
        by_area.setdefault(area, []).append((id_, compact(name)))

    def candidates(name: str, area: str) -> set[str]:
        name, near = compact(name), by_area.get(area, [])
        # 「中央病院」のような短い名前は、別の病院の名前の終わりとも一致する。法人名の後ろに限る
        return {i for i, n in near if n == name} or {
            i for i, n in near
            if (n.endswith(name) and LEGAL.match(n[: -len(name)])) or (name.endswith(n) and LEGAL.match(name[: -len(n)]))
        }  # fmt: skip

    return unique([(key, candidates(name, area)) for key, name, area in rows])


def link_hospitals(con: duckdb.DuckDBPyConnection) -> None:
    """保険医療機関の一覧の病院に、医療情報ネットの同じ病院を対応させる。名前で決まらないものは住所で決める"""
    insured = con.execute("select id, name, prefecture_code, address from insured").fetchall()
    net = con.execute("select id, name, prefecture_code, address from net").fetchall()
    links = match([((0, id_), name, pref) for id_, name, pref, _ in net], [(id_, name, pref) for id_, name, pref, _ in insured])
    linked_net, linked = {net_id for _, net_id, _ in links}, {id_ for *_, id_ in links}
    by_address: dict[tuple, set[str]] = {}
    for id_, _, pref, address in insured:
        if id_ not in linked and address:
            by_address.setdefault((pref, address_key(address)), set()).add(id_)
    links += unique([((0, id_), by_address.get((pref, address_key(address)), set()))
                     for id_, _, pref, address in net if id_ not in linked_net and address])  # fmt: skip
    con.execute("create table net_link (net_id varchar, id varchar)")
    con.executemany("insert into net_link values (?, ?)", [(net_id, id_) for _, net_id, id_ in links])
    # 名前・位置・病床数は医療情報ネットの値を先に使う。保険医療機関の一覧は略した名前と、一部の病棟だけの病床数がある
    con.execute("""create table hospital as
        select i.id, replace(coalesce(n.name, i.name), '　', ' ') as name, i.name as insured_name, n.name_en, i.prefecture_code, n.city_code,
            coalesce(n.address, i.address) as address, coalesce(n.lat, i.lat) as lat, coalesce(n.lng, i.lng) as lng, n.website_url,
            coalesce(n.as_of, i.as_of) as as_of, n.total_beds, n.general_beds, n.long_term_care_beds, n.psychiatric_beds,
            n.tuberculosis_beds, n.infectious_beds, i.full_time_doctors, i.as_of as doctors_as_of, n.id as net_id
        from insured i left join net_link using (id) left join net n on n.id = net_id""")


def around(con: duckdb.DuckDBPyConnection) -> None:
    """地点ごとの周辺の値 (around) と、近くの学校・駅・病院 (near)"""
    # 緯度経度の差をメートルにする。1km から数 km の距離なので球の近似でよい
    con.execute("""create macro meters(lat1, lng1, lat2, lng2) as
        111195 * sqrt(power(lat1 - lat2, 2) + power((lng1 - lng2) * cos(radians((lat1 + lat2) / 2)), 2))""")
    con.execute("""create table point as
        select 'school' as kind, school_code as id, name, school_type_code as type, lat, lng, is_active
        from school join school_point using (school_code)
        union all select 'station', id, name, null, lat, lng, true from station_group
        union all select 'hospital', id, name, null, lat, lng, true from hospital where lat is not null""")
    # 範囲の升目 (緯度経度 0.01 度) で候補を絞ってから距離を測る
    con.execute("""create table cell as select kind, id, lat, lng, floor(lat * 100)::int + dy as y, floor(lng * 100)::int + dx as x
        from point, range(-2, 3) a(dy), range(-2, 3) b(dx)""")
    con.execute("create table mesh_cell as select *, floor(lat * 100)::int as y, floor(lng * 100)::int as x from mesh left join future using (mesh_code)")
    population = """sum(m.population)::bigint as population, sum(m.under_15)::bigint as under_15,
        sum(m.aged_65_over)::bigint as aged_65_over, sum(m.households)::bigint as households,
        round(sum(m.population_2025))::bigint as population_2025, round(sum(m.population_2035))::bigint as population_2035,
        round(sum(m.population_2050))::bigint as population_2050"""
    con.execute(f"""create table around as select c.kind, c.id, {population}
        from cell c join mesh_cell m using (y, x) where meters(c.lat, c.lng, m.lat, m.lng) <= {RADIUS_M} group by all""")
    con.execute(f"""create table land_around as with l as (
            select *, floor(lat * 100)::int as y, floor(lng * 100)::int as x from land)
        select c.kind, c.id, max(year)::int as year,
            median(price) filter (use_category = '住宅地') as residential_price,
            count(*) filter (use_category = '住宅地') as residential_count,
            median(price) filter (use_category = '商業地') as commercial_price,
            count(*) filter (use_category = '商業地') as commercial_count
        from cell c join l using (y, x) where meters(c.lat, c.lng, l.lat, l.lng) <= {RADIUS_M} group by all""")
    con.execute(f"""create table district_around as
        with m as materialized (select *, st_point(lng, lat) as geom from mesh_cell),
        d as (select school_code, geometry::geometry as geom from district),
        hit as (select distinct school_code, mesh_code from d join m on st_contains(d.geom, m.geom))
        select school_code as id, {population} from hit join m using (mesh_code) group by school_code""")
    # 地点を含む 250m メッシュ。緯度 1/480 度 × 経度 1/320 度の升目
    hazards = ", ".join(f"""{{hazard: '{h}', depth_min_m: {h}_depth_min_m, depth_max_m: {h}_depth_max_m, share: {h}_share}}""" for h in HAZARDS)
    con.execute(f"""create table own_mesh as select p.kind, p.id, m.mesh_code, m.city_code, liquefaction_level,
            landslide_warning_share, nearest_evacuation_site_distance_m,
            list_filter([{hazards}], lambda h: h.share is not null) as hazards
        from point p join mesh m on floor(p.lat * 480)::int = floor(m.lat * 480)::int
            and floor(p.lng * 320)::int = floor(m.lng * 320)::int""")
    # 升目に人も店も無い地点 (山の中や埋立地の駅など) は、いちばん近いメッシュの市区町村にする
    con.execute("""create table city_of as select kind, id, arg_min(m.city_code, meters(c.lat, c.lng, m.lat, m.lng)) as city_code
        from cell c join mesh_cell m using (y, x) group by all""")
    # 近くの学校 (種類が同じもの)・駅・病院。1 度の 10 分の 1 の升目と隣の升目 (およそ 9km 以上) から選ぶ
    con.execute("""create table near as
        with t as (select *, floor(lat * 10)::int as y, floor(lng * 10)::int as x from point where is_active),
        s as (select p.*, floor(lat * 10)::int + dy as y, floor(lng * 10)::int + dx as x
            from point p, range(-1, 2) a(dy), range(-1, 2) b(dx)),
        pair as (select s.kind, s.id, t.kind as near_kind, t.id as near_id, t.name,
                round(meters(s.lat, s.lng, t.lat, t.lng))::int as distance_m
            from s join t using (y, x)
            where (s.kind, s.id) <> (t.kind, t.id) and (s.kind <> 'school' or t.kind <> 'school' or s.type = t.type)
                and (s.kind = 'school' or t.kind <> 'school' or t.type in ('B1', 'C1', 'D1', 'F1'))
            qualify row_number() over (partition by s.kind, s.id, t.kind order by meters(s.lat, s.lng, t.lat, t.lng), t.id) <= 5)
        select kind, id, list({kind: near_kind, id: near_id, name: name, distance_m: distance_m}
            order by near_kind, distance_m, near_id) as near
        from pair where distance_m <= 9000 group by kind, id""")


AROUND = """{population: a.population, under_15: a.under_15, aged_65_over: a.aged_65_over, households: a.households,
    population_2025: a.population_2025, population_2035: a.population_2035, population_2050: a.population_2050}"""
COMMON = f"""if(a.id is null, null, {AROUND}) as around,
    if(l.id is null, null, {{year: l.year, residential_price: l.residential_price, residential_count: l.residential_count,
        commercial_price: l.commercial_price, commercial_count: l.commercial_count}}) as land_prices,
    m.hazards, m.landslide_warning_share, m.liquefaction_level, m.nearest_evacuation_site_distance_m, n.near"""


def joins(kind: str, id_: str) -> str:
    on = f"on {{t}}.kind = '{kind}' and {{t}}.id = {id_}"
    tables = {"a": "around", "l": "land_around", "m": "own_mesh", "n": "near", "ct": "city_of"}
    return " ".join(f"left join {table} {t} {on.format(t=t)}" for t, table in tables.items())


def schools(con: duckdb.DuckDBPyConnection) -> str:
    # 市区町村の児童・生徒数。区の行しか無い政令指定都市は、区の値を使う
    con.execute("""create table pupils as select coalesce(area_code, city_code) as city_code, school_type,
        list({year: year, students: students} order by year) as pupils from pupil where area_code is not null group by all""")
    # 学校コードの都道府県は設置者のもので、所在地と違う学校がある (区立で千葉県にある学校など)。都道府県は所在地で決め、
    # 位置から求めた市区町村がその都道府県に無ければ (県境にまたがる敷地など) 空にする
    con.execute(f"""create table located as
        with s as (select school_code, prefecture_code, regexp_extract(address, '{PREFECTURE}') as name from school),
        prefecture as (select name, mode(prefecture_code) as code from s where name <> '' group by name)
        select school_code, p.code as prefecture_code,
            if(left(coalesce(c.city_code, ct.city_code), 2) = p.code, coalesce(c.city_code, ct.city_code), null) as city_code
        from (select school_code, coalesce(p.code, s.prefecture_code) as code from s left join prefecture p using (name)) p
        left join school_point c using (school_code) left join city_of ct on ct.kind = 'school' and ct.id = school_code""")
    return f"""select s.school_code as id, s.name, p.name_en, s.school_type_code as type_code, s.school_type_name as type,
            s.establishment, s.campus, o.prefecture_code, o.city_code, s.address,
            s.postal_code, c.lat as latitude, c.lng as longitude, p.websites as website_url, p.wikidata_id, s.is_active, s.valid_from,
            s.valid_to, s.as_of_date as as_of,
            (select list({{id: x.school_code, name: x.name}}) from school x
                where list_contains(s.successor_school_codes, x.school_code)) as successors,
            if(d.id is null, null, {AROUND.replace("a.", "d.")}) as district,
            pu.pupils as city_pupils, {COMMON}
        from school s join located o using (school_code) left join school_point c using (school_code)
        left join place p on p.source = 'school' and p.source_id = s.school_code
        left join district_around d on d.id = s.school_code {joins("school", "s.school_code")}
        left join pupils pu on pu.city_code = o.city_code
            and pu.school_type = case s.school_type_code when 'B1' then 'elementary' when 'C1' then 'junior_high' end
        order by 1"""


def stations(con: duckdb.DuckDBPyConnection) -> str:
    # 駅コードは年度をまたいで同じ。乗降客数は、合算して載せた路線の行にだけ値がある
    con.execute("""create table station_passenger as
        select g.station_group_code as id, p.year, p.operator, p.line_name, p.passenger_count, p.data_availability_code, p.duplicate_code, p.note
        from passenger p join (select distinct station_code, station_group_code, station_name from station) g using (station_code, station_name)""")
    return f"""with yearly as (
            select id, year, sum(passenger_count)::bigint as passengers,
                list(distinct operator || coalesce(note, '') order by operator || coalesce(note, '')) filter (passenger_count > 0) as basis,
                -- 公表していない会社があると、合計は駅全体より小さい
                count(*) filter (duplicate_code = '1' and data_availability_code in ('2', '3')) as missing
            from station_passenger group by all
        ), latest as (select * from yearly qualify year = max(year) over ()),
        trend as (
            -- 値を載せた会社と、値に含む路線 (note) が最新の年と同じ年だけをつなぐ。違う年の合計は比べられない
            select id, list({{year: y.year::int, passengers: y.passengers}} order by y.year) as trend
            from yearly y join latest l using (id) where y.basis = l.basis and y.passengers > 0 group by id
        ), ranked as (
            select id, rank() over (order by passengers desc) as rank, count(*) over () as ranked_count from latest where passengers > 0
        ), detail as (
            select id, list({{operator: operator, line: line_name, passengers: passenger_count, previous: previous, note: note}}
                order by passenger_count desc nulls last, operator, line_name) as passengers_by_operator
            from (
                -- 前の年の値は、値に含む路線が同じときだけ比べる
                select s.*, p.passenger_count as previous from station_passenger s
                left join station_passenger p on p.id = s.id and p.operator = s.operator and p.line_name = s.line_name
                    and p.year = s.year - 1 and p.note is not distinct from s.note and p.passenger_count > 0
                where s.passenger_count > 0 and s.year = (select max(year) from station_passenger)
            ) group by id)
        select s.id, s.name, p.name_en, p.wikidata_id, left(coalesce(m.city_code, ct.city_code), 2) as prefecture_code,
            coalesce(m.city_code, ct.city_code) as city_code,
            s.lat as latitude, s.lng as longitude, s.lines,
            nullif(y.passengers, 0) as passengers, y.year::int as passenger_year, coalesce(y.missing, 0) > 0 as has_unpublished_passengers,
            r.rank, r.ranked_count, t.trend as passenger_trend, d.passengers_by_operator,
            {COMMON}
        from station_group s left join latest y using (id) left join ranked r using (id) left join trend t using (id)
        left join detail d using (id) left join place p on p.source = 'station' and p.source_id = s.id
        {joins("station", "s.id")} order by 1"""


def hospitals(con: duckdb.DuckDBPyConnection) -> str:
    rows = con.execute("select fiscal_year, notification_number, serial_number, hospital_name, city_code from dpc").fetchall()
    known = con.execute("""with city as (select h.*, coalesce(h.city_code, c.city_code) as city
            from hospital h left join city_of c on c.kind = 'hospital' and c.id = h.id)
        select id, name, city from city union select id, insured_name, city from city""").fetchall()
    con.execute("create table dpc_link (fiscal_year int, notification_number varchar, serial_number varchar, id varchar)")
    con.executemany("insert into dpc_link values (?, ?, ?, ?)", match([((y, n, s), name, city) for y, n, s, name, city in rows], known))
    return f"""with linked as (
            -- 提出が 12 か月に満たない年は、年の件数として比べられない
            select k.id, k.fiscal_year, x.code, x.name, x.patients, x.surgery_patients
            from dpc_link k join dpc h on h.fiscal_year = k.fiscal_year and h.notification_number = k.notification_number
                and h.serial_number is not distinct from k.serial_number and h.months_submitted = 12
            join discharge x on x.fiscal_year = k.fiscal_year and x.notification_number = k.notification_number
                and x.serial_number is not distinct from k.serial_number
        ), yearly as (select id, fiscal_year, sum(patients)::bigint as patients from linked group by all),
        trend as (select id, list({{year: fiscal_year::int, patients: patients}} order by fiscal_year) as discharge_trend from yearly group by id),
        groups as (select id, fiscal_year::int as discharge_year, sum(patients)::bigint as discharges,
                list({{code: code, name: name, patients: patients::bigint, surgery_patients: surgery_patients::bigint}}
                    order by patients desc, code) as discharges_by_diagnosis
            from linked where fiscal_year = (select max(fiscal_year) from dpc) group by all)
        select h.id, h.name, h.name_en, h.prefecture_code, coalesce(h.city_code, ct.city_code) as city_code, h.address, h.lat as latitude, h.lng as longitude,
            h.website_url, h.as_of, h.total_beds, h.general_beds, h.long_term_care_beds, h.psychiatric_beds, h.tuberculosis_beds,
            h.infectious_beds, h.full_time_doctors, h.doctors_as_of, sp.specialities, g.discharge_year, g.discharges,
            g.discharges_by_diagnosis, t.discharge_trend, {COMMON}
        from hospital h left join speciality sp on sp.id = h.net_id left join trend t on t.id = h.id left join groups g on g.id = h.id
        {joins("hospital", "h.id")} order by 1"""


def lists(folder: Path) -> str:
    """一覧の並びは、駅が乗降客数、病院が退院患者数、学校が種類と名前の順。学校は市区町村の一覧だけを作る"""
    return f"""with item as (
            select 'schools' as kind, id, name, type as detail, prefecture_code, city_code, null::bigint as value, type_code as sort,
                district.under_15 > 0 as has_numbers
            from '{folder}/schools.parquet' where is_active
            union all select 'stations', id, name, array_to_string(lines, '、'), prefecture_code, city_code, passengers, null, passengers > 0
            from '{folder}/stations.parquet'
            union all select 'hospitals', id, name, null, prefecture_code, city_code, discharges, null, discharges > 0
            from '{folder}/hospitals.parquet'
        ), scoped as (
            select *, unnest(list_filter(['JP', prefecture_code, city_code], lambda a: a is not null)) as area from item
        ), numbered as (
            select *, row_number() over (partition by kind, area order by value desc nulls last, sort, name, id) as position from scoped
        ), child as (
            -- 1 つ下の区切りと件数。全国には都道府県、都道府県には市区町村
            select kind, 'JP' as area, prefecture_code as code, count(*) as n from item where prefecture_code is not null group by all
            union all select kind, prefecture_code, city_code, count(*) from item where city_code is not null and prefecture_code is not null group by all
        ), children as (select kind, area, list({{code: code, item_count: n}} order by code) as areas from child group by all)
        select kind || '/' || area as key, count(*) as item_count, any_value(c.areas) as areas,
            list({{id: id, name: name, detail: detail, value: value}} order by position)
                filter (length(area) = 5 or (kind <> 'schools' and position <= {LISTED})) as items
        from numbered left join children c using (kind, area) group by kind, area
        union all
        -- 検索エンジンに知らせるページ。その学校・駅・病院だけの数字があるもの
        select kind || '/sitemap', count(*), null, list({{id: id, name: null::varchar, detail: null::varchar, value: null::bigint}} order by id)
        from item where has_numbers group by kind
        union all
        -- 名前で探すための全件。detail は市区町村コード
        select 'hospitals/names', count(*), null, list({{id: id, name: name, detail: city_code, value: value}} order by value desc nulls last, name, id)
        from item where kind = 'hospitals'
        union all
        select 'hospitals/names_en', count(*), null, list({{id: id, name: name_en, detail: null::varchar, value: null::bigint}} order by id)
        from '{folder}/hospitals.parquet' where name_en is not null
        order by 1"""


def main(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:

        def fetch(source: tuple[str, str]) -> None:
            queria.connect().execute(f"copy ({source[1]}) to '{tmp}/{source[0]}.parquet' (format parquet, compression zstd)")

        with ThreadPoolExecutor(4) as pool:
            list(pool.map(fetch, SOURCES.items()))
        con = duckdb.connect()
        con.execute("install spatial; load spatial")
        for name in SOURCES:
            con.execute(f"create table {name} as select * from '{tmp}/{name}.parquet'")
        # 乗換駅を 1 件にする。代表点は路線ごとの点の平均
        con.execute("""create table station_group as select station_group_code as id,
                if(any_value(station_name) like '%駅', any_value(station_name), any_value(station_name) || '駅') as name,
                avg(lat) as lat, avg(lng) as lng,
                list(distinct operator || ' ' || line_name order by operator || ' ' || line_name) as lines
            from station group by station_group_code""")
        link_hospitals(con)
        around(con)
        for name, build in (("schools", schools), ("stations", stations), ("hospitals", hospitals)):
            con.execute(f"copy ({build(con)}) to '{folder}/{name}.parquet' (format parquet, compression zstd)")
        con.execute(f"copy ({lists(folder)}) to '{folder}/lists.parquet' (format parquet, compression zstd)")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
