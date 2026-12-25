// cloudflare:test / cloudflare:workers の型に、この Worker のバインディングと export を与える
declare namespace Cloudflare {
  interface Env {
    DATA: R2Bucket;
    ELEVATION_SOURCE: string;
    ASSETS: R2Bucket;
    INDEX: R2Bucket;
    BOUNDARY_TILES_FILE: string;
  }
  interface GlobalProps {
    mainModule: typeof import("../src/index");
  }
}

declare module "virtual:fixture" {
  /** R2 の profile-index に置く索引 */
  export const index: Record<string, ArrayBuffer>;
  /** R2 の queria-assets に置く境界タイル */
  export const boundaries: ArrayBuffer;
  /** DATA に置く標高のデータセット */
  export const data: Record<string, ArrayBuffer>;
}
