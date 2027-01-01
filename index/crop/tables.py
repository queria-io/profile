# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb>=2.0"]
# ///
"""野菜のページに出す表を作る。

    uv run index/crop/tables.py <フォルダー>

crops.parquet は野菜 1 つ・国 1 つごとに 1 行、areas.parquet は国と都道府県ごとに 1 行。今ある国は日本だけ。統計ごとに品目の名前と番号が違うので、
CROPS で 1 つの野菜に結び付ける。野菜を足すときは CROPS に 1 行、src/crops.ts の CROP_IDS に ID を足す。
FAO の品目に範囲の合うものがあれば、../crop_world/sdb.config.ts の ITEMS にも足す。
VERSION には、読んだ e_stat のバージョンを書く (索引の sourceVersion になる)。
"""

import json
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path
from urllib.request import urlopen

import duckdb

# id (URL に使うので変えない)、AGROVOC の ID、作物統計の名前、英語の名前、
# 小売物価と消費者物価の名前、家計調査の名前、貿易統計の番号、貿易統計での呼び名。
# 範囲が違う品目 (例: 作物統計のやまのいもと、小売物価のながいも) は結び付けない
CROPS = [
    ("strawberries", "c_7443", "いちご", "Strawberries", "いちご", None, ["081010000"], "いちご"),
    ("edamame", None, "えだまめ", "Edamame", "えだまめ", None, [], None),
    ("turnips", "c_8019", "かぶ", "Turnips", None, None, [], None),
    ("pumpkins", "c_6369", "かぼちゃ", "Pumpkins", "かぼちゃ", "かぼちゃ", ["070993000"], "かぼちゃ類"),
    ("cucumbers", "c_10195", "きゅうり", "Cucumbers", "きゅうり", "きゅうり", [], None),
    ("komatsuna", None, "こまつな", "Komatsuna", None, None, [], None),
    ("burdock", "c_f8b72c54", "ごぼう", "Burdock", "ごぼう", "ごぼう", ["070690010"], "ごぼう"),
    ("taro", "c_14791", "さといも", "Taro", "さといも", "さといも", [], None),
    ("green-beans", "c_f461a9d7", "さやいんげん", "Green beans", "さやいんげん", None, [], None),
    ("snow-peas", None, "さやえんどう", "Snow peas", None, None, [], None),
    ("garland-chrysanthemum", "c_af78b86d", "しゅんぎく", "Garland chrysanthemum", None, None, [], None),
    ("ginger", "c_11157", "しょうが", "Ginger", "しょうが", None, [], None),
    ("watermelons", "c_15277", "すいか", "Watermelons", "すいか", None, ["080711000"], "すいか"),
    ("broad-beans", "c_10722", "そらまめ", "Broad beans", None, None, [], None),
    ("onions", "c_12934", "たまねぎ", "Onions", "たまねぎ", "たまねぎ",
     ["070310011", "070310012", "070310013"], "たまねぎ"),
    ("radishes", "c_13735", "だいこん", "Daikon radishes", "だいこん", "だいこん", [], None),
    ("bok-choy", "c_9398", "ちんげんさい", "Bok choy", None, None, [], None),
    ("eggplants", "c_8998", "なす", "Eggplants", "なす", "なす", [], None),
    ("chinese-chives", "c_292", "にら", "Chinese chives", None, None, [], None),
    ("carrots", "c_9640", "にんじん", "Carrots", "にんじん", "にんじん", ["070610010"], "にんじん"),
    ("garlic", "c_11091", "にんにく", "Garlic", None, None, ["070320000"], "にんにく"),
    ("japanese-bunching-onions", "c_4040", "ねぎ", "Japanese bunching onions", "ねぎ", "ねぎ", ["070390010"], "ねぎ"),
    ("chinese-cabbages", "c_9804", "はくさい", "Chinese cabbages", "はくさい", "はくさい", ["070490030"], "はくさい"),
    ("potatoes", "c_13551", "ばれいしょ", "Potatoes", "じゃがいも", "じゃがいも", [], None),
    ("butterbur", None, "ふき", "Butterbur", None, None, [], None),
    ("spinach", "c_14508", "ほうれんそう", "Spinach", "ほうれんそう", "ほうれんそう", [], None),
    ("mizuna", "c_e733bfea", "みずな", "Mizuna", None, None, [], None),
    ("mitsuba", None, "みつば", "Mitsuba", None, None, [], None),
    ("yams", "c_8478", "やまのいも", "Yams", None, None, [], None),
    ("lotus-roots", "c_5106", "れんこん", "Lotus roots", "れんこん", "れんこん", [], None),
    ("asparagus", "c_26366", "アスパラガス", "Asparagus", "アスパラガス", None, ["070920000"], "アスパラガス"),
    ("cauliflowers", "c_1394", "カリフラワー", "Cauliflowers", None, None, [], None),
    ("cabbages", "c_1173", "キャベツ", "Cabbages", "キャベツ", "キャベツ", ["070490020"], "結球キャベツ"),
    ("green-peas", None, "グリーンピース", "Green peas", None, None, [], None),
    ("sweet-corn", "c_7552", "スイートコーン", "Sweet corn", None, None, [], None),
    ("celery", "c_1412", "セルリー", "Celery", None, None, ["070940000"], "セルリー"),
    ("tomatoes", "c_7805", "トマト", "Tomatoes", "トマト", "トマト", ["070200000"], "トマト"),
    ("sweet-peppers", "c_14727", "ピーマン", "Sweet peppers", "ピーマン", "ピーマン", ["070960010"], "ピーマン（厚肉大果種）"),
    ("broccoli", "c_7339", "ブロッコリー", "Broccoli", "ブロッコリー", "ブロッコリー", ["070410020"], "ブロッコリー"),
    ("melons", "c_12487", "メロン", "Melons", "メロン", None, [], None),
    ("lettuces", "c_12151", "レタス", "Lettuces", "レタス", "レタス", ["070511000"], "結球レタス"),
]
# ほかの呼び名。検索の語をこの名前でも引く
OTHER_NAMES = {
    "strawberries": ["苺", "イチゴ"],
    "edamame": ["枝豆"],
    "turnips": ["蕪", "カブ"],
    "pumpkins": ["南瓜", "カボチャ"],
    "cucumbers": ["胡瓜", "キュウリ"],
    "komatsuna": ["小松菜"],
    "burdock": ["牛蒡", "ゴボウ"],
    "taro": ["里芋", "サトイモ"],
    "green-beans": ["いんげん", "インゲン"],
    "snow-peas": ["きぬさや", "絹さや"],
    "garland-chrysanthemum": ["春菊"],
    "ginger": ["生姜", "ショウガ"],
    "watermelons": ["西瓜", "スイカ"],
    "broad-beans": ["空豆", "そら豆"],
    "onions": ["玉ねぎ", "玉葱", "タマネギ"],
    "radishes": ["大根", "ダイコン"],
    "bok-choy": ["青梗菜", "チンゲンサイ"],
    "eggplants": ["茄子", "ナス"],
    "chinese-chives": ["韮", "ニラ"],
    "carrots": ["人参", "ニンジン"],
    "garlic": ["大蒜", "ニンニク"],
    "japanese-bunching-onions": ["葱", "ネギ", "長ねぎ"],
    "chinese-cabbages": ["白菜", "ハクサイ"],
    "potatoes": ["じゃがいも", "馬鈴薯", "ジャガイモ"],
    "butterbur": ["蕗", "フキ"],
    "spinach": ["ほうれん草", "ホウレンソウ"],
    "mizuna": ["水菜", "ミズナ"],
    "mitsuba": ["三つ葉", "ミツバ"],
    "yams": ["山芋", "長芋", "ながいも"],
    "lotus-roots": ["蓮根", "レンコン"],
    "green-peas": ["えんどう豆"],
    "sweet-corn": ["とうもろこし", "トウモロコシ"],
    "celery": ["セロリ"],
}
E_STAT = "https://data.queria.io/datasets/queria/e_stat"
PRODUCTION = "e_stat.crop.vegetable_production_by_prefecture_annual"
CPI = "e_stat.cpi.price_indexes_by_item"
RETAIL = "e_stat.retail_price.average_prices_by_item_and_city_annual"
HOUSEHOLD = "e_stat.household.{}_by_item"
TRADE = "e_stat.trade.exports_imports_by_commodity_and_country_monthly"
FAMILY = "二人以上の世帯（2000年～）"
CPI_FROM = 2015
# 品目の番号は国際分類の改訂で変わる。いまの番号になった年から読む
TRADE_FROM = 2022
TOP_COUNTRIES = 5
NAME = "regexp_replace(item_name, '^[0-9]+ ', '')"


