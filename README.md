# eigo-training-app

[日本語版 README](README.ja.md)

A personal PWA for English speaking practice. You open it from the iPhone home screen. The 今日 (today) screen shows today's practice menu, today's minutes, your streak and this week's counts. Tapping a practice opens a sheet that says what to do for it; when you finish, you log the minutes or the count there, attach the URL of the material you used with how hard it felt, and undo today's logs one at a time. The sheet of an item that takes a URL also lists material candidates that Claude found on the web, each link checked first. The カード (cards) screen shows a Japanese sentence for a scene from daily life or work; you say it in English, flip the card to check, and mark it 言えた (said it) or もう一度 (again). You can add why you pressed もう一度, such as a phrase that did not come or a grammar mistake. With 通して録音する (record the session) on, the screen records while you answer as usual, and an LLM later checks for each card whether what you said means the same with correct grammar, and sends back the cards you got wrong. An LLM writes the cards in batches, and spaced repetition decides when each card comes back. The 録音 (recording) screen records you talking about a topic. Workers AI turns the recording into text, the app counts words per minute and pauses, and an LLM corrects what you said. The mistakes in each correction turn into cards on their own, with nothing to collect by hand. The 記録 (history) screen charts those numbers over your measured recordings, counts your grammar mistakes by kind, lists the phrases you could not say on the cards, charts your daily minutes over the last four weeks, and lists the materials you attached to your logs. One Cloudflare Worker serves the app and its API, and Cloudflare Access decides who may open it.

The rules for contributors are in `AGENTS.md`. The visual rules are in [DESIGN.md](DESIGN.md).

## What v1 does

- **Today**: the daily and weekly practice menu, today's minutes and the streak, and the suggested next practice with its reason. Logging from the practice sheet, a stopwatch, the material's URL and how hard it felt, past materials and material candidates. Parts of a book (chapters and their end tests): the next part to do, the test score on each log, and reviewing the parts with low scores after the first lap.
- **Cards**: spaced-repetition cards where you read Japanese and say it in English. Reasons for missing a card, recorded session checks, and cards made from recording mistakes.
- **Recording and correction**: measured, practice and picture-description recordings. Transcription, words per minute and silences, and a correction with a rewrite. Workers AI draws the pictures, and a picture comes back after two weeks so you can compare.
- **History**: paste the Markdown summary of an English call (written by an AI call partner) to log one practice and turn the expressions you pick into cards; measured recordings over time (every topic in one chart, and tapping a topic grays out the others), mistakes by kind, phrases you missed, daily minutes and attached materials.
- **Notifications**: at the times you set, a notification when today's goal is not met.
- **Settings**: topics, picture scenes, proper nouns, the menu, notifications, material preferences, cards, the LLM, and deleting records.

## Requirements

- A Cloudflare account with a domain in it. The Worker runs on a custom domain under a zone you have on Cloudflare. It uses Workers, a Durable Object with SQLite storage, Workers AI, and Cloudflare Access.
- An Anthropic API key, for writing the cards and correcting recordings with Claude. To use Qwen instead, an Ollama server that the Worker reaches through Cloudflare Mesh (a Workers VPC network binding).
- Node.js 24, 26 or later, or 22.18 or later in the 22 line. The same range is in `engines` in `package.json`.
- Google Chrome, for `npm run icons`, `npm run screenshot` and the icon test. The test skips itself when Chrome is missing. Set `CHROME` to use another path.

## Run it on your computer

1. Install the packages.

	```sh
	npm install
	```

2. Copy the example config. `wrangler.jsonc` is ignored by git.

	```sh
	cp wrangler.example.jsonc wrangler.jsonc
	```

3. Start the local entry. It builds the page, then serves the page and the API on `http://127.0.0.1:8787` only.

	```sh
	npm run dev
	```

	The local entry runs with `--local`, because the Workers VPC binding that reaches Qwen and the Workers AI binding have no local version. Wrangler warns that the `ANTHROPIC_API_KEY` secret is missing. You do not need it to try the cards or the recordings: run the fakes below.

4. To try the cards and the recordings without a real LLM or Workers AI, start the fakes in another terminal. Then start the app with `ANTHROPIC_BASE_URL` and `WHISPER_URL` pointing at them. The fake LLM answers with fixed sample cards and a fixed sample correction. The fake whisper finds the loud parts of the recording and places the words of a fixed sample talk there, so the pauses you leave still count. The fake LLM also answers a material search with fixed sample candidates, and answers the link checks (YouTube and Spotify oEmbed, and other sites). When `ANTHROPIC_BASE_URL` is a local URL, the local entry sends the link checks there too, never to the real YouTube, Spotify or sites. Only the local entry reads `ANTHROPIC_BASE_URL` and `WHISPER_URL`. It accepts only a `http://127.0.0.1` or `http://localhost` URL and sends no key to it.

	```sh
	npm run fake-llm
	npm run dev -- --var ANTHROPIC_BASE_URL:http://127.0.0.1:8788 --var WHISPER_URL:http://127.0.0.1:8788
	```

	`npm run fake-llm -- --delay 5000` waits 5 seconds before each answer, so you can see the screens while the work runs. To try the Qwen path against the fake, also pass `--var QWEN_URL:http://127.0.0.1:8788` and switch the LLM on the settings screen.

