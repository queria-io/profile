# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb", "queria"]
# ///
"""病気のページに出す表を作る。

    uv run index/disease/tables.py <フォルダー>

diseases.parquet は病気 1 つ・国 1 つごとに 1 行、lists.parquet は国ごとに 1 行 (病気の一覧)。
今ある国は日本だけ。病気を足すときは DISEASES に 1 件足す。

- 患者数と死亡数の範囲は ICD-10 の分類 (3 桁) で決める。患者調査の傷病分類・死因簡単分類と同じ範囲のものだけを入れる
- 患者数は、細かい分類の推計値を足した概数。公表されている中分類の値とは丸めの分だけ違う
- 都道府県の死亡率は日本人人口 10 万人あたりの粗死亡率 (年齢をそろえていない)。健診の割合は、全国の受診者の性別と年齢の構成にそろえる
"""

import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path

import duckdb
import queria


def disease(disease_id, name_ja, name_en, icd10, kinds, *, others=(), rate=None, cause=(), ssds_deaths=None,
            ssds_patients=None, checkup=None, drugs=(), world=None):
    """id は URL に使うので変えない。icd10 は 3 桁の分類の範囲 (A-B) の並び。
    kinds は (id, 日本語, 英語, 範囲)。範囲は 3 桁か 4 桁の分類で、どれにも入らない分は other にまとめる。
    rate は患者調査の受療率の傷病名、cause は死因簡単分類のコード、ssds_* は社会・人口統計体系の項目、
    checkup は (健診の項目, 当てはまる階層)、drugs は薬効分類、world は世界銀行の指標"""
    return locals()


