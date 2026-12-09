# eigo-training-app

[日本語版 README](README.ja.md)

A personal PWA for English speaking practice. You open it from the iPhone home screen. The 今日 (today) screen shows today's practice menu, lets you log minutes and counts, and shows today's minutes, your streak and this week's counts. The カード (cards) screen shows a Japanese sentence for a scene from daily life or work; you say it in English, flip the card to check, and mark it 言えた (said it) or もう一度 (again). An LLM writes the cards in batches, and spaced repetition decides when each card comes back. One Cloudflare Worker serves the app and its API, and Cloudflare Access decides who may open it.

The rules for contributors are in `AGENTS.md`. The visual rules are in [DESIGN.md](DESIGN.md).

## Requirements

- A Cloudflare account with a domain in it. The Worker runs on a custom domain under a zone you have on Cloudflare. It uses Workers, a Durable Object with SQLite storage, and Cloudflare Access.
- An Anthropic API key, for writing the cards with Claude. To write them with Qwen instead, an Ollama server that the Worker reaches through Cloudflare Mesh (a Workers VPC network binding).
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

	The local entry runs with `--local`, because the Workers VPC binding that reaches Qwen has no local version. Wrangler warns that the `ANTHROPIC_API_KEY` secret is missing. You do not need it to try the cards: run the fake LLM below.

4. To write cards without a real LLM, start the fake LLM in another terminal, then start the app with `ANTHROPIC_BASE_URL` pointing at it. The fake answers with fixed sample cards. Only the local entry reads `ANTHROPIC_BASE_URL`, accepts only a `http://127.0.0.1` or `http://localhost` URL, and sends no key to it.

	```sh
	npm run fake-llm
	npm run dev -- --var ANTHROPIC_BASE_URL:http://127.0.0.1:8788
	```

	`npm run fake-llm -- --delay 5000` waits 5 seconds before each answer, so you can see the screen while the cards are being written. To try the Qwen path against the fake, also pass `--var QWEN_URL:http://127.0.0.1:8788` and switch the provider with `PUT /api/settings`.

The local entry skips Access. It still accepts only requests that come from its own page. A `GET` from `curl` needs `Sec-Fetch-Site: same-origin`, and a `POST` or `PUT` needs `Origin: http://127.0.0.1:8787`:

```sh
curl -H 'Sec-Fetch-Site: same-origin' http://127.0.0.1:8787/api/today
curl -H 'Origin: http://127.0.0.1:8787' -d '{"itemId":"shadowing","amount":10}' http://127.0.0.1:8787/api/log
```

To check everything before you commit, run `npm run check`. It runs the type check, the tests and a dry-run build with `wrangler.example.jsonc`. The tests never call a real LLM. They answer with the same fake.

## Set it up on Cloudflare

Create the Access application before the first deploy. The custom domain is public the moment the Worker is deployed.

1. Pick an unused hostname under your zone, such as `eigo.example.com`.
2. In Cloudflare Zero Trust, create a self-hosted Access application for that hostname. Give it a policy that admits only you.
3. In `wrangler.jsonc`, set the hostname in `routes`, your team domain in `ACCESS_TEAM_DOMAIN`, the application's AUD tag in `ACCESS_AUD`, and your time zone in `TIME_ZONE`. While the Access values are still the example values, every `/api` request answers `500` with `misconfigured`.
4. Store the Anthropic API key as a Worker secret. Wrangler asks for the value, so it never appears in a command line or a file. Until the secret exists, `POST /api/cards/generate` answers `500` with `misconfigured`. `CLAUDE_MODEL` sets the model, a fast and cheap Haiku in the example.

	```sh
	npx wrangler secret put ANTHROPIC_API_KEY
	```

