// 座標から、その地点の属性 (用途地域・浸水・土砂災害・液状化) を引いて応答の形にする (DESIGN.md)。
// 値は point_profile の、点を含む区域・メッシュの行をそのまま返し、ここでは計算しない。重なる浸水の区域から最も深いものを選ぶだけ
import { type Areas, resolveAreas } from "./boundary";
import { contains, type Geometry } from "./geometry";
import { mesh3Code, mesh4Code } from "./mesh";
import { findRows, type ReadLog, readWhole } from "./parquet";
import { type FileRef, filesOf, type Index, loadIndex, partitionFiles } from "./source";

export type PointEnv = {
  DATA: R2Bucket;
  /** point_profile の FDL のリポジトリ (「…/」) か目録 (「….json」)。src/source.ts */
  POINT_PROFILE_SOURCE: string;
  /** 境界タイルの置き場 (R2 の queria-assets)。geocoder の逆引きと同じファイル */
  BOUNDARIES: R2Bucket;
  /** boundaries/ に置いた境界タイルのファイル名 */
  BOUNDARY_TILES_FILE: string;
};

type Row = Record<string, unknown>;

/**
 * 1 つの項目。covered は区域のデータを収録している地域か (true)、収録していない地域か (false)、
 * 判定できないか (null)。value が null で covered が true なら区域の外、false なら分からない
 */
export type Item<T> = { value: T; covered: boolean | null; as_of: string | null; source: string };

const SOURCES = {
  use_district: "reinfolib.urban_planning.mart_use_districts",
  flood: "nlftp.hazard.flood_inundation",
  pluvial_flood: "nlftp.hazard.pluvial_flood_inundation",
  storm_surge: "nlftp.hazard.storm_surge_inundation",
  tsunami: "nlftp.hazard.tsunami_inundation",
  landslide: "nlftp.hazard.landslide_hazard_area",
  liquefaction: "reinfolib.disaster.mart_liquefaction_tendency",
} as const;

const HAZARDS = ["flood", "pluvial_flood", "storm_surge", "tsunami"] as const;
type Hazard = (typeof HAZARDS)[number];

const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const num = (v: unknown): number | null =>
  v === null || v === undefined ? null : typeof v === "bigint" ? Number(v) : (v as number);

/** 表 table のうち、1 次メッシュのファイルから、列 column が keys のどれかの行 */
const rowsOf = async (
  bucket: R2Bucket,
  index: Index,
  table: string,
  column: string,
  keys: readonly string[],
  columns: string[],
  log: ReadLog,
): Promise<Row[]> => {
  const byFile = keys.reduce((m, key) => {
    for (const ref of partitionFiles(index, `main.${table}`, "mesh1_code", key.slice(0, 4))) {
      m.set(ref, [...(m.get(ref) ?? []), key]);
    }
    return m;
  }, new Map<FileRef, string[]>());
  const rows = await Promise.all(
    [...byFile].map(([ref, ks]) =>
      findRows<Row>(bucket, ref, column, ks, [...new Set([column, ...columns])], log),
    ),
  );
  return rows.flat();
};

/** 点を含む行。区域の表はどれも 3 次メッシュで切り分けてあるので、点のメッシュの行だけを見る */
const containing = async (
  bucket: R2Bucket,
  index: Index,
  table: string,
  columns: string[],
  lng: number,
  lat: number,
  log: ReadLog,
): Promise<Row[]> =>
  (
    await rowsOf(
      bucket,
      index,
      table,
      "mesh_code",
      [mesh3Code(lng, lat)],
      [...columns, "geometry"],
      log,
    )
  ).filter((r) => contains(r.geometry as Geometry, lng, lat));

// 収録している地域の表は小さい (数千行) ので、丸ごと読んで最新のバージョンの分だけ覚える
const coverages = new Map<string, Promise<Map<string, Set<string>>>>();

const coverageOf = (bucket: R2Bucket, index: Index, log: ReadLog) => {
  const ref = filesOf(index, "main.coverage")[0];
  if (!ref) return Promise.resolve(new Map<string, Set<string>>());
  const hit = coverages.get(ref.key);
  if (hit) return hit;
  const loaded = readWhole<Row>(bucket, ref.key, log).then((rows) =>
    (rows ?? []).reduce((m, r) => {
      const layer = String(r.layer);
      return m.set(layer, (m.get(layer) ?? new Set<string>()).add(String(r.area_code)));
    }, new Map<string, Set<string>>()),
  );
  // 読むのは main が指すバージョンだけなので、前のバージョンの分は捨てる
  coverages.clear();
  coverages.set(ref.key, loaded);
  loaded.catch(() => coverages.delete(ref.key));
  return loaded;
};

/** 区域の層ごとに、収録を市区町村で数えるか都道府県で数えるか */
const COVERAGE_BY: Record<string, "city_code" | "prefecture_code" | null> = {
  use_district: "city_code",
  pluvial_flood: "city_code",
  storm_surge: "prefecture_code",
  tsunami: "prefecture_code",
  landslide: "prefecture_code",
  // 洪水は河川ごとに作られていて、地域で収録を数えられない
  flood: null,
};

