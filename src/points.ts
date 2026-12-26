// 座標から、その地点の属性 (用途地域・浸水・土砂災害・液状化・標高・傾斜と比高) を引いて応答の形にする (DESIGN.md)。
// 値は point_profile の、点を含む区域・メッシュの行をそのまま返し、ここでは計算しない。重なる浸水の区域から最も深いものを選ぶだけ
import { sourceOf } from "./attribution";
import { type Areas, openBoundaries, resolveAreas } from "./boundary";
import { coloOf } from "./colo";
import { elevationAt, terrainAt } from "./elevation";
import { mesh4Code } from "./mesh";
import type { ReadLog } from "./parquet";
import { EXTRA_HAZARDS } from "./point-options";
import { type IndexEnv, openPoint, type PointIndex } from "./search-index";
import { type Share, shareReads } from "./share";
import { type DataEnv, loadIndex, storeAt } from "./source";

export type PointEnv = DataEnv &
  IndexEnv & {
    /** elevation (国土地理院の標高タイル) の置き場 (「…/」) か目録 (「….json」)。src/source.ts */
    ELEVATION_SOURCE: string;
    /** 境界タイルの置き場 (R2 の queria-assets) */
    ASSETS: R2Bucket;
    /** ASSETS の boundaries/ に置いた境界タイルのファイル名。geocoder の逆引きと同じファイル */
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
  flood_duration: "nlftp.hazard.flood_duration_areas",
  flood_collapse: "nlftp.hazard.flood_collapse_areas",
  landslide: "nlftp.hazard.landslide_hazard_areas",
  liquefaction: "reinfolib.disaster.liquefaction_tendency_by_mesh_250m",
  elevation: "elevation.main.tiles",
  terrain: "elevation.main.tiles",
} as const;

type Hazard = "flood" | (typeof EXTRA_HAZARDS)[number];

const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const num = (v: unknown): number | null =>
  v === null || v === undefined ? null : typeof v === "bigint" ? Number(v) : (v as number);

/** 区域の層ごとの、収録している地域とその時点 (地域コード → as_of) */
type Coverage = Map<string, Map<string, string | null>>;

// 収録している地域の表は小さい (数千行) ので、丸ごと読んで、読み終えた最新のバージョンの分だけ覚える
let known: { version: string; coverage: Coverage } | undefined;

/** 同じ地域に 2 行あるとき (政令指定都市の区) は新しい方の時点 */
const later = (a: string | null | undefined, b: string | null) =>
  a === undefined || a === null ? b : b === null || a >= b ? a : b;

