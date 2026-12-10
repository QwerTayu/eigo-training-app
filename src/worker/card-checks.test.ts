// 手元の入口を workerd で動かし、通して録ったカードの録音を文字にして確かめる /api を確かめる。
// 帳面は本物の SQLite の Durable Object で、仕事は本物の alarm で動く。whisper と LLM だけが testing/fake-llm.ts の偽物。
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { TestHarness } from "wrangler";
import type { CardAttempt, CardCheckView } from "../domain/card-checks.ts";
import type { Card, CardSession } from "../domain/cards.ts";
import type { Job } from "../domain/jobs.ts";
import type { HistoryView } from "../domain/recordings.ts";
import { DEFAULT_SETTINGS } from "../domain/settings.ts";
import { recordingOf } from "./testing/audio.ts";
import { FAKE_JUDGE_REASON, FAKE_SPEECH, type FakeLlm, startFakeLlm } from "./testing/fake-llm.ts";
import { startApp } from "./testing/local.ts";

const ORIGIN = "http://127.0.0.1:8787";

let fake: FakeLlm;
let app: TestHarness;

beforeAll(async () => {
  fake = await startFakeLlm();
  app = await startApp({ main: "src/worker/dev.ts", vars: { ANTHROPIC_BASE_URL: fake.url, WHISPER_URL: fake.url } });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await fake?.close();
});
beforeEach(async () => {
  const store = await storage();
  for (const table of ["card_check_audio", "card_checks", "card_answers", "card_reviews", "cards", "jobs", "settings", "logs", "menu"]) {
    await store.exec(`DELETE FROM ${table}`);
  }
  await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });
  fake.requests.length = 0;
});

const storage = () => app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });

/** 問い合わせの行。 */
async function select<T>(query: string, ...bindings: unknown[]): Promise<T[]> {
  return (await (await storage()).exec(query, ...bindings)) as T[];
}

/** このページの JavaScript から送ったリクエスト。 */
function send(path: string, init: { method?: string; body?: unknown; type?: string; origin?: string } = {}) {
  const { method = "GET", body, type = "application/json", origin = ORIGIN } = init;
  const fromPage = method === "GET" ? { "Sec-Fetch-Site": "same-origin" } : { Origin: origin, "Content-Type": type };
  return app.getWorker().fetch(`${ORIGIN}${path}`, {
    method,
    headers: { "CF-Connecting-IP": "127.0.0.1", ...fromPage },
    ...(body === undefined ? {} : { body: body instanceof Uint8Array ? body : JSON.stringify(body) }),
  });
}

async function json<T>(response: Response, status = 200): Promise<T> {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body).slice(0, 300)).toBe(status);
  return body as T;
}

/** 少し待っては読み直し、`done` になったら返す。仕事は本物の alarm で動く。 */
async function until<T>(path: string, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const value = await json<T>(await send(path));
    if (done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`${path} didn't settle in time`);
}

const session = async () => json<CardSession>(await send("/api/cards/session"));
const answer = async (cardId: number, result: "said" | "again") =>
  json<CardSession>(await send(`/api/cards/${cardId}/review`, { method: "POST", body: { result } }));

/** 文を作る仕事で、見本の 10 枚を帳面に入れる。 */
async function makeCards(): Promise<Card[]> {
  const job = await json<Job>(await send("/api/cards/generate", { method: "POST", body: {} }), 202);
  await until<Job>(`/api/jobs/${job.id}`, ({ status }) => status === "done");
  return [...(await session()).queue];
}

const upload = (cards: readonly CardAttempt[], audio: Uint8Array = TALK, origin = ORIGIN) =>
  send(`/api/card-checks?cards=${encodeURIComponent(JSON.stringify(cards))}`, { method: "POST", body: audio, type: "audio/wav", origin });
const check = async (id: number) => json<CardCheckView>(await send(`/api/card-checks/${id}`));
/** 確かめの仕事が、確かめまで済むか失敗するまで待つ。 */
const settled = (id: number) =>
  until<CardCheckView>(`/api/card-checks/${id}`, ({ check, job }) => check.verdicts !== null || job?.status === "failed");

/**
 * 2 枚を続けて言った 10 秒の録音。1 枚目は 0.5〜3.5 秒、2 枚目は 5〜8 秒に話し、そのほかは黙っている。
 * 偽の whisper は、話したところに FAKE_SPEECH の語を 1 秒 2.5 語で並べる。
 */
