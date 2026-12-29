# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb", "queria"]
# ///
"""住宅のページに出す表を作る。

    uv run index/housing/tables.py <フォルダー>

places.parquet は国・州か都道府県・大都市ごとに 1 行で、その下の地域 (州の中の郡、都道府県の中の市区町村) の一覧を持つ。
countries.parquet は国ごとの住宅価格・政策金利・返済の負担の推移、cities.parquet は大都市の一覧。
国を足すときは PLACES に、同じ列の SELECT を 1 つ足す。

価格と所得は国によって測り方が違う。
- 米国: 持ち家の価格の中央値 (持ち主が答えた額) と世帯所得の中央値。2020〜2024 年の調査
- 日本: 2020〜2024 年に売買された一戸建て (土地と建物) の価格の中央値と、世帯の年収の中央値。
  年収は階級ごとの世帯数 (2023 年) から、階級の中では均等に分布するとみなして求める
- イングランドとウェールズ: 2024年の通常売買全4種の中央値。所得や家賃は含まない。
米国は、州と郡ごとの価格の推移 (FHFA の指数) も持つ。指数は変化だけを表し、価格の高さは比べられない。
家賃は、米国は光熱費を含む月額の中央値、日本は 1 畳当たりの家賃に借家 1 戸の畳数を掛けた月額の平均。
"""

import os
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path

import duckdb
import queria

TRADE_YEARS = (2020, 2024)
SURVEY_YEAR = 2023
TREND_FROM = "1970-01-01"
CHANGE_YEARS = 10
CITIES = 20
# 売買がこれより少ない地域は、中央値を出さずに件数だけを出す
MIN_TRADES = 10

HOUSING = "e_stat.social_demographic_statistics.housing_by_{}_annual"
INCOME = "e_stat.housing_survey.households_by_income_class_and_tenure_and_city"
ACS = "us_census.acs.{}"

# 日本の統計の項目の番号
ITEMS = {
    "dwellings": "H1100",
    "occupied": "H1101",
    "vacant": "H110202",
    "owned": "H1310",
    "rent_per_mat": "H4104",
    "mats": "H212020",
}


def japan_stats(table):
    columns = ", ".join(f"max(value) filter (item_code = '{code}') as {name}" for name, code in ITEMS.items())
    codes = ", ".join(f"'{code}'" for code in ITEMS.values())
    return f"""
        select area_code as code, any_value(area_name) as name, {columns}
        from {HOUSING.format(table)} where year = {SURVEY_YEAR} and item_code in ({codes}) group by area_code"""


# 未設定なら日米の表だけで作り直す。無効時は元データにも接続しない。
INCLUDE_GB = os.getenv("HOUSING_GB_ENABLED") == "true"
GB_QUERIES = {
    "england_wales": """
        select area_level, area_code, sales, median_price_gbp
        from hm_land_registry.housing.prices_by_area_annual
        where year=2024 and category='A' and property_type='ALL' and new_build='ALL'
            and not is_provisional""",
    "geography": """
        select area_level, area_code, area_name, local_authority_code
        from ons.geography.areas where area_level in ('local_authority','lsoa')""",
}

QUERIES = {
    **(GB_QUERIES if INCLUDE_GB else {}),
    "trades": f"""
        select city_code, prefecture_code, any_value(city_and_county) as name, property_type = '中古マンション等' as is_apartment,
            trade_price as price, count(*) as trades
        from reinfolib.real_estate.trade_prices
        where year between {TRADE_YEARS[0]} and {TRADE_YEARS[1]}
            and (property_type = '中古マンション等' or (property_type = '宅地(土地と建物)' and use_type = '住宅'))
        group by all""",
    "income": f"""
        select area_code as code, area_level, parent_area, income_class_code, income_lower, income_upper, households
        from {INCOME} where tenure_code = '0' and income_class_code <> '00'""",
    "japan_prefectures": japan_stats("prefecture"),
    "japan_cities": japan_stats("city"),
    "us": f"""
        select v.area_level, v.area_code as code, v.area_name as name, v.state_code, p.B01003_001E as population,
            v.B25077_001E as price, i.B19013_001E as income, r.B25064_001E as rent,
            t.B25003_002E / nullif(t.B25003_001E, 0) as owner_share, o.B25002_003E / nullif(o.B25002_001E, 0) as vacancy_share
        from {ACS.format("b25077")} v
        join {ACS.format("b01003")} p using (geo_id) join {ACS.format("b19013")} i using (geo_id)
        join {ACS.format("b25064")} r using (geo_id) join {ACS.format("b25003")} t using (geo_id)
        join {ACS.format("b25002")} o using (geo_id)
        where v.area_level in ('nation', 'state', 'county')
            or (v.area_level = 'place' and p.B01003_001E > 500000)""",
    "us_prices": """
        select area_level, area_code as code, year, price_index, price_index_2000_base
        from fhfa.house_prices.indexes_by_area_annual
        where area_level in ('nation', 'state', 'county')""",
    "prices": f"""
        select iso2_code as country, price_type, period_start, value from bis.statistics.residential_property_prices
        where iso2_code in ('JP', 'US') and measure = 'index' and period_start >= '{TREND_FROM}'""",
    "rates": f"""
        select iso2_code as country, period_start, value from bis.statistics.policy_rates
        where iso2_code in ('JP', 'US') and frequency = 'monthly' and period_start >= '{TREND_FROM}'""",
    "burden": """
        select iso2_code as country, period_start, value from bis.statistics.debt_service_ratios
        where iso2_code in ('JP', 'US') and borrower = 'households'""",
}