DISEASES = [
    disease("diabetes", "糖尿病", "Diabetes", ["E10-E14"], [
        ("type-2", "2型", "Type 2", ["E11"]),
        ("type-1", "1型", "Type 1", ["E10"]),
        ("unspecified", "種類の記載なし", "Unspecified", ["E14"]),
    ], rate="糖尿病", cause=["Se14"], ssds_deaths="I9103", ssds_patients=("I8202023", "I8202013"),
        checkup=("HbA1C", ["6.5以上8.0未満", "8.0以上8.4未満", "8.4以上"]), drugs=["396"], world="SH.STA.DIAB.ZS"),
    disease("hypertension", "高血圧", "Hypertension", ["I10-I15"], [
        ("essential", "本態性高血圧（原因となる病気がないもの）", "Essential hypertension", ["I10"]),
        ("heart", "高血圧による心疾患", "Hypertensive heart disease", ["I11"]),
        ("kidney", "高血圧による腎疾患", "Hypertensive kidney disease", ["I12-I13"]),
        ("secondary", "二次性高血圧（ほかの病気によるもの）", "Secondary hypertension", ["I15"]),
    ], others=["高血圧症", "高血圧性疾患"], rate="高血圧性疾患", cause=["Se15", "Se152017"], ssds_deaths="I9104",
        ssds_patients=("I8202024", "I8202014"),
        checkup=("収縮期血圧", ["140以上160未満", "160以上180未満", "180以上"]), drugs=["214", "217"]),
    disease("dyslipidemia", "脂質異常症", "Dyslipidemia", ["E78-E78"], [
        ("high-cholesterol", "高コレステロール血症", "High cholesterol", ["E78.0"]),
        ("high-triglycerides", "高グリセリド血症", "High triglycerides", ["E78.1"]),
        ("unspecified", "種類の記載がない高脂血症", "Unspecified hyperlipidemia", ["E78.5"]),
    ], others=["高脂血症", "高コレステロール血症"],
        checkup=("ＬＤＬコレステロール", ["140以上160未満", "160以上180未満", "180以上"]), drugs=["218"]),
    disease("cancer", "がん", "Cancer", ["C00-C97"], [
        ("colorectum", "大腸", "Colon and rectum", ["C18-C20"]),
        ("lung", "肺", "Lung", ["C33-C34"]),
        ("stomach", "胃", "Stomach", ["C16"]),
        ("breast", "乳房", "Breast", ["C50"]),
        ("prostate", "前立腺", "Prostate", ["C61"]),
        ("pancreas", "すい臓", "Pancreas", ["C25"]),
        ("liver", "肝臓", "Liver", ["C22"]),
        ("biliary", "胆のう・胆管", "Gallbladder and bile ducts", ["C23-C24"]),
        ("esophagus", "食道", "Esophagus", ["C15"]),
        ("uterus", "子宮", "Uterus", ["C53-C55"]),
        ("blood", "血液・リンパ", "Blood and lymph", ["C81-C96"]),
    ], others=["悪性新生物", "癌", "悪性腫瘍"], rate="悪性新生物＜腫瘍＞", cause=["Se02", "Se022017"],
        ssds_deaths="I9102", ssds_patients=("I8202022", "I8202012")),
    disease("heart-disease", "心疾患", "Heart disease", ["I01-I02", "I05-I09", "I20-I25", "I27-I27", "I30-I52"], [
        ("ischemic", "狭心症・心筋梗塞など", "Ischemic heart disease", ["I20-I25"]),
        ("arrhythmia", "不整脈・伝導障害", "Arrhythmia and conduction disorders", ["I44-I49"]),
        ("heart-failure", "心不全", "Heart failure", ["I50"]),
        ("valve", "弁の病気", "Valve disorders", ["I05-I08", "I34-I39"]),
        ("cardiomyopathy", "心筋症", "Cardiomyopathy", ["I42-I43"]),
    ], others=["心臓病"], rate="心疾患（高血圧性のものを除く）", cause=["Se16"], ssds_deaths="I9105",
        ssds_patients=("I8202025", "I8202015")),
    disease("stroke", "脳卒中（脳血管疾患）", "Stroke", ["I60-I69"], [
        ("infarction", "脳梗塞", "Cerebral infarction", ["I63"]),
        ("hemorrhage", "脳内出血", "Intracerebral hemorrhage", ["I61"]),
        ("subarachnoid", "くも膜下出血", "Subarachnoid hemorrhage", ["I60"]),
        ("sequelae", "後遺症", "Aftereffects", ["I69"]),
    ], others=["脳卒中", "脳血管疾患"], rate="脳血管疾患", cause=["Se21"], ssds_deaths="I9106",
        ssds_patients=("I8202026", "I8202016")),
    disease("pneumonia", "肺炎", "Pneumonia", ["J12-J18"], [
        ("viral", "ウイルスによる肺炎", "Viral", ["J12"]),
        ("bacterial", "細菌による肺炎", "Bacterial", ["J13-J15"]),
        ("unspecified", "原因の記載がない肺炎", "Unspecified", ["J18"]),
    ], rate="肺炎", cause=["Se26"], ssds_deaths="I9115"),
    disease("asthma", "喘息", "Asthma", ["J45-J46"], [], others=["ぜんそく", "気管支喘息"], rate="喘息", cause=["Se28"]),
    disease("kidney-failure", "腎不全・慢性腎臓病", "Kidney failure and chronic kidney disease", ["N17-N19"], [
        ("chronic", "慢性腎臓病", "Chronic kidney disease", ["N18"]),
        ("acute", "急性腎障害", "Acute kidney injury", ["N17"]),
        ("unspecified", "種類の記載がない腎不全", "Unspecified", ["N19"]),
    ], others=["腎不全", "慢性腎臓病", "CKD"], cause=["Se30"],
        checkup=("eGFR", ["45以上60未満", "30以上45未満", "30未満"])),
    disease("liver-disease", "肝疾患", "Liver disease", ["K70-K77"], [
        ("cirrhosis", "肝硬変・肝線維症", "Cirrhosis and fibrosis", ["K74"]),
        ("chronic-hepatitis", "慢性肝炎", "Chronic hepatitis", ["K73"]),
        ("alcoholic", "アルコール性肝疾患", "Alcoholic liver disease", ["K70"]),
        ("liver-failure", "肝不全", "Liver failure", ["K72"]),
    ], others=["肝臓病"], rate="肝疾患", cause=["Se29"], checkup=("GPT（ALT）", ["51以上"])),
    disease("mood-disorders", "うつ病・双極性障害", "Depression and bipolar disorder", ["F30-F39"], [
        ("depression", "うつ病", "Depression", ["F32-F33"]),
        ("bipolar", "双極性障害", "Bipolar disorder", ["F31"]),
        ("persistent", "長く続く気分の障害", "Persistent mood disorders", ["F34"]),
    ], others=["うつ病", "双極性障害", "躁うつ病", "気分障害"], rate="気分［感情］障害（躁うつ病を含む）"),
    disease("tuberculosis", "結核", "Tuberculosis", ["A15-A19"], [
        ("respiratory", "肺などの呼吸器", "Respiratory", ["A15-A16"]),
    ], cause=["Se01"], ssds_deaths="I9113"),
]  # fmt: skip

