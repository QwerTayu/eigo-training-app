// 手元の入口を workerd で動かし、録音・文字起こし・添削・記録の /api を確かめる。
// 帳面は本物の SQLite の Durable Object で、仕事は本物の alarm で動く。whisper と LLM だけが testing/fake-llm.ts の偽物。
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { TestHarness } from "wrangler";
import type { CardSession } from "../domain/cards.ts";
import type { Job, JobOf } from "../domain/jobs.ts";
import type { HistoryView, RecordingsView, RecordingView } from "../domain/recordings.ts";
import { DEFAULT_SETTINGS } from "../domain/settings.ts";
import { recordingOf } from "./testing/audio.ts";
import { FAKE_FEEDBACK, type FakeLlm, startFakeLlm } from "./testing/fake-llm.ts";
import { startApp } from "./testing/local.ts";

const ORIGIN = "http://127.0.0.1:8787";
const MEASURED = DEFAULT_SETTINGS.topics.find(({ measured }) => measured)?.id ?? "";
const PRACTICE = DEFAULT_SETTINGS.topics.find(({ measured }) => !measured)?.id ?? "";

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
  const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
  for (const table of ["recording_audio", "recordings", "card_answers", "card_reviews", "cards", "jobs", "settings", "logs", "menu"]) {
    await storage.exec(`DELETE FROM ${table}`);
  }
  await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });
  fake.requests.length = 0;
});

function send(path: string, init: { method?: string; body?: Uint8Array | string; type?: string; origin?: string } = {}) {
  const { method = "GET", body, type, origin = ORIGIN } = init;
  const fromPage = method === "GET" ? { "Sec-Fetch-Site": "same-origin" } : { Origin: origin };
  return app.getWorker().fetch(`${ORIGIN}${path}`, {
    method,
    headers: { "CF-Connecting-IP": "127.0.0.1", ...fromPage, ...(type ? { "Content-Type": type } : {}) },
    ...(body === undefined ? {} : { body }),
  });
}

async function json<T>(response: Response, status = 200): Promise<T> {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body).slice(0, 300)).toBe(status);
  return body as T;
}

/** 話して、2.5 秒黙って、また話す 10 秒の録音。 */
const TALK = recordingOf([
  [0.5, false],
  [4, true],
  [2.5, false],
  [3, true],
]);

const upload = (topic: string, audio: Uint8Array = TALK, type = "audio/wav") =>
  send(`/api/recordings?topic=${topic}`, { method: "POST", body: audio, type });
const recording = async (id: number) => json<RecordingView>(await send(`/api/recordings/${id}`));

/** 録音の仕事が終わるまで待つ。alarm は本物なので、少し待つ。 */
async function settled(id: number): Promise<RecordingView> {
  for (let i = 0; i < 200; i++) {
    const view = await recording(id);
    if (view.job && view.job.status !== "queued" && view.job.status !== "running" && (view.recording.feedback || view.job.status === "failed")) {
      return view;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Recording ${id} didn't settle in time`);
}

const record = async (topic: string, audio?: Uint8Array) => settled((await json<RecordingView>(await upload(topic, audio), 202)).recording.id);

describe("録音に付ける教材", () => {
  const withSource = (source: string) =>
    send(`/api/recordings?topic=${PRACTICE}&source=${encodeURIComponent(source)}`, { method: "POST", body: TALK, type: "audio/wav" });

  test("source を付けて置いた録音は、URL の形に直した教材の URL を持つ。付けなければ null", async () => {
    const attached = await json<RecordingView>(await withSource("https://Example.com/articles/one"), 202);
    expect(attached.recording.sourceUrl).toBe("https://example.com/articles/one");
    expect((await recording(attached.recording.id)).recording.sourceUrl).toBe("https://example.com/articles/one");
    expect((await json<RecordingView>(await upload(PRACTICE), 202)).recording.sourceUrl).toBeNull();
  });

  test("http と https でない教材の URL は 400 で断り、録音を置かない", async () => {
    for (const source of ["javascript:alert(1)", "example.com/a", ""]) {
      expect(await json(await withSource(source), 400), source).toMatchObject({ reason: "badRequest" });
    }
    expect((await json<RecordingsView>(await send("/api/recordings"))).recent).toEqual([]);
  });

  test("教材の列を足す前の帳面の録音も読め、教材を付けて置ける", async () => {
    const before = await record(PRACTICE);
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    await storage.exec("ALTER TABLE recordings DROP COLUMN source_url");
    await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });

    expect((await recording(before.recording.id)).recording).toMatchObject({ sourceUrl: null, feedback: FAKE_FEEDBACK });
    expect((await json<RecordingView>(await withSource("https://example.com/a"), 202)).recording.sourceUrl).toBe("https://example.com/a");
  });
});