The local entry skips Access. It still accepts only requests that come from its own page. A `GET` from `curl` needs `Sec-Fetch-Site: same-origin`, and a `POST` or `PUT` needs `Origin: http://127.0.0.1:8787`:

```sh
curl -H 'Sec-Fetch-Site: same-origin' http://127.0.0.1:8787/api/today
curl -H 'Origin: http://127.0.0.1:8787' -d '{"itemId":"shadowing","amount":10}' http://127.0.0.1:8787/api/log
```

To check everything before you commit, run `npm run check`. It runs the type check, the tests and a dry-run build with `wrangler.example.jsonc`. The tests never call a real LLM or Workers AI. They answer with the same fakes.

## Set it up on Cloudflare

Create the Access application before the first deploy. The custom domain is public the moment the Worker is deployed.

1. Pick an unused hostname under your zone, such as `eigo.example.com`.
2. In Cloudflare Zero Trust, create a self-hosted Access application for that hostname. Give it a policy that admits only you.
3. In `wrangler.jsonc`, set the hostname in `routes`, your team domain in `ACCESS_TEAM_DOMAIN`, the application's AUD tag in `ACCESS_AUD`, and your time zone in `TIME_ZONE`. While the Access values are still the example values, every `/api` request answers `500` with `misconfigured`.
4. Store the Anthropic API key as a Worker secret. Wrangler asks for the value, so it never appears in a command line or a file. Until the secret exists, `POST /api/cards/generate` answers `500` with `misconfigured`. `CLAUDE_MODEL` sets the model, a fast and cheap Haiku in the example.

	```sh
	npx wrangler secret put ANTHROPIC_API_KEY
	```

5. Keep the `AI` binding from `wrangler.example.jsonc` in `wrangler.jsonc`. The Worker transcribes recordings with Workers AI (`@cf/openai/whisper-large-v3-turbo`), which bills by the minute of audio. Without the binding, a recording's transcription fails with `misconfigured`.
6. To use Qwen, run Ollama on a machine in your Cloudflare Mesh network and set its Mesh IPv4 address and port in `QWEN_URL` and the model in `QWEN_MODEL`. The Worker reaches it through the `MESH` VPC network binding. Mesh routes by IP only, so `QWEN_URL` takes an address, not a host name. While `QWEN_URL` is still the example value, choosing Qwen makes `POST /api/cards/generate` answer `500` with `misconfigured`.
7. To get a notification on days you are behind your daily goal, create the sender's keys (VAPID). The command below creates them, stores the private key as the `VAPID_PRIVATE_KEY` secret through standard input, and prints only the public key. Set the public key in `VAPID_PUBLIC_KEY` in `wrangler.jsonc`, and a contact (an `https://` URL or a `mailto:` address) in `VAPID_SUBJECT`. The cron in `triggers` wakes the Worker every 5 minutes. When a time from the settings has passed and the daily goal is not met, the Worker notifies every device that turned notifications on. Without `VAPID_PUBLIC_KEY`, the app sends no notifications.

	```sh
	npm run vapid-keys
	```

8. Deploy with `npx wrangler deploy`.
9. Check the gate. Open the hostname in a private window, and Access should ask you to sign in. `curl https://<hostname>/api/today` without a sign-in should not reach the app.
10. Enter your own menu, recording topics, proper nouns, material preferences and card scenes. Open the app, tap 設定 at the top right of the 今日 screen, edit each section and press 保存する in that section. Delete the sample topics and items, then add your own.

11. On the iPhone, open the app in Safari and choose **Add to Home Screen** from the share menu. Allow the microphone when the 録音 screen first asks for it.
12. To get notifications, open the app from the Home Screen, write the times under 通知 in 設定 and save them, then press この端末で通知を受け取る and allow notifications. Press 試しに送る to check that one arrives. An iPhone receives notifications only when the app is opened from the Home Screen.

The secrets are `ANTHROPIC_API_KEY`, and `VAPID_PRIVATE_KEY` when you use notifications. `workers_dev` and `preview_urls` stay `false` because those URLs do not pass Access.

## Menu format

The 練習のメニュー section of the settings screen edits the menu. Through the API, the menu is an ordered JSON list. A daily item counts minutes. A weekly item counts times and needs a `max`. `optional` items are left out of the daily goal. `steps` lists what to do, up to 8 lines of 80 characters, and the item's sheet numbers them. `takesSource: true` adds a field for the material's URL and a memo to the item's sheet. Items without `steps` or `takesSource` read as having no steps and no URL field. The sample is in [src/domain/sample-menu.json](src/domain/sample-menu.json). The sample goes in only when the notebook is first created. Changing the sample does not change the menu of an existing notebook, so to use the sample's steps (such as the six shadowing lines), rewrite them in the 練習のメニュー section of the settings screen.

```json
[
	{
		"id": "shadowing",
		"label": "シャドーイング",
		"cadence": "daily",
		"target": { "kind": "minutes", "min": 10 },
		"steps": ["英文を見ずに、何回か聞く", "英文を読み、知らない語と意味を確かめる"],
		"takesSource": true
	},
	{ "id": "talk", "label": "英語で人と話す", "cadence": "weekly", "target": { "kind": "times", "min": 1, "max": 2 } }
]
```

