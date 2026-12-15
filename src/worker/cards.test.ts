// 手元の入口を workerd で動かし、カード・文を作る仕事・設定の /api を確かめる。
// 帳面は本物の SQLite の Durable Object で、仕事は本物の alarm で動く。LLM だけが testing/fake-llm.ts の偽物。
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { TestHarness } from "wrangler";
import type { CardSession } from "../domain/cards.ts";
import type { HistoryView } from "../domain/recordings.ts";
import { type JobOf, RUNNING_TIMEOUT_MS } from "../domain/jobs.ts";
import { DEFAULT_SETTINGS } from "../domain/settings.ts";
import type { TodayView } from "../domain/today.ts";
import { type FakeLlm, startFakeLlm } from "./testing/fake-llm.ts";
import { example, startApp } from "./testing/local.ts";

const ORIGIN = "http://127.0.0.1:8787";

type CardJob = JobOf<"generateCards">;

let fake: FakeLlm;
let app: TestHarness;

beforeAll(async () => {
  fake = await startFakeLlm();
  app = await startApp({ main: "src/worker/dev.ts", vars: { ANTHROPIC_BASE_URL: fake.url, QWEN_URL: fake.url } });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await fake?.close();
});
/** 空にする前に、待つ長さの上限。止めたままにした仕事（偽の LLM で止めたものなど）は、これを過ぎたら待たない。 */
const DRAIN_MS = 3000;

