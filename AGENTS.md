# eigo-training-app

英語を話す練習のための、自分用の PWA。iPhone のホーム画面から開き、今日の練習のメニューと記録、カード、録音と添削を持つ。このファイルは、どのエージェントにも効く決まりと、作る前に知っておく技術の注意。`CLAUDE.md` はこのファイルを読み込むだけなので、決まりはここに書く。計画と区切りは、手元に `PLAN.md` があればそこに書く（git には入れない。`.git/info/exclude` で外してある）。

手元に `HANDOFF.md` があれば、自分の環境の値を含む引き継ぎのメモなので読む。git には入れない（`.git/info/exclude` で外してある。新しい clone では自分で外す）。

手元に `english-study-profile.md` があれば、学ぶ人のメモ（目標・英語力・学習計画）なので、練習の中身を決める前に読む。中身は自分のことなので、コード・テスト・文書・コミットメッセージに写さない。git には入れない（`.gitignore` で外してある）。

## 守ること

- **リポジトリは公開している。自分の環境の値と、自分のことを書かない。** ドメイン、IP、Cloudflare の team 名・アカウント ID・AUD、マシンの名前、人の名前とメールアドレス、自分のメニュー・記録・点数・予定が当たる。コード・テスト・文書・コミットメッセージのどれにも書かない。
  - 環境の値は、git に入れない `wrangler.jsonc` に置く。`wrangler.example.jsonc` とテストには、`example.com`、`192.0.2.1`、`example.cloudflareaccess.com`、0 が 64 個の AUD のような例の値を書く。
  - 自分のメニューは、設定の画面（か `PUT /api/menu`）で帳面に入れる。`src/domain/sample-menu.json` は、誰のものでもない見本のままにする。
  - 自分のカードの場面と録音のお題は、設定の画面（か `PUT /api/settings`）で帳面に入れる。`src/domain/settings.ts` の `DEFAULT_SETTINGS` は、誰のものでもない見本のままにする。
- **秘密の値は Worker の secret だけに置く。** `wrangler secret put` に標準入力で渡し、コマンドの引数・ファイル・ログに出さない。今使う secret は、カードの文と添削を Claude に頼む `ANTHROPIC_API_KEY` と、通知を送る `VAPID_PRIVATE_KEY`（`npm run vapid-keys` が作って入れる）だけ。使わない secret は宣言しない。
- **本物の LLM と Workers AI には、手元からもテストからも送らない。** 手元では `npm run fake-llm` の偽の LLM と偽の whisper に、テストでは `src/worker/testing/fake-llm.ts` に答えさせる。
- **`/api` は、Access の JWT を確かめてから通す。** workers.dev とプレビューの URL は Access を通らないので出さない。データを変えるリクエストは、同じ origin のページからだけ受ける。
  - JWT に `email` があればログインした人で、どの経路にも通す。`common_name` があれば Access のサービストークンで、vars の `ACCESS_REPORT_CLIENT_ID` のトークンの `GET /api/report` だけを通し、ほかは `403` にする。どちらもない JWT も `403`。日報の答えには、文字にしたものと添削の文を入れない。

## 進め方

- 区切りの順に進め、1 つ確かめてから次へ進む。「動いた」は、実物（応答・画面・テストの出力）を見てから書く。見ていなければ、そう書く。
- バグを直すときは、再現するテストも足す。
- デプロイ、`wrangler login`、secret の登録、Cloudflare の設定の変更、push は、する前にユーザーに確かめる。
- 依頼の範囲の外の変更は、する前にユーザーに聞く。
- 画面を足すときや変えるときは、[DESIGN.md](DESIGN.md) の決まりに従う。

## コミット

- 変更の中身ごとに分ける。メッセージは日本語で、何をしたかを 1 行目に書く。
- レビューの指摘を直すときは、1 つの指摘を 1 つのコミットにする。再現するテストも同じコミットに入れる。
- ローカルのコミットは確かめずにしてよい。push の前にユーザーに確かめる。
- エージェントが書いたコミットには、そのエージェントの `Co-Authored-By` を付ける。