An `id` uses lower-case letters, digits and `-`. Keep the same `id` for the same practice when you replace the menu, so that the old logs still count. The settings screen gives an item it adds a random `id` and never lets you change it, so renaming an item or changing its target keeps it the same practice. Deleting an item keeps its old logs, and they still count toward that day's minutes and the 記録 screen.

A daily item can carry `"activity": "cards"` or `"activity": "recording"`. That screen then logs the minutes you spend on it to that item. The cards screen counts while it shows a card. The recording screen counts from your first recording until you leave the screen. When the next item to do is linked to the cards or the recording screen, the button at the bottom of the 今日 screen opens that screen. For any other item, it opens the item's sheet. Each screen links to one item at most. On the settings screen, choose the link under 画面と結び付ける練習.

A daily item with `"activity": "call"` (通話のまとめ on the settings screen) becomes your English call practice. Its sheet shows a box to paste the call summary into, and logging from it records the call minutes on that item and one time on the weekly item you pick. Make the item optional to keep the daily goal as it is while the minutes still count toward today's minutes and your streak.

## Practice sheet

Tapping a practice on the 今日 screen does not log it. It opens a sheet with the item's progress, its steps, and the buttons to log it.

- A daily item offers four amounts around its lower target, 5 minutes apart, with the target chosen. 終わった、10 分を記録 logs the chosen minutes. A weekly item logs 1 回 (one time).
- An item linked to the cards or the recording screen puts 〇〇の画面で始める first. Its log button logs the minutes without that screen.
- 今日の記録を 1 つ戻す removes the newest log of that item today. Press it again to remove the one before. It shows only while the item has a log today.
- An item with `takesSource` shows a URL field, a 貼り付け (paste) button that reads the clipboard, and a memo field once the URL is written. The URL must start with `http://` or `https://`. The app does not fetch the page or its title. While the URL field is empty, the sheet lists up to 5 materials logged with this item, the most recently logged first, and tapping one fills in its URL and memo. The 開く (open) link at the right end of each row opens that material in a new tab and fills in nothing. While the URL field holds a well-formed URL, a 開く link that opens it in a new tab takes the place of 貼り付け. Materials logged with other items are not listed. Once a URL is typed, pasted or picked, the sheet shows which day of that material today is for this item, as 「この教材は今日で 3 日目」. It counts the days with a log of this item with that URL and adds today when today has none yet, so the number stays the same before and after you log. Pasting a URL you used before fills in its memo too. Once a URL is written, the memo field is followed by five feedback chips, 速すぎ (speech too fast), 難しい (words or content too hard), ちょうど (just right), 易しい (too easy) and 遅すぎ (speech too slow). Pressing one is optional. The feedback goes with the log, and the list of materials adds the newest feedback to its line, as in 「12月9日まで 2 日使った・速すぎ」. Clearing the URL clears the memo and the feedback. When you start the recording screen from the sheet with a URL, each recording you send from that screen carries the URL, and the minutes it logs when you leave carry the URL and the memo. The recording's result shows the URL. The 記録 screen lists the logs with a URL, newest first.

## Material candidates

While the URL field is empty, the sheet of a `takesSource` item lists up to 3 material candidates below 前に使った教材. Claude finds them on the web as shadowing material (videos or podcasts), and the Worker checks each link before the sheet shows it. Tapping a candidate fills in its URL, with its title as the memo. The 開く (open) link at the right end of each row opens the candidate in a new tab and fills in nothing.

- When it searches. When the sheet opens, the page asks for a search if one of these holds: no search yet; 7 days since the last search; the current material (the newest one logged with this item) has been used on 5 days, and it had not reached 5 days at the last search. Searches on these rules run at most once a day. You can also ask with ほかの候補を探す, once a day. Failed searches do not count, but you can ask at most 3 times a day.
- Which level. There are three levels: made for learners (slow, clear), talks (TED-style talks, tech talks), and talk shows (fast, casual, British English too). The first search looks for learner material. Feedback logged since the last search moves the level. 易しい (too easy) and 遅すぎ (too slow) count as votes to go up, 速すぎ (too fast) and 難しい (too hard) as votes to go down, and ちょうど (just right) counts for neither. 3 or more up votes, more than the down votes, move it up one step, and 3 or more down votes, more than the up votes, move it down one step. The notebook keeps the five kinds of feedback apart, and the search request gives Claude each count.
- What it looks for. The prompt asks for sit-down talks, Q&A, interviews, podcasts and talks, and leaves out vlogs with little speech, Shorts and music-heavy videos. For a podcast, it asks for the Spotify page of the episode (`https://open.spotify.com/episode/<id>`). When Claude finds an episode only on Apple Podcasts or another site, it searches for the same episode on Spotify, and gives the other link only when the episode is not there. Claude cannot read transcripts, so it judges the format from titles and descriptions. It looks first at the favourite channels and interests from the 教材の候補 section of the settings, and for a vlog creator it looks for their Q&A or sit-down episodes. Materials you have logged are never candidates.
- How links are checked. For a YouTube candidate, the Worker asks the official oEmbed endpoint (`https://www.youtube.com/oembed`) and drops videos it does not answer for. The title and channel come from oEmbed, never from Claude. Shorts URLs are dropped without asking. For a Spotify episode, the Worker asks Spotify's official oEmbed endpoint (`https://open.spotify.com/oembed`) with the URL trimmed to `https://open.spotify.com/episode/<id>`, and drops episodes it does not answer for. The title comes from oEmbed. Spotify's oEmbed has no show name, so the show name is the one Claude wrote. Spotify pages that are not an episode, such as a show, are dropped without asking. For another site, the Worker sends HEAD (GET if HEAD is refused) and drops it without a 2xx answer. Each check waits 5 seconds at most. When no candidate passes, the sheet says so.

