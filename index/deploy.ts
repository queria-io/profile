// 索引を作り直して R2 に置く: node index/deploy.ts <area|similar|company|company_page|us|point>
// 使っている索引がデータセットの最新のバージョンなら何もしない
import { execFileSync } from "node:child_process";
import { join } from "node:path";

import { host } from "./shared.ts";

const DATASETS = {
  area: "area_profile",
  similar: "area_profile",
  company: "company_profile",
  company_page: "company_profile",
  us: "us_filings",
  point: "point_profile",
};

const isIndex = (name: string): name is keyof typeof DATASETS => Object.hasOwn(DATASETS, name);

const name = process.argv[2] ?? "";
if (!isIndex(name))
  throw new Error(`Usage: node index/deploy.ts ${Object.keys(DATASETS).join("|")}`);

const { search } = await import(`../src/index-${name}.generated.ts`);

const mainVersion = async () => {
  const url = `https://data.queria.io/datasets/queria/${DATASETS[name]}/refs/heads/main`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return (await response.text()).trim();
};

const [latest, current] = await Promise.all([
  mainVersion(),
  host(name).storage?.().read(`current/${search.destination.pin.current}.json`),
]);

const sdb = (...args: string[]) =>
  execFileSync(join(import.meta.dirname, "../node_modules/.bin/sdb"), args, {
    cwd: join(import.meta.dirname, name),
    stdio: "inherit",
  });

if (
  current &&
  JSON.parse(new TextDecoder().decode(current.data)).versions[0].sourceVersion === latest
) {
  console.log(`${name} is up to date`);
} else {
  sdb("deploy");
  // 切り替えに失敗したときに戻せるよう、前の 1 つを残す
  sdb("versions", "prune", "--keep", "2");
}