SSDS = "e_stat.social_demographic_statistics.health_and_medical_care_by_prefecture_annual"
DEATHS = "e_stat.vital_statistics.deaths_by_cause_and_city_annual"
CHECKUPS = "mhlw.health_checkups.checkup_results_by_prefecture"
# 1995 年に死因の分類が ICD-10 に変わり、その前とは比べられない
DEATHS_FROM = 1995


def quoted(values):
    return ", ".join(f"'{v}'" for v in sorted({v for v in values if v}))


def each(key):
    return [d[key] for d in DISEASES if d[key]]


CATEGORIES = quoted(c for codes in each("drugs") for c in codes)
QUERIES = {
    "patients": """
        select year, category_code, icd10_code, total_patients, patients_per_day, inpatients_per_day, outpatients_per_day
        from e_stat.patient_survey.patients_by_icd10_code""",
    "deaths_icd": """
        select year, icd10_code as category_code, deaths
        from e_stat.vital_statistics.deaths_by_icd10_code_annual where level = 'category'
        qualify year = max(year) over ()""",
    "deaths_area": f"""
        select cause_code, year, coalesce(prefecture_code, '00') as prefecture_code, deaths, deaths_male, deaths_female
        from {DEATHS}
        where cause_code in ({quoted(c for codes in each("cause") for c in codes)})
            and area_kind in ('nationwide', 'prefecture') and deaths is not null""",
    "ssds": f"""
        select item_code, year, value from {SSDS}
        where area_code = '00000' and year >= {DEATHS_FROM} and value is not null
            and item_code in ({quoted([*each("ssds_deaths"), *(i for pair in each("ssds_patients") for i in pair)])})""",
    "rates": f"""
        select disease_name, year, prefecture_code, care_code, rate_per_100k as value
        from e_stat.patient_survey.patient_rates_by_disease_and_prefecture
        where disease_name in ({quoted(each("rate"))}) and care_code in ('1', '4') and rate_per_100k is not null""",
    "population": """
        select substr(area_code, 1, 2) as prefecture_code, year, population_type_code, population * 1000 as population
        from e_stat.population_estimates.population_by_prefecture_annual where sex_code = '000'""",
    "checkups": f"""
        select fiscal_year, test_item, prefecture_code, sex, age_class, value_class, count
        from {CHECKUPS} where test_item in ({quoted(c[0] for c in each("checkup"))})""",
    "drugs": f"""
        select p.fiscal_year, p.therapeutic_category_code, p.therapeutic_category_name, p.ingredient_code, l.name, p.quantity
        from mhlw.drugs.prescriptions p
        left join (select ingredient_code, min(ingredient_name) as name from mhlw.drugs.price_list group by all) l
            using (ingredient_code)
        where p.therapeutic_category_code in ({CATEGORIES}) and p.unit = '錠'""",
    "drugs_area": f"""
        select therapeutic_category_code, prefecture_code, sum(quantity) as quantity
        from mhlw.drugs.prescriptions_by_prefecture
        where therapeutic_category_code in ({CATEGORIES}) and unit = '錠' and prefecture_code is not null group by all""",
    "drugs_age": f"""
        select therapeutic_category_code, sex, age_lower, sum(quantity) as quantity
        from mhlw.drugs.prescriptions_by_sex_and_age
        where therapeutic_category_code in ({CATEGORIES}) and unit = '錠' group by all""",
    "world": f"""
        select indicator_id, country_code, c.iso2_code, c.is_aggregate, year, value
        from worldbank.wdi.observations join worldbank.ppp.countries c using (country_code)
        where indicator_id in ({quoted(each("world"))}) and value is not null
        qualify year = max(year) over (partition by indicator_id)""",
}


def read(name, folder):
    path = Path(folder) / f"{name}.parquet"
    queria.connect().sql(QUERIES[name]).write_parquet(str(path))
    return name, path


def bounds(spec):
    first, _, last = spec.partition("-")
    return first, last or first