const TALK = recordingOf([
  [0.5, false],
  [3, true],
  [1.5, false],
  [3, true],
  [2, false],
]);
const timeline = (first: Card, second: Card, results: readonly ["said" | "again", "said" | "again"] = ["said", "said"]): CardAttempt[] => [
  { cardId: first.id, shownMs: 0, flippedMs: 4000, answeredMs: 4500, result: results[0] },
  { cardId: second.id, shownMs: 4500, flippedMs: 8500, answeredMs: 9000, result: results[1] },
];

describe("通して録ったカードの録音", () => {
  test("置くとすぐ 202 で返り、文字にしてカードごとに分け、LLM に確かめてもらう。カードの文は置いたときのものを写す", async () => {
    const [first, second] = await makeCards();
    if (!first || !second) return expect.unreachable();
    await answer(first.id, "said");
    await answer(second.id, "said");

    const queued = await json<CardCheckView>(await upload(timeline(first, second)), 202);
    expect(queued).toMatchObject({
      check: { durationMs: 10_000, transcribed: false, verdicts: null },
      job: { kind: "transcribeCardCheck", provider: "workersAi", status: "queued" },
    });
    expect(queued.check.cards).toEqual([
      { ...timeline(first, second)[0], ja: first.ja, en: first.en, alt: first.alt, grammar: first.grammar?.id ?? null },
      { ...timeline(first, second)[1], ja: second.ja, en: second.en, alt: second.alt, grammar: second.grammar?.id ?? null },
    ]);

    const done = await settled(queued.check.id);
    expect(done.job).toMatchObject({ kind: "judgeCardCheck", provider: "claude", status: "done", result: { judged: 2, returned: 1 } });
    // 1 秒 2.5 語で 3 秒話したので、1 枚目には最初の 8 語、2 枚目には次の 8 語が入る。
    const words = FAKE_SPEECH.split(" ");
    expect(done.check.verdicts).toEqual([
      {
        verdict: "grammar-mistake",
        said: words.slice(0, 8).join(" "),
        corrected: first.en,
        reason: FAKE_JUDGE_REASON,
        category: "tense",
        returned: true,
      },
      { verdict: "ok", said: words.slice(8, 16).join(" "), returned: false },
    ]);
    // 音は文字にしたら消える。
    expect(await select("SELECT * FROM card_check_audio")).toEqual([]);
    // LLM には、確かめを 1 回だけ頼む。
    expect(fake.requests.filter(({ path }) => path === "/v1/messages")).toHaveLength(2);
  });

  test("言えたにしたのに間違えたカードは、もう一度を押したのと同じになって今日また出る。答えは書き換え、数は増やさない", async () => {
    const [first, second] = await makeCards();
    if (!first || !second) return expect.unreachable();
    await answer(first.id, "said");
    const before = await answer(second.id, "said");
    expect(before.queue.map(({ id }) => id)).not.toContain(first.id);
    expect(before.cleared).toBe(2);

    await settled((await json<CardCheckView>(await upload(timeline(first, second)), 202)).check.id);
    const after = await session();
    // 1 枚目は、今日の残りのいちばん後ろ（もう一度にしたカードの並び）に戻る。言えた数から外れる。
    expect(after.queue.at(-1)?.id).toBe(first.id);
    expect(after.cleared).toBe(1);
    expect(await select("SELECT card_id, box, due = reviewed_on AS today FROM card_reviews ORDER BY card_id")).toEqual([
      { card_id: first.id, box: 1, today: 1 },
      { card_id: second.id, box: 2, today: 0 },
    ]);
    expect(await select("SELECT card_id, result FROM card_answers ORDER BY id")).toEqual([
      { card_id: first.id, result: "again" },
      { card_id: second.id, result: "said" },
    ]);
  });

  test("もう一度にしたカードは、間違いが見つかっても何も変えない", async () => {
    const [first, second] = await makeCards();
    if (!first || !second) return expect.unreachable();
    await answer(first.id, "again");
    await answer(second.id, "said");
    const reviews = await select("SELECT * FROM card_reviews ORDER BY card_id");

    const done = await settled((await json<CardCheckView>(await upload(timeline(first, second, ["again", "said"])), 202)).check.id);
    expect(done.check.verdicts?.map(({ verdict, returned }) => [verdict, returned])).toEqual([
      ["grammar-mistake", false],
      ["ok", false],
    ]);
    expect(done.job).toMatchObject({ result: { returned: 0 } });
    expect(await select("SELECT * FROM card_reviews ORDER BY card_id")).toEqual(reviews);
    expect(await select("SELECT result FROM card_answers ORDER BY id")).toEqual([{ result: "again" }, { result: "said" }]);
  });

  test("確かめるまでに、そのカードにまた答えていれば、あとの答えのままにする。その回の言えたは、もう一度に書き換える", async () => {
    const [first, second] = await makeCards();
    if (!first || !second) return expect.unreachable();
    await answer(first.id, "said");
    await answer(second.id, "said");
    let release = () => {};
    fake.queue({ kind: "hold", until: new Promise<void>((resolve) => (release = resolve)) });
    const { check: queued } = await json<CardCheckView>(await upload(timeline(first, second)), 202);
    await until<CardCheckView>(`/api/card-checks/${queued.id}`, ({ job }) => job?.kind === "judgeCardCheck" && job.status === "running");
    // 次の回に、もう一度答えたことにする。
    await (await storage()).exec("UPDATE card_reviews SET box = 3, reviewed_at = ? WHERE card_id = ?", queued.createdAt + 60_000, first.id);
    const later = await select("SELECT * FROM card_reviews WHERE card_id = ?", first.id);
    release();

    const done = await settled(queued.id);
    expect(done.check.verdicts?.[0]).toMatchObject({ verdict: "grammar-mistake", returned: false });
    expect(await select("SELECT * FROM card_reviews WHERE card_id = ?", first.id)).toEqual(later);
    expect(await select("SELECT result FROM card_answers WHERE card_id = ?", first.id)).toEqual([{ result: "again" }]);
  });

  test("何も聞き取れなかったカードは、LLM に頼まずに言っていないにする", async () => {
    const [first, second] = await makeCards();
    if (!first || !second) return expect.unreachable();
    await answer(first.id, "said");
    await answer(second.id, "said");
    // どちらのカードも、黙っていた 8.5〜10 秒の間に出してめくった。
    const silent: CardAttempt[] = [
      { cardId: first.id, shownMs: 8600, flippedMs: 9000, answeredMs: 9100, result: "said" },
      { cardId: second.id, shownMs: 9100, flippedMs: 9800, answeredMs: 9900, result: "said" },
    ];
    const done = await settled((await json<CardCheckView>(await upload(silent), 202)).check.id);
    expect(done.check.verdicts).toEqual([
      { verdict: "not-said", said: "", returned: false },
      { verdict: "not-said", said: "", returned: false },
    ]);
    expect(fake.requests.map(({ path }) => path)).toEqual(["/v1/messages", "/whisper"]);
    expect((await session()).cleared).toBe(2);
  });

  test("カードの画面に、いちばん新しい確かめの進みと、もう一度に戻した数が出る", async () => {
    const [first, second] = await makeCards();
    if (!first || !second) return expect.unreachable();
    expect((await session()).check).toBeNull();
    await answer(first.id, "said");
    await answer(second.id, "said");
    const { check: queued } = await json<CardCheckView>(await upload(timeline(first, second)), 202);
    expect((await session()).check).toMatchObject({ id: queued.id, stage: "transcribing", cards: 2, returned: null });
    await settled(queued.id);
    expect((await session()).check).toEqual({ id: queued.id, day: queued.day, stage: "done", cards: 2, returned: 1 });
  });

  test("記録の画面の間違いの表に、確かめで文法の間違いとしたカードを、その種類で数える", async () => {
    const [first, second] = await makeCards();
    if (!first || !second) return expect.unreachable();
    await settled((await json<CardCheckView>(await upload(timeline(first, second)), 202)).check.id);
    expect((await json<HistoryView>(await send("/api/history"))).mistakes).toEqual({
      recordings: { recent: 0, before: 0 },
      checks: { recent: 1, before: 0 },
      own: 0,
      rows: [{ category: "tense", recent: 1, before: 0, own: 0 }],
    });
  });

  test("帳面にないカードは飛ばし、1 枚もなければ 400 の unknownCard で断る", async () => {
    const [first, second] = await makeCards();
    if (!first || !second) return expect.unreachable();
    const [one, two] = timeline(first, second);
    if (!one || !two) return expect.unreachable();
    const view = await json<CardCheckView>(await upload([one, { ...two, cardId: 999_999 as Card["id"] }]), 202);
    expect(view.check.cards.map(({ cardId }) => cardId)).toEqual([first.id]);
    expect(await json(await upload([{ ...one, cardId: 999_999 as Card["id"] }]), 400)).toEqual({ reason: "unknownCard" });
  });

  test("形の違うカードの並び、WAV でない本文、長すぎる録音は 400 で、ほかのページからは 403 で断る", async () => {
    const [first, second] = await makeCards();
    if (!first || !second) return expect.unreachable();
    const cards = timeline(first, second);
    const bad = [
      send("/api/card-checks?cards=not-json", { method: "POST", body: TALK, type: "audio/wav" }),
      send("/api/card-checks", { method: "POST", body: TALK, type: "audio/wav" }),
      upload([{ ...cards[0], flippedMs: 20_000 } as CardAttempt]),
      upload(cards, new TextEncoder().encode("not a wav")),
      upload(cards, recordingOf([[5 * 60 + 2, false]])),
    ];
    for (const response of await Promise.all(bad)) expect(await json(response, 400)).toMatchObject({ reason: "badRequest" });
    expect(await json(await upload(cards, TALK, "https://example.com"), 403)).toEqual({ reason: "foreignPage" });
    expect(await select("SELECT * FROM card_checks")).toEqual([]);
  });

  test("声のない録音は文字にできずに失敗し、音を残す。確かめられなかった仕事は、もう一度並べられる", async () => {
    const [first, second] = await makeCards();
    if (!first || !second) return expect.unreachable();
    const silent = await settled((await json<CardCheckView>(await upload(timeline(first, second), recordingOf([[10, false]])), 202)).check.id);
    expect(silent.job).toMatchObject({ kind: "transcribeCardCheck", status: "failed", error: { reason: "noSpeech" } });
    expect((await select<{ n: number }>("SELECT COUNT(*) AS n FROM card_check_audio"))[0]?.n).toBeGreaterThan(0);

    fake.queue({ kind: "status", status: 500, body: { error: { type: "api_error" } } });
    const failed = await settled((await json<CardCheckView>(await upload(timeline(first, second)), 202)).check.id);
    expect(failed.job).toMatchObject({ kind: "judgeCardCheck", status: "failed", error: { reason: "providerError" } });
    expect((await session()).check).toMatchObject({ id: failed.check.id, stage: "judgeFailed" });

    const retried = await json<CardCheckView>(await send(`/api/card-checks/${failed.check.id}/retry`, { method: "POST", body: {} }), 202);
    expect(retried.job).toMatchObject({ kind: "judgeCardCheck", status: "queued" });
    expect((await settled(failed.check.id)).check.verdicts).toHaveLength(2);
    // 済んだ確かめを送り直しても、仕事は増えない。
    const again = await json<CardCheckView>(await send(`/api/card-checks/${failed.check.id}/retry`, { method: "POST", body: {} }), 202);
    expect(again.job?.id).toBe((await check(failed.check.id)).job?.id);
    expect((await send("/api/card-checks/999999")).status).toBe(404);
  });

  test("設定の固有名詞を、whisper に「, 」でつないだ initial_prompt として送る", async () => {
    await json(await send("/api/settings", { method: "PUT", body: { ...DEFAULT_SETTINGS, terms: ["Example Kit", "foo-bar.js"] } }));
    const [first, second] = await makeCards();
    if (!first || !second) return expect.unreachable();
    await settled((await json<CardCheckView>(await upload(timeline(first, second)), 202)).check.id);
    expect(fake.requests.find(({ path }) => path === "/whisper")?.body).toMatchObject({ initial_prompt: "Example Kit, foo-bar.js" });
  });

  test("確かめの表を足す前の帳面にも、表を足して読める", async () => {
    const store = await storage();
    await store.exec("DROP TABLE card_check_audio");
    await store.exec("DROP TABLE card_checks");
    await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });
    const [first, second] = await makeCards();
    if (!first || !second) return expect.unreachable();
    expect((await session()).check).toBeNull();
    expect((await json<CardCheckView>(await upload(timeline(first, second)), 202)).check.cards).toHaveLength(2);
  });
});