5. To write cards with Qwen, run Ollama on a machine in your Cloudflare Mesh network and set its Mesh IPv4 address and port in `QWEN_URL` and the model in `QWEN_MODEL`. The Worker reaches it through the `MESH` VPC network binding. Mesh routes by IP only, so `QWEN_URL` takes an address, not a host name. While `QWEN_URL` is still the example value, choosing Qwen makes `POST /api/cards/generate` answer `500` with `misconfigured`.
6. Deploy with `npx wrangler deploy`.
7. Check the gate. Open the hostname in a private window, and Access should ask you to sign in. `curl https://<hostname>/api/today` without a sign-in should not reach the app.
8. Load your own menu. Sign in on a computer, open the app, and run `PUT /api/menu` from the browser console:

	```js
	await fetch("/api/menu", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(menu) });
	```

9. On the iPhone, open the app in Safari and choose **Add to Home Screen** from the share menu.

The only secret is `ANTHROPIC_API_KEY`. `workers_dev` and `preview_urls` stay `false` because those URLs do not pass Access.

## Menu format

The menu is an ordered JSON list. A daily item counts minutes. A weekly item counts times and needs a `max`. `optional` items are left out of the daily goal. The sample is in [src/domain/sample-menu.json](src/domain/sample-menu.json).

```json
[
	{ "id": "shadowing", "label": "シャドーイング", "cadence": "daily", "target": { "kind": "minutes", "min": 10 } },
	{ "id": "talk", "label": "英語で人と話す", "cadence": "weekly", "target": { "kind": "times", "min": 1, "max": 2 } }
]
```

An `id` uses lower-case letters, digits and `-`. Keep the same `id` for the same practice when you replace the menu, so that the old logs still count.

A daily item can carry `"activity": "cards"`. The cards screen then logs the minutes you spend on it to that item, and when that item is the next one to do, the button at the bottom of the 今日 screen opens the cards screen. At most one item links to the cards screen.

## Cards

Each card is a short Japanese sentence and the English you would say in that moment. `POST /api/cards/generate` asks the LLM for 10 cards and answers at once with a job. The Durable Object runs the job from its alarm, so it carries on after you close the app. An English sentence that is already in the notebook is not added again.

Answering 言えた sends a card to the next box. The boxes wait 1, 2, 4, 8 and 16 days, and a card in the last box comes back every 16 days. もう一度 puts the card back in box 1 and shows it again later the same day. Each day shows the cards that are due, then up to 10 new cards.

The settings choose the LLM (`claude` or `qwen`) and the scenes the cards are written for. The repository ships a generic list of scenes. Replace it with your own from the browser console:

```js
await fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: "claude", scenes: ["店で頼む", "上司に相談する"] }) });
```

## API

Every route sits behind Access in production. Every answer is JSON.

| Method | Path | Body | Answer |
|---|---|---|---|
| `GET` | `/api/today` | | Today's view |
| `POST` | `/api/log` | `{"itemId": "shadowing", "amount": 10}` | Today's view |
| `POST` | `/api/log/undo` | `{"entryId": 12}` | Today's view |
| `GET` | `/api/menu` | | The menu |
| `PUT` | `/api/menu` | The menu | The menu |
| `GET` | `/api/cards/session` | | Today's cards: the queue, how many you said today, the latest job |
| `POST` | `/api/cards/:id/review` | `{"result": "said"}` or `{"result": "again"}` | Today's cards |
| `POST` | `/api/cards/generate` | `{}` | The job, with `202` |
| `GET` | `/api/jobs/:id` | | The job |
| `GET` | `/api/settings` | | The settings |
| `PUT` | `/api/settings` | `{"provider": "claude", "scenes": ["..."]}` | The settings |

`amount` is minutes for a daily item and times for a weekly item. `POST /api/log/undo` removes that entry only when it is the last entry for its item today. Sending it again does nothing more. `POST /api/cards/generate` returns the unfinished job instead when there is one. A job's `status` moves from `queued` to `running`, then to `done` with a `result` or to `failed` with an `error` (`{"reason": "...", "detail": "..."}`). A refusal is `{"reason": "..."}` with one of these statuses: `400` (`badRequest`, `unknownItem`), `401` (`signIn`), `403` (`foreignPage`), `404`, `405`, `409` (`notUndoable`), `500` (`misconfigured`) and `503` (`unavailable`).

## Licence

Apache-2.0