def quoted(values):
    return ", ".join(f"'{v}'" for v in values)


PRICE_NAMES = quoted(sorted({c[4] for c in CROPS if c[4]}))
HOUSEHOLD_NAMES = quoted(sorted({c[5] for c in CROPS if c[5]}))
TRADE_CODES = quoted(sorted({code for c in CROPS for code in c[6]}))


def household(kind):
    # 家計調査の地域の番号は調査だけのもの。名前の頭の 5 桁が市区町村のコード
    return f"""
        select {NAME} as item, coalesce(nullif(regexp_extract(area_name, '^[0-9]{{5}}'), ''), area_code) as area_code,
            regexp_replace(area_name, '^[0-9]+ ', '') as area_name, year, value
        from {HOUSEHOLD.format(kind)}
        where {NAME} in ({HOUSEHOLD_NAMES}) and frequency = '年次' and household_type = '{FAMILY}' and value is not null
        qualify year = max(year) over ()"""


QUERIES = {
    "production": f"""
        select crop, season, year, area_code, prefecture_code, area_name, harvest_t, planted_area_ha
        from {PRODUCTION} where subset is null""",
    "prices": f"""
        select {NAME} as item, substr(time, 1, 4) || '-' || substr(time, 7, 2) as month, value
        from {CPI}
        where {NAME} in ({PRICE_NAMES}) and tab_name = '指数' and area_name = '全国' and year >= {CPI_FROM}
            and time_name like '%月' and value is not null""",
    "retail": f"""
        select {NAME} as item, area_code, regexp_replace(area_name, '【.*', '') as area_name, year, value
        from {RETAIL}
        where {NAME} in ({PRICE_NAMES}) and value is not null
        qualify year = max(year) over ()""",
    "quantity": household("purchase_quantity"),
    "expenditure": household("expenditure"),
    "trade": f"""
        select hs_code, year, max(month) as last_month, country_code, any_value(country_name) as country_name,
            sum(quantity2) / 1000 as quantity_t
        from {TRADE}
        where flow_name = '輸入' and hs_code in ({TRADE_CODES}) and year >= {TRADE_FROM} and unit2 = 'KG'
        group by hs_code, year, country_code""",
}