def load_diseases(db):
    db.execute("create table diseases (position int, disease_id text, name_ja text, name_en text, other_names text[], icd10 text, "
               "rate text, ssds_deaths text, ssds_outpatients text, ssds_inpatients text, test_item text, world text)")
    db.execute("create table ranges (disease_id text, first text, last text)")
    db.execute("create table kinds (disease_id text, position int, kind text, name_ja text, name_en text, first text, last text)")
    db.execute("create table causes (disease_id text, cause_code text)")
    db.execute("create table classes (disease_id text, test_item text, value_class text)")
    db.execute("create table categories (disease_id text, therapeutic_category_code text)")
    for position, d in enumerate(DISEASES):
        key = d["disease_id"]
        icd10 = ", ".join("–".join(dict.fromkeys(bounds(spec))) for spec in d["icd10"])
        outpatients, inpatients = d["ssds_patients"] or (None, None)
        test, classes = d["checkup"] or (None, [])
        db.execute("insert into diseases values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                   [position, key, d["name_ja"], d["name_en"], list(d["others"]), icd10, d["rate"], d["ssds_deaths"],
                    outpatients, inpatients, test, d["world"]])
        rows = {
            "ranges": [[key, *bounds(spec)] for spec in d["icd10"]],
            "kinds": [[key, at, kind, ja, en, *bounds(spec)] for at, (kind, ja, en, specs) in enumerate(d["kinds"]) for spec in specs],
            "causes": [[key, code] for code in d["cause"]],
            "classes": [[key, test, value] for value in classes],
            "categories": [[key, code] for code in d["drugs"]],
        }
        for table, values in rows.items():
            if values:
                db.executemany(f"insert into {table} values ({', '.join('?' * len(values[0]))})", values)


# 死亡数は社会・人口統計体系 (1975 年から) と人口動態統計 (2015 年から) をつなぐ。同じ年は人口動態統計の値を使う。
# 健診の割合は、性別と年齢ごとの割合を全国の受診者の人数で重み付けする。伏せられた人数 (10 人未満) は 0 とみなす
STEPS = """
    create table disease_patients as
    select disease_id, p.* from patients p join ranges r on p.category_code between r.first and r.last;

    create table totals as
    select disease_id, max(year) as year, sum(total_patients) as total_patients, sum(patients_per_day) as patients_per_day,
        sum(inpatients_per_day) as inpatients_per_day, sum(outpatients_per_day) as outpatients_per_day
    from disease_patients group by all;

    create table disease_deaths as
    select disease_id, year, prefecture_code, deaths, deaths_male, deaths_female from deaths_area join causes using (cause_code)
    union all by name
    select disease_id, year, '00' as prefecture_code, value as deaths from ssds join diseases on item_code = ssds_deaths
    where year < (select min(year) from deaths_area);

    create table kind_values as
    with patient_kinds as (
        select k.disease_id, kind, sum(total_patients) as total_patients
        from kinds k join disease_patients p on p.disease_id = k.disease_id
            and (case when length(k.first) > 3 then p.icd10_code else p.category_code end) between k.first and k.last
        group by all
    ),
    -- 4 桁の分類で分けた種類は、死亡数を分けない
    death_kinds as (
        select k.disease_id, kind, sum(deaths) as deaths
        from kinds k join deaths_icd d on length(k.first) = 3 and d.category_code between k.first and k.last
        where disease_id in (select disease_id from causes) group by all
    ),
    named as (
        select distinct disease_id, position, kind, name_ja, name_en from kinds
    ),
    listed as (
        select n.*, coalesce(p.total_patients, 0) as total_patients, d.deaths
        from named n left join patient_kinds p using (disease_id, kind) left join death_kinds d using (disease_id, kind)
    ),
    all_deaths as (
        select disease_id, sum(deaths) as deaths from deaths_icd d join ranges r on d.category_code between r.first and r.last
        where disease_id in (select disease_id from causes) group by all
    )
    select * from listed
    union all
    select disease_id, 99, 'other', 'その他', 'Other', t.total_patients - sum(l.total_patients), any_value(a.deaths) - sum(l.deaths)
    from listed l join totals t using (disease_id) left join all_deaths a using (disease_id)
    group by disease_id, t.total_patients;

    create table checkup_cells as
    select d.disease_id, fiscal_year, prefecture_code, sex, age_class, sum(coalesce(count, 0)) as examinees,
        coalesce(sum(count) filter (value_class in (select value_class from classes k where k.disease_id = d.disease_id)), 0) as hits
    from checkups join diseases d using (test_item) group by all;

    create table checkup_ages as
    select disease_id, fiscal_year, sex, age_class, sum(examinees) as examinees, sum(hits) as hits from checkup_cells group by all;

    create table measures as
    select disease_id, 'checkup' as measure, fiscal_year as year, '00' as prefecture_code, sum(hits) / sum(examinees) * 100 as value
    from checkup_ages group by all
    union all
    select disease_id, 'checkup', fiscal_year, c.prefecture_code, sum(c.hits / c.examinees * a.examinees) / sum(a.examinees) * 100
    from checkup_cells c join checkup_ages a using (disease_id, fiscal_year, sex, age_class)
    where c.prefecture_code is not null and c.examinees > 0 group by all
    union all
    select disease_id, case care_code when '4' then 'outpatients' else 'inpatients' end, year, prefecture_code, value
    from rates join diseases on rate = disease_name
    union all
    select disease_id, 'deaths', year, prefecture_code, deaths / population * 100000
    from disease_deaths join population using (prefecture_code, year)
    where population_type_code = '002' and prefecture_code is not null
    qualify year = max(year) over (partition by disease_id)
    union all
    select disease_id, 'drugs', p.year, prefecture_code, sum(quantity) / any_value(population)
    from (
        select * from drugs_area
        union all by name
        select therapeutic_category_code, '00' as prefecture_code, sum(quantity) as quantity from drugs_area group by all
    )
    join categories using (therapeutic_category_code)
    join population p using (prefecture_code)
    where population_type_code = '001' and p.year = (select max(fiscal_year) from drugs)
    group by all;

    create table ingredients as
    select disease_id, ingredient_code, any_value(regexp_replace(nfc_normalize(name), '　+', ' ', 'g')) as name, sum(quantity) as quantity
    from drugs join categories using (therapeutic_category_code) where quantity is not null group by all;
"""

