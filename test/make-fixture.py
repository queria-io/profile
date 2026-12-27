"""テストのデータ (test/fixture/) の、地域・法人・米国企業・日本・米国・英国の地域の表を作る。

area_profile・company_profile・us_filings・world_area_profile から数行を取り出し、表ごとに 1 つの Parquet に書く。
index/fixture.ts がここから索引を作る。

    uv run --with duckdb python test/make-fixture.py

読む先は既定で data.queria.io の公開カタログ。手元でビルドしたカタログを読むときは
AREA_PROFILE・COMPANY_PROFILE・WORLD_AREA_PROFILE に DuckLake の ATTACH の文字列を渡す
(例: "ducklake:sqlite:/tmp/ap/work.sqlite")。
"""

import os
from pathlib import Path
from urllib.request import urlopen

import duckdb

OUT = Path(__file__).parent / "fixture"
ROOT = "https://data.queria.io/datasets/queria/"

# つくば市・横浜市・横浜市鶴見区・特別区部・千代田区と、その町丁目の一部
CITY_CODES = ["08220", "14100", "14101", "13100", "13101"]
SMALL_AREA = "key_code LIKE '08220%' OR key_code LIKE '13101%'"
# 上の町丁目と、サンフランシスコ郡の block group の一部、ロンドンのウェストミンスターの LSOA の一部
WORLD_AREA = "country_code = 'JP' AND area_code LIKE '13101%' OR country_code = 'US' AND area_code LIKE '060750______' OR country_code = 'GB' AND area_code BETWEEN 'E01004700' AND 'E01004749'"
# 下 3 桁が 771 の法人 (トヨタ自動車を含む 1 つの shard)
COMPANIES = "legal_entity_number LIKE '%771'"
# 下 3 桁が 193 の米国企業 (2009 年度を訂正した Apple を含む 1 つの shard)
US_COMPANIES = "cik LIKE '%193'"

con = duckdb.connect()
con.execute("INSTALL ducklake; LOAD ducklake; INSTALL sqlite; LOAD sqlite; INSTALL httpfs; LOAD httpfs")


def attach(alias, dataset):
    """公開中の最新のバージョンを読む。環境変数 (AREA_PROFILE など) があればそのカタログを読む"""
    local = os.environ.get(dataset.upper())
    root = f"{ROOT}{dataset}/"
    version = "" if local else urlopen(f"{root}refs/heads/main").read().decode().strip()
    source = local or f"ducklake:{root}versions/{version}/metadata.db"
    options = "READ_ONLY" if local else f"READ_ONLY, DATA_PATH '{root}tables/', OVERRIDE_DATA_PATH true"
    con.execute(f"ATTACH '{source}' AS {alias} ({options})")


attach("ap", "area_profile")
attach("cp", "company_profile")
attach("us", "us_filings")
attach("wp", "world_area_profile")

TABLES = {
    "area_profile/indicators_by_city": f"ap.profile.indicators_by_city WHERE city_code IN ({', '.join(repr(c) for c in CITY_CODES)}) ORDER BY city_code",
    "area_profile/indicators_by_small_area": f"ap.profile.indicators_by_small_area WHERE {SMALL_AREA} ORDER BY key_code",
    "area_profile/small_area_features": f"ap.profile.small_area_features WHERE {SMALL_AREA} ORDER BY key_code",
    "area_profile/population_by_area": f"ap.profile.population_by_area WHERE area_code IN ({', '.join(repr(c) for c in CITY_CODES)}) ORDER BY area_code, source, reference_date",
    "company_profile/companies": f"cp.profile.companies WHERE {COMPANIES} ORDER BY legal_entity_number",
    "company_profile/financials": f"cp.profile.financials WHERE {COMPANIES} ORDER BY legal_entity_number, period_end, disclosed_at, document_id",
    "company_profile/company_relations": "cp.profile.company_relations WHERE holder_legal_entity_number LIKE '%771' OR investee_legal_entity_number LIKE '%771' ORDER BY holder_legal_entity_number, investee_legal_entity_number, relation_id",
    "us_filings/company_financial_history": f"us.filings.company_financial_history WHERE {US_COMPANIES} ORDER BY cik, period_end, disclosed_at",
    "world_area_profile/indicators_by_small_area": f"wp.profile.indicators_by_small_area WHERE {WORLD_AREA} ORDER BY country_code, area_code",
    "world_area_profile/small_area_features": f"wp.profile.small_area_features WHERE {WORLD_AREA} ORDER BY country_code, area_code",
}
for name, rows in TABLES.items():
    target = OUT / f"{name}.parquet"
    target.parent.mkdir(parents=True, exist_ok=True)
    con.execute(f"COPY (SELECT * FROM {rows}) TO '{target}' (FORMAT parquet, COMPRESSION zstd)")
