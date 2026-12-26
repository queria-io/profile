// まだ R2 に無い形の索引の名前を JSON の配列で出す: node index/missing.ts [--check | --all]
// 形は src/index-<名前>.generated.ts の pin.current。--check は、1 つでもあれば失敗する。--all は索引の名前をすべて出す。
// 公開の URL を読むだけで、書き込まない
import { readdirSync } from "node:fs";

// metrics は deploy.ts でなく .github/workflows/metrics.yml が置く。Worker は読まない
const names = readdirSync(import.meta.dirname, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name !== "metrics")
  .map((entry) => entry.name);

const isMissing = async (name: string) => {
  const { search } = await import(`../src/index-${name}.generated.ts`);
  const url = `https://profile-index.queria.io/${name}/current/${search.destination.pin.current}.json`;
  const { ok, status } = await fetch(url, { method: "HEAD" });
  if (!ok && status !== 404) throw new Error(`${status} ${url}`);
  return !ok;
};

const found = process.argv.includes("--all")
  ? names.map(() => true)
  : await Promise.all(names.map(isMissing));
const missing = names.filter((_, i) => found[i]);
console.log(JSON.stringify(missing));

if (process.argv.includes("--check") && missing.length > 0) {
  console.error(
    "新しい形の索引がまだ R2 にありません。このブランチで Index を手動で実行し、終わったらこのジョブをやり直してください",
  );
  process.exitCode = 1;
}
