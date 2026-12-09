# eigo-training-app

[English README](README.md)

英語を話す練習のための、自分用の PWA。iPhone のホーム画面から開く。「今日」の画面に今日の練習のメニューと、今日の分数・続いた日数・今週の回数が出る。練習を押すと、することを書いたシートが開き、終わったらそこで分か回を記録し、使った教材の URL を付け、今日の記録を 1 つずつ戻せる。「カード」の画面には、暮らしや仕事の場面の日本語の文が出る。英語で口に出してからめくって確かめ、「言えた」か「もう一度」を押す。カードの文は LLM がまとめて作り、いつまた出すかは間隔反復で決める。「録音」の画面では、お題について話すのを録る。Workers AI が録音を文字にし、アプリが 1 分あたりの語数と沈黙を数え、LLM が話した英語を添削する。「記録」の画面には、測る録音の数の移り変わりと、直近 4 週の毎日の分数と、記録に付けた教材が出る。Cloudflare の Worker 1 つが画面と API を出し、誰が開けるかは Cloudflare Access が決める。

作るときの決まりは `AGENTS.md`、見た目の決まりは [DESIGN.md](DESIGN.md)。

## 必要なもの

- **Cloudflare のアカウントと、そこに置いたドメイン。** Worker は、Cloudflare に置いたゾーンの下の独自ドメインで出す。使うのは Workers・SQLite の Durable Object・Workers AI・Cloudflare Access。
- **Anthropic の API キー。** カードの文と録音の添削を Claude に頼むのに使う。Qwen に頼むなら、Worker が Cloudflare Mesh（Workers VPC のネットワークのバインディング）越しに届く Ollama も要る。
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

	Qwen に届く Workers VPC のバインディングと、Workers AI のバインディングは手元では動かないので、手元の入口は `--local` で動く。wrangler は secret の `ANTHROPIC_API_KEY` がないと注意を出すが、カードと録音を試すだけなら要らない。下の偽物を使う。

4. 本物の LLM と Workers AI を使わずにカードと録音を試すときは、別のターミナルで偽物を動かし、`ANTHROPIC_BASE_URL` と `WHISPER_URL` をそこに向けてアプリを動かす。偽の LLM は、決まった見本のカードと、決まった見本の添削で答える。偽の whisper は、録音の音の大きいところを探し、決まった見本の話の語をそこに並べる。黙ったところには語を置かないので、沈黙は数えられる。`ANTHROPIC_BASE_URL` と `WHISPER_URL` を読むのは手元の入口だけで、`http://127.0.0.1` か `http://localhost` の URL だけを受け、鍵は送らない。

	```sh
	npm run fake-llm
	npm run dev -- --var ANTHROPIC_BASE_URL:http://127.0.0.1:8788 --var WHISPER_URL:http://127.0.0.1:8788
	```

	`npm run fake-llm -- --delay 5000` と動かすと、答えるまでに 5 秒待つので、仕事が動いている間の画面を見られる。Qwen の道を偽の LLM で試すときは、`--var QWEN_URL:http://127.0.0.1:8788` も渡し、設定の画面で LLM を切り替える。

手元の入口は Access を通らない。代わりに、自分のページから来たリクエストだけを通す。`curl` で送るときは、`GET` に `Sec-Fetch-Site: same-origin` を、`POST` と `PUT` に `Origin: http://127.0.0.1:8787` を付ける。

```sh
curl -H 'Sec-Fetch-Site: same-origin' http://127.0.0.1:8787/api/today
curl -H 'Origin: http://127.0.0.1:8787' -d '{"itemId":"shadowing","amount":10}' http://127.0.0.1:8787/api/log
```

コミットの前には `npm run check` を打つ。型の確かめ、テスト、`wrangler.example.jsonc` での組み立て（デプロイはしない）を順に動かす。テストも本物の LLM と Workers AI には送らず、同じ偽物に答えさせる。

## Cloudflare に入れる

Access のアプリケーションは、最初のデプロイの前に作る。Worker を上げた時点で、独自ドメインは外から見える。

