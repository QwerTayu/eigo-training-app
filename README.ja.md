# eigo-training-app

[English README](README.md)

英語を話す練習のための、自分用の PWA。iPhone のホーム画面から開く。「今日」の画面に今日の練習のメニューが並び、分と回を記録でき、今日の分数・続いた日数・今週の回数が出る。Cloudflare の Worker 1 つが画面と API を出し、誰が開けるかは Cloudflare Access が決める。

作るときの決まりは `AGENTS.md`、見た目の決まりは [DESIGN.md](DESIGN.md)。

## 必要なもの

- **Cloudflare のアカウントと、そこに置いたドメイン。** Worker は、Cloudflare に置いたゾーンの下の独自ドメインで出す。使うのは Workers・SQLite の Durable Object・Cloudflare Access。
- **Node.js 24、26 以降、または 22.18 以降の 22。** 同じ範囲が `package.json` の `engines` にある。
- **Google Chrome。** `npm run icons`・`npm run screenshot`・アイコンのテストが使う。Chrome がなければ、そのテストは飛ばす。別の場所の Chrome は `CHROME` で渡す。

## 手元で動かす

1. パッケージを入れる。

	```sh
	npm install
	```

2. 設定の例を写す。`wrangler.jsonc` は git に入れない。

	```sh
	cp wrangler.example.jsonc wrangler.jsonc
	```

3. 手元の入口を動かす。画面を組み立ててから、画面と API を `http://127.0.0.1:8787` だけで出す。

	```sh
	npm run dev
	```

手元の入口は Access を通らない。代わりに、自分のページから来たリクエストだけを通す。`curl` で送るときは、`GET` に `Sec-Fetch-Site: same-origin` を、`POST` と `PUT` に `Origin: http://127.0.0.1:8787` を付ける。

```sh
curl -H 'Sec-Fetch-Site: same-origin' http://127.0.0.1:8787/api/today
curl -H 'Origin: http://127.0.0.1:8787' -d '{"itemId":"shadowing","amount":10}' http://127.0.0.1:8787/api/log
```

コミットの前には `npm run check` を打つ。型の確かめ、テスト、`wrangler.example.jsonc` での組み立て（デプロイはしない）を順に動かす。

## Cloudflare に入れる

Access のアプリケーションは、最初のデプロイの前に作る。Worker を上げた時点で、独自ドメインは外から見える。

1. ゾーンの下の、ほかで使っていない名前を決める（例は `eigo.example.com`）。
2. Cloudflare Zero Trust で、その名前の self-hosted の Access アプリケーションを作る。ポリシーは、自分だけを通すものにする。
3. `wrangler.jsonc` の `routes` に名前を、`ACCESS_TEAM_DOMAIN` に team のドメインを、`ACCESS_AUD` にアプリケーションの AUD を、`TIME_ZONE` に自分のタイムゾーンを書く。Access の値が例のままなら、`/api` はどれも `500` の `misconfigured` を返す。
4. `npx wrangler deploy` でデプロイする。
5. 門番が効いているかを確かめる。プライベートウィンドウで開くと、Access のログインの画面が出る。ログインせずに `curl https://<名前>/api/today` を送っても、アプリには届かない。
6. 自分のメニューを入れる。PC でログインしてアプリを開き、ブラウザのコンソールから `PUT /api/menu` を送る。

	```js
	await fetch("/api/menu", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(menu) });
	```

7. iPhone の Safari でアプリを開き、共有のメニューから「ホーム画面に追加」を選ぶ。

secret は使わない。workers.dev とプレビューの URL は Access を通らないので、`workers_dev` と `preview_urls` は `false` のままにする。

## メニューの形

メニューは、並べた順に出る JSON の配列。毎日の練習は分で数える。毎週の練習は回で数え、`max` が要る。`optional` の練習は、毎日の目標に入らない。見本は [src/domain/sample-menu.json](src/domain/sample-menu.json)。

```json
[
	{ "id": "shadowing", "label": "シャドーイング", "cadence": "daily", "target": { "kind": "minutes", "min": 10 } },
	{ "id": "talk", "label": "英語で人と話す", "cadence": "weekly", "target": { "kind": "times", "min": 1, "max": 2 } }
]
```

`id` には英小文字・数字・`-` を使う。メニューを入れ替えても、同じ練習には同じ `id` を使う。前の記録がそのまま数えられる。

## API

本番では、どの経路も Access の内側にある。答えはどれも JSON。

| メソッド | 経路 | 本文 | 答え |
|---|---|---|---|
| `GET` | `/api/today` | | 今日の画面の値 |
| `POST` | `/api/log` | `{"itemId": "shadowing", "amount": 10}` | 今日の画面の値 |
| `POST` | `/api/log/undo` | `{"entryId": 12}` | 今日の画面の値 |
| `GET` | `/api/menu` | | メニュー |
| `PUT` | `/api/menu` | メニュー | メニュー |

`amount` は、毎日の練習なら分、毎週の練習なら回。`POST /api/log/undo` は、その記録が今日のその練習の最後の記録のときだけ消す。同じものを送り直しても、それ以上は消えない。断るときは `{"reason": "..."}` を、次のどれかの番号で返す。`400`（`badRequest`、`unknownItem`）、`401`（`signIn`）、`403`（`foreignPage`）、`404`、`405`、`409`（`notUndoable`）、`500`（`misconfigured`）、`503`（`unavailable`）。

## ライセンス

Apache-2.0