ROWS = """
    with patient_years as (
        select disease_id, list({year: year, outpatients: outpatients, inpatients: inpatients} order by year) as patient_years
        from (
            select disease_id, year, max(value) filter (item_code = ssds_outpatients) * 1000 as outpatients,
                max(value) filter (item_code = ssds_inpatients) * 1000 as inpatients
            from ssds join diseases on item_code in (ssds_outpatients, ssds_inpatients) group by all
        ) group by all
    ),
    -- 推移と同じ公表値があれば、足した概数でなくその値を使う
    per_day as (
        select t.disease_id, coalesce(patient_years[-1].inpatients, inpatients_per_day) as inpatients,
            coalesce(patient_years[-1].outpatients, outpatients_per_day) as outpatients
        from totals t left join patient_years p on p.disease_id = t.disease_id and patient_years[-1].year = t.year
    ),
    death_years as (
        select disease_id, list({year: year, deaths: deaths::int} order by year) as deaths, max(year) as death_year,
            arg_max(deaths_male, year)::int as deaths_male, arg_max(deaths_female, year)::int as deaths_female
        from disease_deaths where prefecture_code = '00' group by all
    ),
    kind_rows as (
        select disease_id, list({kind: kind, name_ja: name_ja, name_en: name_en, total_patients: total_patients::int, deaths: deaths::int}
            order by kind = 'other', total_patients desc) as kinds
        from kind_values where total_patients > 0 or deaths > 0 group by all
    ),
    measure_years as (
        select disease_id, measure, max(year) as year, max(value) filter (prefecture_code = '00') as national,
            list({prefecture_code: prefecture_code, value: value} order by prefecture_code)
                filter (prefecture_code <> '00') as prefectures
        from measures group by all
    ),
    measure_rows as (
        select disease_id, list({measure: measure, year: year, national: national, prefectures: prefectures}
            order by list_position(['checkup', 'outpatients', 'inpatients', 'deaths', 'drugs'], measure)) as measures
        from measure_years group by all
    ),
    checkup_rows as (
        select disease_id, list({age_class: age_class, male: male, female: female} order by age_class) as checkup_ages
        from (
            select disease_id, age_class, sum(hits) filter (sex = '男') / sum(examinees) filter (sex = '男') * 100 as male,
                sum(hits) filter (sex = '女') / sum(examinees) filter (sex = '女') * 100 as female
            from checkup_ages group by all
        ) group by all
    ),
    drug_totals as (
        select disease_id, max(fiscal_year) as year, sum(quantity) as quantity,
            list(distinct therapeutic_category_name order by therapeutic_category_name) as categories
        from drugs join categories using (therapeutic_category_code) group by all
    ),
    ingredient_rows as (
        select disease_id, count(*)::int as ingredient_count,
            list({ingredient_code: ingredient_code, name: name, quantity: quantity} order by quantity desc)[:12] as ingredients
        from ingredients group by all
    ),
    drug_ages as (
        select disease_id, list({age_lower: age_lower, male: male, female: female} order by age_lower) as drug_ages
        from (
            select disease_id, age_lower::int as age_lower, sum(quantity) filter (sex = '男') as male,
                sum(quantity) filter (sex = '女') as female
            from drugs_age join categories using (therapeutic_category_code) group by all
        ) group by all
    ),
    world_rows as (
        select indicator_id as world, max(year) as world_year,
            list({country: case when country_code = 'WLD' then 'WLD' else iso2_code end, value: value} order by value desc)
                filter (not is_aggregate or country_code = 'WLD') as countries
        from world group by all
    )
    select disease_id || '/JP' as page_key, d.position, disease_id, 'JP' as country, name_ja, name_en, other_names, icd10,
        t.year as patient_year, total_patients::int as total_patients, (inpatients + outpatients)::int as patients_per_day,
        inpatients::int as inpatients_per_day, outpatients::int as outpatients_per_day, patient_years,
        kinds, death_year, deaths, deaths_male, deaths_female, measures, checkup_ages,
        g.year as drug_year, g.quantity::double as drug_quantity, g.categories as drug_categories, ingredient_count, ingredients,
        a.drug_ages, world_year, countries
    from diseases d join totals t using (disease_id) join per_day using (disease_id)
    left join patient_years using (disease_id) left join kind_rows using (disease_id) left join death_years using (disease_id)
    left join measure_rows using (disease_id) left join checkup_rows using (disease_id)
    left join drug_totals g using (disease_id) left join ingredient_rows using (disease_id)
    left join drug_ages a using (disease_id) left join world_rows using (world)
    order by page_key"""