describe("録音して添削する", () => {
  test("置くとすぐ 202 で返り、文字にして数え、添削まで進む", async () => {
    const queued = await json<RecordingView>(await upload(MEASURED), 202);
    expect(queued).toMatchObject({
      recording: { topicId: MEASURED, mode: "measured", durationMs: 10_000, speech: null, feedback: null },
      job: { kind: "transcribeRecording", provider: "workersAi", status: "queued" },
      ordinal: 1,
      previous: null,
    });

    const done = await settled(queued.recording.id);
    expect(done.job).toMatchObject({ kind: "correctRecording", provider: "claude", status: "done", result: { mistakes: 4 } });
    expect(done.recording.feedback).toEqual(FAKE_FEEDBACK);
    const numbers = done.recording.speech?.numbers;
    // 偽の whisper は、音の鳴る 4 秒と 3 秒に 1 秒あたり 2.5 語を並べる。間の 2.5 秒の無音は、沈黙 1 回になる。
    expect(numbers).toMatchObject({ words: 18, silences: 1 });
    expect(numbers?.speakingSeconds).toBeGreaterThan(9);
    expect(numbers?.speakingSeconds).toBeLessThan(9.5);
    expect(done.recording.speech?.transcript.startsWith("Last weekend I go to the park")).toBe(true);
  });

  test("whisper には 16 kHz の WAV を英語として送り、添削の LLM には、お題と文字にしたものを送る", async () => {
    const done = await record(PRACTICE);
    const [heard, asked] = fake.requests;
    expect(heard).toMatchObject({ path: "/whisper", body: { task: "transcribe", language: "en" } });
    expect(asked?.path).toBe("/v1/messages");
    const user = (asked?.body.messages as { content: string }[] | undefined)?.[0]?.content ?? "";
    const title = DEFAULT_SETTINGS.topics.find(({ id }) => id === PRACTICE)?.title;
    expect(JSON.parse(user)).toEqual({ topic: title, transcript: done.recording.speech?.transcript, names: [] });
  });

  test("設定の固有名詞を、whisper に「, 」でつないだ initial_prompt として、添削の LLM に names として送る。固有名詞がなければ initial_prompt は送らない", async () => {
    await record(PRACTICE);
    expect(fake.requests.find(({ path }) => path === "/whisper")?.body).not.toHaveProperty("initial_prompt");

    fake.requests.length = 0;
    const body = JSON.stringify({ ...DEFAULT_SETTINGS, terms: ["Example Kit", "foo-bar.js"] });
    await json(await send("/api/settings", { method: "PUT", body, type: "application/json" }));
    await record(PRACTICE);
    expect(fake.requests.find(({ path }) => path === "/whisper")?.body).toMatchObject({ initial_prompt: "Example Kit, foo-bar.js" });
    const asked = fake.requests.find(({ path }) => path === "/v1/messages")?.body.messages as { content: string }[] | undefined;
    expect(JSON.parse(asked?.[0]?.content ?? "{}")).toMatchObject({ names: ["Example Kit", "foo-bar.js"] });
  });

  test("間違いの種類・文法・カードにする文を足す前の添削は、それらを null にして読める", async () => {
    const done = await record(PRACTICE);
    const old = {
      ...FAKE_FEEDBACK,
      mistakes: FAKE_FEEDBACK.mistakes.map(({ said, better, why }) => ({ said, better, why })),
    };
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    await storage.exec("UPDATE recordings SET feedback = ? WHERE id = ?", JSON.stringify(old), done.recording.id);
    await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });

    expect((await recording(done.recording.id)).recording.feedback).toEqual({
      ...FAKE_FEEDBACK,
      mistakes: FAKE_FEEDBACK.mistakes.map((mistake) => ({ ...mistake, category: null, grammar: null, sentence: null })),
    });
  });

  test("文字にできたら、音は帳面から消す", async () => {
    const done = await record(MEASURED);
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    const rows = await storage.exec("SELECT COUNT(*) AS n FROM recording_audio WHERE recording_id = ?", done.recording.id);
    expect(rows).toEqual([{ n: 0 }]);
  });

  test("練習のお題は練習の録音になり、測る録音の回に数えない。前の回の値と並べる", async () => {
    const first = await record(MEASURED);
    const practice = await record(PRACTICE);
    const second = await record(MEASURED);
    expect(first).toMatchObject({ ordinal: 1, previous: null });
    expect(practice).toMatchObject({ recording: { mode: "practice" }, ordinal: null, previous: null });
    expect(second).toMatchObject({ ordinal: 2, previous: { numbers: first.recording.speech?.numbers, mistakes: 4 } });
  });

  test("30 秒より長い録音は静かなところで切って送り、語の時刻を録音の始まりからに直して数える", async () => {
    // 27 秒話し、3 秒黙り、13 秒話す。切るのは黙っている間で、沈黙は 2 つの切れ端にまたがる。
    const long = recordingOf([
      [27, true],
      [3, false],
      [13, true],
    ]);
    const done = await record(PRACTICE, long);
    expect(fake.requests.filter(({ path }) => path === "/whisper")).toHaveLength(2);
    expect(done.recording).toMatchObject({ durationMs: 43_000, speech: { numbers: { silences: 1 } } });
    expect(done.recording.speech?.numbers.speakingSeconds).toBeGreaterThan(42.5);
  });

  test("声のない録音は noSpeech で失敗にし、添削しない", async () => {
    const done = await record(PRACTICE, recordingOf([[3, false]]));
    expect(done.job).toMatchObject({ kind: "transcribeRecording", status: "failed", error: { reason: "noSpeech" } });
    expect(fake.requests.map(({ path }) => path)).toEqual(["/whisper"]);
  });

  test("文字起こしが失敗したら、もう一度で同じ音から文字にし直す。添削の失敗も、もう一度で添削し直す", async () => {
    fake.queue({ kind: "whisperStatus", status: 500 });
    const failed = await record(PRACTICE);
    expect(failed.job).toMatchObject({ kind: "transcribeRecording", status: "failed", error: { reason: "providerError" } });

    const retried = await json<RecordingView>(await send(`/api/recordings/${failed.recording.id}/retry`, { method: "POST" }), 202);
    expect(retried.job).toMatchObject({ kind: "transcribeRecording", status: "queued" });
    fake.queue({ kind: "status", status: 529, body: { type: "error", error: { type: "overloaded_error" } } });
    const uncorrected = await settled(failed.recording.id);
    expect(uncorrected.job).toMatchObject({ kind: "correctRecording", status: "failed", error: { reason: "providerError" } });
    expect(uncorrected.recording.speech?.numbers.words).toBe(18);

    await json(await send(`/api/recordings/${failed.recording.id}/retry`, { method: "POST" }), 202);
    expect((await settled(failed.recording.id)).recording.feedback).toEqual(FAKE_FEEDBACK);
  });

  test("失敗していない録音のもう一度は、何もしない", async () => {
    const done = await record(PRACTICE);
    const jobs = fake.requests.length;
    expect(await json<RecordingView>(await send(`/api/recordings/${done.recording.id}/retry`, { method: "POST" }), 202)).toEqual(done);
    expect(fake.requests).toHaveLength(jobs);
  });

  test("録音の画面には、お題・新しい順の録音・結び付いた練習を出す", async () => {
    const first = await record(MEASURED);
    const second = await record(PRACTICE, recordingOf([[2, false]]));
    const view = await json<RecordingsView>(await send("/api/recordings"));
    expect(view.topics).toEqual(DEFAULT_SETTINGS.topics);
    expect(view.logTo).toBe("record-review");
    expect(view.recent).toMatchObject([
      { id: second.recording.id, mode: "practice", stage: "transcribeFailed", wordsPerMinute: null },
      { id: first.recording.id, mode: "measured", stage: "done", wordsPerMinute: first.recording.speech?.numbers.wordsPerMinute },
    ]);
  });
});