1. ゾーンの下の、ほかで使っていない名前を決める（例は `eigo.example.com`）。
2. Cloudflare Zero Trust で、その名前の self-hosted の Access アプリケーションを作る。ポリシーは、自分だけを通すものにする。
3. `wrangler.jsonc` の `routes` に名前を、`ACCESS_TEAM_DOMAIN` に team のドメインを、`ACCESS_AUD` にアプリケーションの AUD を、`TIME_ZONE` に自分のタイムゾーンを書く。Access の値が例のままなら、`/api` はどれも `500` の `misconfigured` を返す。
4. Anthropic の API キーを、Worker の secret に入れる。値は wrangler が尋ねるので、コマンドの引数にもファイルにも出ない。secret がないうちは、`POST /api/cards/generate` は `500` の `misconfigured` を返す。モデルは `CLAUDE_MODEL` で決め、例では速くて安い Haiku にしている。

	```sh
	npx wrangler secret put ANTHROPIC_API_KEY
	```

5. `wrangler.example.jsonc` の `AI` のバインディングを、`wrangler.jsonc` にも残す。録音は Workers AI（`@cf/openai/whisper-large-v3-turbo`）で文字にし、録音の長さの分だけ使った量に数えられる。バインディングがなければ、録音を文字にする仕事は `misconfigured` で失敗する。
6. Qwen に頼むなら、Cloudflare Mesh の網にあるマシンで Ollama を動かし、`QWEN_URL` にその Mesh の IPv4 とポートを、`QWEN_MODEL` にモデルを書く。Worker は VPC のバインディング `MESH` を通って届く。Mesh は IP でしか届けないので、`QWEN_URL` には名前でなくアドレスを書く。`QWEN_URL` が例の値のままで Qwen を選ぶと、`POST /api/cards/generate` は `500` の `misconfigured` を返す。
7. `npx wrangler deploy` でデプロイする。
8. 門番が効いているかを確かめる。プライベートウィンドウで開くと、Access のログインの画面が出る。ログインせずに `curl https://<名前>/api/today` を送っても、アプリには届かない。
9. 自分のメニュー・録音のお題・カードの場面を入れる。アプリを開き、「今日」の画面の右上の「設定」で書き換え、欄ごとに「保存する」を押す。見本のお題と練習は、消してから自分のものを足す。

10. iPhone の Safari でアプリを開き、共有のメニューから「ホーム画面に追加」を選ぶ。「録音」の画面が初めてマイクを使ってよいか聞いたら、許す。

secret は `ANTHROPIC_API_KEY` だけを使う。workers.dev とプレビューの URL は Access を通らないので、`workers_dev` と `preview_urls` は `false` のままにする。

## メニューの形

メニューは、設定の画面の「練習のメニュー」で変える。API で送るときは、並べた順に出る JSON の配列にする。毎日の練習は分で数える。毎週の練習は回で数え、`max` が要る。`optional` の練習は、毎日の目標に入らない。`steps` はすることで、80 文字までの行を 8 行まで書け、練習のシートに番号を付けて出る。`takesSource: true` の練習のシートには、教材の URL とメモの欄が出る。`steps` も `takesSource` もない練習は、することがなく、URL の欄も出ない。見本は [src/domain/sample-menu.json](src/domain/sample-menu.json)。

```json
[
	{
		"id": "shadowing",
		"label": "シャドーイング",
		"cadence": "daily",
		"target": { "kind": "minutes", "min": 10 },
		"steps": ["音声を 1 回、聞くだけで流す", "文字を見ながら、少し遅れて声を重ねる"],
		"takesSource": true
	},
	{ "id": "talk", "label": "英語で人と話す", "cadence": "weekly", "target": { "kind": "times", "min": 1, "max": 2 } }
]
```

`id` には英小文字・数字・`-` を使う。メニューを入れ替えても、同じ練習には同じ `id` を使う。前の記録がそのまま数えられる。設定の画面で足した練習には、画面が乱数で `id` を付け、あとから変えさせない。名前や目標を変えても同じ練習のまま。練習を消しても前の記録は消えず、その日の分数と「記録」の画面の分数に入ったまま。

