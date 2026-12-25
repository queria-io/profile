"""テストのデータ (test/fixture/) の、地域・法人・米国企業の表を作る。

area_profile・company_profile・us_filings から数行を取り出し、表ごとに 1 つの Parquet に書く。
index/fixture.ts がここから索引を作る。

    uv run --with duckdb python test/make-fixture.py

読む先は既定で data.queria.io の公開カタログ。手元でビルドしたカタログを読むときは
AREA_PROFILE・COMPANY_PROFILE に DuckLake の ATTACH の文字列を渡す
(例: "ducklake:sqlite:/tmp/ap/work.sqlite")。
"""

import os
from pathlib import Path

import duckdb

OUT = Path(__file__).parent / "fixture"
PUBLIC = "ducklake:https://data.queria.io/datasets/queria/{}/ducklake.duckdb"

# つくば市・横浜市・横浜市鶴見区・特別区部・千代田区と、その町丁目の一部
CITY_CODES = ["08220", "14100", "14101", "13100", "13101"]
SMALL_AREA = "key_code LIKE '08220%' OR key_code LIKE '13101%'"
# 下 3 桁が 771 の法人 (トヨタ自動車を含む 1 つの shard)
COMPANIES = "legal_entity_number LIKE '%771'"
# 下 3 桁が 193 の米国企業 (2009 年度を訂正した Apple を含む 1 つの shard)
US_COMPANIES = "cik LIKE '%193'"

con = duckdb.connect()
con.execute("INSTALL ducklake; LOAD ducklake; INSTALL sqlite; LOAD sqlite; INSTALL httpfs; LOAD httpfs")
con.execute(f"ATTACH '{os.environ.get('AREA_PROFILE', PUBLIC.format('area_profile'))}' AS ap (READ_ONLY)")
con.execute(f"ATTACH '{os.environ.get('COMPANY_PROFILE', PUBLIC.format('company_profile'))}' AS cp (READ_ONLY)")
con.execute(f"ATTACH '{os.environ.get('US_FILINGS', PUBLIC.format('us_filings'))}' AS us (READ_ONLY)")

TABLES = {
    "area_profile/indicators_by_city": f"ap.profile.indicators_by_city WHERE city_code IN ({', '.join(repr(c) for c in CITY_CODES)}) ORDER BY city_code",
    "area_profile/indicators_by_small_area": f"ap.profile.indicators_by_small_area WHERE {SMALL_AREA} ORDER BY key_code",
    "company_profile/companies": f"cp.profile.companies WHERE {COMPANIES} ORDER BY legal_entity_number",
    "company_profile/financials": f"cp.profile.financials WHERE {COMPANIES} ORDER BY legal_entity_number, period_end, disclosed_at, document_id",
    "company_profile/company_relations": "cp.profile.company_relations WHERE holder_legal_entity_number LIKE '%771' OR investee_legal_entity_number LIKE '%771' ORDER BY holder_legal_entity_number, investee_legal_entity_number, relation_id",
    "us_filings/company_financial_history": f"us.filings.company_financial_history WHERE {US_COMPANIES} ORDER BY cik, period_end, disclosed_at",
}
for name, rows in TABLES.items():
    target = OUT / f"{name}.parquet"
    target.parent.mkdir(parents=True, exist_ok=True)
    con.execute(f"COPY (SELECT * FROM {rows}) TO '{target}' (FORMAT parquet, COMPRESSION zstd)")
