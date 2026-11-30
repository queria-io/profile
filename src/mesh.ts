// 標準地域メッシュ (JIS X 0410) のコード。データセットの macros/mesh.sql と同じ式にする (片方だけ変えない)

/** 1km メッシュ (3 次メッシュ) の行と列の通し番号。緯度 30 秒・経度 45 秒ごと */
const rowOf = (lat: number) => Math.floor(lat * 120);
const columnOf = (lng: number) => Math.floor((lng - 100) * 80);

const pad2 = (n: number) => String(n).padStart(2, "0");

/** 通し番号から 8 桁の 3 次メッシュコード */
const mesh3Of = (i: number, j: number): string =>
  `${pad2(Math.floor(i / 80))}${pad2(Math.floor(j / 80))}` +
  `${Math.floor((i % 80) / 10)}${Math.floor((j % 80) / 10)}${i % 10}${j % 10}`;

/** 点の入る 3 次メッシュ (1km) のコード */
export const mesh3Code = (lng: number, lat: number): string => mesh3Of(rowOf(lat), columnOf(lng));

/** 点の入る 250m メッシュ (3 次メッシュの 2 分の 1 の 4 分の 1) の 10 桁のコード */
export const mesh4Code = (lng: number, lat: number): string => {
  const i = Math.floor(lat * 480);
  const j = Math.floor((lng - 100) * 320);
  const half = (Math.floor(i / 2) % 2) * 2 + (Math.floor(j / 2) % 2) + 1;
  const quarter = (i % 2) * 2 + (j % 2) + 1;
  return `${mesh3Of(Math.floor(i / 4), Math.floor(j / 4))}${half}${quarter}`;
};