def latest_commit():
    """公開中のいちばん新しいバージョンの ID"""
    releases = json.load(urlopen(f"{E_STAT}/datapackage.json"))["resources"]
    readable = [r for r in releases if not r.get("fdl:withdrawn")]
    return max(readable, key=lambda r: [int(n) for n in r["fdl:version"].split(".")])["fdl:commit"]


def read(name, commit, folder):
    """表ごとに別の接続で、同じバージョンの e_stat を読む"""
    path = Path(folder) / f"{name}.parquet"
    db = duckdb.connect()
    db.execute("install httpfs; load httpfs; install iceberg; load iceberg")
    db.execute(f"attach 'e_stat' (type iceberg, endpoint '{E_STAT}/rest/{commit}', "
               "authorization_type 'none', access_delegation_mode 'none')")
    db.sql(QUERIES[name]).write_parquet(str(path))
    return name, path


def load_crops(db):
    db.execute("create table crops (crop_id text, agrovoc_id text, name_ja text, name_en text, price_item text, "
               "household_item text, hs_codes text[], trade_name text, other_names text[])")
    for crop in CROPS:
        db.execute("insert into crops values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                   [*crop, OTHER_NAMES.get(crop[0], [])])
    unknown = db.sql("select crop from production except select name_ja from crops").fetchall()
    if unknown:
        raise SystemExit(f"CROPS に無い野菜があります: {unknown}")


CROP_ROWS = """
    with latest as (
        -- 全国の値がある最新の年。野菜ごとに違うことがある
        select crop, max(year) as year from production
        where season = '計' and prefecture_code is null and harvest_t is not null group by crop
    ),
    area_years as (
        select crop, prefecture_code, list({year: year, harvest_t: harvest_t::double} order by year) as harvests
        from production where season = '計' and harvest_t is not null group by crop, prefecture_code
    ),
    prefectures as (
        select crop, list({prefecture_code: prefecture_code, harvests: harvests} order by prefecture_code) as prefectures
        from area_years where prefecture_code is not null group by crop
    ),
    seasons as (
        select crop, list({season: season, prefecture_code: prefecture_code, harvest_t: harvest_t::double}
            order by season, prefecture_code nulls first) as seasons
        from production join latest using (crop, year)
        where season <> '計' and season <> 'その他' and harvest_t is not null group by crop
    ),
    prices as (
        select item, list({month: month, value: value} order by month) as prices from prices group by item
    ),
    city_values as (
        select item, 'price' as measure, * exclude (item) from retail
        union all by name select item, 'quantity' as measure, * exclude (item) from quantity
        union all by name select item, 'expenditure' as measure, * exclude (item) from expenditure
    ),
    trade_values as (
        select crop_id, t.year, t.country_code, any_value(country_name) as country_name, max(last_month) as last_month,
            sum(quantity_t) as quantity_t
        from (select crop_id, unnest(hs_codes) as hs_code from crops) join trade t using (hs_code)
        group by crop_id, t.year, t.country_code
    ),
    import_years as (
        select crop_id, year, max(max(last_month)) over (partition by year) as last_month, sum(quantity_t) as quantity_t
        from trade_values group by crop_id, year
    ),
    imports as (
        select crop_id, list({year: year, last_month: last_month, quantity_t: quantity_t} order by year) as imports
        from import_years group by crop_id
    ),
    -- 輸入元は、12 か月そろった最新の年で比べる
    import_countries as (
        select crop_id, any_value(year) as import_year,
            list({country_code: country_code, country_name: country_name, quantity_t: quantity_t} order by position) as import_countries
        from (
            select *, row_number() over (partition by crop_id order by quantity_t desc, country_code) as position
            from trade_values
            where year = (select max(year) from import_years where last_month = 12) and quantity_t > 0
        ) where position <= {top} group by crop_id
    )
    select c.crop_id || '/JP' as page_key, c.crop_id, 'JP' as country, c.agrovoc_id, c.name_ja, c.name_en, c.other_names, c.trade_name,
        l.year, n.harvests, p.prefectures, s.seasons, i.prices,
        (select list({measure: measure, area_code: area_code, area_name: area_name, year: year, value: value}
            order by measure, value desc, area_code) from city_values v
            where v.item = case when measure = 'price' then c.price_item else c.household_item end) as cities,
        m.imports, o.import_year, o.import_countries
    from crops c
    join latest l on l.crop = c.name_ja
    join area_years n on n.crop = c.name_ja and n.prefecture_code is null
    left join prefectures p on p.crop = c.name_ja
    left join seasons s on s.crop = c.name_ja
    left join prices i on i.item = c.price_item
    left join imports m using (crop_id)
    left join import_countries o using (crop_id)
    order by page_key""".replace("{top}", str(TOP_COUNTRIES))
# 地域ごとの野菜の一覧。都道府県の順位と全国に占める割合は、値が公表された都道府県の中で出す
AREA_ROWS = """
    with totals as (
        select crop, year, prefecture_code, harvest_t::double as harvest_t
        from production where season = '計' and harvest_t is not null
        qualify year = max(year) filter (where prefecture_code is null) over (partition by crop)
    ),
    ranked as (
        select t.*, n.harvest_t as national_t,
            rank() over (partition by crop, t.prefecture_code is null order by t.harvest_t desc) as rank
        from totals t join totals n using (crop) where n.prefecture_code is null
    )
    select 'JP' || coalesce('/' || prefecture_code, '') as area_key,
        list({crop_id: crop_id, name_ja: name_ja, name_en: name_en, other_names: other_names, year: year, harvest_t: harvest_t,
            national_t: national_t, rank: case when prefecture_code is not null then rank end}
            order by harvest_t desc, crop_id) as crops
    from ranked join crops on name_ja = crop
    where harvest_t > 0
    group by prefecture_code order by area_key"""


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    db = duckdb.connect()
    commit = latest_commit()
    with tempfile.TemporaryDirectory() as folder, ThreadPoolExecutor(3) as pool:
        for name, path in pool.map(partial(read, commit=commit, folder=folder), QUERIES):
            db.execute(f"create table {name} as select * from '{path}'")
    (out / "VERSION").write_text(commit)
    load_crops(db)
    for name, sql in {"crops": CROP_ROWS, "areas": AREA_ROWS}.items():
        path = out / f"{name}.parquet"
        db.execute(f"create table {name}_rows as {sql}")
        db.execute(f"copy {name}_rows to '{path}' (format parquet)")
        print(name, len(db.table(f"{name}_rows")))
    missing = db.sql("select crop_id from crops except select crop_id from crops_rows").fetchall()
    if missing:
        raise SystemExit(f"収穫量がない野菜があります: {missing}")


if __name__ == "__main__":
    main()
