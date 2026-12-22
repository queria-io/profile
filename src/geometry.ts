// 点が多角形に入るかの判定。queria-io/geocoder の逆引き (worker/src/lookup.ts の contains) と同じ偶奇規則で、
// 穴も飛び地も、全部の輪を通して数えれば正しく出る

type Position = number[];
type Ring = Position[];

/** hyparquet が GEOMETRY の列を読んだ値 (GeoJSON の geometry) */
export type Geometry =
  | { type: "Polygon"; coordinates: Ring[] }
  | { type: "MultiPolygon"; coordinates: Ring[][] }
  | { type: "GeometryCollection"; geometries: Geometry[] }
  | { type: string };

const crossings = (ring: Ring, x: number, y: number): number =>
  ring.reduce((count, a, i) => {
    const b = ring[(i + 1) % ring.length];
    const straddles = a[1] > y !== b[1] > y;
    return straddles && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0] ? count + 1 : count;
  }, 0);

const inPolygon = (rings: Ring[], x: number, y: number): boolean =>
  rings.reduce((sum, ring) => sum + crossings(ring, x, y), 0) % 2 === 1;

/** 経度 x・緯度 y の点が geometry の面に入るか。面でない geometry は入らないとする */
export const contains = (geometry: Geometry | null | undefined, x: number, y: number): boolean => {
  if (!geometry) return false;
  if (geometry.type === "Polygon" && "coordinates" in geometry) {
    return inPolygon(geometry.coordinates as Ring[], x, y);
  }
  if (geometry.type === "MultiPolygon" && "coordinates" in geometry) {
    return (geometry.coordinates as Ring[][]).some((rings) => inPolygon(rings, x, y));
  }
  if (geometry.type === "GeometryCollection" && "geometries" in geometry) {
    return geometry.geometries.some((g) => contains(g, x, y));
  }
  return false;
};
