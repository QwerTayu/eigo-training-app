# eigo-training-app

英語を話す練習のための、自分用の PWA。iPhone のホーム画面から開き、今日の練習のメニューと記録を持つ。このファイルは、どのエージェントにも効く決まりと、作る前に知っておく技術の注意。`CLAUDE.md` はこのファイルを読み込むだけなので、決まりはここに書く。計画と区切りは、手元に `PLAN.md` があればそこに書く（git には入れない。`.git/info/exclude` で外してある）。

手元に `HANDOFF.md` があれば、自分の環境の値を含む引き継ぎのメモなので読む。git には入れない（`.git/info/exclude` で外してある。新しい clone では自分で外す）。

手元に `english-study-profile.md` があれば、学ぶ人のメモ（目標・英語力・学習計画）なので、練習の中身を決める前に読む。中身は自分のことなので、コード・テスト・文書・コミットメッセージに写さない。git には入れない（`.gitignore` で外してある）。

## 守ること

- **リポジトリは公開している。自分の環境の値と、自分のことを書かない。** ドメイン、IP、Cloudflare の team 名・アカウント ID・AUD、マシンの名前、人の名前とメールアドレス、自分のメニュー・記録・点数・予定が当たる。コード・テスト・文書・コミットメッセージのどれにも書かない。
  - 環境の値は、git に入れない `wrangler.jsonc` に置く。`wrangler.example.jsonc` とテストには、`example.com`、`192.0.2.1`、`example.cloudflareaccess.com`、0 が 64 個の AUD のような例の値を書く。
  - 自分のメニューは、`PUT /api/menu` で帳面に入れる。`src/domain/sample-menu.json` は、誰のものでもない見本のままにする。
- **秘密の値は Worker の secret だけに置く。** `wrangler secret put` に標準入力で渡し、コマンドの引数・ファイル・ログに出さない。今使う secret は、カードの文を Claude に頼む `ANTHROPIC_API_KEY` だけ。使わない secret は宣言しない。
- **本物の LLM には、手元からもテストからも送らない。** 手元では `npm run fake-llm` の偽の LLM に、テストでは `src/worker/testing/fake-llm.ts` に答えさせる。
- **`/api` は、Access の JWT を確かめてから通す。** workers.dev とプレビューの URL は Access を通らないので出さない。データを変えるリクエストは、同じ origin のページからだけ受ける。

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
- メニューと記録は、SQLite の Durable Object `Notebook` 1 つ（`idFromName("me")`）に置く。初めて起きたときに、見本のメニューを入れる。
- 日の変わり目は vars の `TIME_ZONE` で決め、週は月曜に始まる。今日が何日かは Worker が決め、画面からは受け取らない。
- 外から来るデータ（リクエストの本文、vars、帳面に書いたメニュー）は、入口で確かめて型に直す。中では確かめ直さない。
- 今日の値（今日の分数、毎日の目標、練習ごとの進み、続いた日数、今週の回数）は、`src/domain/today.ts` の純粋な関数で出す。カードの復習の箱と今日のカードの並びは `src/domain/cards.ts`、仕事の状態の進め方は `src/domain/jobs.ts`。Worker と画面は、`src/domain` の型を共有する。
- 時間のかかる LLM の仕事（文を作るなど）は、帳面の `jobs` 表に並べてすぐ答え、帳面の `alarm()` で 1 つずつ動かす。`ctx.waitUntil` は使わない。状態は `queued`・`running`・`done`・`failed` で、`advance()` が決めた道でだけ進める。動かしたまま止まった仕事は、次の alarm が並べ直すか失敗にする。仕事の種類を足すときは、`JobKinds` に足す。
- LLM の答えは外から来たデータとして扱い、入口（`src/worker/card-writer.ts` など）で確かめて型に直す。形が違えば、投げずに仕事をわけ付きで失敗にする。LLM は `src/worker/llm.ts` の `Llm` の形で頼み、Claude は fetch、Qwen は Workers VPC の `MESH` バインディング越しに送る。`MESH` は手元で動かないので、`npm run dev` は `--local` で動かす。
- 入口は 2 つある。`src/worker/index.ts` は本番の入口で、Access の JWT を確かめる。`src/worker/dev.ts` は `npm run dev` だけが使い、Access を通らない代わりに、127.0.0.1 のこのページからのリクエストだけを通す。
- 画面は Preact・TypeScript・Vite。Service Worker（`src/sw`）は画面の外枠だけを取っておき、`/api` と `/cdn-cgi/` には手を出さない。
- テストは Vitest。`src/worker/*.test.ts` は、wrangler の test harness で Worker を workerd の上で動かす。Access の鍵は、テストの中で作る。

## フォルダ

| 場所 | 中身 |
|---|---|
| `src/domain` | メニュー・記録・今日の値の型と純粋な関数。見本のメニュー |
| `src/worker` | Worker の入口、`/api` の経路、Access の確かめ、設定、Durable Object |
| `src/worker/testing` | テストと手元が使う、Access の代わり、Worker の起動、偽の LLM |
| `src/web` | 画面、マニフェスト、アイコン、`_headers` |
| `src/sw` | Service Worker |
| `tools` | アイコンを描く道具（`npm run icons`）、画面を撮る道具（`npm run screenshot`）、偽の LLM を動かす道具（`npm run fake-llm`） |
