# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb>=2.0"]
# ///
"""水産物と林産物のページに出す表を作る。

    uv run index/fishery_forestry/tables.py <フォルダー>

products.parquet は品目 1 つ・国 1 つごとに 1 行、areas.parquet は種類 (fishery か forest) と国か都道府県ごとに 1 行。
今ある国は日本だけ。品目を足すときは FISHERY か FOREST に 1 行足す。
統計の品目は「まぐろ類」のようなまとまりと「きはだ」のような内訳に分かれ、部門 (漁業・養殖) ごとに名前も違うので、
品目ごとに読む行を部門と名前の組で書く。統計が今は分けていない部門 (わかめとにじますの漁獲) は入れない。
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

SEA, SEA_FARM, INLAND, INLAND_FARM = "海面漁業", "海面養殖業", "内水面漁業", "内水面養殖業"


def item(product_id, name_ja, name_en, parts, *, group=None, price=None, household=None, others=()):
    """id は URL に使うので変えない。parts は {部門か用途: 統計の品目の名前}。
    group は、この品目を内訳に含むまとまりの id。price は小売物価と消費者物価、household は家計調査の名前。
    統計の範囲が品目と違うもの (例: 干しのり) は結び付けない"""
    return (product_id, name_ja, name_en, parts, group, price, household, list(others))


def same(species, *sectors):
    return dict.fromkeys(sectors, species)


FISHERY = [
    item("sardines", "いわし", "Sardines and anchovies", same("いわし類", SEA), price="いわし", household="いわし", others=["鰯"]),
    item("japanese-sardine", "まいわし", "Japanese sardine", same("まいわし", SEA), group="sardines", others=["真鰯"]),
    item("japanese-anchovy", "かたくちいわし", "Japanese anchovy", same("かたくちいわし", SEA), group="sardines"),
    item("round-herring", "うるめいわし", "Round herring", same("うるめいわし", SEA), group="sardines"),
    item("whitebait", "しらす", "Whitebait", same("しらす", SEA), group="sardines", others=["白子"]),
    item("horse-mackerels", "あじ", "Horse mackerels", {SEA: "あじ類", SEA_FARM: "まあじ"}, price="あじ", household="あじ", others=["鯵"]),
    item("japanese-jack-mackerel", "まあじ", "Japanese jack mackerel", same("まあじ", SEA, SEA_FARM), group="horse-mackerels", others=["真鯵"]),
    item("mackerel-scads", "むろあじ", "Mackerel scads", same("むろあじ類", SEA), group="horse-mackerels"),
    item("mackerels", "さば", "Mackerels", same("さば類", SEA), price="さば", household="さば", others=["鯖"]),
    item("pacific-saury", "さんま", "Pacific saury", same("さんま", SEA), price="さんま", household="さんま", others=["秋刀魚"]),
    item("tunas", "まぐろ", "Tunas", {SEA: "まぐろ類", SEA_FARM: "くろまぐろ"}, price="まぐろ", household="まぐろ", others=["鮪"]),
    item("bluefin-tuna", "くろまぐろ", "Bluefin tuna", same("くろまぐろ", SEA, SEA_FARM), group="tunas", others=["本まぐろ", "黒鮪"]),
    item("southern-bluefin-tuna", "みなみまぐろ", "Southern bluefin tuna", same("みなみまぐろ", SEA), group="tunas", others=["インドまぐろ"]),
    item("bigeye-tuna", "めばち", "Bigeye tuna", same("めばち", SEA), group="tunas", others=["めばちまぐろ"]),
    item("yellowfin-tuna", "きはだ", "Yellowfin tuna", same("きはだ", SEA), group="tunas", others=["きはだまぐろ"]),
    item("albacore", "びんなが", "Albacore", same("びんなが", SEA), group="tunas", others=["びんちょうまぐろ", "びんながまぐろ"]),
    item("skipjack-tuna", "かつお", "Skipjack tuna", same("かつお", SEA), price="かつお", household="かつお", others=["鰹"]),
    item("frigate-tunas", "そうだがつお", "Frigate and bullet tunas", same("そうだがつお類", SEA)),
    item("billfishes", "かじき", "Billfishes", same("かじき類", SEA), others=["かじきまぐろ"]),
    item("swordfish", "めかじき", "Swordfish", same("めかじき", SEA), group="billfishes"),
    item("striped-marlin", "まかじき", "Striped marlin", same("まかじき", SEA), group="billfishes"),
    item("blue-marlins", "くろかじき", "Blue and black marlins", same("くろかじき類", SEA), group="billfishes"),
    item("yellowtails", "ぶり", "Yellowtails", same("ぶり類", SEA, SEA_FARM), price="ぶり", household="ぶり", others=["鰤", "はまち"]),
    item("greater-amberjack", "かんぱち", "Greater amberjack", same("かんぱち", SEA_FARM), group="yellowtails"),
    item("striped-jack", "しまあじ", "Striped jack", same("しまあじ", SEA_FARM)),
    item("seabreams", "たい", "Seabreams", {SEA: "たい類", SEA_FARM: "まだい"}, price="たい", household="たい", others=["鯛"]),
    item("red-seabream", "まだい", "Red seabream", same("まだい", SEA, SEA_FARM), group="seabreams", others=["真鯛"]),
    item("yellowback-seabream", "きだい", "Yellowback seabream", same("きだい", SEA), group="seabreams", others=["れんこだい"]),
    item("crimson-seabream", "ちだい", "Crimson seabream", same("ちだい", SEA), group="seabreams", others=["はなだい"]),
    item("black-seabream", "くろだい", "Black seabream", same("くろだい", SEA), group="seabreams", others=["ちぬ"]),
    item("olive-flounder", "ひらめ", "Olive flounder", same("ひらめ", SEA, SEA_FARM), others=["平目"]),
    item("righteye-flounders", "かれい", "Righteye flounders", same("かれい類", SEA), household="かれい", others=["鰈"]),
    item("cods", "たら", "Cods and pollock", same("たら類", SEA), others=["鱈"]),
    item("alaska-pollock", "すけとうだら", "Alaska pollock", same("すけとうだら", SEA), group="cods", others=["すけそうだら"]),
    item("pacific-cod", "まだら", "Pacific cod", same("まだら", SEA), group="cods", others=["真鱈"]),
    item("salmons", "さけ", "Salmons", {SEA: "さけ類", SEA_FARM: "ぎんざけ", INLAND: "さけ類"}, price="さけ", household="さけ", others=["鮭", "サーモン"]),
    item("coho-salmon", "ぎんざけ", "Coho salmon", same("ぎんざけ", SEA_FARM), group="salmons", others=["銀鮭"]),
    item("rainbow-trout", "にじます", "Rainbow trout", same("にじます", INLAND_FARM), others=["虹鱒"]),
    item("okhotsk-atka-mackerel", "ほっけ", "Okhotsk atka mackerel", same("ほっけ", SEA)),
    item("pacific-herring", "にしん", "Pacific herring", same("にしん", SEA), others=["鰊"]),
    item("sharks", "さめ", "Sharks", same("さめ類", SEA), others=["鮫"]),
    item("spanish-mackerels", "さわら", "Spanish mackerels", same("さわら類", SEA), others=["鰆"]),
    item("pufferfishes", "ふぐ", "Pufferfishes", same("ふぐ類", SEA, SEA_FARM), others=["河豚"]),
    item("japanese-seabasses", "すずき", "Japanese seabasses", same("すずき類", SEA), others=["鱸"]),
    item("largehead-hairtail", "たちうお", "Largehead hairtail", same("たちうお", SEA), others=["太刀魚"]),
    item("dotted-gizzard-shad", "このしろ", "Dotted gizzard shad", same("このしろ", SEA), others=["こはだ"]),
    item("chicken-grunt", "いさき", "Chicken grunt", same("いさき", SEA)),
    item("conger-eels", "あなご", "Conger eels", same("あなご類", SEA), others=["穴子"]),
    item("japanese-sandfish", "はたはた", "Japanese sandfish", same("はたはた", SEA), others=["鰰"]),
    item("tilefishes", "あまだい", "Tilefishes", same("あまだい類", SEA), others=["甘鯛", "ぐじ"]),
    item("kichiji-rockfish", "きちじ", "Kichiji rockfish", same("きちじ", SEA), others=["きんき"]),
    item("sand-lance", "いかなご", "Sand lance", same("いかなご", SEA), others=["こうなご"]),
    item("deep-sea-smelts", "にぎす", "Deep-sea smelts", same("にぎす類", SEA)),
    item("eels", "うなぎ", "Eels", same("うなぎ", INLAND, INLAND_FARM), others=["鰻"]),
    item("ayu", "あゆ", "Ayu", same("あゆ", INLAND, INLAND_FARM), others=["鮎"]),
    item("common-carp", "こい", "Common carp", same("こい", INLAND, INLAND_FARM), others=["鯉"]),
    item("japanese-smelt", "わかさぎ", "Japanese smelt", same("わかさぎ", INLAND), others=["公魚"]),
    item("icefish", "しらうお", "Japanese icefish", same("しらうお", INLAND), others=["白魚"]),
    item("crucian-carps", "ふな", "Crucian carps", same("ふな", INLAND), others=["鮒"]),
    item("squids", "いか", "Squids and cuttlefishes", same("いか類", SEA), price="いか", household="いか", others=["烏賊"]),
    item("japanese-flying-squid", "するめいか", "Japanese flying squid", same("するめいか", SEA), group="squids"),
    item("neon-flying-squid", "あかいか", "Neon flying squid", same("あかいか", SEA), group="squids"),
    item("octopuses", "たこ", "Octopuses", same("たこ類", SEA), price="たこ", household="たこ", others=["蛸"]),
    item("shrimps", "えび", "Shrimps, prawns and lobsters", {SEA: "えび類", SEA_FARM: "くるまえび", INLAND: "えび類"}, price="えび", household="えび", others=["海老"]),
    item("kuruma-prawn", "くるまえび", "Kuruma prawn", same("くるまえび", SEA, SEA_FARM), group="shrimps", others=["車海老"]),
    item("japanese-spiny-lobster", "いせえび", "Japanese spiny lobster", same("いせえび", SEA), group="shrimps", others=["伊勢海老"]),
    item("crabs", "かに", "Crabs", same("かに類", SEA), household="かに", others=["蟹"]),
    item("snow-crab", "ずわいがに", "Snow crab", same("ずわいがに", SEA), group="crabs", others=["松葉がに", "越前がに"]),
    item("red-snow-crab", "べにずわいがに", "Red snow crab", same("べにずわいがに", SEA), group="crabs"),
    item("swimming-crabs", "がざみ", "Swimming crabs", same("がざみ類", SEA), group="crabs", others=["わたりがに"]),
    item("scallops", "ほたてがい", "Scallops", same("ほたてがい", SEA, SEA_FARM), price="ほたて貝", household="ほたて貝", others=["ほたて", "帆立"]),
    item("oysters", "かき（貝）", "Oysters", same("かき類", SEA_FARM), price="かき（貝）", household="かき(貝)", others=["かき", "牡蠣"]),
    item("asari-clams", "あさり", "Asari clams", same("あさり類", SEA), price="あさり", household="あさり", others=["浅蜊"]),
    item("freshwater-clams", "しじみ", "Freshwater clams", same("しじみ", INLAND), household="しじみ", others=["蜆"]),
    item("turban-shells", "さざえ", "Turban shells", same("さざえ", SEA), others=["栄螺"]),
    item("abalones", "あわび", "Abalones", same("あわび類", SEA), others=["鮑"]),
    item("sea-urchins", "うに", "Sea urchins", same("うに類", SEA), others=["雲丹"]),
    item("sea-cucumbers", "なまこ", "Sea cucumbers", same("なまこ類", SEA), others=["海鼠"]),
    item("sea-squirts", "ほや", "Sea squirts", same("ほや類", SEA_FARM)),
    item("krill", "おきあみ", "Krill", same("おきあみ類", SEA)),
    item("kelps", "こんぶ", "Kelps", same("こんぶ類", SEA, SEA_FARM), others=["昆布"]),
    item("wakame", "わかめ", "Wakame", same("わかめ類", SEA_FARM), others=["若布"]),
    item("nori", "のり（くろのり）", "Nori", same("くろのり", SEA_FARM), others=["のり", "海苔"]),
    item("mozuku", "もずく", "Mozuku", same("もずく類", SEA_FARM)),
]  # fmt: skip

# 丸太の用途と、きのこの出荷の形。どちらも全体は「計」の行の値を使う
USES = {"sawnwood": "製材用", "plywood": "合板等用", "wood_chips": "木材チップ用"}
WHOLE = "計"


def wood(name):
    return {WHOLE: name, **{use: name for use in USES.values()}}


def mushroom(name, *forms):
    return {WHOLE: name, **{form: form for form in forms}}


FOREST = [
    item("japanese-cedar", "すぎ", "Japanese cedar", wood("すぎ"), others=["杉"]),
    item("japanese-cypress", "ひのき", "Japanese cypress", wood("ひのき"), others=["檜", "桧"]),
    item("japanese-larch", "からまつ", "Japanese larch", wood("からまつ"), others=["落葉松"]),
    item("spruces-and-firs", "えぞまつ・とどまつ", "Yezo spruce and Sakhalin fir", wood("えぞまつ・とどまつ"), others=["えぞまつ", "とどまつ"]),
    item("pines", "あかまつ・くろまつ", "Japanese red and black pines", wood("あかまつ・くろまつ"), others=["あかまつ", "くろまつ", "松"]),
    item("broadleaf-trees", "広葉樹", "Broadleaf trees", wood("広葉樹")),
    item("shiitake", "しいたけ", "Shiitake", mushroom("しいたけ", "生しいたけ", "乾しいたけ"), price="生しいたけ", household="生しいたけ", others=["椎茸"]),
    item("enoki", "えのきたけ", "Enoki", mushroom("えのきたけ"), price="えのきたけ", household="えのきたけ", others=["えのき"]),
    item("buna-shimeji", "ぶなしめじ", "Buna-shimeji", mushroom("ぶなしめじ"), price="しめじ", household="しめじ", others=["しめじ"]),
    item("maitake", "まいたけ", "Maitake", mushroom("まいたけ"), others=["舞茸"]),
    item("king-oyster-mushrooms", "エリンギ", "King oyster mushrooms", mushroom("エリンギ")),
    item("nameko", "なめこ", "Nameko", mushroom("なめこ")),
    item("oyster-mushrooms", "ひらたけ", "Oyster mushrooms", mushroom("ひらたけ")),
    item("matsutake", "まつたけ", "Matsutake", mushroom("まつたけ"), others=["松茸"]),
    item("wood-ear-mushrooms", "きくらげ", "Wood ear mushrooms", mushroom("きくらげ類", "生きくらげ類", "乾きくらげ類"), others=["木耳"]),
]  # fmt: skip

E_STAT = "https://data.queria.io/datasets/queria/e_stat"
CPI = "e_stat.cpi.price_indexes_by_item"
RETAIL = "e_stat.retail_price.average_prices_by_item_and_city_annual"
HOUSEHOLD = "e_stat.household.{}_by_item"
FISH = "e_stat.fishery.production_by_prefecture_annual"
WOOD = "e_stat.forestry.roundwood_production_by_prefecture_annual"
MUSHROOM = "e_stat.forestry.mushroom_production_by_prefecture_annual"
FAMILY = "二人以上の世帯（2000年～）"
CPI_FROM = 2015
NAME = "regexp_replace(item_name, '^[0-9A-Z]+ ', '')"


def quoted(values):
    return ", ".join(f"'{v}'" for v in sorted({v for v in values if v}))


ALL = [*FISHERY, *FOREST]
PRICE_NAMES = quoted(p[5] for p in ALL)
HOUSEHOLD_NAMES = quoted(p[6] for p in ALL)


def household(kind):
    # 家計調査の地域の番号は調査だけのもの。名前の頭の 5 桁が市区町村のコード
    return f"""
        select {NAME} as item, coalesce(nullif(regexp_extract(area_name, '^[0-9]{{5}}'), ''), area_code) as area_code,
            regexp_replace(area_name, '^[0-9]+ ', '') as area_name, year, value
        from {HOUSEHOLD.format(kind)}
        where {NAME} in ({HOUSEHOLD_NAMES}) and frequency = '年次' and household_type = '{FAMILY}' and value is not null
        qualify year = max(year) over ()"""


# 値が無いときの理由 (symbol) が - なら 0 と読む。x (公表しない) と … (調べていない) は値が分からないので NULL のまま
PRODUCTION = "coalesce({0}, case when {1} = '-' then 0 end)::double as quantity"
AREA = "coalesce(prefecture_code, '') as prefecture_code"
QUERIES = {
    "production": f"""
        select 'fishery' as kind, sector as part, species as name, year, {AREA}, {PRODUCTION.format("production_t", "symbol")}
        from {FISH}
        union all
        select 'forest', item, item, year, {AREA}, {PRODUCTION.format("production_t", "symbol")} from {MUSHROOM}
        union all
        select 'forest', '{WHOLE}', item, year, {AREA}, {PRODUCTION.format("production_t", "symbol")} from {MUSHROOM}
        union all
        select 'forest', '{WHOLE}', species, year, {AREA}, {PRODUCTION.format("production_m3", "production_m3_symbol")} from {WOOD}
        """
    + "".join(
        f"""union all
        select 'forest', '{part}', species, year, {AREA}, {PRODUCTION.format(f"{column}_m3", f"{column}_m3_symbol")} from {WOOD}
        """
        for column, part in USES.items()
    ),
    "prices": f"""
        select {NAME} as item, substr(time, 1, 4) || '-' || substr(time, 7, 2) as month, value
        from {CPI}
        where {NAME} in ({PRICE_NAMES}) and tab_name = '指数' and area_name = '全国' and year >= {CPI_FROM}
            and time_name like '%月' and value is not null""",
    "retail": f"""
        select replace(replace({NAME}, '(', '（'), ')', '）') as item, area_code, regexp_replace(area_name, '【.*', '') as area_name, year, value
        from {RETAIL}
        where replace(replace({NAME}, '(', '（'), ')', '）') in ({PRICE_NAMES}) and value is not null
        qualify year = max(year) over ()""",
    "quantity": household("purchase_quantity"),
    "expenditure": household("expenditure"),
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


def load_items(db):
    db.execute("create table items (kind text, product_id text, name_ja text, name_en text, group_id text, unit text, "
               "price_item text, household_item text, other_names text[])")
    db.execute("create table item_parts (kind text, product_id text, part text, name text, position int)")
    for kind, items in {"fishery": FISHERY, "forest": FOREST}.items():
        for product_id, name_ja, name_en, parts, group, price, household_item, others in items:
            unit = "m3" if set(USES.values()) <= set(parts) else "t"
            db.execute("insert into items values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                       [kind, product_id, name_ja, name_en, group, unit, price, household_item, others])
            for position, (part, name) in enumerate(parts.items()):
                db.execute("insert into item_parts values (?, ?, ?, ?, ?)", [kind, product_id, part, name, position])


# 品目ごとの全体の量。「計」の行がある品目はその値、無い品目 (水産物) は部門の合計。
# 全国は、すべての部門の値がそろう年だけ。都道府県は、行の無い部門を 0 とみなし、公表しない部門があれば値なしにする。
# 途中で区分が変わって抜ける年がある品目は、最後に続いている年だけを出す
VALUES = f"""
    create table values_by_part as
    select kind, product_id, part, position, year, prefecture_code, quantity
    from item_parts join production using (kind, part, name);

    create table totals as
    with sums as (
        select kind, product_id, year, prefecture_code,
            case when count(*) = count(quantity) then sum(quantity) end as quantity, count(*) as parts
        from values_by_part v
        where part = '{WHOLE}' or not exists (
            select 1 from item_parts i where i.kind = v.kind and i.product_id = v.product_id and i.part = '{WHOLE}')
        group by all
    ),
    needed as (
        select kind, product_id, case when bool_or(part = '{WHOLE}') then 1 else count(*) end as parts
        from item_parts group by all
    ),
    national as (
        select kind, product_id, year,
            year - row_number() over (partition by kind, product_id order by year) as run
        from sums join needed using (kind, product_id, parts)
        where prefecture_code = '' and quantity is not null
    ),
    years as (
        select kind, product_id, year from national
        qualify run = max(run) over (partition by kind, product_id)
    )
    select kind, product_id, year, prefecture_code, quantity
    from sums join years using (kind, product_id, year) where quantity is not null;