# 日本の地域の階層。区は政令指定都市と特別区部の下、市区町村は都道府県の下。
# 特別区部は 1 つの大都市として数えるが、都の下には区を並べる
JAPAN = f"""
    create table wards as select distinct code, parent_area as city from income where area_level = 'ward';
    -- 調査の後に区を分け直した市は番号が合わないので、区を名前で市に結ぶ (浜松市)
    create table trade_cities as
    select distinct t.city_code, coalesce(w.city, c.code) as city
    from trades t left join wards w on w.code = t.city_code
    left join (select code, split_part(name, ' ', 2) as name from japan_cities where code in (select city from wards)) c
        on starts_with(t.name, c.name) and starts_with(t.city_code, substr(c.code, 1, 2)) and t.city_code <> c.code
    where w.city is not null or c.code is not null;

    create table trade_areas as
    with located as (select t.*, c.city from trades t left join trade_cities c using (city_code))
    select '00000' as code, is_apartment, price, trades from located
    union all select prefecture_code || '000', is_apartment, price, trades from located
    union all select city_code, is_apartment, price, trades from located
    union all select city, is_apartment, price, trades from located where city is not null;

    create table trade_medians as
    with sums as (
        select code, is_apartment, price, sum(trades) as trades from trade_areas group by all
    ),
    ranked as (
        select *, sum(trades) over (partition by code, is_apartment order by price) as upto,
            sum(trades) over (partition by code, is_apartment) as total
        from sums
    ),
    -- 取引が偶数件のときは、真ん中の 2 件の平均
    medians as (
        select code, is_apartment, any_value(total) as total,
            (min(price) filter (upto >= total / 2) + min(price) filter (upto >= floor(total / 2) + 1)) / 2 as price
        from ranked group by all
    )
    select code, max(price) filter (not is_apartment and total >= {MIN_TRADES}) as price, max(total) filter (not is_apartment) as trades,
        max(price) filter (is_apartment and total >= {MIN_TRADES}) as apartment_price, max(total) filter (is_apartment) as apartment_trades
    from medians group by code;

    create table income_medians as
    with sums as (
        select *, sum(households) over (partition by code order by income_class_code) as upto,
            sum(households) over (partition by code) as total
        from income where households is not null
    )
    select code, 10000 * (income_lower + (income_upper - income_lower) * (total / 2 - (upto - households)) / households) as income
    from sums where upto >= total / 2
    qualify row_number() over (partition by code order by income_class_code) = 1;

    create table japan as
    select 'JP' as country, s.code, s.name, dwellings, t.price, t.trades, apartment_price, apartment_trades, income,
        rent_per_mat * mats as rent, owned / occupied as owner_share, vacant / dwellings as vacancy_share
    from (from japan_prefectures union all by name from japan_cities) s
    left join trade_medians t using (code) left join income_medians using (code);
"""

ENGLAND_WALES = """
    select 'GB' as country, '' as code, null as parent, 'country' as level,
        'England and Wales' as name, median_price_gbp as price, sales as trades
    from england_wales where area_level='england_and_wales'
    union all
    select 'GB', g.area_code, case when g.area_level='lsoa' then g.local_authority_code end,
        case when g.area_level='lsoa' then 'local' else 'region' end,
        g.area_name, p.median_price_gbp, p.sales
    from geography g left join england_wales p using(area_level,area_code)
"""

