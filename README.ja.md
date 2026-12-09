# eigo-training-app

[English README](README.md)

英語を話す練習のための、自分用の PWA。iPhone のホーム画面から開く。「今日」の画面に今日の練習のメニューが並び、分と回を記録でき、今日の分数・続いた日数・今週の回数が出る。「カード」の画面には、暮らしや仕事の場面の日本語の文が出る。英語で口に出してからめくって確かめ、「言えた」か「もう一度」を押す。カードの文は LLM がまとめて作り、いつまた出すかは間隔反復で決める。Cloudflare の Worker 1 つが画面と API を出し、誰が開けるかは Cloudflare Access が決める。

作るときの決まりは `AGENTS.md`、見た目の決まりは [DESIGN.md](DESIGN.md)。

## 必要なもの

- **Cloudflare のアカウントと、そこに置いたドメイン。** Worker は、Cloudflare に置いたゾーンの下の独自ドメインで出す。使うのは Workers・SQLite の Durable Object・Cloudflare Access。
- **Anthropic の API キー。** カードの文を Claude に作らせるのに使う。Qwen に作らせるなら、Worker が Cloudflare Mesh（Workers VPC のネットワークのバインディング）越しに届く Ollama も要る。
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

	Qwen に届く Workers VPC のバインディングは手元では動かないので、手元の入口は `--local` で動く。wrangler は secret の `ANTHROPIC_API_KEY` がないと注意を出すが、カードを試すだけなら要らない。下の偽の LLM を使う。

4. 本物の LLM を使わずにカードを作るときは、別のターミナルで偽の LLM を動かし、`ANTHROPIC_BASE_URL` をそこに向けてアプリを動かす。偽の LLM は、決まった見本のカードで答える。`ANTHROPIC_BASE_URL` を読むのは手元の入口だけで、`http://127.0.0.1` か `http://localhost` の URL だけを受け、鍵は送らない。

	```sh
	npm run fake-llm
	npm run dev -- --var ANTHROPIC_BASE_URL:http://127.0.0.1:8788
	```

	`npm run fake-llm -- --delay 5000` と動かすと、答えるまでに 5 秒待つので、文を作っている間の画面を見られる。Qwen の道を偽の LLM で試すときは、`--var QWEN_URL:http://127.0.0.1:8788` も渡し、`PUT /api/settings` で LLM を切り替える。

手元の入口は Access を通らない。代わりに、自分のページから来たリクエストだけを通す。`curl` で送るときは、`GET` に `Sec-Fetch-Site: same-origin` を、`POST` と `PUT` に `Origin: http://127.0.0.1:8787` を付ける。

```sh
curl -H 'Sec-Fetch-Site: same-origin' http://127.0.0.1:8787/api/today
curl -H 'Origin: http://127.0.0.1:8787' -d '{"itemId":"shadowing","amount":10}' http://127.0.0.1:8787/api/log
```

コミットの前には `npm run check` を打つ。型の確かめ、テスト、`wrangler.example.jsonc` での組み立て（デプロイはしない）を順に動かす。テストも本物の LLM には送らず、同じ偽の LLM に答えさせる。

## Cloudflare に入れる

Access のアプリケーションは、最初のデプロイの前に作る。Worker を上げた時点で、独自ドメインは外から見える。

1. ゾーンの下の、ほかで使っていない名前を決める（例は `eigo.example.com`）。
2. Cloudflare Zero Trust で、その名前の self-hosted の Access アプリケーションを作る。ポリシーは、自分だけを通すものにする。
3. `wrangler.jsonc` の `routes` に名前を、`ACCESS_TEAM_DOMAIN` に team のドメインを、`ACCESS_AUD` にアプリケーションの AUD を、`TIME_ZONE` に自分のタイムゾーンを書く。Access の値が例のままなら、`/api` はどれも `500` の `misconfigured` を返す。
4. Anthropic の API キーを、Worker の secret に入れる。値は wrangler が尋ねるので、コマンドの引数にもファイルにも出ない。secret がないうちは、`POST /api/cards/generate` は `500` の `misconfigured` を返す。モデルは `CLAUDE_MODEL` で決め、例では速くて安い Haiku にしている。

	```sh
	npx wrangler secret put ANTHROPIC_API_KEY
	```