A search asks Claude twice. The first request adds the web search tool (`web_search_20250305`, at most 5 searches) to a Messages API call. The second asks Claude to copy the candidates out of those notes as JSON with structured outputs. Web search answers carry citations, so one request never combines them with structured outputs. The model is `CLAUDE_MODEL`, and the search uses Claude even when the settings choose Qwen, since only Claude can search the web. Besides tokens, each search costs $0.01 ($10 per 1,000 searches).

## Cards

Each card is a short Japanese sentence and the English you would say in that moment. `POST /api/cards/generate` asks the LLM for 10 cards and answers at once with a job. The Durable Object runs the job from its alarm, so it carries on after you close the app. An English sentence that is already in the notebook is not added again.

Answering 言えた sends a card to the next box. The boxes wait 1, 2, 4, 8 and 16 days, and a card in the last box comes back every 16 days. もう一度 puts the card back in box 1 and shows it again later the same day. Each day shows the cards that are due, then up to 10 new cards. New cards made from your recordings come before the others.

After you flip a card, the back shows the English, one other natural way to say it, the grammar pattern the card practices with a one-line rule in Japanese, and a fixed expression with its meaning when the sentence has one. A card made from a recording also shows what you said, why it was corrected, and a link to the recording. Cards written before these fields existed show the English only. Above the answer buttons, the screen shows how to judge your answer. Press 言えた when the meaning got across with no grammar mistake and you started within about 3 seconds, even in different words. Press もう一度 when you got stuck, made a grammar mistake (tense, articles, word order), or changed the meaning. 隠す hides this rule on that device. The settings bring it back.

### Why you pressed もう一度

When you press もう一度, the screen does not move on yet. In place of the answer buttons, it asks why. Pick one reason to send it with the answer, or press 飛ばす (skip) to send the answer without one. 言えた still sends with one press.

- 単語・言い回しが出なかった (a word or phrase did not come) splits the model English into word chips. Tap the words you could not say, then press 次へ (next). Words you pick next to each other become one phrase. You can press 次へ without picking any.
- 文法を間違えた (grammar mistake) shows the same kinds of mistake as the corrections: tense, articles, prepositions, word order, agreement, word choice, and other. Tapping one sends it.
- 詰まった (got stuck) is for an answer that came out, but too slowly. Tapping it sends it.

The reason is kept on that answer's row. The answer still counts once, so the box, the level and the grammar choice work as for a もう一度 without a reason. A session check never rewrites the reason and counts apart from it.

- The next batch gets up to 5 of the phrases you missed most often over the last four weeks. The LLM uses the ones that fit the scenes and the level in new sentences. The line shown while the cards are written says how many phrases it got.
- The 記録 screen lists up to 8 of the phrases you missed most often over the last four weeks under 言えなかった言い回し (phrases you could not say), with the number of 詰まった answers. Case does not matter when the app counts a phrase.
- Grammar reasons show in the 自分で (by you) column of the mistakes table on the 記録 screen, over the last four weeks. A session check can count the same answer, so the column is not added to the counts from corrections and checks. The grammar choice for the next batch does not count these reasons. The card already practices that pattern, and the もう一度 answer already counts against the pattern's progress.

### Checking a session from its recording

Marking 言えた yourself is hard when your wording differs from the card or you made a small grammar slip. Turn on 通して録音する (record the session) in the card settings, and the screen records while the cards are shown, with no change to how you answer. Afterwards an LLM checks each card. The switch is kept in that device's browser only, and starts off.

- It records only while a card is shown. For each card it keeps when the card was shown, flipped and answered, and your own answer. You are taken to speak between showing and flipping.
- It stops when you leave the screen, close the app, finish today's cards, turn the switch off, do nothing for 90 seconds, or reach 5 minutes, and sends the recording if you answered any card. It also sends when you answer after 4 minutes or answer the 40th card, and starts a new recording with the next card. The card on screen when it stops after 90 idle seconds or at 5 minutes is not sent.
- When the microphone is not available, it says so and the cards carry on without recording.

`POST /api/card-checks` takes the WAV and the timings, copies the text of each card, stores them and answers at once. Two jobs then run from the alarm, one after the other:

1. The transcription job gets word timings from whisper, as for recordings, and deletes the audio.
2. The judging job splits the words between the cards. A word belongs to a card when its midpoint falls between 0.3 seconds before the card was shown and 0.8 seconds after it was flipped. When it fits two cards, it goes to the one whose show-to-flip span is closer. English you read aloud after flipping is left out. The cards where something was heard go to the LLM in one request, each with its Japanese, the model answer, the other way to say it, the grammar pattern and what you said. For each card the LLM answers ok, grammar mistake, meaning off or not said, with a corrected sentence, a reason in Japanese and the kind of grammar mistake. A card where nothing was heard is marked not said without asking the LLM.