export const coverageOf = async ({ db, version }: PointIndex): Promise<Coverage> => {
  if (known?.version === version) return known.coverage;
  const coverage = (await db.coverage.all()).reduce<Coverage>((m, { layer, area_code, as_of }) => {
    const areas = m.get(layer) ?? new Map<string, string | null>();
    return m.set(layer, areas.set(area_code, later(areas.get(area_code), as_of)));
  }, new Map());
  known = { version, coverage };
  return coverage;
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
  flood_duration: null,
  flood_collapse: null,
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

/** 重なる区域を深い順に並べる。深さが同じ洪水は河川の名前の順 */
const byDepth = (rows: Row[]) =>
  [...rows].sort(
    (a, b) => deeper(a, b) || (text(a.river_name) ?? "").localeCompare(text(b.river_name) ?? ""),
  );

/** 深い順の区域から最も深いものを選ぶ。洪水は河川ごとの浸水深も深い順に返す */
const inundationOf = (hazard: Hazard, sorted: Row[]): Inundation | null => {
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

const durationOf = (r: Row) => ({
  duration_label: text(r.duration_label),
  duration_rank: num(r.duration_rank),
});

/** 浸水継続時間の長い順 (同じなら河川の名前の順) に並べ、最も長いものと河川ごとの最も長い 1 つを返す */
const durationsOf = (rows: Row[]) => {
  const sorted = [...rows].sort(
    (a, b) =>
      (num(b.duration_rank) ?? 0) - (num(a.duration_rank) ?? 0) ||
      (text(a.river_name) ?? "").localeCompare(text(b.river_name) ?? ""),
  );
  const rivers = sorted.filter(
    (r, i) => sorted.findIndex((s) => s.river_name === r.river_name) === i,
  );
  return sorted.length === 0
    ? null
    : {
        ...durationOf(sorted[0]),
        rivers: rivers.map((r) => ({ river_name: text(r.river_name), ...durationOf(r) })),
      };
};

/** 家屋倒壊等氾濫想定区域の、点を含む区域。区分・河川の名前の順で、同じ組は 1 つにする */
const collapseOf = (rows: Row[]) => {
  const zones = rows
    .map((r) => ({
      river_name: text(r.river_name),
      hazard_class: num(r.hazard_class),
      hazard_label: text(r.hazard_label),
    }))
    .sort(
      (a, b) =>
        (a.hazard_class ?? 0) - (b.hazard_class ?? 0) ||
        (a.river_name ?? "").localeCompare(b.river_name ?? ""),
    );
  const unique = zones.filter(
    (z, i) =>
      zones.findIndex((o) => o.river_name === z.river_name && o.hazard_class === z.hazard_class) ===
      i,
  );
  return unique.length === 0 ? null : { zones: unique };
};

export type PointProfile = Awaited<ReturnType<typeof findPoint>>;

/** 最初の有効な地点で両方の索引の取得を開始し、同じリクエストの全地点で共有する。標高のタイルと境界の読み取りも共有する */
export const pointSources = (env: PointEnv, log: ReadLog) => {
  const index = openPoint(env, log);
  const colo = coloOf(env);
  const tiles = shareReads<ArrayBuffer>();
  return {
    index,
    coverage: index.then(coverageOf),
    elevation: loadIndex(storeAt(env), env.ELEVATION_SOURCE, env.waitUntil),
    // 標高のアセットの名前は中身の sha256 なので、読んだ範囲を拠点に置ける
    shareTiles: ((key, read) =>
      tiles(key, () => colo(`elevation/${key}`, read))) satisfies Share<ArrayBuffer>,
    boundaries: openBoundaries(env.ASSETS, `boundaries/${env.BOUNDARY_TILES_FILE}`, log, colo),
  };
};

/** 点を含む区域と、点のメッシュの行を引く。指定されなかった種類は読まない */
const lookup = async (
  { db }: PointIndex,
  hazards: readonly Hazard[],
  include: ReadonlySet<string>,
  longitude: number,
  latitude: number,
) => {
  const at = { longitude, latitude };
  const [districts, zones, durations, collapses, landslides, liquefaction] = await Promise.all([
    db.use_district.at(at),
    Promise.all(hazards.map(async (h) => [h, byDepth(await db[h].at(at))] as const)),
    include.has("flood_duration") ? db.flood_duration.at(at) : undefined,
    include.has("flood_collapse") ? db.flood_collapse.at(at) : undefined,
    include.has("landslide") ? db.landslide.at(at) : undefined,
    include.has("liquefaction")
      ? db.liquefaction.byMesh(mesh4Code(longitude, latitude))
      : undefined,
  ]);
  return { districts, zones: new Map(zones), durations, collapses, landslides, liquefaction };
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
  const [{ version }, coverage, areas, elevation, terrain, found] = await Promise.all([
    sources.index,
    sources.coverage,
    resolveAreas(sources.boundaries, lng, lat),
    sources.elevation.then((i) => elevationAt(i, lng, lat, log, sources.shareTiles)),
    include.has("terrain")
      ? sources.elevation.then((i) => terrainAt(i, lng, lat, log, sources.shareTiles))
      : undefined,
    sources.index.then((index) => lookup(index, hazards, include, lng, lat)),
  ]);
  const { zones, durations, collapses, liquefaction } = found;
  const districts = [...found.districts].sort(
    (a, b) => (a.use_district_code ?? 0) - (b.use_district_code ?? 0),
  );
  const landslides =
    found.landslides &&
    [...found.landslides].sort(
      (a, b) =>
        a.phenomenon_code - b.phenomenon_code ||
        a.zone_code - b.zone_code ||
        (a.zone_name ?? "").localeCompare(b.zone_name ?? ""),
    );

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
    inundation: {
      ...Object.fromEntries(
        hazards.map((h) => {
          const sorted = zones.get(h) ?? [];
          return [h, item(h, inundationOf(h, sorted), sorted[0]?.as_of)];
        }),
      ),
      ...(durations && {
        flood_duration: item("flood_duration", durationsOf(durations), durations[0]?.as_of),
      }),
    },
    ...(collapses && {
      flood_collapse: item("flood_collapse", collapseOf(collapses), collapses[0]?.as_of),
    }),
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
    ...(terrain && { terrain: { ...terrain, as_of: null, source: SOURCES.terrain } }),
    source: sourceOf("queria/point_profile", version),
  };
};