5. Qwen に作らせるなら、Cloudflare Mesh の網にあるマシンで Ollama を動かし、`QWEN_URL` にその Mesh の IPv4 とポートを、`QWEN_MODEL` にモデルを書く。Worker は VPC のバインディング `MESH` を通って届く。Mesh は IP でしか届けないので、`QWEN_URL` には名前でなくアドレスを書く。`QWEN_URL` が例の値のままで Qwen を選ぶと、`POST /api/cards/generate` は `500` の `misconfigured` を返す。
6. `npx wrangler deploy` でデプロイする。
7. 門番が効いているかを確かめる。プライベートウィンドウで開くと、Access のログインの画面が出る。ログインせずに `curl https://<名前>/api/today` を送っても、アプリには届かない。
8. 自分のメニューを入れる。PC でログインしてアプリを開き、ブラウザのコンソールから `PUT /api/menu` を送る。

	```js
	await fetch("/api/menu", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(menu) });
	```

9. iPhone の Safari でアプリを開き、共有のメニューから「ホーム画面に追加」を選ぶ。

secret は `ANTHROPIC_API_KEY` だけを使う。workers.dev とプレビューの URL は Access を通らないので、`workers_dev` と `preview_urls` は `false` のままにする。

## メニューの形

メニューは、並べた順に出る JSON の配列。毎日の練習は分で数える。毎週の練習は回で数え、`max` が要る。`optional` の練習は、毎日の目標に入らない。見本は [src/domain/sample-menu.json](src/domain/sample-menu.json)。

```json
[
	{ "id": "shadowing", "label": "シャドーイング", "cadence": "daily", "target": { "kind": "minutes", "min": 10 } },
	{ "id": "talk", "label": "英語で人と話す", "cadence": "weekly", "target": { "kind": "times", "min": 1, "max": 2 } }
]
```

`id` には英小文字・数字・`-` を使う。メニューを入れ替えても、同じ練習には同じ `id` を使う。前の記録がそのまま数えられる。

毎日の練習には `"activity": "cards"` を書ける。カードの画面で練習した分は、その練習に記録される。その練習が次にすることなら、「今日」の画面の下のボタンがカードの画面を開く。カードの画面と結び付けられる練習は 1 つまで。

## カード

カードは、短い日本語の文と、その場で口にする英語の組。`POST /api/cards/generate` は LLM に 10 組を頼む仕事を並べ、すぐに仕事を返す。仕事は Durable Object の alarm で動くので、アプリを閉じても続く。帳面にもうある英文は、2 枚目として入れない。

「言えた」を押すと、カードは次の箱に進む。箱ごとに 1・2・4・8・16 日空け、最後の箱のカードは 16 日ごとに出る。「もう一度」を押すと 1 の箱に戻り、その日のうちにもう一度出る。毎日、出す日の来たカードのあとに、新しいカードを 10 枚まで出す。

設定では、文を作る LLM（`claude` か `qwen`）と、文を作る場面を決める。リポジトリには、誰のものでもない場面の一覧だけを置いている。自分の場面は、ブラウザのコンソールから入れる。

```js
await fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: "claude", scenes: ["店で頼む", "上司に相談する"] }) });
```

## API

本番では、どの経路も Access の内側にある。答えはどれも JSON。

| メソッド | 経路 | 本文 | 答え |
|---|---|---|---|
| `GET` | `/api/today` | | 今日の画面の値 |
| `POST` | `/api/log` | `{"itemId": "shadowing", "amount": 10}` | 今日の画面の値 |
| `POST` | `/api/log/undo` | `{"entryId": 12}` | 今日の画面の値 |
| `GET` | `/api/menu` | | メニュー |
| `PUT` | `/api/menu` | メニュー | メニュー |
| `GET` | `/api/cards/session` | | 今日のカード（残り、今日言えた数、いちばん新しい仕事） |
| `POST` | `/api/cards/:id/review` | `{"result": "said"}` か `{"result": "again"}` | 今日のカード |
| `POST` | `/api/cards/generate` | `{}` | 仕事（`202`） |
| `GET` | `/api/jobs/:id` | | 仕事 |
| `GET` | `/api/settings` | | 設定 |
| `PUT` | `/api/settings` | `{"provider": "claude", "scenes": ["..."]}` | 設定 |

`amount` は、毎日の練習なら分、毎週の練習なら回。`POST /api/log/undo` は、その記録が今日のその練習の最後の記録のときだけ消す。同じものを送り直しても、それ以上は消えない。`POST /api/cards/generate` は、終わっていない仕事があれば、新しく並べずにそれを返す。仕事の `status` は `queued` から `running` に進み、`result` を持って `done` になるか、`error`（`{"reason": "...", "detail": "..."}`）を持って `failed` になる。断るときは `{"reason": "..."}` を、次のどれかの番号で返す。`400`（`badRequest`、`unknownItem`）、`401`（`signIn`）、`403`（`foreignPage`）、`404`、`405`、`409`（`notUndoable`）、`500`（`misconfigured`）、`503`（`unavailable`）。

## ライセンス

Apache-2.0
