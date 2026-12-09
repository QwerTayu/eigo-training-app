# eigo-training-app

[日本語版 README](README.ja.md)

A personal PWA for English speaking practice. You open it from the iPhone home screen. The 今日 (today) screen shows today's practice menu, lets you log minutes and counts, and shows today's minutes, your streak and this week's counts. One Cloudflare Worker serves the app and its API, and Cloudflare Access decides who may open it.

The rules for contributors are in `AGENTS.md`. The visual rules are in [DESIGN.md](DESIGN.md).

## Requirements

- A Cloudflare account with a domain in it. The Worker runs on a custom domain under a zone you have on Cloudflare. It uses Workers, a Durable Object with SQLite storage, and Cloudflare Access.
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

The local entry skips Access. It still accepts only requests that come from its own page. A `GET` from `curl` needs `Sec-Fetch-Site: same-origin`, and a `POST` or `PUT` needs `Origin: http://127.0.0.1:8787`:

```sh
curl -H 'Sec-Fetch-Site: same-origin' http://127.0.0.1:8787/api/today
curl -H 'Origin: http://127.0.0.1:8787' -d '{"itemId":"shadowing","amount":10}' http://127.0.0.1:8787/api/log
```

To check everything before you commit, run `npm run check`. It runs the type check, the tests and a dry-run build with `wrangler.example.jsonc`.

## Set it up on Cloudflare

Create the Access application before the first deploy. The custom domain is public the moment the Worker is deployed.

1. Pick an unused hostname under your zone, such as `eigo.example.com`.
2. In Cloudflare Zero Trust, create a self-hosted Access application for that hostname. Give it a policy that admits only you.
3. In `wrangler.jsonc`, set the hostname in `routes`, your team domain in `ACCESS_TEAM_DOMAIN`, the application's AUD tag in `ACCESS_AUD`, and your time zone in `TIME_ZONE`. While the Access values are still the example values, every `/api` request answers `500` with `misconfigured`.
4. Deploy with `npx wrangler deploy`.
5. Check the gate. Open the hostname in a private window, and Access should ask you to sign in. `curl https://<hostname>/api/today` without a sign-in should not reach the app.
6. Load your own menu. Sign in on a computer, open the app, and run `PUT /api/menu` from the browser console:

	```js
	await fetch("/api/menu", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(menu) });
	```

7. On the iPhone, open the app in Safari and choose **Add to Home Screen** from the share menu.

The app needs no secrets. `workers_dev` and `preview_urls` stay `false` because those URLs do not pass Access.

## Menu format

The menu is an ordered JSON list. A daily item counts minutes. A weekly item counts times and needs a `max`. `optional` items are left out of the daily goal. The sample is in [src/domain/sample-menu.json](src/domain/sample-menu.json).

```json
[
	{ "id": "shadowing", "label": "シャドーイング", "cadence": "daily", "target": { "kind": "minutes", "min": 10 } },
	{ "id": "talk", "label": "英語で人と話す", "cadence": "weekly", "target": { "kind": "times", "min": 1, "max": 2 } }
]
```

An `id` uses lower-case letters, digits and `-`. Keep the same `id` for the same practice when you replace the menu, so that the old logs still count.

## API

Every route sits behind Access in production. Every answer is JSON.

| Method | Path | Body | Answer |
|---|---|---|---|
| `GET` | `/api/today` | | Today's view |
| `POST` | `/api/log` | `{"itemId": "shadowing", "amount": 10}` | Today's view |
| `POST` | `/api/log/undo` | `{"entryId": 12}` | Today's view |
| `GET` | `/api/menu` | | The menu |
| `PUT` | `/api/menu` | The menu | The menu |

`amount` is minutes for a daily item and times for a weekly item. `POST /api/log/undo` removes that entry only when it is the last entry for its item today. Sending it again does nothing more. A refusal is `{"reason": "..."}` with one of these statuses: `400` (`badRequest`, `unknownItem`), `401` (`signIn`), `403` (`foreignPage`), `404`, `405`, `409` (`notUndoable`), `500` (`misconfigured`) and `503` (`unavailable`).

## Licence

Apache-2.0