beforeEach(async () => {
  const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
  // 前のテストが並べたまま終えた仕事が、空にしたあとでカードを書き込まないよう、動いている仕事が終わるのを待つ。
  // 待たないと、空にする間に終わった仕事の書き込みが後から残り、次のテストのカードが 10 枚多くなることがあった。
  for (const end = Date.now() + DRAIN_MS; Date.now() < end; ) {
    const [open] = (await storage.exec("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued', 'running')")) as { n: number }[];
    if ((open?.n ?? 0) === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  for (const table of ["card_answers", "card_reviews", "cards", "jobs", "settings", "logs", "menu"]) {
    await storage.exec(`DELETE FROM ${table}`);
  }
  await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });
  fake.requests.length = 0;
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

async function json<T>(response: Response, status = 200): Promise<T> {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body as T;
}

const session = async () => json<CardSession>(await send("/api/cards/session"));
const enqueue = async (body: unknown = {}) => json<CardJob>(await send("/api/cards/generate", { method: "POST", body }), 202);
const answer = async (cardId: number, result: string) => reply(cardId, { result });
const reply = async (cardId: number, body: unknown) => json<CardSession>(await send(`/api/cards/${cardId}/review`, { method: "POST", body }));
/** 帳面に残った答え。古い順。 */
const answers = async () =>
  (await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" })).exec("SELECT card_id, result, reason FROM card_answers ORDER BY id");

/** 仕事が status になるまで待つ。alarm は本物なので、少し待つ。 */
async function until(id: number, done: (job: CardJob) => boolean): Promise<CardJob> {
  for (let i = 0; i < 200; i++) {
    const job = await json<CardJob>(await send(`/api/jobs/${id}`));
    if (done(job)) return job;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Job ${id} didn't reach the state in time`);
}
const finished = (id: number) => until(id, ({ status }) => status === "done" || status === "failed");

/** 文を作る仕事を 1 つ終わらせて、今日の分を返す。 */
async function generated(): Promise<CardSession> {
  expect((await finished((await enqueue()).id)).status).toBe("done");
  return session();
}

/** 今日の分のカードを、LLM の答えの形に戻す。裏の欄は省く。 */
const asAnswer = ({ queue }: CardSession) => queue.map(({ scene, ja, en }) => ({ scene, ja, en }));

describe("文を作る仕事", () => {
  test("並べるとすぐ queued で返り、alarm で動いて done になる。作ったカードが今日の分に出る", async () => {
    const queued = await enqueue();
    expect(queued).toMatchObject({
      kind: "generateCards",
      status: "queued",
      provider: "claude",
      input: { scenes: DEFAULT_SETTINGS.scenes, count: 10, level: "easy", grammar: ["present"], levelChange: null },
      attempts: 0,
      startedAt: null,
      result: null,
      error: null,
    });

    const done = await finished(queued.id);
    expect(done).toMatchObject({ status: "done", attempts: 1, result: { added: 10, skipped: 0 }, error: null });
    expect(done.finishedAt).toBeGreaterThanOrEqual(done.startedAt ?? Number.POSITIVE_INFINITY);

    const today = await session();
    expect(today).toMatchObject({ cardCount: 10, unseen: 10, cleared: 0, logTo: "ja-to-en", job: { id: queued.id, status: "done" } });
    expect(today.queue).toHaveLength(10);
    expect(new Set(today.queue.map(({ scene }) => scene))).toEqual(new Set(DEFAULT_SETTINGS.scenes));
  });

  test("作ったカードは、ほかの言い方・文法と決まり・言い回しを裏に持つ", async () => {
    const plain = { scene: "店で頼む", grammar: "present", ja: "袋は要りません。", en: "I don't need a bag.", alt: "No bag, thanks." };
    const cards = [
      { ...plain, rule: "打ち消すので don't を動詞の前に置く", phrase: "", phraseJa: "" },
      { ...plain, ja: "その案に賛成です。", en: "I agree with that idea.", alt: "", rule: "", phrase: "agree with", phraseJa: "〜に賛成する" },
    ];
    fake.queue({ kind: "text", text: JSON.stringify({ cards }) });
    expect((await generated()).queue.map(({ alt, grammar, phrase }) => ({ alt, grammar, phrase }))).toEqual([
      { alt: "No bag, thanks.", grammar: { id: "present", rule: "打ち消すので don't を動詞の前に置く" }, phrase: null },
      { alt: null, grammar: { id: "present", rule: null }, phrase: { en: "agree with", ja: "〜に賛成する" } },
    ]);
  });

  test("設定の難しさと単元で頼む", async () => {
    await json(await send("/api/settings", { method: "PUT", body: { ...DEFAULT_SETTINGS, level: "normal", unit: "past" } }));
    const job = await enqueue();
    expect(job.input).toMatchObject({ level: "normal", grammar: ["past"], levelChange: null });
    await finished(job.id);
    const body = fake.requests[0]?.body as { messages: { content: string }[]; output_config: { format: { schema: unknown } } };
    expect(body.messages[0]?.content).toContain("CEFR B1");
    expect(body.output_config.format.schema).toMatchObject({
      properties: { cards: { items: { properties: { grammar: { enum: ["past"] } } } } },
    });
    expect(new Set((await session()).queue.map(({ grammar }) => grammar?.id))).toEqual(new Set(["past"]));
  });

  test("裏の欄を足す前の帳面のカードは、裏の欄なしで出る", async () => {
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    await session();
    for (const column of ["level", "grammar", "rule", "alt", "phrase_en", "phrase_ja", "recording_id", "mistake_said", "mistake_why"]) {
      await storage.exec(`ALTER TABLE cards DROP COLUMN ${column}`);
    }
    await storage.exec(
      "INSERT INTO cards (scene, ja, en, en_key, created_at) VALUES ('店で頼む', '袋は要りません。', 'No bag, thanks.', 'no bag, thanks', 0)",
    );
    await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });
    expect((await session()).queue).toEqual([
      {
        id: expect.any(Number),
        scene: "店で頼む",
        ja: "袋は要りません。",
        en: "No bag, thanks.",
        createdAt: 0,
        alt: null,
        grammar: null,
        phrase: null,
        origin: null,
      },
    ]);
    // 足した列に、新しいカードも書ける。
    expect((await generated()).queue.at(-1)?.grammar).not.toBeNull();
  });

  test("Claude には、vars のモデルと structured outputs で頼み、本物の鍵は送らない", async () => {
    await generated();
    expect(fake.requests).toHaveLength(1);
    const [request] = fake.requests;
    expect(request).toMatchObject({
      path: "/v1/messages",
      headers: { "x-api-key": "fake-llm", "anthropic-version": "2026-10-21" },
      body: { model: example.vars?.CLAUDE_MODEL, output_config: { effort: "low", format: { type: "json_schema" } } },
    });
  });

  test("2 回目は、もう帳面にある英文を避けるよう LLM に見せる", async () => {
    const first = await generated();
    await generated();
    const user = String((fake.requests[1]?.body.messages as { content: string }[] | undefined)?.[0]?.content);
    for (const { en } of first.queue) expect(user).toContain(JSON.stringify(en));
  });

  test("終わっていない仕事があれば、新しく並べずにその仕事を返す", async () => {
    let release = () => {};
    fake.queue({ kind: "hold", until: new Promise<void>((resolve) => (release = resolve)) });
    const first = await enqueue();
    await until(first.id, ({ status }) => status === "running");
    expect(await enqueue()).toMatchObject({ id: first.id, status: "running" });
    expect((await session()).job).toMatchObject({ id: first.id, status: "running" });
    release();
    expect((await finished(first.id)).status).toBe("done");
    expect(fake.requests).toHaveLength(1);
  });

  test("答えの形の違い、LLM のエラー、断りは、わけを付けて失敗にし、カードは増えない", async () => {
    const cases = [
      [{ kind: "text", text: "Sure! Here are some cards." }, { reason: "badOutput", detail: "The answer was not JSON" }],
      [{ kind: "text", text: '{"items":[]}' }, { reason: "badOutput", detail: 'The answer had no "cards" list' }],
      [
        { kind: "status", status: 529, body: { type: "error", error: { type: "overloaded_error", message: "Overloaded" } } },
        { reason: "providerError", detail: "HTTP 529 overloaded_error" },
      ],
      [{ kind: "refusal" }, { reason: "refused" }],
    ] as const;
    for (const [reply, error] of cases) {
      fake.queue(reply);
      const job = await finished((await enqueue()).id);
      expect(job, reply.kind).toMatchObject({ status: "failed", result: null, error });
    }
    expect(await session()).toMatchObject({ cardCount: 0, queue: [], job: { status: "failed", error: { reason: "refused" } } });
  });

  test("前からある英文は入れない。全部が前と同じなら duplicates で失敗にする", async () => {
    const first = await generated();
    const old = asAnswer(first);
    fake.queue({ kind: "text", text: JSON.stringify({ cards: old }) });
    expect(await finished((await enqueue()).id)).toMatchObject({ status: "failed", error: { reason: "duplicates" } });

    const fresh = { scene: "店で頼む", ja: "袋は要りません。", en: "I don't need a bag, thanks." };
    const shouted = { ...old[0], en: old[0]?.en.toUpperCase() };
    fake.queue({ kind: "text", text: JSON.stringify({ cards: [shouted, fresh] }) });
    expect(await finished((await enqueue()).id)).toMatchObject({ status: "done", result: { added: 1, skipped: 1 } });
    expect((await session()).cardCount).toBe(11);
  });

  test("止まったまま時間が過ぎた仕事は、1 回目は並べ直して動かし、2 回目は timedOut で失敗にする", async () => {
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    const stuck = (id: number, attempts: number) =>
      storage.exec(
        `INSERT INTO jobs (id, kind, status, provider, input, attempts, created_at, started_at)
         VALUES (?, 'generateCards', 'running', 'claude', ?, ?, 0, ?)`,
        id,
        JSON.stringify({ scenes: ["店で頼む"], count: 10, level: "easy", grammar: ["present"], levelChange: null }),
        attempts,
        Date.now() - RUNNING_TIMEOUT_MS - 1000,
      );

    await stuck(901, 1);
    expect(await enqueue()).toMatchObject({ id: 901, status: "queued", attempts: 1 });
    expect(await finished(901)).toMatchObject({ status: "done", attempts: 2, result: { added: 10 } });

    await stuck(902, 2);
    const next = await enqueue();
    expect(next.id).not.toBe(902);
    expect(await json<CardJob>(await send("/api/jobs/902"))).toMatchObject({ status: "failed", error: { reason: "timedOut" } });
    expect((await finished(next.id)).status).toBe("done");
  });

  test("設定を qwen にすると、Ollama の /api/chat に頼む", async () => {
    await json(await send("/api/settings", { method: "PUT", body: { ...DEFAULT_SETTINGS, provider: "qwen" } }));
    const job = await finished((await enqueue()).id);
    expect(job).toMatchObject({ provider: "qwen", status: "done", result: { added: 10 } });
    expect(fake.requests.map(({ path, body }) => [path, body.model, body.stream])).toEqual([
      ["/api/chat", example.vars?.QWEN_MODEL, false],
    ]);
  });

  test("ない仕事は 404", async () => {
    expect((await send("/api/jobs/999999")).status).toBe(404);
    expect((await send("/api/jobs/first")).status).toBe(404);
  });
});

describe("まだ出していないカードを捨てて作り直す", () => {
  test("答えたカードは残し、まだ答えていないカードだけを捨ててから作る", async () => {
    const first = await generated();
    const [said, again] = first.queue;
    if (!said || !again) return expect.unreachable();
    await answer(said.id, "said");
    await answer(again.id, "again");

    // 捨てたあと、作り直す前の帳面を見るため、作り直しの LLM の答えを止めておく。止めないと、見る前に作り終えることがあった。
    let release = () => {};
    fake.queue({ kind: "hold", until: new Promise<void>((resolve) => (release = resolve)) });
    const job = await enqueue({ replaceUnseen: true });
    expect(await session()).toMatchObject({ cardCount: 2, unseen: 0, queue: [{ id: again.id }] });
    release();
    expect((await finished(job.id)).status).toBe("done");
    const after = await session();
    expect(after).toMatchObject({ cardCount: 12, unseen: 10 });
    expect(after.queue.map(({ id }) => id)).not.toContain(first.queue[2]?.id);
  });

  test("作っている仕事があれば、捨てずにその仕事を返す", async () => {
    await generated();
    let release = () => {};
    fake.queue({ kind: "hold", until: new Promise<void>((resolve) => (release = resolve)) });
    const running = await enqueue();
    await until(running.id, ({ status }) => status === "running");
    expect(await enqueue({ replaceUnseen: true })).toMatchObject({ id: running.id });
    expect((await session()).cardCount).toBe(10);
    release();
    await finished(running.id);
  });

  test("replaceUnseen が true か false でなければ 400 で断り、何も捨てない", async () => {
    await generated();
    const response = await send("/api/cards/generate", { method: "POST", body: { replaceUnseen: "yes" } });
    expect([response.status, await response.json()]).toEqual([400, expect.objectContaining({ reason: "badRequest" })]);
    expect((await session()).cardCount).toBe(10);
  });
});

describe("答えに合わせた難しさと文法", () => {
  test("その日の最初の答えが 10 回そろい、8 割以上言えたら、次の 10 組を 1 段難しくし、次の文法へ進む", async () => {
    const first = await generated();
    for (const card of first.queue.slice(0, 9)) await answer(card.id, "said");
    const tooFew = await enqueue();
    expect(tooFew.input).toMatchObject({ level: "easy", levelChange: null, grammar: ["present"] });
    await finished(tooFew.id);

    await answer(first.queue[9]?.id ?? expect.unreachable(), "said");
    const up = await enqueue();
    expect(up.input).toMatchObject({ level: "normal", levelChange: "harder", grammar: ["past", "present"] });
    expect(await json(await send("/api/settings"))).toMatchObject({ level: "normal" });
  });

  test("もう一度が 4 割以上なら 1 段やさしくする。自分で選び直した難しさは、その難しさのカードの答えから数え直す", async () => {
    await json(await send("/api/settings", { method: "PUT", body: { ...DEFAULT_SETTINGS, level: "normal" } }));
    const first = await generated();
    for (const [i, card] of first.queue.entries()) await answer(card.id, i < 4 ? "again" : "said");
    const down = await enqueue();
    expect(down.input).toMatchObject({ level: "easy", levelChange: "easier", grammar: ["present"] });
    expect(await json(await send("/api/settings"))).toMatchObject({ level: "easy" });
    await finished(down.id);

    // ふつうに戻しても、前にふつうで作ったカードの答えでは、すぐにはやさしくしない。
    await json(await send("/api/settings", { method: "PUT", body: { ...DEFAULT_SETTINGS, level: "normal" } }));
    expect((await enqueue()).input).toMatchObject({ level: "normal", levelChange: null });
  });

  test("もう一度にわけを付けても、答えは 1 回と数える", async () => {
    await json(await send("/api/settings", { method: "PUT", body: { ...DEFAULT_SETTINGS, level: "normal" } }));
    const first = await generated();
    const reasons = [{ kind: "slow" }, { kind: "grammar", category: "tense" }, { kind: "words", missed: ["the"] }];
    for (const [i, card] of first.queue.entries()) {
      await reply(card.id, i < reasons.length ? { result: "again", reason: reasons[i] } : { result: "said" });
    }
    // もう一度は 10 回のうち 3 回で、4 割に届かない。
    expect((await enqueue()).input).toMatchObject({ level: "normal", levelChange: null });
  });

  test("最近言えなかった言い回しは、多いものから 5 つまで、次の 10 組で使うよう LLM に渡す", async () => {
    const first = await generated();
    const missed = [["push back", "the"], ["the"], ["on time", "by card"], ["the", "push back"], ["get in"], ["to go"]];
    for (const [i, card] of first.queue.entries()) {
      const phrases = missed[i];
      await reply(card.id, phrases ? { result: "again", reason: { kind: "words", missed: phrases } } : { result: "said" });
    }
    const queued = await enqueue();
    expect(queued.input.missed).toEqual(["the", "push back", "to go", "get in", "on time"]);
    await finished(queued.id);
    const user = String((fake.requests.at(-1)?.body.messages as { content: string }[] | undefined)?.[0]?.content);
    expect(user).toContain(`"reuse":${JSON.stringify(queued.input.missed)}`);
  });

  test("言えなかった言い回しがなければ、何も渡さない", async () => {
    const first = await generated();
    for (const card of first.queue) await reply(card.id, { result: "again", reason: { kind: "slow" } });
    const queued = await enqueue();
    expect(queued.input.missed).toEqual([]);
    await finished(queued.id);
    expect(String((fake.requests.at(-1)?.body.messages as { content: string }[] | undefined)?.[0]?.content)).not.toContain("reuse");
  });

  test("単元を決めていれば、答えに関わらずその文法で作る", async () => {
    const first = await generated();
    for (const card of first.queue) await answer(card.id, "said");
    await json(await send("/api/settings", { method: "PUT", body: { ...DEFAULT_SETTINGS, unit: "passive" } }));
    expect((await enqueue()).input).toMatchObject({ grammar: ["passive"] });
  });

  test("単元を決めていなければ、文法を結んだ区切りを終えてから 3 日は、その文法で作る。単元を決めていれば単元が先", async () => {
    const first = await generated();
    for (const card of first.queue) await answer(card.id, "said");
    const book = {
      id: "book",
      label: "文法の本",
      cadence: "daily",
      target: { kind: "minutes", min: 20 },
      parts: [{ id: "p1", name: "関係詞", questions: 10, grammar: "relative" }],
    };
    await json(await send("/api/menu", { method: "PUT", body: [book] }));
    await json(await send("/api/log", { method: "POST", body: { itemId: "book", amount: 20, part: { partId: "p1", score: 6 } } }));
    const fromBook = await enqueue();
    expect(fromBook.input).toMatchObject({ grammar: ["relative"], fromMistakes: false });
    await finished(fromBook.id);
    await json(await send("/api/settings", { method: "PUT", body: { ...DEFAULT_SETTINGS, unit: "passive" } }));
    expect((await enqueue()).input).toMatchObject({ grammar: ["passive"] });
  });
});

describe("カードに答える", () => {
  test("もう一度のカードは後ろに回り、言えたカードは今日の残りから外れて、言えた数に入る", async () => {
    const start = await generated();
    const [first, second] = start.queue;
    if (!first || !second) return expect.unreachable();

    const again = await answer(first.id, "again");
    expect(again.queue.map(({ id }) => id)).toEqual([...start.queue.slice(1), first].map(({ id }) => id));
    expect(again.cleared).toBe(0);

    const said = await answer(second.id, "said");
    expect(said).toMatchObject({ cleared: 1, unseen: 8 });
    expect(said.queue.map(({ id }) => id)).not.toContain(second.id);
    expect(said.queue.at(-1)?.id).toBe(first.id);
  });

  test("もう一度のわけは、その答えの行に残す。言えたと、わけを飛ばしたもう一度には残さない", async () => {
    const [said, words, grammar, slow, skipped] = (await generated()).queue;
    if (!said || !words || !grammar || !slow || !skipped) return expect.unreachable();
    await answer(said.id, "said");
    const missed = { kind: "words", missed: ["push back", "the"] };
    const again = await reply(words.id, { result: "again", reason: missed });
    expect(again.queue.at(-1)?.id).toBe(words.id);
    await reply(grammar.id, { result: "again", reason: { kind: "grammar", category: "article" } });
    await reply(slow.id, { result: "again", reason: { kind: "slow" } });
    await reply(skipped.id, { result: "again", reason: null });
    expect(await answers()).toEqual([
      { card_id: said.id, result: "said", reason: null },
      { card_id: words.id, result: "again", reason: JSON.stringify(missed) },
      { card_id: grammar.id, result: "again", reason: JSON.stringify({ kind: "grammar", category: "article" }) },
      { card_id: slow.id, result: "again", reason: JSON.stringify({ kind: "slow" }) },
      { card_id: skipped.id, result: "again", reason: null },
    ]);
  });

  test("記録の画面に、言えなかった言い回しと詰まった数と、自分で付けた文法の間違いを出す", async () => {
    const [a, b, c, d, e, f] = (await generated()).queue;
    if (!a || !b || !c || !d || !e || !f) return expect.unreachable();
    await reply(a.id, { result: "again", reason: { kind: "words", missed: ["push back", "the"] } });
    await reply(b.id, { result: "again", reason: { kind: "words", missed: ["The"] } });
    await reply(c.id, { result: "again", reason: { kind: "grammar", category: "article" } });
    await reply(d.id, { result: "again", reason: { kind: "slow" } });
    await reply(e.id, { result: "again", reason: null });
    await answer(f.id, "said");
    const history = await json<HistoryView>(await send("/api/history"));
    expect(history.again).toEqual({ missed: [{ phrase: "The", count: 2 }, { phrase: "push back", count: 1 }], slow: 1 });
    expect(history.mistakes).toEqual({
      recordings: { recent: 0, before: 0 },
      checks: { recent: 0, before: 0 },
      own: 1,
      rows: [{ category: "article", recent: 0, before: 0, own: 1 }],
    });
  });

  test("今日もう言えたカードに、わけを付けたもう一度を送っても、何も残さない", async () => {
    const [card] = (await generated()).queue;
    if (!card) return expect.unreachable();
    const once = await answer(card.id, "said");
    expect(await reply(card.id, { result: "again", reason: { kind: "slow" } })).toEqual(once);
    expect(await answers()).toEqual([{ card_id: card.id, result: "said", reason: null }]);
  });

  test("今日もう言えたカードに 2 度答えても、何も変わらない", async () => {
    const [card] = (await generated()).queue;
    if (!card) return expect.unreachable();
    const once = await answer(card.id, "said");
    expect(await answer(card.id, "said")).toEqual(once);
    expect(await answer(card.id, "again")).toEqual(once);
  });

  test("ないカードは 404、答えの形が違えば 400", async () => {
    const [card] = (await generated()).queue;
    expect((await send("/api/cards/999999/review", { method: "POST", body: { result: "said" } })).status).toBe(404);
    expect((await send("/api/cards/abc/review", { method: "POST", body: { result: "said" } })).status).toBe(404);
    const bodies = [
      { result: "maybe" },
      {},
      "said",
      { result: "said", reason: { kind: "slow" } },
      { result: "again", reason: { kind: "grammar", category: "spelling" } },
      { result: "again", reason: { kind: "words", missed: "push back" } },
    ];
    for (const body of bodies) {
      const response = await send(`/api/cards/${card?.id}/review`, { method: "POST", body });
      expect([response.status, await response.json()]).toEqual([400, expect.objectContaining({ reason: "badRequest" })]);
    }
    expect(await answers()).toEqual([]);
  });

  test("カードの練習の分は、結び付けた練習に記録し、今日の画面に出る", async () => {
    const { logTo } = await session();
    const view = await json<TodayView>(await send("/api/log", { method: "POST", body: { itemId: logTo, amount: 3 } }));
    expect(view.daily.find(({ item }) => item.activity === "cards")).toMatchObject({ minutes: 3 });
  });

  test("カードがなければ、今日の分も仕事もない", async () => {
    expect(await session()).toMatchObject({ queue: [], cleared: 0, unseen: 0, cardCount: 0, job: null });
  });
});

describe("/api/settings", () => {
  test("はじめは見本の場面と claude。PUT で丸ごと入れ替え、次の仕事から使う", async () => {
    expect(await json(await send("/api/settings"))).toEqual(DEFAULT_SETTINGS);
    const mine = {
      provider: "claude",
      scenes: ["店で頼む", "道や交通で困る"],
      topics: [{ id: "town", title: "町の紹介", measured: true, picture: false }],
      level: "normal",
      unit: "past",
      terms: ["Example Kit", "foo-bar.js"],
      channels: ["Example English (@example)"],
      interests: ["Talks about working abroad"],
      pictureScenes: ["a quiet library"],
      reminders: ["06:00", "21:00"],
    };
    expect(await json(await send("/api/settings", { method: "PUT", body: mine }))).toEqual(mine);
    expect(await json(await send("/api/settings"))).toEqual(mine);
    expect((await enqueue()).input.scenes).toEqual(mine.scenes);
  });

  test("形の違う設定は 400 で断り、前の設定のまま", async () => {
    for (const body of [{ provider: "gpt", scenes: ["店で頼む"] }, { provider: "claude", scenes: [] }, { ...DEFAULT_SETTINGS, level: "expert" }, []]) {
      expect((await send("/api/settings", { method: "PUT", body })).status).toBe(400);
    }
    expect(await json(await send("/api/settings"))).toEqual(DEFAULT_SETTINGS);
  });

  test("お題も難しさも固有名詞も教材の好みも通知の時刻もない前の形の設定は、見本のお題を足し、やさしく単元なし、固有名詞と教材の好みと通知の時刻なしとして読む。場面と LLM はそのまま", async () => {
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    const before = { provider: "qwen", scenes: ["店で頼む"] };
    await storage.exec("INSERT OR REPLACE INTO settings (id, value) VALUES (1, ?)", JSON.stringify(before));
    await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });
    expect(await json(await send("/api/settings"))).toEqual({
      ...before,
      topics: DEFAULT_SETTINGS.topics,
      level: "easy",
      unit: null,
      terms: [],
      channels: [],
      interests: [],
      pictureScenes: DEFAULT_SETTINGS.pictureScenes,
      reminders: [],
    });
  });
});
