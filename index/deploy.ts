// 索引を作り直して R2 に置く: node index/deploy.ts <area|similar|similar_world|company|company_page|company_screener|company_data|company_trends|crop|crop_world|disease|fishery_world|fishery_forestry|policy|facility_page|housing|us|wikidata|point>
// 使っている索引がデータセットの最新のバージョンなら何もしない。
// tables.py があるもの (company_data・company_trends・crop・disease・fishery_forestry・policy・facility_page・housing) は多くの表から作るので、毎回作り直す (元の表は TABLES_DIR にある)
import { execFileSync } from "node:child_process";
import { join } from "node:path";

import { host } from "./shared.ts";

const DATASETS = {
  area: "area_profile",
  similar: "area_profile",
  similar_world: "world_area_profile",
  company: "company_profile",
  company_page: "company_profile",
  company_screener: "company_profile",
  crop_world: "fao",
  fishery_world: "fao",
  us: "us_filings",
  wikidata: "wikidata",
  point: "point_profile",
};

const FROM_TABLES = [
  "company_data",
  "company_trends",
  "crop",
  "disease",
  "fishery_forestry",
  "policy",
  "facility_page",
  "housing",
];

const isIndex = (name: string): name is keyof typeof DATASETS => Object.hasOwn(DATASETS, name);

const name = process.argv[2] ?? "";
if (!isIndex(name) && !FROM_TABLES.includes(name))
  throw new Error(
    `Usage: node index/deploy.ts ${[...Object.keys(DATASETS), ...FROM_TABLES].join("|")}`,
  );

const { search } = await import(`../src/index-${name}.generated.ts`);

const mainVersion = async (dataset: string) => {
  const url = `https://data.queria.io/datasets/queria/${dataset}/refs/heads/main`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return (await response.text()).trim();
};

const isUpToDate = async (dataset: string) => {
  const [latest, current] = await Promise.all([
    mainVersion(dataset),
    host(name).storage?.().read(`current/${search.destination.pin.current}.json`),
  ]);
  return (
    !!current &&
    JSON.parse(new TextDecoder().decode(current.data)).versions[0].sourceVersion === latest
  );
};

const sdb = (...args: string[]) =>
  execFileSync(join(import.meta.dirname, "../node_modules/.bin/sdb"), args, {
    cwd: join(import.meta.dirname, name),
    stdio: "inherit",
  });

if (isIndex(name) && (await isUpToDate(DATASETS[name]))) {
  console.log(`${name} is up to date`);
} else {
  sdb("deploy");
  // 切り替えに失敗したときに戻せるよう、前の 1 つを残す
  sdb("versions", "prune", "--keep", "2");
}
