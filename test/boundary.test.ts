import { PbfWriter } from "pbf";
import { describe, expect, it } from "vitest";

import { resolveAreas } from "../src/boundary";

type Square = { code: string; from: number; to: number };

/** 正方形の区画だけを載せたベクトルタイル (MVT)。from と to はタイルの中の位置 (0〜4096) */
const tileOf = (layer: string, areas: readonly Square[]) => {
  const pbf = new PbfWriter();
  const zigzag = (n: number) => (n << 1) ^ (n >> 31);
  pbf.writeMessage(
    3,
    (_, p) => {
      p.writeVarintField(15, 2);
      p.writeStringField(1, layer);
      areas.forEach(({ from, to }, i) => {
        const d = to - from;
        p.writeMessage(
          2,
          (_f, f) => {
            f.writePackedVarint(2, [0, i]);
            f.writeVarintField(3, 3);
            // MoveTo 1 点、LineTo 3 点、ClosePath
            f.writePackedVarint(
              4,
              [9, from, from, 26, d, 0, 0, d, -d, 0]
                .map((n, k) => (k === 0 || k === 3 ? n : zigzag(n)))
                .concat(15),
            );
          },
          null,
        );
      });
      p.writeStringField(3, "code");
      for (const { code } of areas) p.writeMessage(4, (c, v) => v.writeStringField(1, c), code);
      p.writeVarintField(5, 4096);
    },
    null,
  );
  return pbf.finish().slice().buffer;
};

const square = (code: string): Square => ({ code, from: 0, to: 4096 });

/** 小地域 (z13) と市区町村 (z12) のタイルだけがある境界 */
const archive = (small: string | null, cities: readonly Square[]) => ({
  getZxy: async (z: number) =>
    z === 13 && small
      ? { data: tileOf("small_area", [square(small)]) }
      : z === 12
        ? { data: tileOf("city", cities) }
        : undefined,
});

describe("resolveAreas", () => {
  // 浜松市中央区。小地域は旧中区 (22131)、市区町村の境界は今の区 (22138)
  const at = (small: string | null, cities: readonly Square[]) =>
    resolveAreas(archive(small, cities), 137.7262, 34.7038);

  it("小地域の市区町村が再編されていれば、境界の今の市区町村を返す", async () => {
    expect(await at("221310180", [square("22138")])).toEqual({
      prefecture_code: "22",
      city_code: "22138",
      small_area_code: "221310180",
    });
  });

  it("小地域の市区町村が今もあれば、境目で境界とずれても小地域に合わせる", async () => {
    const cities = [square("22139"), { code: "22138", from: 0, to: 1 }];
    expect((await at("221380180", cities)).city_code).toBe("22138");
  });

  it("市区町村の境界の外でも、小地域に入れば小地域の市区町村を返す", async () => {
    expect((await at("221380180", [])).city_code).toBe("22138");
  });

  it("小地域の外の点は、市区町村の境界から返す", async () => {
    expect(await at(null, [square("22138")])).toEqual({
      prefecture_code: "22",
      city_code: "22138",
      small_area_code: null,
    });
  });
});
