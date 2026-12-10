// 手元の入口を workerd で動かし、記録を消す POST /api/records/reset を確かめる。
// 帳面は本物の SQLite の Durable Object で、仕事は本物の alarm で動く。whisper と LLM だけが testing/fake-llm.ts の偽物。
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { TestHarness } from "wrangler";
import type { CardAttempt, CardCheckView } from "../domain/card-checks.ts";
import type { Card, CardSession } from "../domain/cards.ts";
import { addDays } from "../domain/day.ts";
import type { Job } from "../domain/jobs.ts";
import type { MaterialsView } from "../domain/materials.ts";
import type { HistoryView, RecordingsView, RecordingView } from "../domain/recordings.ts";
import { DEFAULT_SETTINGS } from "../domain/settings.ts";
import type { ItemSourcesView, SourcesView } from "../domain/sources.ts";
import type { TodayView } from "../domain/today.ts";
import { recordingOf } from "./testing/audio.ts";
import { type FakeLlm, startFakeLlm } from "./testing/fake-llm.ts";
import { startApp } from "./testing/local.ts";

const ORIGIN = "http://127.0.0.1:8787";
const MEASURED = DEFAULT_SETTINGS.topics.find(({ measured }) => measured)?.id ?? "";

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
  const tables = ["card_check_audio", "card_checks", "recording_audio", "recordings", "card_answers", "card_reviews", "cards", "jobs"];
  for (const table of [...tables, "settings", "logs", "menu"]) {
    await store.exec(`DELETE FROM ${table}`);
  }
  await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });
  fake.requests.length = 0;
});

const storage = () => app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });

/** `n` を 1 つ返す問い合わせの答え。 */
async function count(query: string): Promise<number> {
  const [row] = (await (await storage()).exec(query)) as { n: number }[];
  return row?.n ?? Number.NaN;
}

/** 表の行の数。API から見えない音と復習の状態も、消えたかを確かめる。 */
const rows = (table: string) => count(`SELECT COUNT(*) AS n FROM ${table}`);

/** 録音の間違いから作ったカードの数。 */
const fromRecordings = () => count("SELECT COUNT(*) AS n FROM cards WHERE recording_id IS NOT NULL");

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

/** 話して、2.5 秒黙って、また話す 10 秒の録音。 */
const TALK = recordingOf([
  [0.5, false],
  [4, true],
  [2.5, false],
  [3, true],
]);
/** 声のない録音。文字にできずに失敗し、音が帳面に残る。 */
const SILENCE = recordingOf([[3, false]]);

const reset = (origin = ORIGIN) => send("/api/records/reset", { method: "POST", body: {}, origin });
const view = async () => json<TodayView>(await send("/api/today"));
const log = async (body: unknown) => json<TodayView>(await send("/api/log", { method: "POST", body }));
const session = async () => json<CardSession>(await send("/api/cards/session"));
const generate = async () => json<Job>(await send("/api/cards/generate", { method: "POST", body: {} }), 202);
const finished = (job: Job) => until<Job>(`/api/jobs/${job.id}`, ({ status }) => status === "done" || status === "failed");
const answer = async (cardId: number, result: "said" | "again", reason: unknown = null) =>
  json<CardSession>(await send(`/api/cards/${cardId}/review`, { method: "POST", body: result === "said" ? { result } : { result, reason } }));
const upload = async (audio: Uint8Array) =>
  json<RecordingView>(await send(`/api/recordings?topic=${MEASURED}`, { method: "POST", body: audio, type: "audio/wav" }), 202);
/** 2 枚のカードを、TALK の話したところで 1 枚ずつ言って、どちらも言えたにした時刻。 */
const timeline = (first: Card, second: Card): CardAttempt[] => [
  { cardId: first.id, shownMs: 0, flippedMs: 4600, answeredMs: 5000, result: "said" },
  { cardId: second.id, shownMs: 5000, flippedMs: 9800, answeredMs: 9900, result: "said" },
];
const uploadCheck = async (cards: readonly CardAttempt[], audio: Uint8Array) =>
  json<CardCheckView>(
    await send(`/api/card-checks?cards=${encodeURIComponent(JSON.stringify(cards))}`, { method: "POST", body: audio, type: "audio/wav" }),
    202,
  );
/** 確かめの仕事が、確かめまで済むか失敗するまで待つ。 */
const checked = (id: number) =>
  until<CardCheckView>(`/api/card-checks/${id}`, ({ check, job }) => check.verdicts !== null || job?.status === "failed");

/** 録音の仕事が、添削まで済むか失敗するまで待つ。 */
const settled = (id: number) =>
  until<RecordingView>(`/api/recordings/${id}`, ({ job }) => job?.status === "failed" || (job?.kind === "correctRecording" && job.status === "done"));

