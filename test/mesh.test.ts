import { describe, expect, it } from "vitest";

import { mesh3Code, mesh4Code } from "../src/mesh";

describe("メッシュ", () => {
  it("3 次メッシュと 250m メッシュのコードを出す", () => {
    // つくば駅。緯度 36.0825 × 1.5 = 54.12…、経度 140.1114 − 100 = 40.11… から手で数えた値
    expect(mesh3Code(140.1114, 36.0825)).toBe("54400098");
    expect(mesh4Code(140.1114, 36.0825)).toBe("5440009844");
  });
});