A card you marked 言えた but the LLM found a grammar mistake in or a meaning change becomes as if you had pressed もう一度 in that session: it goes back to box 1 and is due from that day, so on the same day it comes back at the end of today's cards. That session's 言えた answer is rewritten as もう一度. No answer is added, so the level and grammar choices still count the attempt once, with the corrected result. A card you answered again before the check finished keeps that later answer. Cards you marked もう一度 stay as they are even when they were fine, and so do cards marked not said, because speech recognition can miss short answers.

Under the progress bar, the card screen shows whether it is recording and a 前回の確かめ (last check) link. It lists each card with what you said, the verdict, the corrected sentence and reason, your own answer and the model answer. When a check is done, the device shows a notice once. A failed transcription or check can be queued again from that page, except when no voice was heard. Grammar mistakes found this way count on the 記録 screen's mistake table by kind. They do not count toward choosing the grammar you make most mistakes with, because the cards already drill that grammar and counting them would keep choosing it.

### Level and grammar

Each batch of 10 cards has a level and one or two grammar patterns.

| Level | CEFR | Words |
|---|---|---|
| やさしい (`easy`) | A2 | about 4 to 8 |
| ふつう (`normal`) | B1 | about 6 to 12 |
| 難しい (`hard`) | B2 | about 8 to 16 |

The app drops a sentence that runs more than 2 words over the level's limit. The level starts at the one in the settings, やさしい by default. Each time the app queues a batch, it looks at your answers to the cards written at the current level. It counts only the first answer to each card on each day, and it uses the latest 20 of those. With at least 10, it moves one level up when 80% or more were 言えた, and one level down when 40% or more were もう一度. It writes the new level to the settings and tells you on screen. When you choose a level yourself, the count starts again from the cards written at that level after your choice.

The grammar patterns follow the order taught at school, from the present tense to the subjunctive. The list is in [src/domain/grammar.ts](src/domain/grammar.ts). When the settings name a unit, every card practices that pattern. Without a unit, the batch practices the first pattern you have not yet learned, and mixes in the learned pattern you practiced least recently. A pattern counts as learned when its latest 20 first answers (at least 10) are 80% or more 言えた. Without a unit, when the corrections of the last four weeks hold two or more mistakes on one pattern, the batch practices the pattern with the most mistakes (on a tie, the one with the newest mistake) and mixes in the pattern chosen above.

The 設定 button on the cards screen changes the level and the unit. When cards you have not seen yet are left and no batch is being written, 作り直す discards those cards and writes a new batch with the current settings. Cards you have answered and cards made from your recordings stay.

The settings choose the LLM (`claude` or `qwen`), the scenes the cards are written for, the topics you record, the proper nouns you often say, such as the names of your own projects and tools, and the favourite channels and interests for material searches. The repository ships generic scenes and topics, no proper nouns, and no channels or interests. Replace them with your own on the settings screen. Each section of that screen reads the current settings right before it saves and replaces only its own fields, so the level and the unit you set on the cards screen stay as they are. To change the level and the unit, open the cards screen's settings from the カード section.

Through the API, `PUT /api/settings` replaces the whole settings, so read them first and send every field back, the level and the unit included:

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

Keep the same `id` for the same topic when you replace the settings, so that its old recordings still line up. Renaming a topic on the settings screen keeps its `id`, so its new recordings are compared with the old ones. For a different topic, delete it and add a new one. The screen gives an added topic a random `id`. Deleting a topic keeps its recordings, and its measured recordings stay on the 記録 screen under the title they were recorded with.

## Recordings

You pick a topic on the 録音 screen and record yourself talking about it. A topic is measured, practice or picture.

- A measured topic (`"measured": true`) keeps the conditions the same every time. You get 30 seconds to prepare in your head, then the recording starts. You cannot retake it. Stopping sends it at once. The 記録 screen compares your measured recordings for each topic.
- A practice topic lets you retake the recording before you send it.
- A picture topic (`"picture": true`) shows a new picture each time, and you describe what you see in English. You can retake it like a practice topic. Workers AI FLUX.1 [schnell] (`@cf/black-forest-labs/flux-1-schnell`) draws the picture from the scene in 絵の場面 (picture scenes, in English) that it drew least recently. The picture is a crayon illustration with at most three people or animals, each doing one thing, five to seven objects and a simple background with one or two things that show where it is, so that you can describe all of it in a minute. The sample scenes are single events, such as a boy feeding a cat in a kitchen. The Worker draws the next picture as soon as a recording uses the current one, and 別の絵にする (another picture) draws a new one. The notebook keeps the pictures and drops all but the newest 30. A picture recording's correction always goes to Claude with the picture, whatever LLM the settings choose, and also lists one to three noticeable things in the picture you did not mention (an action, a main object or where something is), in English and Japanese. If you covered them all, it lists none. After every three new pictures you describe, the topic shows one picture you described 14 to 60 days ago once more, in place of a new one. The result compares the numbers with your earlier recording of that picture, and Claude checks which things you missed then you mentioned this time. 新しい絵にする (a new picture) skips it for good. The notebook keeps the pictures that wait to come back even beyond the newest 30. One picture uses about 1% of the daily free Workers AI allowance (10,000 neurons).

