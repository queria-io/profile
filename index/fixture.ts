// test/fixture/ の Parquet から、本番と同じ設定 (index/) でテストの索引を test/index/ に作る
import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const ROOT = join(import.meta.dirname, "..");
const INDEX_DIR = join(ROOT, "test/index");
const env = {
  ...process.env,
  FIXTURE_DIR: join(ROOT, "test/fixture"),
  FIXTURE_INDEX_DIR: INDEX_DIR,
};

export default async () => {
  await rm(INDEX_DIR, { recursive: true, force: true });
  await Promise.all(
    ["area", "similar", "similar_world", "company", "us", "point", "crop"].map((name) =>
      promisify(execFile)(
        process.execPath,
        [join(ROOT, "node_modules/static-db-builder/dist/cli/main.js"), "deploy"],
        {
          cwd: join(ROOT, "index", name),
          env,
        },
      ),
    ),
  );
};
