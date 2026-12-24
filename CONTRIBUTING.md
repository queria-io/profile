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

手元の設定は、`cloudflare.config.ts` の `development` です。セルフホストと同じ内容です。データセットは `https://data.queria.io/datasets/queria/` の下から、境界タイルは `https://assets.queria.io/boundaries/` から、HTTP の Range で読みます。data.queria.io の上限は IP アドレスごとに 1 分 300 回のファイルの読みです。

## データセット（直下）

地点の索引 `queria/point_profile` は dbt で作ります（`models/`）。テストのデータは `test/make-fixture.py`（地域・法人）と `test/make-point-fixture.py`（地点）が作ります。

次のものは、片方だけ変えないでください。

- メッシュコードの式: `macros/mesh.sql` と `src/mesh.ts`
- 境界タイルの読み方: `src/boundary.ts` と [queria-io/geocoder の `worker/src/lookup.ts`](https://github.com/queria-io/geocoder/blob/main/worker/src/lookup.ts)
- 表の列・並び・行グループ・ファイルの分け方（`dbt_project.yml`）と、`src/` の読み方

API では応答の単位に合わせた換算だけを行います。指標を増やすときは、データセットに列を追加して `src/indicators.ts` に載せます。

## PR

- コミットメッセージは [Conventional Commits](https://www.conventionalcommits.org/ja/v1.0.0/) で書きます
- 応答の形とデータの読み方は [DESIGN.md](DESIGN.md) が正です。変えるときは DESIGN.md も直します