"""

PRODUCT_ROWS = f"""
    with latest as (select kind, product_id, max(year) as year from totals group by all),
    area_years as (
        select kind, product_id, prefecture_code, list({{year: year, quantity: quantity}} order by year) as quantities
        from totals group by all
    ),
    prefectures as (
        select kind, product_id, list({{prefecture_code: prefecture_code, quantities: quantities}} order by prefecture_code) as prefectures
        from area_years where prefecture_code <> '' group by all
    ),
    parts as (
        select kind, product_id, list({{part: part, prefecture_code: nullif(prefecture_code, ''), quantity: quantity}}
            order by position, prefecture_code) as parts
        from values_by_part join latest using (kind, product_id, year)
        where part <> '{WHOLE}' and quantity > 0 group by all
    ),
    runs as (
        select *, year - row_number() over (partition by kind, product_id, part order by year) as run
        from values_by_part where part <> '{WHOLE}' and prefecture_code = '' and quantity is not null
    ),
    part_runs as (
        select *, max(run) over (partition by kind, product_id, part) as last_run from runs
    ),
    part_years as (
        select kind, product_id, list({{part: part, year: year, quantity: quantity}} order by position, year) as part_years
        from part_runs where run = last_run group by all
    ),
    prices as (select item, list({{month: month, value: value}} order by month) as prices from prices group by item),
    city_values as (
        select item, 'price' as measure, * exclude (item) from retail
        union all by name select item, 'quantity' as measure, * exclude (item) from quantity
        union all by name select item, 'expenditure' as measure, * exclude (item) from expenditure
    )
    select i.kind || '/' || i.product_id || '/JP' as page_key, i.kind, i.product_id, 'JP' as country, i.name_ja, i.name_en,
        i.other_names, i.group_id, i.unit, l.year, n.quantities, p.prefectures, s.parts, y.part_years, i.price_item,
        r.prices,
        (select list({{measure: measure, area_code: area_code, area_name: area_name, year: year, value: value}}
            order by measure, value desc, area_code) from city_values v
            where v.item = case when measure = 'price' then i.price_item else i.household_item end) as cities
    from items i
    join latest l using (kind, product_id)
    join area_years n on n.kind = i.kind and n.product_id = i.product_id and n.prefecture_code = ''
    left join prefectures p on p.kind = i.kind and p.product_id = i.product_id
    left join parts s on s.kind = i.kind and s.product_id = i.product_id
    left join part_years y on y.kind = i.kind and y.product_id = i.product_id
    left join prices r on r.item = i.price_item
    order by page_key"""
# 地域ごとの品目の一覧。都道府県の順位と全国に占める割合は、値が公表された都道府県の中で出す
AREA_ROWS = """
    with latest as (
        select * from totals qualify year = max(year) over (partition by kind, product_id)
    ),
    ranked as (
        select t.*, n.quantity as national,
            rank() over (partition by kind, product_id, t.prefecture_code = '' order by t.quantity desc) as rank
        from latest t join latest n using (kind, product_id) where n.prefecture_code = ''
    )
    select kind || '/JP' || case when prefecture_code = '' then '' else '/' || prefecture_code end as area_key,
        list({product_id: product_id, name_ja: name_ja, name_en: name_en, other_names: other_names, group_id: group_id, unit: unit,
            year: year, quantity: quantity, national: national, rank: case when prefecture_code <> '' then rank end}
            order by unit, quantity desc, product_id) as products
    from ranked join items using (kind, product_id)
    where quantity > 0
    group by kind, prefecture_code order by area_key"""


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    db = duckdb.connect()
    commit = latest_commit()
    with tempfile.TemporaryDirectory() as folder, ThreadPoolExecutor(3) as pool:
        for name, path in pool.map(partial(read, commit=commit, folder=folder), QUERIES):
            db.execute(f"create table {name} as select * from '{path}'")
    (out / "VERSION").write_text(commit)
    load_items(db)
    db.execute(VALUES)
    for name, sql in {"products": PRODUCT_ROWS, "areas": AREA_ROWS}.items():
        path = out / f"{name}.parquet"
        db.execute(f"create table {name}_rows as {sql}")
        db.execute(f"copy {name}_rows to '{path}' (format parquet)")
        print(name, len(db.table(f"{name}_rows")))
    problems = {
        "生産量がない品目": "select product_id from items except select product_id from products_rows",
        "全国の値と合わない部門の名前": "select product_id || ' ' || part from item_parts p anti join values_by_part v "
        "on v.product_id = p.product_id and v.part = p.part",
        "値段の名前": "select product_id from products_rows where price_item is not null and prices is null",
        "家計調査の名前": "select household_item from items where household_item not in (select item from quantity)",
        "小売物価の名前": "select price_item from items where price_item not in (select item from retail)",
    }
    found = {title: rows for title, sql in problems.items() if (rows := db.sql(sql).fetchall())}
    if found:
        raise SystemExit(f"統計と結び付かない品目があります: {found}")


if __name__ == "__main__":
    main()
