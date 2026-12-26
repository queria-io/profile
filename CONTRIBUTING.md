# 開発への参加

不具合の報告と改善の提案は [Issues](https://github.com/queria-io/profile/issues) で受け付けています。PR も歓迎します。

## API

Node.js と pnpm を使います。

```bash
pnpm install
pnpm test        # テスト。手元の小さなデータ（test/fixture/）で動き、外に接続しない
pnpm typecheck
pnpm check       # oxlint と oxfmt
```

本物のデータで API を手元で動かすときは `pnpm dev` を実行します。`http://localhost:8787` で API が動きます。

```bash
pnpm dev
curl http://localhost:8787/v1/areas/08220
curl "http://localhost:8787/v1/points?lat=35.6812&lng=139.7671"
```

手元の設定は、`cloudflare.config.ts` の `development` です。セルフホストと同じ内容です。索引は `https://profile-index.queria.io/`、境界タイルは `https://assets.queria.io/boundaries/`、標高のデータセットは `https://data.queria.io/datasets/queria/elevation/` から、HTTP の Range で読みます。data.queria.io の上限は IP アドレスごとに 1 分 300 回のファイルの読みです。

## 索引（`index/`）

API は、データセットの表を [SDB](https://github.com/queria-io/static-db-builder) で索引にしたものを読みます。索引は `area`・`similar`・`company`・`company_page`・`company_data`・`crop`・`us`・`point` の 8 つで、設定は `index/<名前>/sdb.config.ts` にあります。

```bash
cd index/us
../../node_modules/.bin/sdb build            # 公開のデータセットから手元に作り、列が変わっていないかを確かめる
../../node_modules/.bin/sdb build --update   # 列や引き方を変えたとき。src/index-us.generated.ts を書き換える
```

`point` のビルドは 25 分ほどかかり、一時ファイルにディスクを 55GB ほど使います。R2 に置くのは `.github/workflows/index.yml` で、本番と stg が読むバケット `profile-index` に `node index/deploy.ts <名前>` で置きます。毎日データセットが新しくなった分だけを作り直し、`index/` を変えた PR でも動くので、マージの前に新しい形の索引がそろいます。索引を置いてから Worker をデプロイしてください。

`lookup byte budget` でビルドが止まったら、エラーに出た表の検索に `layout: { buckets }` を付けて分割を増やします。

テストでは、`index/fixture.ts` が `test/fixture/` の Parquet から同じ設定で索引を作ります。

## データセット（直下）

地点の索引 `queria/point_profile` は dbt で作ります（`models/`）。テストのデータは `test/make-fixture.py`（地域・法人）と `test/make-point-fixture.py`（地点）が作ります。

次のものは、片方だけ変えないでください。

- メッシュコードの式: `macros/mesh.sql` と `src/mesh.ts`
- 境界タイルの読み方: `src/boundary.ts` と [queria-io/geocoder の `worker/src/lookup.ts`](https://github.com/queria-io/geocoder/blob/main/worker/src/lookup.ts)
- 表の列の名前と型と、`index/` の設定

API では応答の単位に合わせた換算だけを行います。指標を増やすときは、データセットに列を追加して `src/indicators.ts` に載せます。

## PR

- コミットメッセージは [Conventional Commits](https://www.conventionalcommits.org/ja/v1.0.0/) で書きます
- 応答の形とデータの読み方は [DESIGN.md](DESIGN.md) が正です。変えるときは DESIGN.md も直します
