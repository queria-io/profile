// 索引を作り直して R2 に置く: node index/deploy.ts <area|company|us|point>
// 使っている索引がデータセットの最新のバージョンなら何もしない
import { execFileSync } from "node:child_process";
import { join } from "node:path";

import { INDEX_ROOT } from "../src/columns.ts";

const DATASETS = {
  area: "area_profile",
  company: "company_profile",
  us: "us_filings",
  point: "point_profile",
};

const isIndex = (name: string): name is keyof typeof DATASETS => Object.hasOwn(DATASETS, name);

const name = process.argv[2] ?? "";
if (!isIndex(name))
  throw new Error(`Usage: node index/deploy.ts ${Object.keys(DATASETS).join("|")}`);

const { search } = await import(`../src/index-${name}.generated.ts`);

const text = async (url: string) => {
  const response = await fetch(url);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.text();
};

const [latest, current] = await Promise.all([
  text(`https://data.queria.io/datasets/queria/${DATASETS[name]}/refs/heads/main`),
  text(
    `https://assets.queria.io/${INDEX_ROOT}${name}/current/${search.destination.pin.current}.json`,
  ),
]);

const sdb = (...args: string[]) =>
  execFileSync(join(import.meta.dirname, "../node_modules/.bin/sdb"), args, {
    cwd: join(import.meta.dirname, name),
    stdio: "inherit",
  });

if (current && JSON.parse(current).versions[0].version === latest?.trim()) {
  console.log(`${name} is up to date`);
} else {
  sdb("deploy");
  // 切り替えに失敗したときに戻せるよう、前の 1 つを残す
  sdb("versions", "prune", "--keep", "2");
}
