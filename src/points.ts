// 座標から、その地点の属性 (用途地域・浸水・土砂災害・液状化・標高) を引いて応答の形にする (DESIGN.md)。
// 値は point_profile の、点を含む区域・メッシュの行をそのまま返し、ここでは計算しない。重なる浸水の区域から最も深いものを選ぶだけ
import { sourceOf } from "./attribution";
import { type Areas, resolveAreas } from "./boundary";
import { elevationAt } from "./elevation";
import { contains, type Geometry } from "./geometry";
import { mesh3Code, mesh4Code } from "./mesh";
import { findRows, type ReadLog, readAll } from "./parquet";
import { EXTRA_HAZARDS } from "./point-options";
import {
  type DataEnv,
  type FileRef,
  filesOf,
  type Index,
  loadIndex,
  partitionFiles,
  storeAt,
} from "./source";

export type PointEnv = DataEnv & {
  /** point_profile の置き場 (DATA_URL か DATA の下の FDL のリポジトリ「…/」) か目録 (「….json」)。src/source.ts */
  POINT_PROFILE_SOURCE: string;
  /** elevation (国土地理院の標高タイル) の置き場。POINT_PROFILE_SOURCE と同じ形 */
  ELEVATION_SOURCE: string;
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
  use_district: "reinfolib.urban_planning.use_districts",
  flood: "nlftp.hazard.flood_inundation_areas",
  pluvial_flood: "nlftp.hazard.pluvial_flood_inundation_areas",
  storm_surge: "nlftp.hazard.storm_surge_inundation_areas",
  tsunami: "nlftp.hazard.tsunami_inundation_areas",
  landslide: "nlftp.hazard.landslide_hazard_areas",
  liquefaction: "reinfolib.disaster.liquefaction_tendency_by_mesh_250m",
  elevation: "elevation.main.tiles",
} as const;

type Hazard = "flood" | (typeof EXTRA_HAZARDS)[number];

const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const num = (v: unknown): number | null =>
  v === null || v === undefined ? null : typeof v === "bigint" ? Number(v) : (v as number);

/** 表 table のうち、1 次メッシュのファイルから、列 column が keys のどれかの行 */
const rowsOf = async (
  index: Index,
  table: string,
  column: string,
  keys: readonly string[],
  columns: string[],
  log: ReadLog,
  hazards?: readonly Hazard[],
): Promise<Row[]> => {
  const byFile = keys.reduce((m, key) => {
    for (const ref of partitionFiles(index, `main.${table}`, "mesh1_code", key.slice(0, 4))) {
      // 分割前のファイルは洪水を含む。分割済みなら必要な種類だけを開く。
      if (
        hazards &&
        ref.key.includes("/hazard=") &&
        !hazards.some((h) => ref.key.includes(`/hazard=${h}/`))
      )
        continue;
      m.set(ref, [...(m.get(ref) ?? []), key]);
    }
    return m;
  }, new Map<FileRef, string[]>());
  const rows = await Promise.all(
    [...byFile].map(([ref, ks]) =>
      findRows<Row>(index, ref, column, ks, [...new Set([column, ...columns])], log),
    ),
  );
  return rows.flat();
};

/** 点を含む行。区域の表はどれも 3 次メッシュで切り分けてあるので、点のメッシュの行だけを見る */
const containing = async (
  index: Index,
  table: string,
  columns: string[],
  lng: number,
  lat: number,
  log: ReadLog,
  hazards?: readonly Hazard[],
): Promise<Row[]> =>
  (
    await rowsOf(
      index,
      table,
      "mesh_code",
      [mesh3Code(lng, lat)],
      [...columns, "geometry"],
      log,
      hazards,
    )
  ).filter(
    (r) =>
      (!hazards || hazards.some((h) => h === r.hazard)) &&
      contains(r.geometry as Geometry, lng, lat),
  );

/** 区域の層ごとの、収録している地域とその時点 (地域コード → as_of) */
type Coverage = Map<string, Map<string, string | null>>;

// 収録している地域の表は小さい (数千行) ので、丸ごと読んで最新のバージョンの分だけ覚える
const coverages = new Map<string, Promise<Coverage>>();

/** 同じ地域に 2 行あるとき (政令指定都市の区) は新しい方の時点 */
const later = (a: string | null | undefined, b: string | null) =>
  a === undefined || a === null ? b : b === null || a >= b ? a : b;

