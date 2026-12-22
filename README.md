# Queria Profile API

地域コードか法人番号を渡すと、その地域・法人のよく使う指標を、時点と出典つきで返す API です。値は Queria の公開データセット `queria/area_profile` と `queria/company_profile` の 1 行です。法人番号 (米国企業は CIK) を渡すと、ある時点で公表済みだった年次の開示書類の財務の値も返します (`queria/company_profile`・`queria/us_filings`)。

座標を渡すと、その地点の用途地域・浸水想定区域 (洪水・内水・高潮・津波)・土砂災害警戒区域・液状化の傾向・標高を返します。値は `queria/point_profile` の、点を含む区域・メッシュの行と、`queria/elevation`（国土地理院の標高タイル）の点を含む約 10m の画素の標高です。範囲は概ねの位置で、不動産の重要事項説明や建築確認申請の根拠には使えません。

このリポジトリは、Queria が運用する API（profile.queria.io）のソースです。自分の Cloudflare アカウントで同じ API を動かすこともできます（[セルフホスト](#セルフホスト)）。

## 使い方

```bash
# 市区町村 (5 桁・6 桁) と小地域 (9 桁・11 桁)
curl -H "Authorization: Bearer $QUERIA_API_KEY" https://profile.queria.io/v1/areas/08220
# 法人番号 (13 桁)
curl -H "Authorization: Bearer $QUERIA_API_KEY" https://profile.queria.io/v1/companies/1180301018771
# 法人の財務。as_of の時点で公表済みだった決算 (後の訂正を混ぜない)
curl -H "Authorization: Bearer $QUERIA_API_KEY" "https://profile.queria.io/v1/companies/1180301018771/financials?as_of=2025-06-30"
# 米国企業は country=US と CIK
curl -H "Authorization: Bearer $QUERIA_API_KEY" "https://profile.queria.io/v1/companies/320193/financials?country=US"
# 100 件までまとめて
curl -H "Authorization: Bearer $QUERIA_API_KEY" -X POST https://profile.queria.io/v1/areas/batch -d '{"codes":["08220","13101"]}'
# 地点 (緯度・経度)。まとめて引くときは 20 件まで (1 地点でデータを 10 回ほど読むため)
curl -H "Authorization: Bearer $QUERIA_API_KEY" "https://profile.queria.io/v1/points?latitude=36.0825&longitude=140.1114"
curl -H "Authorization: Bearer $QUERIA_API_KEY" -X POST https://profile.queria.io/v1/points/batch -d '{"points":[{"latitude":36.0825,"longitude":140.1114}]}'
```

API キーは `Authorization: Bearer` で渡します。`key` のクエリで渡せるのは、呼び出し元の Origin を登録したブラウザ用のキーだけです。キーは [queria.io](https://queria.io/settings/developer-keys) でログインして発行します。呼び出しの回数の上限は、無料のキーが 1 分に 300 回・1 日 5 万回、Pro のキーが 1 分に 3,000 回です。無料のキーで結果を公開するときは、応答の `source.attribution` も表示してください。

住所や企業名から ID を引くには、ジオコーダー (geocoder.queria.io) と法人名寄せ API (company-resolver.queria.io) を使います。応答の形とデータの読み方は [DESIGN.md](DESIGN.md) にあります。

## セルフホスト

自分の Cloudflare アカウントの Worker として、同じ API を動かせます。Node.js と pnpm を使います。

```bash
pnpm install
pnpm exec cf auth login
pnpm self-host
```

`https://profile.<アカウントのサブドメイン>.workers.dev` で API が動きます。設定は [`cloudflare.config.ts`](cloudflare.config.ts) の `self-host` にあります。

- データセット（`queria/area_profile`・`queria/company_profile`・`queria/point_profile`・`queria/us_filings`）は `https://data.queria.io/datasets/queria/` の下から、境界タイルは `https://assets.queria.io/boundaries/` から HTTP の Range で読みます。データのコピーもバケットも要りません。データセットは Queria の更新にそのまま追従します
- 境界タイルは設定の `BOUNDARY_TILES_FILE` が指すファイルに固定されます。値は本番と同じです。新しい境界を使うときは、このリポジトリを更新してデプロイし直します
- data.queria.io の上限は IP アドレスごとに 1 分 300 回のデータファイルの読みです。足りないときは、Queria の API トークン（`qk_`）を secret の `QUERIA_TOKEN` に入れます。上限がトークンごとに 1 分 3,000 回になります。`read -rs` でトークンを入力すると、シェルの履歴に残りません

  ```bash
  read -rs QUERIA_TOKEN
  pnpm exec cf workers secrets update QUERIA_TOKEN --worker profile --mode self-host --type secret_text --text "$QUERIA_TOKEN"
  unset QUERIA_TOKEN
  ```
- API キーの照合と回数の上限は付けていません。外に公開するときは、Cloudflare の WAF のレート制限などで上限をかけます

## 開発

```bash
pnpm install
pnpm test        # vitest (Workers ランタイム)
pnpm typecheck
pnpm check       # oxlint + oxfmt --check
```

テストのデータは `test/make-fixture.py` (地域・法人) と `test/make-point-fixture.py` (地点) が作ります。

本物のデータで API を手元で動かす方法 (`pnpm dev`) と、開発への参加の手順は [CONTRIBUTING.md](CONTRIBUTING.md) にあります。

## デプロイ

Cloudflare の Workers Builds が、`production` ブランチへの push で本番（`queria-profile`、https://profile.queria.io）に、`main` への push で stg（`queria-profile-stg`、https://profile.stg.queria.io）にデプロイします。main に入った変更は、main → production の PR を「Create a merge commit」でマージすると本番に出ます。

stg は誰でも呼べますが、キーなしの試用はなく、stg の Queria で発行した API キーが要ります。キーは stg の Queria で照合します。データは本番と同じ data.queria.io の公開データセットを読みます。手でデプロイするときは `pnpm run deploy`（本番）か `pnpm run deploy:stg`（stg）を実行します。

## 地点の索引 (`queria/point_profile`)

このリポジトリの直下が、`/v1/points` が読む索引のデータセットです。Queria の公開データセット (nlftp・reinfolib) を dbt で読み、区域を 3 次メッシュで切り分けて並べます。毎月 `.github/workflows/sync.yml` が作り直します。

```bash
git clone https://github.com/queria-io/dataset-shared.git shared   # 初回のみ
uv sync
scripts/build.sh     # dbt で作って fdl commit・push
```
