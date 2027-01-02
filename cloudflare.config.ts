// プロファイル API の Worker (DESIGN.md) の設定。--mode で出し先を選ぶ
// - 指定なし (cf deploy・cf build は production、vitest は test): 本番 (profile.queria.io)
// - stg: stg (profile.stg.queria.io)。pnpm run deploy:stg
// - development: 手元の開発 (pnpm dev)。セルフホストと同じ設定。cf dev は mode を付けないと本番の設定を読む
// - self-host: 自分の Cloudflare アカウントへのデプロイ (pnpm self-host)
import { bindings, defineConfig } from "cf/config";

const accountId = "57c6a116efc637fc3f21d0affea15508";
const compatibilityDate = "2025-12-01";
const entrypoint = "src/index.ts";
const observability = {
  enabled: true,
  headSamplingRate: 1,
  redactQueryString: true,
  logs: { invocationLogs: false },
};

const sources = {
  DATA_URL: bindings.text("https://data.queria.io/"),
  ELEVATION_SOURCE: bindings.text("datasets/queria/elevation/"),
  // 境界タイルのファイル名。geocoder の Worker の設定と同じものにする。セルフホストと手元の開発も同じファイルを読む
  BOUNDARY_TILES_FILE: bindings.text("boundaries-20261027.pmtiles"),
};

// 境界タイル (boundaries/)。geocoder の逆引きと同じファイルを読む (src/boundary.ts)
const ASSETS = bindings.r2({ name: "queria-assets" });
// 索引 (src/search-index.ts) のバケット。.github/workflows/index.yml が置く。本番と stg は同じバケットを読む
const INDEX = bindings.r2({ name: "profile-index" });

// データセットは data.queria.io を名前で、data-gateway へのサービスバインディングで読む。entrypoint の Internal は
// Queria の API の Worker 用の入口で、トークンなしで公開データを読める。最新のバージョンを読む (src/source.ts)
const GATEWAY = bindings.worker({ worker: "queria-data-gateway", exportName: "Internal" });

export default defineConfig(({ mode }) => {
  switch (mode) {
    // キーの照合は queria-api-keys-stg。
    // 索引もほかのデータも本番と同じものを読む。workers.dev と preview URL は出さない (入口は stg のドメインだけ)
    case "stg":
      return {
        accountId,
        worker: {
          name: "queria-profile-stg",
          compatibilityDate,
          entrypoint,
          workersDev: false,
          previewUrls: false,
          observability,
          domains: ["profile.stg.queria.io"],
          env: {
            ...sources,
            ASSETS,
            INDEX,
            GATEWAY,
            KEYS: bindings.worker({ worker: "queria-api-keys-stg" }),
          },
        },
      };
    // pnpm self-host で自分の Cloudflare アカウントにデプロイし、pnpm dev で手元で動かす。
    // 標高のデータセットは data.queria.io を、索引は profile-index.queria.io を、境界タイルは assets.queria.io を、どれも公開の URL から HTTP の Range で読む。
    // data.queria.io の上限は IP ごとに 1 分 300 回のファイルの読み。secret の QUERIA_TOKEN に Queria の API トークンを
    // 入れると、トークンごとに 1 分 3,000 回になる。API キーの照合 (KEYS) は置かない
    case "development":
    case "self-host":
      return {
        worker: {
          name: "profile",
          compatibilityDate,
          entrypoint,
          workersDev: true,
          env: {
            ...sources,
            ASSETS_URL: bindings.text("https://assets.queria.io/"),
            INDEX_URL: bindings.text("https://profile-index.queria.io/"),
          },
        },
      };
    case undefined:
    case "production":
    case "test":
      return {
        accountId,
        worker: {
          name: "queria-profile",
          compatibilityDate,
          entrypoint,
          // profile.queria.io で出す。workers.dev は計測用に残す
          workersDev: true,
          previewUrls: false,
          observability,
          domains: ["profile.queria.io"],
          env: {
            ...sources,
            ASSETS,
            INDEX,
            GATEWAY,
            // API キーの照合と回数の上限 (src/api)。queria.io の queria-api-keys
            KEYS: bindings.worker({ worker: "queria-api-keys" }),
          },
        },
      };
    // 知らない mode (打ち間違い) で本番の Worker を出さない
    default:
      throw new Error(`Unknown mode: ${mode}`);
  }
});