Every recording stops at 3 minutes. The page turns the recording into 16 kHz mono 16-bit WAV before it sends it, because iPhone Safari records `audio/mp4` and Chrome records `audio/webm`.

`POST /api/recordings` stores the WAV in the Durable Object and answers at once. Two jobs then run from the alarm, one after the other:

1. The transcription job sends the audio to Workers AI whisper in pieces of at most 30 seconds. Workers AI documents no limit on audio length or size, so the Worker keeps each piece under 1 MB. It cuts each piece at the quietest point in the last 5 seconds before the limit, so a word is not cut in two. When the settings have proper nouns, each piece also carries them, joined with `, `, as whisper's `initial_prompt`, so that whisper spells them that way. Whisper reads at most 223 prompt tokens and drops the earliest ones beyond that. The settings allow up to 40 names of up to 30 characters, 200 characters in all, which stays under that limit. Counted with whisper's tokenizer, 200 characters of tool names come to about 85 tokens, and 200 characters of random letters to about 190. Recorded card sessions send the same prompt. When the text is back, the Worker counts the numbers below and deletes the audio. The app keeps only the text, the word timings, and the numbers. It needs no R2 bucket.
2. The correction job asks the LLM for a natural rewrite of the whole talk, the grammar and word-usage mistakes with a reason in Japanese, and two or three useful phrases. For each mistake, it also asks for its kind (tense, article, preposition, word order, agreement, word choice or other), the grammar pattern it belongs to (one from [src/domain/grammar.ts](src/domain/grammar.ts), or none for errors such as articles), the corrected sentence you were trying to say, and what you meant in Japanese. It also sends the proper nouns from the settings as correct spellings, so the LLM writes them that way in the rewrite, even where whisper misheard them, and never counts them as mistakes.

When the correction is done, the same job turns up to 3 mistakes into cards. The front is what you meant in Japanese, the back is the corrected sentence, the scene is the recording's topic, and the card practices the mistake's grammar pattern when it has one. A mistake whose sentence is already in the notebook is skipped, and the next mistake takes its place. The cards enter the boxes as new cards and come before the other new cards, within the daily limit. Answers to these cards do not count toward the level.

The 記録 screen counts the mistakes in the corrections of measured and practice recordings by kind, over the last four weeks and the four weeks before. Mistakes corrected before kinds existed count as 分類する前 (not classified). Cards a session check found a grammar mistake in count in the same table. Grammar reasons you gave to もう一度 show apart from them, in the 自分で column, over the last four weeks.

The numbers come from the word timings:

- **Words per minute** counts the words from the start of the first word to the end of the last word. A late stop does not lower it.
- **Silences** counts gaps of 2 seconds or more between two words. Silence before the first word and after the last word does not count.
- **Mistakes** is the number of grammar and word-usage mistakes in the correction.

If a job fails, `POST /api/recordings/:id/retry` queues the failed job again. A failed transcription keeps its audio, so the retry sends the same audio.

## Daily report

An outside daily-report system reads one day of English practice from `GET /api/report` and puts it on its report card. `lines` holds Japanese lines to print one per row. `numbers` holds the numbers behind them. The answer never includes transcripts, rewrites or the reasons for corrections.

The report system passes Access with an Access service token. A service token reaches only `GET /api/report`, and only the token whose Client ID is in `ACCESS_REPORT_CLIENT_ID`. Every other path answers `403` with `forbidden`. The Worker tells the two kinds of caller apart by the Access JWT. A JWT with `email` comes from a person who signed in. A JWT with `common_name` comes from a service token, and `common_name` is its Client ID. The example payloads in Cloudflare's [Application token](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/) page show these claims.

### Let the service token in

1. In Cloudflare Zero Trust, create a service token. Cloudflare shows the Client Secret only once, so store it on the report system's side right away.
2. In this app's Access application, add a policy with the Service Auth action, and select the service token in its Include rule. Do not create a separate Access application for the path. It has its own AUD, and the Worker answers `401`.
3. In `wrangler.jsonc`, set `ACCESS_REPORT_CLIENT_ID` in `vars` to the token's Client ID (`<32 hex digits>.access`), then deploy. Without it, every service token gets `403`.

Keep the Client Secret on the report system's machine, where only that system can read it, such as the macOS Keychain or a file with mode `600`. Never put it in this repository, in a Worker secret, in a command line or in a log.

### Read a report