PLACES = f"""
    create table areas as
    {f"({ENGLAND_WALES}) union all by name" if INCLUDE_GB else ""}
    select country, case when code = '00000' then '' else substr(code, 1, 2) end as code, null as parent,
        case when code = '00000' then 'country' else 'region' end as level, * exclude (country, code)
    from japan where code like '%000'
    union all by name
    select country, code, substr(code, 1, 2) as parent, 'local' as level, * exclude (country, code)
    from japan where code not like '%000' and code <> '13100'
        and code not in (select w.code from wards w where w.city <> '13100')
    union all by name
    select country, code, null as parent, 'city' as level, * exclude (country, code)
    from japan where code in (select city from wards)
    union all by name
    select 'US' as country, case when area_level = 'nation' then '' else code end as code,
        case when area_level = 'county' then state_code end as parent,
        case area_level when 'nation' then 'country' when 'state' then 'region' when 'county' then 'local' else 'city' end as level,
        name, price, income, rent, owner_share, vacancy_share, population
    from us
    qualify area_level <> 'place' or row_number() over (partition by area_level order by population desc) <= {CITIES};

    -- 10 年間の変化は、どの地域も同じ年どうしで比べる
    create table us_price_histories as
    with latest as (select max(year) as year from us_prices)
    select case when area_level = 'nation' then '' else code end as code,
        max(price_index) filter (p.year = latest.year) / max(price_index) filter (p.year = latest.year - {CHANGE_YEARS}) - 1 as price_change,
        list({{year: p.year, value: price_index_2000_base}} order by p.year)
            filter (area_level <> 'county' and price_index_2000_base is not null) as price_history
    from us_prices p, latest group by area_level, p.code;

    create table measured as
    select country, code, parent, level, name, price::double as price, trades::bigint as trades,
        apartment_price::double as apartment_price, apartment_trades::bigint as apartment_trades,
        income::double as income, rent::double as rent,
        price / income as price_to_income, apartment_price / income as apartment_price_to_income,
        rent * 12 / income as rent_to_income, owner_share, vacancy_share, price_change, price_history
    from areas left join (select 'US' as country, * from us_price_histories) using (country, code);
"""

COLUMNS = [
    "code", "name", "price", "trades", "apartment_price", "apartment_trades", "income", "rent",
    "price_to_income", "apartment_price_to_income", "rent_to_income", "owner_share", "vacancy_share",
    "price_change",
]  # fmt: skip
STRUCT = "{" + ", ".join(f"{c}: {c}" for c in COLUMNS) + "}"

OUTPUTS = {
    "places": f"""
        with children as (
            select country, coalesce(parent, '') as code, list({STRUCT} order by code) as children
            from measured where level in ('region', 'local') group by all
        )
        select m.country || case when m.code = '' then '' else '/' || m.code end as page_key, m.country,
            {", ".join(f"m.{c}" for c in COLUMNS)}, price_history, children
        from measured m join children using (country, code)
        where level in ('country', 'region') order by page_key""",
    "countries": """
        with series as (
            select country, price_type as measure, period_start, value from prices
            union all
            -- 四半期の最後の月の金利
            select country, 'policy_rate', date_trunc('quarter', period_start), arg_max(value, period_start) from rates group by all
            union all select country, 'debt_service', period_start, value from burden
        ),
        trends as (
            select country, measure, list({period: strftime(period_start, '%Y-%m'), value: value} order by period_start) as points
            from series group by all
        )
        select country, list({measure: measure, points: points} order by measure) as trends
        from trends group by country order by country""",
    "cities": f"""
        select 'all' as list_key, list(struct_insert({STRUCT}, country := country) order by price_to_income desc) as cities
        from measured where level = 'city'""",
}


def read(name, folder):
    path = Path(folder) / f"{name}.parquet"
    queria.connect().sql(QUERIES[name]).write_parquet(str(path))
    return name, path


def main(folder):
    out = Path(folder)
    out.mkdir(parents=True, exist_ok=True)
    db = duckdb.connect()
    with tempfile.TemporaryDirectory() as temporary, ThreadPoolExecutor(3) as pool:
        for name, path in pool.map(partial(read, folder=temporary), QUERIES):
            db.execute(f"create table {name} as from '{path}'")
    db.execute(JAPAN)
    db.execute(PLACES)
    for name, sql in OUTPUTS.items():
        db.sql(sql).write_parquet(str(out / f"{name}.parquet"))
        print(name, db.sql(f"from ({sql})").shape)


if __name__ == "__main__":
    main(sys.argv[1])