describe("POST /api/records/reset", () => {
  test("練習の記録と教材、カードへの答えともう一度のわけ、録音と音、終わった仕事を消し、メニュー・設定・場面から作ったカードの文は残す", async () => {
    const settings = { ...DEFAULT_SETTINGS, level: "normal", unit: "past", terms: ["Example Kit"] };
    await json(await send("/api/settings", { method: "PUT", body: settings }));
    const menu = await json<unknown>(await send("/api/menu"));
    await log({ itemId: "shadowing", amount: 10, source: { url: "https://example.com/a", memo: "記事" }, difficulty: "fast" });
    expect(await count("SELECT COUNT(*) AS n FROM logs WHERE difficulty IS NOT NULL")).toBe(1);
    await log({ itemId: "talk", amount: 1 });
    const cardJob = await finished(await generate());
    const cards = (await session()).queue;
    const [said, again] = cards;
    if (!said || !again) return expect.unreachable();
    await answer(said.id, "said");
    await answer(again.id, "again", { kind: "words", missed: ["push back"] });
    expect(await count("SELECT COUNT(*) AS n FROM card_answers WHERE reason IS NOT NULL")).toBe(1);
    const spoken = await settled((await upload(TALK)).recording.id);
    const silent = await settled((await upload(SILENCE)).recording.id);
    expect(silent.job).toMatchObject({ kind: "transcribeRecording", status: "failed" });
    expect(await rows("recording_audio")).toBeGreaterThan(0);
    expect(await rows("card_reviews")).toBe(2);

    const after = await json<TodayView>(await reset());
    expect(after).toMatchObject({ minutes: 0, streak: 0 });
    expect(after.daily.map(({ minutes, lastEntry }) => [minutes, lastEntry])).toEqual(after.daily.map(() => [0, null]));
    expect(after.weekly.map(({ count, lastEntry }) => [count, lastEntry])).toEqual([[0, null]]);
    expect(await view()).toEqual(after);

    const history = await json<HistoryView>(await send("/api/history"));
    expect(history.days.filter(({ minutes }) => minutes > 0)).toEqual([]);
    expect(history.topics.flatMap(({ points }) => points)).toEqual([]);
    expect(history.again).toEqual({ missed: [], slow: 0 });
    expect((await json<SourcesView>(await send("/api/sources"))).entries).toEqual([]);
    expect((await json<ItemSourcesView>(await send("/api/sources/shadowing"))).sources).toEqual([]);
    expect((await json<RecordingsView>(await send("/api/recordings"))).recent).toEqual([]);
    for (const { recording } of [spoken, silent]) expect((await send(`/api/recordings/${recording.id}`)).status).toBe(404);
    for (const job of [cardJob, spoken.job, silent.job]) expect((await send(`/api/jobs/${job?.id}`)).status).toBe(404);
    for (const table of ["logs", "card_answers", "card_reviews", "recordings", "recording_audio", "jobs"]) expect(await rows(table), table).toBe(0);

    // どのカードも、まだ出していないカードに戻る。
    expect(await session()).toMatchObject({ queue: cards, cardCount: cards.length, unseen: cards.length, cleared: 0, job: null });
    expect(await json(await send("/api/menu"))).toEqual(menu);
    expect(await json(await send("/api/settings"))).toEqual(settings);
  });

  test("教材の候補を探す仕事は、済んでいても探している途中でも消え、見つかった候補も消える。途中の仕事は、あとから何も書かない", async () => {
    const materials = () => send("/api/materials/shadowing");
    const find = () => send("/api/materials/shadowing/find", { method: "POST", body: { asked: true } });
    await json(await find(), 202);
    expect((await until<MaterialsView>("/api/materials/shadowing", ({ job }) => job?.status === "done")).found?.candidates).toHaveLength(3);
    // 前の日に探したことにして、今日もう一度探せるようにする。
    await (await storage()).exec("UPDATE jobs SET input = json_set(input, '$.day', '2000-01-01')");
    let release = () => {};
    fake.queue({ kind: "hold", until: new Promise<void>((resolve) => (release = resolve)) });
    await json(await find(), 202);
    await until<MaterialsView>("/api/materials/shadowing", ({ job }) => job?.status === "running");

    await json(await reset());
    release();
    // 仕事は alarm で 1 つずつ動く。あとに並べた文を作る仕事が終われば、止めていた探しも終わっている。
    expect((await finished(await generate())).status).toBe("done");

    expect(await json<MaterialsView>(await materials())).toEqual({ job: null, found: null, due: true, canAsk: true });
    expect(await (await storage()).exec("SELECT kind FROM jobs")).toEqual([{ kind: "generateCards" }]);
  });

  test("もう一度送っても 200 で同じ答えを返す。消す前の記録の取り消しが遅れて届いても、あとの記録は消えない", async () => {
    const entryId = (await log({ itemId: "shadowing", amount: 10 })).daily[0]?.lastEntry?.id;
    const once = await json<TodayView>(await reset());
    expect(await json<TodayView>(await reset())).toEqual(once);

    const logged = await log({ itemId: "shadowing", amount: 5 });
    expect(await json<TodayView>(await send("/api/log/undo", { method: "POST", body: { entryId } }))).toEqual(logged);
  });

  test("録音の仕事は、動いていても並んでいても録音と一緒に消え、あとから何も書かない", async () => {
    let release = () => {};
    fake.queue({ kind: "hold", until: new Promise<void>((resolve) => (release = resolve)) });
    const correcting = await upload(TALK);
    await until<RecordingView>(`/api/recordings/${correcting.recording.id}`, ({ job }) => job?.kind === "correctRecording" && job.status === "running");
    const waiting = await upload(TALK);
    expect(waiting.job).toMatchObject({ kind: "transcribeRecording", status: "queued" });

    await json(await reset());
    release();
    // 仕事は alarm で 1 つずつ動く。あとに並べた文を作る仕事が終われば、止めていた添削も終わっている。
    expect((await finished(await generate())).status).toBe("done");

    expect((await json<RecordingsView>(await send("/api/recordings"))).recent).toEqual([]);
    expect(await (await storage()).exec("SELECT kind FROM jobs")).toEqual([{ kind: "generateCards" }]);
    expect(await rows("recordings")).toBe(0);
    // 並んでいた録音は、文字にしに行かない。
    expect(fake.requests.map(({ path }) => path)).toEqual(["/whisper", "/v1/messages", "/v1/messages"]);
    // 止めていた添削は、録音のないカードを作らない。
    expect(await fromRecordings()).toBe(0);
  });

  test("録音の間違いから作ったカードは、録音と一緒に消え、場面から作ったカードは残る", async () => {
    await finished(await generate());
    const before = await settled((await upload(TALK)).recording.id);
    expect(before.cards).toBe(3);
    const origins = (await session()).queue.flatMap(({ origin }) => (origin === null ? [] : [origin.recordingId]));
    expect(origins).toEqual([before.recording.id, before.recording.id, before.recording.id]);

    await json(await reset());
    const { queue, cardCount } = await session();
    expect(queue.map(({ origin }) => origin)).toEqual(queue.map(() => null));
    expect(cardCount).toBe(10);
    expect(await fromRecordings()).toBe(0);
    // 難しさの数えは、録音から作っていないのに難しさのないカードを、ほかの難しさのカードと見る。そういうカードを残さない。
    expect(await count("SELECT COUNT(*) AS n FROM cards WHERE recording_id IS NULL AND level IS NULL")).toBe(0);

    // 同じ間違いを言い直した録音から、またカードが作れる。消したカードの英文が残っていれば、同じ英文として飛ばされる。
    const after = await settled((await upload(TALK)).recording.id);
    expect(after.recording.id).not.toBe(before.recording.id);
    expect(after.cards).toBe(3);
  });

  test("通して録ったカードの録音と音・確かめを消す。確かめで戻したカードも、まだ出していないカードに戻る", async () => {
    await finished(await generate());
    const [first, second] = (await session()).queue;
    if (!first || !second) return expect.unreachable();
    await answer(first.id, "said");
    await answer(second.id, "said");
    const judged = await checked((await uploadCheck(timeline(first, second), TALK)).check.id);
    expect(judged.job).toMatchObject({ kind: "judgeCardCheck", status: "done", result: { returned: 1 } });
    const silent = await checked((await uploadCheck(timeline(first, second), recordingOf([[10, false]]))).check.id);
    expect(silent.job).toMatchObject({ kind: "transcribeCardCheck", status: "failed" });
    expect(await rows("card_check_audio")).toBeGreaterThan(0);
    expect((await session()).check).toMatchObject({ id: silent.check.id });

    await json(await reset());
    for (const table of ["card_checks", "card_check_audio", "jobs", "card_answers", "card_reviews"]) expect(await rows(table), table).toBe(0);
    for (const { check, job } of [judged, silent]) {
      expect((await send(`/api/card-checks/${check.id}`)).status).toBe(404);
      expect((await send(`/api/jobs/${job?.id}`)).status).toBe(404);
    }
    expect(await session()).toMatchObject({ check: null, cleared: 0, unseen: 10, cardCount: 10 });
  });

  test("確かめの仕事は、動いていても並んでいても確かめと一緒に消え、あとから何も書かず、カードも戻さない", async () => {
    await finished(await generate());
    const [first, second] = (await session()).queue;
    if (!first || !second) return expect.unreachable();
    let release = () => {};
    fake.queue({ kind: "hold", until: new Promise<void>((resolve) => (release = resolve)) });
    const judging = await uploadCheck(timeline(first, second), TALK);
    await until<CardCheckView>(`/api/card-checks/${judging.check.id}`, ({ job }) => job?.kind === "judgeCardCheck" && job.status === "running");
    const waiting = await uploadCheck(timeline(first, second), TALK);
    expect(waiting.job).toMatchObject({ kind: "transcribeCardCheck", status: "queued" });

    await json(await reset());
    // 消したあとの答えは、止めていた確かめに書き換えられない。
    await answer(first.id, "said");
    release();
    expect((await finished(await generate())).status).toBe("done");

    expect(await (await storage()).exec("SELECT kind FROM jobs")).toEqual([{ kind: "generateCards" }]);
    expect(await rows("card_checks")).toBe(0);
    // 並んでいた確かめは、文字にしに行かない。
    expect(fake.requests.map(({ path }) => path)).toEqual(["/v1/messages", "/whisper", "/v1/messages", "/v1/messages"]);
    expect(await (await storage()).exec("SELECT result FROM card_answers")).toEqual([{ result: "said" }]);
    expect(await (await storage()).exec("SELECT box FROM card_reviews")).toEqual([{ box: 2 }]);
  });

  test("作っている文の仕事は止めず、できたカードは帳面に入る", async () => {
    let release = () => {};
    fake.queue({ kind: "hold", until: new Promise<void>((resolve) => (release = resolve)) });
    const job = await generate();
    await until<Job>(`/api/jobs/${job.id}`, ({ status }) => status === "running");

    await json(await reset());
    expect((await session()).job).toMatchObject({ id: job.id, status: "running" });
    release();
    expect(await finished(job)).toMatchObject({ status: "done", result: { added: 10 } });
    expect((await session()).cardCount).toBe(10);
  });

  test("列を足す前の帳面の記録・録音・答えも消し、そのころのカードは残す", async () => {
    const { today } = await view();
    const yesterday = addDays(today, -1);
    const store = await storage();
    await store.exec("DROP INDEX logs_by_source");
    for (const column of ["source_memo", "source_url"]) await store.exec(`ALTER TABLE logs DROP COLUMN ${column}`);
    await store.exec("ALTER TABLE recordings DROP COLUMN source_url");
    for (const column of ["level", "grammar", "rule", "alt", "phrase_en", "phrase_ja", "recording_id", "mistake_said", "mistake_why"]) {
      await store.exec(`ALTER TABLE cards DROP COLUMN ${column}`);
    }
    await store.exec("INSERT INTO logs (day, item_id, unit, amount, created_at) VALUES (?, 'shadowing', 'minutes', 10, 0)", yesterday);
    await store.exec(
      "INSERT INTO cards (id, scene, ja, en, en_key, created_at) VALUES (1, '店で頼む', '袋は要りません。', 'No bag, thanks.', 'no bag, thanks', 0)",
    );
    await store.exec(
      "INSERT INTO card_reviews (card_id, box, due, reviewed_on, reviewed_at, introduced_on) VALUES (1, 2, ?, ?, 0, ?)",
      addDays(today, 1),
      yesterday,
      yesterday,
    );
    await store.exec("INSERT INTO card_answers (card_id, day, result, answered_at) VALUES (1, ?, 'said', 0)", yesterday);
    await store.exec(
      "INSERT INTO recordings (id, day, created_at, topic_id, topic_title, mode, duration_ms) VALUES (1, ?, 0, ?, 'お題', 'measured', 10000)",
      yesterday,
      MEASURED,
    );
    await store.exec("INSERT INTO recording_audio (recording_id, seq, data) VALUES (1, 0, x'00')");
    await store.exec(
      `INSERT INTO jobs (kind, status, provider, input, attempts, created_at)
       VALUES ('transcribeRecording', 'failed', 'workersAi', '{"recordingId":1}', 1, 0)`,
    );
    await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });
    expect((await view()).streak).toBe(1);
    expect(await session()).toMatchObject({ cardCount: 1, unseen: 0 });

    await json(await reset());
    expect((await view()).streak).toBe(0);
    for (const table of ["logs", "card_answers", "card_reviews", "recordings", "recording_audio", "jobs"]) expect(await rows(table), table).toBe(0);
    expect(await session()).toMatchObject({
      cardCount: 1,
      unseen: 1,
      queue: [{ id: 1, scene: "店で頼む", ja: "袋は要りません。", en: "No bag, thanks.", alt: null, grammar: null, phrase: null }],
    });
  });

  test("ほかのページからは 403 で断り、何も消さない。GET は 405", async () => {
    await log({ itemId: "shadowing", amount: 10 });
    expect(await json(await reset("https://example.com"), 403)).toEqual({ reason: "foreignPage" });
    expect((await send("/api/records/reset")).status).toBe(405);
    expect((await view()).minutes).toBe(10);
  });
});