Send the `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers. With curl, write both headers in a file and pass it with `-H @<file>`, so the Client Secret stays out of the command line.

```sh
# ~/.config/eigo-report/access-headers (mode 600)
# CF-Access-Client-Id: 00000000000000000000000000000000.access
# CF-Access-Client-Secret: <Client Secret>
curl --fail-with-body -H @"$HOME/.config/eigo-report/access-headers" "https://eigo.example.com/api/report?day=2026-12-10"
```

`day` is a `YYYY-MM-DD` calendar day in `TIME_ZONE`. Without it, the report is for today. A day after today is refused. The numbers for a past day come from the logs up to that day. Only the goal and the item labels come from the current menu.

An example answer:

```json
{
  "day": "2026-12-10",
  "lines": [
    "英語の練習は25分（目標20分、4日つづいた）",
    "瞬間英作文は2枚言えた",
    "測る録音は1回（115語/分）",
    "シャドーイングは1回"
  ],
  "numbers": {
    "minutes": 25,
    "goal": 20,
    "streak": 4,
    "daily": [
      { "itemId": "shadowing", "label": "シャドーイング", "minutes": 10, "met": true },
      { "itemId": "ja-to-en", "label": "日本語を見て英語で言う", "minutes": 15, "met": true },
      { "itemId": "record-review", "label": "録音して添削", "minutes": 0, "met": false }
    ],
    "weekly": [{ "itemId": "talk", "label": "英語で人と話す", "count": 0, "met": false }],
    "cardsAnswered": 3,
    "cardsSaid": 2,
    "measured": [{ "topic": "住んでいる町を紹介する", "wordsPerMinute": 115, "words": 20, "silences": 1, "mistakes": 4 }],
    "sources": [
      { "itemId": "shadowing", "item": "シャドーイング", "url": "https://example.com/clip", "memo": "TED の 1 分", "dayCount": 3 }
    ]
  }
}
```

`lines` comes in this order.

- The first line is always there. It gives the day's minutes, the daily goal and the streak. On a day with no logs, it reads 英語の練習はまだ (not yet) for today, or 英語の練習はまだ（昨日まで3日つづいた） when the streak up to yesterday is 3. For a past day, it reads 英語の練習はお休み (a day off).
- If you answered cards that day, the next line gives how many you said. It counts the same way as 今日言えた on the cards screen: a card counts when its last answer that day is 言えた. A card that a session check sent back does not count until you say it again that day.
- If measured recordings from that day have transcripts, the next line gives how many there were and the fastest words per minute, as in 測る録音は1回（115語/分） or 測る録音は3回（いちばん速くて115語/分）. Topic names are not shown.
- If logs that day have materials attached, up to two lines follow, one per practice item, the most recently attached first, giving how many times that item was logged that day, as in シャドーイングは1回. Material names and URLs stay out of the lines (other people read the report) and are only in `numbers.sources`.

Long topics, memos and item labels are cut with 「…」. `numbers.streak` is the streak the 今日 screen shows on that day, so a day without logs gives the streak up to the day before. `mistakes` is `null` until the recording is corrected. In `sources`, `item` is `null` for an item no longer in the menu.

A refusal is `{"reason": "..."}`, as on every other path.

| Status | `reason` | When |
|---|---|---|
| `400` | `badRequest` | `day` is malformed or after today |
| `401` | `signIn` | The Access JWT is missing or is not for this app |
| `403` | `forbidden` | `ACCESS_REPORT_CLIENT_ID` is not set, or the request used another service token |
| `500` | `misconfigured` | `ACCESS_REPORT_CLIENT_ID` is malformed or still the example value |
| `503` | `unavailable` | The Worker could not answer, for example because it could not fetch the Access keys |

Access refuses a request with wrong headers, or with a service token that no policy admits, before the Worker sees it. That answer is not this app's JSON.

## API

Every route sits behind Access in production. Every answer is JSON.

| Method | Path | Body | Answer |
|---|---|---|---|
| `GET` | `/api/today` | | Today's view |
| `POST` | `/api/call-notes` | `{"itemIds": ["call", "talk"], "minutes": 30, "cards": [{"ja": "決めにくい選択", "en": "tough call"}]}` | Logs today on each item (1 or 2): one time for a weekly item, the minutes for a daily item. Adds the cards, skipping English already in the notebook: `{"today": ..., "added": 1, "skipped": 0}` |
| `POST` | `/api/log` | `{"itemId": "shadowing", "amount": 10}`, or with `"source": {"url": "https://example.com/a", "memo": "..."}` and optionally `"difficulty": "fast"` | Today's view |
| `POST` | `/api/log/undo` | `{"entryId": 12}` | Today's view |
| `POST` | `/api/records/reset` | `{}` | Today's view, with every count back to 0 |
| `GET` | `/api/menu` | | The menu |
| `PUT` | `/api/menu` | The menu | The menu |
| `GET` | `/api/sources` | | The newest 100 logs with a URL: the URL, the memo, the day, the item and its current label |
| `GET` | `/api/sources?url=https%3A%2F%2Fexample.com%2Fa` | | The logs with that URL, newest first |
| `GET` | `/api/sources/shadowing` | | Every URL logged with that item, one row each: the URL, the memo of the newest log with a memo, the number of days with a log, the last day, and the newest feedback. The most recently logged first |
| `GET` | `/api/materials/shadowing` | | That item's material candidates: the newest search job, the candidates of the newest finished search (its day, level, candidates, how many were dropped, and how many you have logged since), whether a search is due (`due`), and whether you can ask for one (`canAsk`) |
| `POST` | `/api/materials/shadowing/find` | `{"asked": true}` | The material candidates (`202` when a search starts) |
| `GET` | `/api/cards/session` | | Today's cards: the queue, how many you said today, how many you have never answered and how many of those 作り直す would discard, the latest job, the latest check |
| `POST` | `/api/cards/:id/review` | `{"result": "said"}` or `{"result": "again", "reason": ...}` | Today's cards |
| `POST` | `/api/cards/generate` | `{}` or `{"replaceUnseen": true}` | The job, with `202` |
| `GET` | `/api/jobs/:id` | | The job |
| `GET` | `/api/recordings` | | The topics, the 5 newest recordings, and the menu item the screen logs to |
| `POST` | `/api/recordings?topic=town`, optionally `&source=https%3A%2F%2Fexample.com%2Fa` | The recording as `audio/wav`, 16 kHz mono 16-bit, 1 second to 3 minutes | The recording and its job, with `202` |
| `GET` | `/api/recordings/:id` | | The recording, its latest job, its count among measured recordings, the previous recording's numbers, and how many cards its mistakes became |
| `POST` | `/api/recordings/:id/retry` | `{}` | The recording and its job, with `202` |
| `POST` | `/api/card-checks?cards=...`, a JSON list of each card's `cardId`, `shownMs`, `flippedMs`, `answeredMs` and `result`, in milliseconds from the start of the recording | The recording as `audio/wav`, 16 kHz mono 16-bit, 1 second to 5 minutes | The check and its job, with `202` |
| `GET` | `/api/card-checks/:id` | | The check (the copied cards with their timings, and the verdicts) and its latest job |
| `POST` | `/api/card-checks/:id/retry` | `{}` | The check and its job, with `202` |
| `GET` | `/api/history` | | Minutes for each of the last 28 days, the daily goal, the measured recordings for each topic, and the mistakes by kind, the corrected recordings and the checked sessions over the last four weeks and the four weeks before, and the reasons given to もう一度 over the last four weeks (grammar mistakes by kind, phrases you could not say, and 詰まった answers) |
| `GET` | `/api/report`, or `?day=2026-12-09` for a past day | | That day's report lines and numbers. See [Daily report](#daily-report) |
| `GET` | `/api/settings` | | The settings |
| `PUT` | `/api/settings` | `{"provider": "claude", "scenes": ["..."], "topics": [...], "level": "easy", "unit": null, "terms": [], "channels": [], "interests": []}` | The settings |

`amount` is minutes for a daily item and times for a weekly item. A `source` URL must start with `http://` or `https://` and is kept in its normalized form, so `https://Example.com/a` and `https://example.com/a` are the same material. The memo is optional, up to 200 characters. `difficulty` is `fast`, `hard`, `right`, `easy` or `slow`, and goes only with a `source`. Today's view gives each item its `lastEntry` today, with its `id` and `amount`. `POST /api/log/undo` removes that entry only when it is the last entry for its item today. Sending it again does nothing more. The `reason` of `POST /api/cards/:id/review` is one of `{"kind": "words", "missed": ["push back"]}` (the phrases you could not say: up to 20, each up to 160 characters, and the list can be empty), `{"kind": "grammar", "category": "article"}` (a kind id from `src/domain/mistakes.ts`), and `{"kind": "slow"}`. Only an `"again"` answer takes one. Leave it out or send `null` for a もう一度 without a reason. An answer to a card that is not due today keeps no reason either. `POST /api/records/reset` deletes the logs with their URLs, memos and feedback, the answers to the cards with their reasons, the recordings with their audio, transcripts and corrections, the cards made from those recordings, the recorded card sessions with their audio, transcripts and checks, the material searches (running ones too) with their candidates, and the finished jobs. It keeps the menu, the settings and the cards made from scenes, and every card becomes new again. A recording or check job that is queued or running goes with its recording or check, writes nothing when it ends, and sends no card back. A batch of cards being written carries on. Sending it again does nothing more. The 記録を消す button at the bottom of the settings screen sends it after one confirmation. `POST /api/cards/generate` returns the unfinished job instead when there is one. With `replaceUnseen`, it first deletes the cards you have never answered, except those made from your recordings, unless it returns an unfinished job. In `PUT /api/settings`, `level` is `easy`, `normal` or `hard`, and `unit` is a grammar id from `src/domain/grammar.ts` or `null`. Settings without them read as `easy` and `null`. `terms` lists up to 40 proper nouns, each up to 30 characters and 200 characters in all, with no Japanese characters and no name twice. Settings without it read as `[]`. `channels` lists up to 80 favourite channels of up to 80 characters each, and `interests` up to 20 lines of up to 100 characters each. Lines with a line break and repeated lines are refused, and settings without them read as `[]`. `POST /api/materials/:item/find` queues a search and returns `202` only when you can ask (`asked: true`) or a search is due (`asked: false`). While a search runs, or when none is due, it returns the current candidates with `200` and queues nothing. It refuses with `searchedToday` when you cannot ask again today, and with `misconfigured` without a Claude key. `/api/materials` refuses an item that does not take a URL, or is not on the menu, with `unknownItem`. `POST /api/recordings/:id/retry` and `POST /api/card-checks/:id/retry` do nothing when the latest job of that recording or check has not failed. `POST /api/card-checks` skips cards that are not in the notebook and refuses with `unknownCard` when none are left. A job's `status` moves from `queued` to `running`, then to `done` with a `result` or to `failed` with an `error` (`{"reason": "...", "detail": "..."}`). A refusal is `{"reason": "..."}` with one of these statuses: `400` (`badRequest`, `unknownItem`, `unknownTopic`, `unknownCard`), `401` (`signIn`), `403` (`foreignPage`, `forbidden`), `404`, `405`, `409` (`notUndoable`, `searchedToday`), `500` (`misconfigured`) and `503` (`unavailable`).

## Licence

Apache-2.0
