// タイルの PNG (256 × 256、8 ビットの RGB) から 1 画素の色を読み、標高か、傾斜と比高に戻す

export const TILE_SIZE = 256;
const NO_DATA = 1 << 23;

export type Rgb = readonly [number, number, number];

const inflate = async (data: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(
    await new Response(
      new Blob([new Uint8Array(data)]).stream().pipeThrough(new DecompressionStream("deflate")),
    ).arrayBuffer(),
  );

/** PNG の行ごとのフィルターを戻す */
const unfilter = (raw: Uint8Array, width: number, height: number, bpp: number): Uint8Array => {
  const stride = width * bpp;
  const out = new Uint8Array(stride * height);
  for (let r = 0; r < height; r++) {
    const type = raw[r * (stride + 1)];
    const src = r * (stride + 1) + 1;
    const dst = r * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[dst + i - bpp] : 0;
      const b = r > 0 ? out[dst - stride + i] : 0;
      const c = i >= bpp && r > 0 ? out[dst - stride + i - bpp] : 0;
      const paeth = () => {
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      };
      const p = [0, a, b, (a + b) >> 1][type] ?? (type === 4 ? paeth() : NaN);
      if (Number.isNaN(p)) throw new Error(`unknown PNG filter ${type}`);
      out[dst + i] = (raw[src + i] + p) & 0xff;
    }
  }
  return out;
};

/** 1 タイルの、左から x 番目・上から y 番目の画素の色 */
export const pixelRgb = async (png: Uint8Array, x: number, y: number): Promise<Rgb> => {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (view.getUint32(0) !== 0x89504e47) throw new Error("not a PNG");
  const idat: Uint8Array[] = [];
  let width = 0;
  let height = 0;
  for (let i = 8; i < png.length;) {
    const n = view.getUint32(i);
    const kind = String.fromCharCode(...png.subarray(i + 4, i + 8));
    if (kind === "IHDR") {
      width = view.getUint32(i + 8);
      height = view.getUint32(i + 12);
      const [depth, color, , , interlace] = png.subarray(i + 16, i + 21);
      if (depth !== 8 || color !== 2 || interlace !== 0)
        throw new Error("expected an 8-bit RGB PNG without interlace");
    } else if (kind === "IDAT") idat.push(png.subarray(i + 8, i + 8 + n));
    i += 12 + n;
  }
  const joined = new Uint8Array(idat.reduce((s, d) => s + d.length, 0));
  idat.reduce((at, d) => (joined.set(d, at), at + d.length), 0);
  const rgb = unfilter(await inflate(joined), width, height, 3);
  const at = 3 * (y * width + x);
  return [rgb[at], rgb[at + 1], rgb[at + 2]];
};

const round = (v: number, digits: number) => Number(v.toFixed(digits));

/**
 * 国土地理院の標高タイルの色を標高 (m) に戻す。データの無い画素は null。
 * 値 x = R·2^16 + G·2^8 + B。x < 2^23 なら 0.01x m、x = 2^23 はデータなし、x > 2^23 なら 0.01(x − 2^24) m
 */
export const elevationOf = ([r, g, b]: Rgb) => {
  const x = (r << 16) | (g << 8) | b;
  return x === NO_DATA ? null : { elevation: round((x < NO_DATA ? x : x - (1 << 24)) * 0.01, 2) };
};

/**
 * 地形タイル (queria-io/elevation の docs/spec.md の Terrain tiles, version 1) の色を、傾斜 (度) と比高 (m) に戻す。
 * データの無い画素 (255, 0, 0) は null
 */
export const terrainOf = ([r, g, b]: Rgb) =>
  r === 255
    ? null
    : { slope: r * 0.5, relative_height: round(((g << 8) + b - (1 << 15)) * 0.1, 1) };