毎日の練習には `"activity": "cards"` か `"activity": "recording"` を書ける。その画面で練習した分は、その練習に記録される。カードの画面はカードを出している間を、録音の画面は 1 回目を録り始めてから画面を離れるまでを数える。次にする練習がカードか録音の画面と結び付いていれば、「今日」の画面の下のボタンがその画面を開く。ほかの練習なら、その練習のシートを開く。1 つの画面と結び付けられる練習は 1 つまで。設定の画面では、「画面と結び付ける練習」で選ぶ。

## 練習のシート

「今日」の画面で練習を押しても、すぐには記録しない。その練習の進みと、することと、記録のボタンを並べたシートが開く。

- 毎日の練習は、下の分数の 5 分前から 5 分ずつ 4 つの分数から選べ、初めは下の分数を選んである。「終わった、10 分を記録」で、選んだ分を記録する。毎週の練習は 1 回を記録する。
- カードか録音の画面と結び付いた練習は、「〇〇の画面で始める」を先に置く。記録のボタンは、その画面を使わずに分を記録する。
- 「今日の記録を 1 つ戻す」は、その練習の今日のいちばん新しい記録を消す。もう一度押すと、その前の記録を消す。その練習に今日の記録があるときだけ出る。
- `takesSource` の練習は、URL の欄と、クリップボードを読む「貼り付け」と、URL を書くと出るメモの欄を出す。URL は `http://` か `https://` で始まるものだけ。アプリはそのページも題も取りに行かない。同じ URL を前にも記録していれば、いちばん新しい日を出す。URL を書いてからシートで録音の画面を始めると、その画面から送る録音に URL が付き、画面を離れるときに記録する分に URL とメモが付く。録音の結果に URL が出る。「記録」の画面には、URL を付けた記録が新しい順に並ぶ。

## カード

カードは、短い日本語の文と、その場で口にする英語の組。`POST /api/cards/generate` は LLM に 10 組を頼む仕事を並べ、すぐに仕事を返す。仕事は Durable Object の alarm で動くので、アプリを閉じても続く。帳面にもうある英文は、2 枚目として入れない。

「言えた」を押すと、カードは次の箱に進む。箱ごとに 1・2・4・8・16 日空け、最後の箱のカードは 16 日ごとに出る。「もう一度」を押すと 1 の箱に戻り、その日のうちにもう一度出る。毎日、出す日の来たカードのあとに、新しいカードを 10 枚まで出す。

めくると、英語の下に、同じことの別の言い方、そのカードで練習する文法の名前と日本語で 1 行の決まり、文に決まった言い回しがあればその言い回しと意味が出る。この欄を足す前に作ったカードには、英語だけが出る。答えのボタンのすぐ上には、言えたかの決め方が出る。意味が通じ、文法の間違いがなく、3 秒ほどで言い始められたら「言えた」。言い方は違ってよい。詰まった、文法を間違えた（時制・冠詞・語順など）、意味が変わったなら「もう一度」。「隠す」を押すと、その端末では出なくなる。設定から、また出せる。

### 難しさと文法

10 組ずつ作る文には、難しさと、1 つか 2 つの文法の型がある。

| 難しさ | CEFR | 語数 |
|---|---|---|
| やさしい（`easy`） | A2 | 4〜8 語ほど |
| ふつう（`normal`） | B1 | 6〜12 語ほど |
| 難しい（`hard`） | B2 | 8〜16 語ほど |

語数の上限を 3 語以上超えた文は使わない。難しさは、設定の難しさ（はじめはやさしい）から始める。文を作る仕事を並べるたびに、今の難しさで作ったカードへの答えを見る。数えるのはカードごと・日ごとの最初の答えだけで、最近の 20 回を使う。10 回以上あれば、言えたが 8 割以上で 1 段難しく、もう一度が 4 割以上で 1 段やさしくする。変えた難しさは設定に書き、画面で知らせる。自分で難しさを選ぶと、選んだあとにその難しさで作ったカードの答えから数え直す。