## 作り

- Worker 1 つが、組み立てた画面（`dist/web`）を assets として出す。`/api/*` だけは、同じ名前のファイルがあっても Worker が受ける（`run_worker_first`）。
- メニュー・記録・カード・録音・仕事・設定は、SQLite の Durable Object `Notebook` 1 つ（`idFromName("me")`）に置く。初めて起きたときに、見本のメニューと設定を入れる。表や設定の形を変えたら、前の形の行を、帳面が起きたときに新しい形に直す（例は、お題のない設定に見本のお題を足すところ）。
- 日の変わり目は vars の `TIME_ZONE` で決め、週は月曜に始まる。今日が何日かは Worker が決め、画面からは受け取らない。
- 外から来るデータ（リクエストの本文、vars、帳面に書いたメニュー）は、入口で確かめて型に直す。中では確かめ直さない。
- 今日の値（今日の分数、毎日の目標、練習ごとの進み、続いた日数、今週の回数）は、`src/domain/today.ts` の純粋な関数で出す。今日の画面の下のボタンですすめる練習とわけは `src/domain/suggest.ts` が決め、Worker は帳面から読んだ数（期日の来たカード、最後の録音と測る録音の日、練習ごとの最後の日）を渡す。カードの復習の箱と今日のカードの並びは `src/domain/cards.ts`、次に作る文の難しさは `src/domain/level.ts`、文法の型は `src/domain/grammar.ts`、仕事の状態の進め方は `src/domain/jobs.ts`、録音の数（1 分あたりの語数、沈黙）と記録の画面の値は `src/domain/recordings.ts`、外の日報に渡す行と数は `src/domain/report.ts`、録音を運ぶ WAV は `src/domain/wav.ts`。本などの区切りの進め方（1 周目、点の低い区切りの解き直し、終えた区切りの文法）は `src/domain/book.ts`。英会話の通話のまとめの Markdown を読むのは `src/domain/call-notes.ts`。Worker と画面は、`src/domain` の型を共有する。
- 本などの区切りは、メニューの練習に `parts` として置く（名前、終わりのテストの問題の数、カードの文法の型）。区切りと点数は記録に付け（`logs` の `part_id`・`part_score`・`part_questions`）、記録を取り消すと一緒に消える。問題ごとの記録と間違いの解き直しは教材の付録のアプリに任せ、このアプリは持たない。設定の単元がなければ、文法を結んだ区切りを終えてから数日、カードをその文法にする。
- 時間のかかる仕事（文を作る、録音を文字にする、添削する、絵を描く）は、帳面の `jobs` 表に並べてすぐ答え、帳面の `alarm()` で 1 つずつ動かす。`ctx.waitUntil` は使わない。状態は `queued`・`running`・`done`・`failed` で、`advance()` が決めた道でだけ進める。動かしたまま止まった仕事は、次の alarm が並べ直すか失敗にする。仕事の種類を足すときは、`JobKinds` に、入力・結果・頼む先（`provider`）を足す。仕事の結果と、そのときに書くもの（カード、文字にした録音、添削、次の仕事）は、`#settle` の 1 つのトランザクションで書く。
- LLM と文字起こしの答えは外から来たデータとして扱い、入口（`src/worker/card-writer.ts`、`src/worker/coach.ts`、`src/worker/transcriber.ts`）で確かめて型に直す。形が違えば、投げずに仕事をわけ付き（`JobFailure`）で失敗にする。LLM は `src/worker/llm.ts` の `Llm` の形で頼み、Claude は fetch、Qwen は Workers VPC の `MESH` バインディング越しに送る。`MESH` は手元で動かないので、`npm run dev` は `--local` で動かす。
- 録音は、画面が 16 kHz・モノラル・16 ビットの WAV に直して送る。Worker は WAV だけを受け、長さは標本の数で確かめる（1 秒から 3 分）。音は帳面の `recording_audio` に 1 MB ごとに置き、文字にできたら消す。R2 は使わない。
- 文字起こしは `src/worker/transcriber.ts` の `Transcriber` の形で頼む。今は Workers AI の whisper（`AI` バインディング）で、30 秒以下に切って送り、語の時刻を録音の始まりからに直してつなぐ。手元の whisper.cpp などに替えるときは、`Transcriber` をもう 1 つ作り、`Notebook.transcriber()` で選ぶ。`AI` バインディングも手元では動かないので、手元の入口は `WHISPER_URL` の偽の whisper に送る。
- 通知は Web Push で送る。本文の包み方（RFC 8291）と VAPID の名乗り（RFC 8292）は `src/worker/web-push.ts` が WebCrypto だけで行い、ライブラリは使わない。送り先は、決めた push サービスの https の URL だけを受け、端末ごとに帳面の `push_subscriptions` に置く。cron が 5 分ごとに `scheduled` を起こし、Worker が日と時刻を決めて `Notebook.remind()` に渡す。いつ何を送るかは `src/domain/reminders.ts` が決め、扱った時刻は `reminders_sent` に書いてから送るので、2 度は送らない。手元の入口は、通知を偽の push サービスに送る。
- 絵を説明するお題の絵は、`src/worker/painter.ts` の `Painter` の形で Workers AI の FLUX に頼み、答えは JPEG か PNG かと大きさを確かめてから帳面の `pictures` に置く。次に描く場面と描かせる文は `src/domain/pictures.ts`。外していない、いちばん新しい絵が次に見せる絵で、録音に使うか「別の絵にする」で外す。ただし、もう一度出す前の絵（`dueReview`）があれば、その絵を先に見せる。録音は、画面が見せた絵の id を送る。絵の録音の添削は、絵を見られる Claude にだけ頼み、`LlmRequest` の `image` に絵を付ける。手元の入口は、FLUX を偽物に送る。
- 入口は 2 つある。`src/worker/index.ts` は本番の入口で、Access の JWT を確かめる。`src/worker/dev.ts` は `npm run dev` だけが使い、Access を通らない代わりに、127.0.0.1 のこのページからのリクエストだけを通す。
- 画面は Preact・TypeScript・Vite。Service Worker（`src/sw`）は画面の外枠だけを取っておき、`/api` と `/cdn-cgi/` には手を出さない。
- 設定の画面（`src/web/Settings.tsx`）は欄ごとに保存する。設定は、送る直前に帳面の設定を読み、その欄だけを入れ替えて `PUT /api/settings` に送る。書きかけと送る形の行き来は `src/web/settings-form.ts`。お題と練習の id は画面が乱数で作り、変えさせない。消したお題や練習の id を使い回すと、前の録音や記録が新しいものに付くため。
- テストは Vitest。`src/worker/*.test.ts` は、wrangler の test harness で Worker を workerd の上で動かす。Access の鍵は、テストの中で作る。

## フォルダ

| 場所 | 中身 |
|---|---|
| `src/domain` | メニュー・記録・記録に付ける教材・今日の値・カード・難しさ・文法・仕事・録音・設定の型と純粋な関数。見本のメニューと設定 |
| `src/worker` | Worker の入口、`/api` の経路、Access の確かめ、設定、Durable Object |
| `src/worker/testing` | テストと手元が使う、Access の代わり、Worker の起動、偽の LLM と偽の whisper、テストの録音 |
| `src/web` | 画面、マニフェスト、アイコン、`_headers` |
| `src/sw` | Service Worker |
| `tools` | アイコンを描く道具（`npm run icons`）、画面を撮る道具（`npm run screenshot`）、偽の LLM と偽の whisper を動かす道具（`npm run fake-llm`） |