LISTS = """
    select 'JP' as list_key, list({disease_id: disease_id, name_ja: name_ja, name_en: name_en, other_names: other_names, icd10: icd10,
        patient_year: patient_year, total_patients: total_patients, death_year: death_year, deaths: deaths[-1].deaths}
        order by position) as diseases
    from diseases_rows"""

PREFECTURES = 47


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    db = duckdb.connect()
    with tempfile.TemporaryDirectory() as folder, ThreadPoolExecutor(3) as pool:
        for name, path in pool.map(partial(read, folder=folder), QUERIES):
            db.execute(f"create table {name} as select * from '{path}'")
    load_diseases(db)
    db.execute(STEPS)
    for name, sql in {"diseases": ROWS, "lists": LISTS}.items():
        db.execute(f"create table {name}_rows as {sql}")
        # position は一覧の並びにだけ使う
        columns = "* exclude (position)" if name == "diseases" else "*"
        db.execute(f"copy (select {columns} from {name}_rows) to '{out / f'{name}.parquet'}' (format parquet)")
        print(name, len(db.table(f"{name}_rows")))
    problems = {
        "患者数がない病気": "select disease_id from diseases except select disease_id from diseases_rows where total_patients > 0",
        "死亡数の最新の年が古い病気": "select disease_id from diseases_rows where disease_id in (select disease_id from causes) "
        "and death_year is distinct from (select max(year) from deaths_area)",
        "受療率の傷病名": "select rate from diseases where rate not in (select disease_name from rates)",
        "健診の階層": "select k.test_item || ' ' || value_class from classes k anti join checkups using (test_item, value_class)",
        "都道府県がそろわない数字": "select disease_id || ' ' || measure from measures where prefecture_code <> '00' "
        f"group by all having count(*) <> {PREFECTURES}",
        "死亡数と分類の合計が合わない病気": "select disease_id from diseases_rows where len(kinds) > 0 and death_year is not null "
        "and list_sum([k.deaths for k in kinds]) is distinct from deaths[-1].deaths",
    }
    found = {title: rows for title, sql in problems.items() if (rows := db.sql(sql).fetchall())}
    if found:
        raise SystemExit(f"統計と結び付かない病気があります: {found}")


if __name__ == "__main__":
    main()