const isCovered = (
  coverage: Map<string, Set<string>>,
  layer: string,
  areas: Areas,
  found: boolean,
): boolean | null => {
  if (found) return true;
  const by = COVERAGE_BY[layer];
  if (!by) return null;
  const code = areas[by];
  return code === null ? false : (coverage.get(layer)?.has(code) ?? false);
};

/** 浸水深の下限 (無い区分は 0) の大きい順。同じなら上限 (無い区分は上限なし) の大きい順 */
const deeper = (a: Row, b: Row) =>
  (num(b.depth_min_m) ?? 0) - (num(a.depth_min_m) ?? 0) ||
  (num(b.depth_max_m) ?? Infinity) - (num(a.depth_max_m) ?? Infinity);

const depthOf = (r: Row) => ({
  depth_label: text(r.depth_label),
  depth_min_m: num(r.depth_min_m),
  depth_max_m: num(r.depth_max_m),
});

export type Depth = ReturnType<typeof depthOf>;
export type Inundation = Depth & { rivers?: ({ river_name: string | null } & Depth)[] };

/** 重なる区域から最も深いものを選ぶ。洪水は河川ごとの浸水深も深い順に返す */
const inundationOf = (hazard: Hazard, rows: Row[]): Inundation | null => {
  const sorted = rows.filter((r) => r.hazard === hazard).sort(deeper);
  if (sorted.length === 0) return null;
  if (hazard !== "flood") return depthOf(sorted[0]);
  // 河川ごとに最も深い 1 つ (sorted は深い順なので、最初に出た河川の行)
  const rivers = sorted.filter(
    (r, i) => sorted.findIndex((s) => s.river_name === r.river_name) === i,
  );
  return {
    ...depthOf(sorted[0]),
    rivers: rivers.map((r) => ({ river_name: text(r.river_name), ...depthOf(r) })),
  };
};

export type PointProfile = Awaited<ReturnType<typeof findPoint>>;

/** 1 地点の属性 */
export const findPoint = async (env: PointEnv, lng: number, lat: number, log: ReadLog) => {
  const bucket = env.DATA;
  const [index, areas] = await Promise.all([
    loadIndex(bucket, env.POINT_PROFILE_SOURCE),
    resolveAreas(env.BOUNDARIES, `boundaries/${env.BOUNDARY_TILES_FILE}`, lng, lat, log),
  ]);
  const [coverage, districts, zones, landslides, liquefaction] = await Promise.all([
    coverageOf(bucket, index, log),
    containing(
      bucket,
      index,
      "use_district",
      ["use_district_code", "use_district", "floor_area_ratio", "building_coverage_ratio", "as_of"],
      lng,
      lat,
      log,
    ),
    containing(
      bucket,
      index,
      "inundation",
      ["hazard", "river_name", "depth_label", "depth_min_m", "depth_max_m", "as_of"],
      lng,
      lat,
      log,
    ),
    containing(
      bucket,
      index,
      "landslide",
      ["phenomenon", "zone_type", "is_designated", "zone_name", "as_of"],
      lng,
      lat,
      log,
    ),
    rowsOf(
      bucket,
      index,
      "liquefaction",
      "mesh_code",
      [mesh4Code(lng, lat)],
      ["landform", "liquefaction_level", "liquefaction_note"],
      log,
    ),
  ]);

  // 用途地域は重ならない。境界の上の点などで 2 つ当たったときは並びの先頭 (コードの小さい方)
  const district = districts[0];
  const liquefactionRow = liquefaction[0];
  const item = <T>(layer: keyof typeof SOURCES, value: T, as_of: unknown): Item<T> => ({
    value,
    covered: isCovered(
      coverage,
      layer,
      areas,
      value !== null && !(Array.isArray(value) && value.length === 0),
    ),
    as_of: text(as_of),
    source: SOURCES[layer],
  });
  const deepest = (hazard: Hazard) => zones.filter((r) => r.hazard === hazard).sort(deeper)[0];

  return {
    point: { lat, lng },
    use_district: item(
      "use_district",
      district
        ? {
            use_district: text(district.use_district),
            use_district_code: num(district.use_district_code),
            floor_area_ratio: num(district.floor_area_ratio),
            building_coverage_ratio: num(district.building_coverage_ratio),
          }
        : null,
      district?.as_of,
    ),
    inundation: Object.fromEntries(
      HAZARDS.map((h) => [h, item(h, inundationOf(h, zones), deepest(h)?.as_of)]),
    ) as Record<Hazard, Item<Inundation | null>>,
    landslide: item(
      "landslide",
      landslides.map((r) => ({
        phenomenon: text(r.phenomenon),
        zone_type: text(r.zone_type),
        is_designated: r.is_designated === null ? null : Boolean(r.is_designated),
        zone_name: text(r.zone_name),
      })),
      landslides[0]?.as_of,
    ),
    liquefaction: {
      value: liquefactionRow
        ? {
            mesh_code: text(liquefactionRow.mesh_code),
            landform: text(liquefactionRow.landform),
            liquefaction_level: num(liquefactionRow.liquefaction_level),
            liquefaction_note: text(liquefactionRow.liquefaction_note),
          }
        : null,
      // 全国の 250m メッシュを収録している。行が無いのは評価していない場所 (海など)
      covered: liquefactionRow !== undefined,
      as_of: null,
      source: SOURCES.liquefaction,
    },
    dataset: { name: "queria/point_profile", version: index.version },
  };
};
