// 手元の入口を workerd で動かし、日報の /api/report を確かめる。帳面は本物の SQLite の Durable Object。
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { TestHarness } from "wrangler";
import type { CardSession } from "../domain/cards.ts";
import { addDays, dayAt } from "../domain/day.ts";
import type { Report } from "../domain/report.ts";
import { example, startApp } from "./testing/local.ts";

const ORIGIN = "http://127.0.0.1:8787";
const today = () => dayAt(Date.now(), String(example.vars?.TIME_ZONE));
const CLIP = "https://example.com/clip";

let app: TestHarness;

beforeAll(async () => {
  app = await startApp({ main: "src/worker/dev.ts" });
}, 60_000);
afterAll(() => app.close());
beforeEach(async () => {
  const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
  for (const table of ["logs", "menu", "card_answers", "card_reviews", "cards", "recordings"]) await storage.exec(`DELETE FROM ${table}`);
  await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });
});

/** このページの JavaScript から送ったリクエスト。 */
function send(path: string, init: { method?: string; body?: unknown } = {}) {
  const { method = "GET", body } = init;
  const fromPage = method === "GET" ? { "Sec-Fetch-Site": "same-origin" } : { Origin: ORIGIN };
  return app.getWorker().fetch(`${ORIGIN}${path}`, {
    method,
    headers: { "CF-Connecting-IP": "127.0.0.1", ...fromPage },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function json<T>(response: Response): Promise<T> {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body as T;
}

const report = async (query = "") => json<Report>(await send(`/api/report${query}`));

/**
 * 3 日続けたシャドーイング（同じ教材）、今日のカードの答え、今日の測る録音と練習の録音を、帳面に入れる。
 * 文字にしたもの・言い直し・間違いのわけには、日報に出てはいけない印を入れる。
 */
async function seed() {
  const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
  for (const [back, memo] of [
    [2, null],
    [1, "TED の 1 分"],
  ] as const) {
    await storage.exec(
      "INSERT INTO logs (day, item_id, unit, amount, created_at, source_url, source_memo) VALUES (?, 'shadowing', 'minutes', 10, 0, ?, ?)",
      addDays(today(), -back),
      CLIP,
      memo,
    );
  }
  await json(await send("/api/log", { method: "POST", body: { itemId: "shadowing", amount: 10, source: { url: CLIP } } }));
  await json(await send("/api/log", { method: "POST", body: { itemId: "ja-to-en", amount: 15 } }));

  for (const [i, en] of ["I'd like a coffee.", "Where is the station?", "It's on me."].entries()) {
    await storage.exec("INSERT INTO cards (scene, ja, en, en_key, created_at) VALUES ('店', ?, ?, ?, 0)", `文${i}`, en, en);
  }
  const ids = (await storage.exec<{ id: number }>("SELECT id FROM cards ORDER BY id")).map(({ id }) => id);
  const answer = async (id: number | undefined, result: string) =>
    json<CardSession>(await send(`/api/cards/${id}/review`, { method: "POST", body: { result } }));
  await answer(ids[0], "said");
  await answer(ids[1], "again");
  await answer(ids[1], "said");
  await answer(ids[2], "again");
  await storage.exec("INSERT INTO card_answers (card_id, day, result, answered_at) VALUES (?, ?, 'said', 0)", ids[2], addDays(today(), -1));

  const feedback = {
    rewrite: "SECRET rewrite",
    mistakes: [1, 2].map(() => ({ said: "SECRET said", better: "SECRET better", why: "SECRET why" })),
    phrases: [{ en: "SECRET phrase", ja: "SECRET" }],
  };
  for (const [mode, wordsPerMinute] of [
    ["measured", 92],
    ["practice", 70],
  ] as const) {
    await storage.exec(
      `INSERT INTO recordings (day, created_at, topic_id, topic_title, mode, duration_ms, transcript, numbers, feedback)
       VALUES (?, 0, 'town', '住んでいる町を紹介する', ?, 60000, 'SECRET transcript', ?, ?)`,
      today(),
      mode,
      JSON.stringify({ words: 90, speakingSeconds: 58.7, wordsPerMinute, silences: 3 }),
      JSON.stringify(feedback),
    );
  }
}

describe("GET /api/report", () => {
  test("今日の練習を、日報の行と数で返す。文字にしたものと添削の文は返さない", async () => {
    await seed();
    const response = await send("/api/report");
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).not.toContain("SECRET");
    const body = JSON.parse(text) as Report;
    expect(body.day).toBe(today());
    expect(body.lines).toEqual([
      "英語の練習は25分（目標20分、3日つづいた）",
      "瞬間英作文は2枚言えた",
      "測る録音は92語/分（住んでいる町を紹介する）",
      "シャドーイングは『TED の 1 分』（3日目）",
    ]);
    expect(body.numbers).toMatchObject({
      minutes: 25,
      goal: 20,
      streak: 3,
      cardsAnswered: 3,
      cardsSaid: 2,
      measured: [{ topic: "住んでいる町を紹介する", wordsPerMinute: 92, words: 90, silences: 3, mistakes: 2 }],
      sources: [{ itemId: "shadowing", item: "シャドーイング", url: CLIP, memo: "TED の 1 分", dayCount: 3 }],
    });
    expect(body.numbers.daily.map(({ itemId, minutes }) => [itemId, minutes])).toEqual([
      ["shadowing", 10],
      ["ja-to-en", 15],
      ["record-review", 0],
    ]);
  });

  test("言えたカードの数は、カードの画面の「今日言えた」と同じ", async () => {
    await seed();
    const { cleared } = await json<CardSession>(await send("/api/cards/session"));
    expect((await report()).numbers.cardsSaid).toBe(cleared);
  });

  test("前の日の日報は、その日までの記録で出す。あとの日の記録とメモは入らない", async () => {
    await seed();
    const twoDaysAgo = addDays(today(), -2);
    const past = await report(`?day=${twoDaysAgo}`);
    expect(past.day).toBe(twoDaysAgo);
    expect(past.lines).toEqual(["英語の練習は10分（目標20分、1日つづいた）", "シャドーイングは example.com の教材（1日目）"]);
    expect(past.numbers).toMatchObject({ cardsAnswered: 0, measured: [], sources: [{ memo: null, dayCount: 1 }] });

    const yesterday = await report(`?day=${addDays(today(), -1)}`);
    expect(yesterday.lines).toEqual(["英語の練習は10分（目標20分、2日つづいた）", "瞬間英作文は1枚言えた", "シャドーイングは『TED の 1 分』（2日目）"]);
    expect((await report(`?day=${addDays(today(), -5)}`)).lines).toEqual(["英語の練習はお休み"]);
  });

  test("今日まだ記録がなければ「まだ」", async () => {
    expect(await report()).toMatchObject({ day: today(), lines: ["英語の練習はまだ"], numbers: { minutes: 0, streak: 0 } });
  });

  test("日の形が違うか、今日より先の日なら 400", async () => {
    for (const day of ["", "yesterday", "2026-02-30", "2026-1-01", addDays(today(), 1)]) {
      const response = await send(`/api/report?day=${day}`);
      expect([response.status, await response.json()], day).toMatchObject([400, { reason: "badRequest" }]);
    }
  });
});
