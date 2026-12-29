"""Exercise the housing SQL with and without the England and Wales sources."""

import os
import runpy
import sys
from pathlib import Path
from unittest.mock import patch

import duckdb


def build(enabled, snapshot=None, geography=None):
    with patch.dict(os.environ, HOUSING_GB_ENABLED=enabled), patch.dict(sys.modules, queria=object()):
        model = runpy.run_path(str(Path(__file__).with_name("tables.py")))
    with duckdb.connect() as db:
        db.execute("""
            create table japan(country varchar,code varchar,name varchar,price double,trades int,
                apartment_price double,apartment_trades int,income double,rent double,
                owner_share double,vacancy_share double);
            insert into japan(country,code,name,price) values ('JP','00000','Japan',100),('JP','13000','Tokyo',110);
            create table wards(code varchar,city varchar);
            create table us(area_level varchar,code varchar,state_code varchar,name varchar,
                price double,income double,rent double,owner_share double,vacancy_share double,population int);
            insert into us(area_level,code,name,price) values ('nation','','US',200),('state','06','California',220);
            create table us_prices(area_level varchar,code varchar,price_index double,
                price_index_2000_base double,year int);
        """)
        if enabled == "true":
            if snapshot:
                db.execute("attach '" + snapshot.replace("'", "''") + "' as hm_land_registry (read_only)")
                db.execute("create table england_wales as " + model["QUERIES"]["england_wales"])
                db.execute("create table geography as from read_parquet(?)", [geography])
            else:
                db.execute("""
                    create table england_wales as select * from (values
                        ('england_and_wales','GB-EW',200,150000),('local_authority','E09000001',180,120000),
                        ('lsoa','E01000001',9,null)) t(area_level,area_code,sales,median_price_gbp);
                    create table geography as select * from (values
                        ('local_authority','E09000001','City',null),('lsoa','E01000001','Area','E09000001')
                    ) t(area_level,area_code,area_name,local_authority_code)
                """)
        else:
            assert not model["GB_QUERIES"].keys() & model["QUERIES"].keys()
            assert "hm_land_registry" not in " ".join(model["QUERIES"].values())
        db.execute(model["PLACES"])
        return db.sql(model["OUTPUTS"]["places"]).fetchall()


def test_withdrawal(snapshot=None, geography=None):
    before = build("true", snapshot, geography)
    after = build("false")
    assert after == build("") == [row for row in before if row[1] != "GB"]
    assert [row[0] for row in after] == ["JP", "US"]
    assert {row[0] for row in before} >= {"GB", "GB/E09000001"}
    print("GB pages before/after", len(before) - len(after), 0)


if __name__ == "__main__":
    test_withdrawal(*sys.argv[1:])