文法の型は、学校で習う順に、現在形から仮定法まで並べてある。一覧は [src/domain/grammar.ts](src/domain/grammar.ts) にある。設定で単元を決めていれば、どのカードもその型を練習する。決めていなければ、まだ身に付いていない最初の型を主にし、身に付いた型のうち、いちばん長く練習していないものを 1 つ混ぜる。身に付いたとは、その型の最近の最初の答え 20 回（10 回以上）で、言えたが 8 割以上のこと。

カードの画面の「設定」で、難しさと単元を変えられる。まだ出していないカードが残っていて、文を作っていないときは、「作り直す」でそのカードを捨て、今の設定で作り直せる。答えたカードは残る。

設定では、LLM（`claude` か `qwen`）と、カードの文を作る場面と、録音のお題を決める。リポジトリには、誰のものでもない場面とお題だけを置いている。自分の場面とお題は、設定の画面で入れる。設定の画面は欄ごとに、送る直前に今の設定を読み、その欄だけを入れ替えて送る。カードの画面で変えた難しさと単元は、そのまま残る。難しさと単元は、設定の画面の「カード」の欄から、カードの画面の設定を開いて変える。

API で入れるときは、`PUT /api/settings` が設定を丸ごと入れ替えるので、今の設定を読んでから、難しさと単元も含めて全部送る。

```js
const settings = await (await fetch("/api/settings")).json();
await fetch("/api/settings", {
	method: "PUT",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify({
		...settings,
		scenes: ["店で頼む", "上司に相談する"],
		topics: [
			{ id: "town", title: "住んでいる町を紹介する", measured: true },
			{ id: "weekend", title: "週末にしたことを話す", measured: false },
		],
	}),
});
```

設定を入れ替えても、同じお題には同じ `id` を使う。前の録音がそのまま並ぶ。設定の画面でお題の名前を変えても `id` は変わらず、同じお題として前の録音と比べる。別のお題にするときは、消して足す。足したお題には、画面が乱数で `id` を付ける。お題を消しても録音は消えず、測る録音は「記録」の画面に、録ったときの名前で残る。

## 録音

「録音」の画面でお題を選び、そのお題について話すのを録る。お題は、測るお題か練習のお題のどちらか。

- 測るお題（`"measured": true`）は、毎回同じ条件で録る。頭の中で 30 秒準備してから録り始め、録り直せない。止めたら、そのまま送る。「記録」の画面で、お題ごとに測る録音を比べる。
- 練習のお題は、送る前に録り直せる。

どの録音も 3 分で止まる。iPhone の Safari は `audio/mp4`、Chrome は `audio/webm` で録るので、画面が 16 kHz・モノラル・16 ビットの WAV に直してから送る。

`POST /api/recordings` は WAV を Durable Object に置き、すぐに答える。そのあと、alarm で 2 つの仕事を順に動かす。

1. 文字にする仕事は、音を 30 秒までに切って Workers AI の whisper に送る。Workers AI は受ける音の長さも大きさも書いていないので、1 回に送る大きさを 1 MB 未満にしている。切るのは、上限の手前 5 秒のうち、いちばん静かなところ。語の途中では切らない。文字が返ったら、下の数を数え、音を消す。残すのは、文字・語ごとの時刻・数だけで、R2 は使わない。
2. 添削する仕事は、話全体の自然な言い直し、文法と語の使い方の間違いとその理由（日本語）、次に使える表現 2〜3 個を LLM に頼む。

数は、語ごとの時刻から出す。

- **1 分あたりの語数**は、最初の語の始まりから最後の語の終わりまでで数える。止めるのが遅れても下がらない。
- **沈黙**は、語と語の間が 2 秒以上空いた回数。話し始める前と、話し終えたあとは数えない。
- **間違い**は、添削の中の、文法と語の使い方の間違いの数。

仕事が失敗したら、`POST /api/recordings/:id/retry` で失敗した仕事をもう一度並べる。文字にできなかった録音は音を残しているので、同じ音を送り直す。

## API

本番では、どの経路も Access の内側にある。答えはどれも JSON。