const coverageOf = (index: Index, log: ReadLog) => {
  const ref = filesOf(index, "main.coverage")[0];
  if (!ref) return Promise.resolve<Coverage>(new Map());
  const hit = coverages.get(ref.key);
  if (hit) return hit;
  const loaded = readAll<Row>(index, ref, log).then((rows) =>
    rows.reduce<Coverage>((m, r) => {
      const areas = m.get(String(r.layer)) ?? new Map<string, string | null>();
      const code = String(r.area_code);
      return m.set(String(r.layer), areas.set(code, later(areas.get(code), text(r.as_of))));
    }, new Map()),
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

/**
 * 区域の外の点の収録と時点。収録している地域なら covered は true で、as_of はその地域のデータの時点。
 * 収録していない地域なら false、地域で収録を数えられない層 (洪水) なら null で、どちらも as_of は null
 */
const coverageAt = (
  coverage: Coverage,
  layer: string,
  areas: Areas,
): { covered: boolean | null; as_of: string | null } => {
  const by = COVERAGE_BY[layer];
  if (!by) return { covered: null, as_of: null };
  const code = areas[by];
  const listed = code === null ? undefined : coverage.get(layer)?.get(code);
  return listed === undefined ? { covered: false, as_of: null } : { covered: true, as_of: listed };
};

/** 浸水深の下限 (無い区分は 0) の大きい順。同じなら上限 (無い区分は上限なし) の大きい順 */
const deeper = (a: Row, b: Row) =>
  (num(b.depth_min_m) ?? 0) - (num(a.depth_min_m) ?? 0) ||
  (num(b.depth_max_m) ?? Infinity) - (num(a.depth_max_m) ?? Infinity);

const depthOf = (r: Row) => ({
  depth_label: text(r.depth_label),
  depth_min: num(r.depth_min_m),
  depth_max: num(r.depth_max_m),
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

/** 最初の有効な地点で両方の索引の取得を開始し、同じリクエストの全地点で共有する。 */
export const pointSources = (env: PointEnv) => {
  const at = storeAt(env);
  return {
    index: loadIndex(at, env.POINT_PROFILE_SOURCE, env.waitUntil),
    elevation: loadIndex(at, env.ELEVATION_SOURCE, env.waitUntil),
    boundaries: env.BOUNDARIES,
    boundaryKey: `boundaries/${env.BOUNDARY_TILES_FILE}`,
  };
};

/** 1 地点の属性 */
export const findPoint = async (
  sources: ReturnType<typeof pointSources>,
  lng: number,
  lat: number,
  log: ReadLog,
  include: ReadonlySet<string>,
) => {
  const hazards: Hazard[] = ["flood", ...EXTRA_HAZARDS.filter((h) => include.has(h))];
  const [index, areas, elevation] = await Promise.all([
    sources.index,
    resolveAreas(sources.boundaries, sources.boundaryKey, lng, lat, log),
    sources.elevation.then((i) => elevationAt(i, lng, lat, log)),
  ]);
  const [coverage, districts, zones, landslides, liquefaction] = await Promise.all([
    coverageOf(index, log),
    containing(
      index,
      "use_district",
      ["use_district_code", "use_district", "floor_area_ratio", "building_coverage_ratio", "as_of"],
      lng,
      lat,
      log,
    ),
    containing(
      index,
      "inundation",
      ["hazard", "river_name", "depth_label", "depth_min_m", "depth_max_m", "as_of"],
      lng,
      lat,
      log,
      hazards,
    ),
    include.has("landslide")
      ? containing(
          index,
          "landslide",
          ["phenomenon", "zone_type", "is_designated", "zone_name", "as_of"],
          lng,
          lat,
          log,
        )
      : undefined,
    include.has("liquefaction")
      ? rowsOf(
          index,
          "liquefaction",
          "mesh_code",
          [mesh4Code(lng, lat)],
          ["landform", "liquefaction_level", "liquefaction_note"],
          log,
        )
      : undefined,
  ]);

  // 用途地域は重ならない。境界の上の点などで 2 つ当たったときは並びの先頭 (コードの小さい方)
  const district = districts[0];
  const liquefactionRow = liquefaction?.[0];
  // 点を含む行があれば、covered は true で as_of はその行の時点。無ければ収録している地域の表で決める
  const item = <T>(layer: keyof typeof SOURCES, value: T, as_of: unknown): Item<T> => ({
    value,
    ...(value !== null
      ? { covered: true, as_of: text(as_of) }
      : coverageAt(coverage, layer, areas)),
    source: SOURCES[layer],
  });
  const deepest = (hazard: Hazard) => zones.filter((r) => r.hazard === hazard).sort(deeper)[0];

  return {
    point: { latitude: lat, longitude: lng },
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
      hazards.map((h) => [h, item(h, inundationOf(h, zones), deepest(h)?.as_of)]),
    ),
    ...(landslides && {
      landslide: item(
        "landslide",
        landslides.length
          ? landslides.map((r) => ({
              phenomenon: text(r.phenomenon),
              zone_type: text(r.zone_type),
              is_designated: r.is_designated === null ? null : Boolean(r.is_designated),
              zone_name: text(r.zone_name),
            }))
          : null,
        landslides[0]?.as_of,
      ),
    }),
    ...(liquefaction && {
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
        // 元のテーブルに時点の列が無く、説明にも作成の時点が書かれていない (DESIGN.md)
        as_of: null,
        source: SOURCES.liquefaction,
      },
    }),
    elevation: {
      ...elevation,
      // 国土地理院の DEM10B は測量の時点が地域ごとに違い、タイルに時点が無い
      as_of: null,
      source: SOURCES.elevation,
    },
    source: sourceOf("queria/point_profile", index.version),
  };
};