describe("録音の間違いから作るカード", () => {
  const session = async () => json<CardSession>(await send("/api/cards/session"));
  const post = (path: string, body: unknown) => send(path, { method: "POST", body: JSON.stringify(body), type: "application/json" });
  /** 文を作る仕事を並べ、終わるまで待つ。 */
  async function generate(body: unknown = {}): Promise<JobOf<"generateCards">> {
    const queued = await json<JobOf<"generateCards">>(await post("/api/cards/generate", body), 202);
    for (let i = 0; i < 200; i++) {
      const job = await json<JobOf<"generateCards">>(await send(`/api/jobs/${queued.id}`));
      if (job.status === "done" || job.status === "failed") return job;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Job ${queued.id} didn't finish in time`);
  }
  const fromMistakes = FAKE_FEEDBACK.mistakes.flatMap(({ sentence }) => (sentence ? [sentence] : []));

  test("添削が終わると、間違いのうち 3 つを、言いたかったことを表に、直した文を答えにしたカードにする", async () => {
    const done = await record(PRACTICE);
    expect(done.cards).toBe(3);
    const title = DEFAULT_SETTINGS.topics.find(({ id }) => id === PRACTICE)?.title;
    const [went, badminton, lunch] = FAKE_FEEDBACK.mistakes;
    expect((await session()).queue).toMatchObject([
      {
        scene: title,
        ja: went?.sentence?.ja,
        en: went?.sentence?.en,
        grammar: { id: "past", rule: null },
        origin: { recordingId: done.recording.id, said: went?.said, why: went?.why },
      },
      { en: badminton?.sentence?.en, grammar: null, origin: { said: badminton?.said } },
      { en: lunch?.sentence?.en, grammar: { id: "past" }, origin: { said: lunch?.said } },
    ]);
  });

  test("帳面にもう同じ英文があれば、その間違いは飛ばして次の間違いをカードにする", async () => {
    await record(PRACTICE);
    const second = await record(PRACTICE);
    expect(second.cards).toBe(1);
    expect((await session()).queue.map(({ en }) => en)).toEqual(fromMistakes.map(({ en }) => en));
  });

  test("新しいカードは、録音から作ったものを、LLM が場面から作ったものより先に出す", async () => {
    await generate();
    await record(PRACTICE);
    const { queue, unseen } = await session();
    expect(unseen).toBe(13);
    expect(queue).toHaveLength(10);
    expect(queue.slice(0, 3).map(({ origin }) => origin !== null)).toEqual([true, true, true]);
    expect(queue.slice(3).every(({ origin }) => origin === null)).toBe(true);
  });

  test("作り直しても、録音から作ったカードは捨てない", async () => {
    await generate();
    await record(PRACTICE);
    expect(await session()).toMatchObject({ unseen: 13, replaceable: 10 });
    expect((await generate({ replaceUnseen: true })).status).toBe("done");
    const after = await session();
    expect(after).toMatchObject({ unseen: 13, replaceable: 10 });
    expect(after.queue.slice(0, 3).map(({ en }) => en)).toEqual(fromMistakes.slice(0, 3).map(({ en }) => en));
  });

  test("文法がおまかせなら、直近の録音で間違いの多い文法を主にして文を作る", async () => {
    expect((await generate()).input).toMatchObject({ grammar: ["present"], fromMistakes: false });
    // 偽の添削には、過去形の間違いが 2 つある。
    await record(PRACTICE);
    const next = await generate();
    expect(next.input).toMatchObject({ grammar: ["past", "present"], fromMistakes: true });
    const asked = fake.requests.at(-1)?.body as { output_config: { format: { schema: unknown } } };
    expect(asked.output_config.format.schema).toMatchObject({
      properties: { cards: { items: { properties: { grammar: { enum: ["past", "present"] } } } } },
    });
  });

  test("文法の単元を決めていれば、録音の間違いに関わらず単元で作る", async () => {
    await record(PRACTICE);
    const body = JSON.stringify({ ...DEFAULT_SETTINGS, unit: "passive" });
    await json(await send("/api/settings", { method: "PUT", body, type: "application/json" }));
    expect((await generate()).input).toMatchObject({ grammar: ["passive"], fromMistakes: false });
  });

  test("録音から作ったカードは、今の難しさで作ったカードの答えの数えを区切らない", async () => {
    await generate();
    for (const { id } of (await session()).queue) await json(await post(`/api/cards/${id}/review`, { result: "said" }));
    await record(PRACTICE);
    const next = await generate();
    expect(next.input).toMatchObject({ level: "normal", levelChange: "harder" });
  });
});

describe("録音を断る", () => {
  test("設定にないお題は 400 の unknownTopic", async () => {
    expect(await json(await upload("nothing"), 400)).toEqual({ reason: "unknownTopic" });
  });

  test("WAV でないもの、16 kHz のモノラルでないもの、短すぎるもの、長すぎるものは 400", async () => {
    const stereo = TALK.slice();
    new DataView(stereo.buffer).setUint16(22, 2, true);
    for (const [audio, type] of [
      [new TextEncoder().encode("not audio"), "audio/wav"],
      [TALK, "audio/mp4"],
      [stereo, "audio/wav"],
      [recordingOf([[0.5, true]]), "audio/wav"],
      [recordingOf([[182, true]]), "audio/wav"],
    ] as const) {
      expect((await json<{ reason: string }>(await upload(MEASURED, audio, type), 400)).reason).toBe("badRequest");
    }
    expect((await json<RecordingsView>(await send("/api/recordings"))).recent).toEqual([]);
  });

  test("ほかのページからの録音は 403。ない録音は 404", async () => {
    expect((await send(`/api/recordings?topic=${MEASURED}`, { method: "POST", body: TALK, type: "audio/wav", origin: "https://example.com" })).status).toBe(403);
    expect((await send("/api/recordings/999999")).status).toBe(404);
    expect((await send("/api/recordings/999999/retry", { method: "POST" })).status).toBe(404);
  });
});

describe("/api/history", () => {
  test("直近 28 日の分数と毎日の目標、測るお題ごとの測る録音を出す", async () => {
    await json(await send("/api/log", { method: "POST", body: JSON.stringify({ itemId: "shadowing", amount: 10 }), type: "application/json" }));
    const measured = await record(MEASURED);
    await record(PRACTICE);
    const view = await json<HistoryView>(await send("/api/history"));
    expect(view.days).toHaveLength(28);
    expect(view.days.at(-1)).toEqual({ day: view.today, minutes: 10 });
    expect(view.goal).toBe(20);
    const measuredTopics = DEFAULT_SETTINGS.topics.filter((topic) => topic.measured);
    expect(view.topics.map(({ topicId }) => topicId)).toEqual(measuredTopics.map(({ id }) => id));
    expect(view.topics[0]?.points).toEqual([
      { recordingId: measured.recording.id, day: view.today, numbers: measured.recording.speech?.numbers, mistakes: 4 },
    ]);
    expect(view.topics[1]?.points).toEqual([]);
  });

  test("設定から消したお題の測る録音は、録ったときの名前で後ろに残り、開ける。名前を変えたお題は、前の録音と並ぶ", async () => {
    const [kept, dropped] = DEFAULT_SETTINGS.topics.filter(({ measured }) => measured);
    if (!kept || !dropped) throw new Error("The sample settings need two measured topics");
    const before = await record(kept.id);
    const gone = await record(dropped.id);
    const topics = [
      { ...kept, title: "名前を変えたお題" },
      { id: "added", title: "足したお題", measured: true, picture: false },
    ];
    const body = JSON.stringify({ ...DEFAULT_SETTINGS, topics });
    await json(await send("/api/settings", { method: "PUT", body, type: "application/json" }));

    const view = await json<HistoryView>(await send("/api/history"));
    expect(view.topics.map(({ topicId, title, points }) => [topicId, title, points.map(({ recordingId }) => recordingId)])).toEqual([
      [kept.id, "名前を変えたお題", [before.recording.id]],
      ["added", "足したお題", []],
      [dropped.id, dropped.title, [gone.recording.id]],
    ]);
    expect((await recording(gone.recording.id)).recording).toMatchObject({ topicId: dropped.id, topicTitle: dropped.title });
    expect((await json<RecordingsView>(await send("/api/recordings"))).topics).toEqual(topics);
  });

  test("測る録音と練習の録音の添削の間違いを、種類ごとに数える", async () => {
    await record(MEASURED);
    await record(PRACTICE);
    const view = await json<HistoryView>(await send("/api/history"));
    // 偽の添削には、時制の間違いと冠詞の間違いが 2 つずつある。
    expect(view.mistakes).toEqual({
      recordings: { recent: 2, before: 0 },
      checks: { recent: 0, before: 0 },
      own: 0,
      rows: [
        { category: "tense", recent: 4, before: 0, own: 0 },
        { category: "article", recent: 4, before: 0, own: 0 },
      ],
    });
  });

  test("仕事の一覧からも、録音の仕事を読める", async () => {
    const done = await record(PRACTICE);
    const job = await json<Job>(await send(`/api/jobs/${done.job?.id}`));
    expect(job).toMatchObject({ kind: "correctRecording", input: { recordingId: done.recording.id } });
  });
});