| メソッド | 経路 | 本文 | 答え |
|---|---|---|---|
| `GET` | `/api/today` | | 今日の画面の値 |
| `POST` | `/api/log` | `{"itemId": "shadowing", "amount": 10}`、教材を付けるときは `"source": {"url": "https://example.com/a", "memo": "..."}` も | 今日の画面の値 |
| `POST` | `/api/log/undo` | `{"entryId": 12}` | 今日の画面の値 |
| `POST` | `/api/records/reset` | `{}` | 今日の画面の値（数はどれも 0 に戻る） |
| `GET` | `/api/menu` | | メニュー |
| `PUT` | `/api/menu` | メニュー | メニュー |
| `GET` | `/api/sources` | | URL を付けた新しい記録 100 件。URL・メモ・日・練習とその今の名前 |
| `GET` | `/api/sources?url=https%3A%2F%2Fexample.com%2Fa` | | その URL を付けた記録。新しい順 |
| `GET` | `/api/cards/session` | | 今日のカード（残り、今日言えた数、いちばん新しい仕事） |
| `POST` | `/api/cards/:id/review` | `{"result": "said"}` か `{"result": "again"}` | 今日のカード |
| `POST` | `/api/cards/generate` | `{}` か `{"replaceUnseen": true}` | 仕事（`202`） |
| `GET` | `/api/jobs/:id` | | 仕事 |
| `GET` | `/api/recordings` | | お題、新しい録音 5 つ、録音の画面が記録する練習 |
| `POST` | `/api/recordings?topic=town`、教材を付けるときは `&source=https%3A%2F%2Fexample.com%2Fa` も | 録音（`audio/wav`、16 kHz・モノラル・16 ビット、1 秒から 3 分） | 録音とその仕事（`202`） |
| `GET` | `/api/recordings/:id` | | 録音、いちばん新しい仕事、測る録音の何回目か、前の録音の数 |
| `POST` | `/api/recordings/:id/retry` | `{}` | 録音とその仕事（`202`） |
| `GET` | `/api/history` | | 直近 28 日の分数、毎日の目標、お題ごとの測る録音 |
| `GET` | `/api/settings` | | 設定 |
| `PUT` | `/api/settings` | `{"provider": "claude", "scenes": ["..."], "topics": [...], "level": "easy", "unit": null}` | 設定 |

`amount` は、毎日の練習なら分、毎週の練習なら回。`source` の URL は `http://` か `https://` で始まるものだけで、URL の形に直して残すので、`https://Example.com/a` と `https://example.com/a` は同じ教材になる。メモはなくてよく、200 文字まで。今日の画面の値には、練習ごとに今日の最後の記録 `lastEntry`（`id` と `amount`）が入る。`POST /api/log/undo` は、その記録が今日のその練習の最後の記録のときだけ消す。同じものを送り直しても、それ以上は消えない。`POST /api/records/reset` は、練習の記録と付けた教材の URL とメモ、カードへの答え、録音と音・文字にしたもの・添削、終わった仕事を消す。メニュー・設定・カードは残し、どのカードもまだ出していないカードに戻る。並んでいるか動いている録音の仕事は、録音と一緒に消え、終わっても何も書かない。作っている文の仕事は、そのまま続く。送り直しても、それ以上は変わらない。設定の画面のいちばん下の「記録を消す」は、1 回確かめてからこれを送る。`POST /api/cards/generate` は、終わっていない仕事があれば、新しく並べずにそれを返す。`replaceUnseen` を付けると、並べる前に、まだ一度も答えていないカードを消す。終わっていない仕事を返すときは消さない。`PUT /api/settings` の `level` は `easy`・`normal`・`hard`、`unit` は `src/domain/grammar.ts` の文法の id か `null`。どちらもない設定は、`easy` と `null` として読む。`POST /api/recordings/:id/retry` は、その録音のいちばん新しい仕事が失敗していなければ、何もしない。仕事の `status` は `queued` から `running` に進み、`result` を持って `done` になるか、`error`（`{"reason": "...", "detail": "..."}`）を持って `failed` になる。断るときは `{"reason": "..."}` を、次のどれかの番号で返す。`400`（`badRequest`、`unknownItem`、`unknownTopic`）、`401`（`signIn`）、`403`（`foreignPage`）、`404`、`405`、`409`（`notUndoable`）、`500`（`misconfigured`）、`503`（`unavailable`）。

## ライセンス

Apache-2.0
