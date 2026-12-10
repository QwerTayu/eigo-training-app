// 手元の入口を workerd で動かし、教材の候補を探す /api/materials を確かめる。
// 帳面は本物の SQLite の Durable Object で、仕事は本物の alarm で動く。LLM の Web 検索と、リンクの確かめ（YouTube の oEmbed と
// ほかのサイト）だけが testing/fake-llm.ts の偽物。本物の YouTube には送らない。
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { TestHarness } from "wrangler";
import { addDays, dayAt } from "../domain/day.ts";
import type { MaterialsView } from "../domain/materials.ts";
import { DEFAULT_SETTINGS } from "../domain/settings.ts";
import { FAKE_CANDIDATES, FAKE_EPISODES, FAKE_SEARCHES, FAKE_VIDEOS, type FakeLlm, startFakeLlm } from "./testing/fake-llm.ts";
import { example, startApp } from "./testing/local.ts";

const ORIGIN = "http://127.0.0.1:8787";
const today = () => dayAt(Date.now(), String(example.vars?.TIME_ZONE));

let fake: FakeLlm;
let app: TestHarness;

beforeAll(async () => {
  fake = await startFakeLlm();
  app = await startApp({ main: "src/worker/dev.ts", vars: { ANTHROPIC_BASE_URL: fake.url } });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await fake?.close();
});
beforeEach(async () => {
  const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
  for (const table of ["jobs", "settings", "logs", "menu"]) await storage.exec(`DELETE FROM ${table}`);
  await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });
  fake.requests.length = 0;
});

const storage = () => app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });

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
  expect(response.status, JSON.stringify(body).slice(0, 300)).toBe(status);
  return body as T;
}

const materials = async (item = "shadowing") => json<MaterialsView>(await send(`/api/materials/${item}`));
const find = (asked: boolean, item = "shadowing") => send(`/api/materials/${item}/find`, { method: "POST", body: { asked } });
const log = async (body: unknown) => json(await send("/api/log", { method: "POST", body }));

/** 探す仕事が終わるまで待つ。alarm は本物なので、少し待つ。 */
async function settled(): Promise<MaterialsView> {
  for (let i = 0; i < 200; i++) {
    const view = await materials();
    if (view.job?.status === "done" || view.job?.status === "failed") return view;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("The search didn't finish in time");
}

/** 偽のリンクの確かめに届いた、確かめた URL。 */
const checkedLinks = () =>
  fake.requests.filter(({ path }) => path.startsWith("/link?")).map(({ path }) => new URLSearchParams(path.slice("/link?".length)).get("url"));

describe("/api/materials", () => {
  test("探したことがなければ、決まりで探すときで、押しても探せる。候補はまだない", async () => {
    expect(await materials()).toEqual({ job: null, found: null, due: true, canAsk: true });
  });

  test("押して頼むと 202 で並べ、alarm で探す。確かめで落ちた 1 本を除いた 3 本を、YouTube は oEmbed の題とチャンネルで返す", async () => {
    const queued = await json<MaterialsView>(await find(true), 202);
    expect(queued.job).toMatchObject({ kind: "findMaterials", status: "queued", provider: "claude", input: { itemId: "shadowing", asked: true } });
    expect(queued).toMatchObject({ due: false, canAsk: false });

    const done = await settled();
    expect(done.job).toMatchObject({ status: "done", result: { dropped: 1, searches: FAKE_SEARCHES } });
    expect(done.found).toEqual({
      day: today(),
      level: "learner",
      dropped: 1,
      taken: 0,
      candidates: [
        {
          url: "https://www.youtube.com/watch?v=fakeTalk001",
          title: FAKE_VIDEOS.fakeTalk001?.title,
          channel: FAKE_VIDEOS.fakeTalk001?.author_name,
          reason: FAKE_CANDIDATES[0].reason,
          level: "learner",
        },
        {
          url: "https://www.youtube.com/watch?v=fakeTalk002",
          title: FAKE_VIDEOS.fakeTalk002?.title,
          channel: FAKE_VIDEOS.fakeTalk002?.author_name,
          reason: FAKE_CANDIDATES[1].reason,
          level: "learner",
        },
        {
          url: "https://example.com/podcast/episode-12",
          title: FAKE_CANDIDATES[3].title,
          channel: FAKE_CANDIDATES[3].channel,
          reason: FAKE_CANDIDATES[3].reason,
          level: "learner",
        },
      ],
    });

    // Web 検索の頼みには web search の道具が付き、次の頼みで候補を抜き出す。
    const llm = fake.requests.filter(({ path }) => path === "/v1/messages");
    expect(llm.map(({ body }) => (body.tools as { type: string; max_uses: number }[] | undefined)?.map(({ type, max_uses }) => [type, max_uses]))).toEqual([
      [["web_search_20250305", 5]],
      undefined,
    ]);
    // YouTube と Spotify は公式の oEmbed の URL を、ほかのサイトはそのページを確かめる。どれも偽物に届き、外には出ない。
    const oembed = (id: string) => `https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D${id}&format=json`;
    const spotify = "https://open.spotify.com/oembed?url=https%3A%2F%2Fopen.spotify.com%2Fepisode%2FfakeEpisode00000000001";
    expect(checkedLinks().sort()).toEqual(
      [oembed("fakeTalk001"), oembed("fakeTalk002"), oembed("fakeGone999"), "https://example.com/podcast/episode-12", spotify].sort(),
    );
  });

  test("好み・今の教材・使った教材を頼みに渡し、記録に付けた教材は候補にしない。あとで記録に付けた候補も、候補から消える", async () => {
    const settings = { ...DEFAULT_SETTINGS, channels: ["Example Dev Stories (@example-dev)"], interests: ["Engineers abroad"] };
    await json(await send("/api/settings", { method: "PUT", body: settings }));
    await log({ itemId: "shadowing", amount: 10, source: { url: "https://youtu.be/fakeTalk002", memo: "前の教材" } });
    await json(await find(true), 202);
    const done = await settled();
    expect(done.job?.input).toMatchObject({
      channels: settings.channels,
      interests: settings.interests,
      current: { url: "https://youtu.be/fakeTalk002", memo: "前の教材", days: 1 },
      used: ["https://youtu.be/fakeTalk002"],
    });
    // Spotify の回は、oEmbed の題と、LLM の書いた番組の名前で、形をそろえた URL にする。
    const episode = FAKE_CANDIDATES[4];
    expect(done.found?.candidates).toEqual([
      expect.objectContaining({ url: "https://www.youtube.com/watch?v=fakeTalk001" }),
      expect.objectContaining({ url: "https://example.com/podcast/episode-12" }),
      {
        url: "https://open.spotify.com/episode/fakeEpisode00000000001",
        title: FAKE_EPISODES.fakeEpisode00000000001?.title,
        channel: episode.channel,
        reason: episode.reason,
        level: "learner",
      },
    ]);
    expect(done.found?.dropped).toBe(2);

    await log({ itemId: "shadowing", amount: 10, source: { url: "https://www.youtube.com/watch?v=fakeTalk001" } });
    expect((await materials()).found).toMatchObject({
      candidates: [{ url: "https://example.com/podcast/episode-12" }, { url: "https://open.spotify.com/episode/fakeEpisode00000000001" }],
      dropped: 2,
      taken: 1,
    });
  });

  test("前に探してから易しいを 3 回付けると、1 つ上の段階を探す。感想の数を頼みに渡す", async () => {
    for (let i = 0; i < 3; i++) await log({ itemId: "shadowing", amount: 10, source: { url: "https://example.com/slow" }, difficulty: "easy" });
    await log({ itemId: "shadowing", amount: 10, source: { url: "https://example.com/slow" }, difficulty: "right" });
    await json(await find(true), 202);
    const done = await settled();
    expect(done.job?.input).toMatchObject({ level: "talk", levelChange: "up", feedback: { fast: 0, hard: 0, right: 1, easy: 3, slow: 0 } });
    expect(done.found?.level).toBe("talk");
    expect(new Set(done.found?.candidates.map(({ level }) => level))).toEqual(new Set(["talk"]));
  });

  test("難しいは速すぎと合わせて下げる票、遅すぎは易しいと合わせて上げる票に数え、5 つの感想を別に数えて頼みに渡す", async () => {
    await json(await find(true), 202);
    await settled();
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    await storage.exec("UPDATE jobs SET input = json_set(input, '$.day', ?, '$.level', 'talk')", addDays(today(), -1));
    const url = "https://example.com/clip";
    for (const difficulty of ["hard", "hard", "fast", "slow"]) await log({ itemId: "shadowing", amount: 5, source: { url }, difficulty });
    await json(await find(true), 202);
    const done = await settled();
    expect(done.job?.input).toMatchObject({ level: "learner", levelChange: "down", feedback: { fast: 1, hard: 2, right: 0, easy: 0, slow: 1 } });
    const search = fake.requests.filter(({ path, body }) => path === "/v1/messages" && body.tools !== undefined).at(-1);
    const user = JSON.stringify(search?.body.messages);
    expect(user).toContain('\\"words or content too hard\\" 2');
    expect(user).toContain('\\"speech too slow\\" 1');
  });

  test("難しいと遅すぎを足す前に並べた仕事は、帳面が起きたときに、その 2 つの数を 0 にして動かす", async () => {
    await json(await find(true), 202);
    await settled();
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    await storage.exec("UPDATE jobs SET input = json_remove(input, '$.feedback.hard', '$.feedback.slow')");
    await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });
    expect((await materials()).job?.input.feedback).toEqual({ fast: 0, hard: 0, right: 0, easy: 0, slow: 0 });
  });

  test("今日もう探したら、押すと 409 で断り、決まりの頼みは 200 で並べない", async () => {
    await json(await find(true), 202);
    await settled();
    expect(await json(await find(true), 409)).toEqual({ reason: "searchedToday" });
    const auto = await json<MaterialsView>(await find(false));
    expect(auto).toMatchObject({ due: false, canAsk: false, job: { status: "done" } });
    expect((await (await storage()).exec("SELECT COUNT(*) AS n FROM jobs"))[0]).toEqual({ n: 1 });
  });

  test("決まりの頼みは、探すときだけ並べる。最後に探してから 7 日経つと、また探す", async () => {
    const first = await json<MaterialsView>(await find(false), 202);
    expect(first.job?.input.asked).toBe(false);
    await settled();
    expect((await json<MaterialsView>(await find(false))).job?.status).toBe("done");

    const weekAgo = addDays(today(), -7);
    await (await storage()).exec("UPDATE jobs SET input = json_set(input, '$.day', ?)", weekAgo);
    expect(await materials()).toMatchObject({ due: true, canAsk: true, found: { day: weekAgo } });
    await json(await find(false), 202);
  });

  test("LLM がエラーを返すと失敗にし、前に見つかった候補は残す。失敗した日も、押せばもう一度探せる", async () => {
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    await json(await find(true), 202);
    await settled();
    await storage.exec("UPDATE jobs SET input = json_set(input, '$.day', ?)", addDays(today(), -1));

    fake.queue({ kind: "status", status: 529, body: { type: "error", error: { type: "overloaded_error" } } });
    await json(await find(true), 202);
    const failed = await settled();
    expect(failed.job).toMatchObject({ status: "failed", error: { reason: "providerError" } });
    expect(failed.found?.candidates).toHaveLength(3);
    expect(failed).toMatchObject({ due: false, canAsk: true });
  });

  test("確かめられた候補が 1 本もなければ、候補なしで済ませ、落とした数を返す", async () => {
    const missing = FAKE_CANDIDATES.slice(0, 3).map(({ title, channel, reason }, i) => ({
      url: `https://www.youtube.com/watch?v=missingVid${i}`,
      title,
      channel,
      reason,
      level: "learner",
    }));
    fake.queue({ kind: "text", text: "I found these: ..." }, { kind: "text", text: JSON.stringify({ candidates: missing }) });
    await json(await find(true), 202);
    const done = await settled();
    expect(done.job).toMatchObject({ status: "done", result: { candidates: [], dropped: 3 } });
    expect(done.found).toMatchObject({ candidates: [], dropped: 3 });
  });

  test("教材を付けない練習、メニューにない練習、形の違う頼みは 400", async () => {
    for (const item of ["talk", "reading"]) {
      expect(await json(await send(`/api/materials/${item}`), 400)).toEqual({ reason: "unknownItem" });
      expect(await json(await find(true, item), 400)).toEqual({ reason: "unknownItem" });
    }
    expect((await send("/api/materials/Not_An_Id")).status).toBe(400);
    expect((await send("/api/materials/shadowing/find", { method: "POST", body: {} })).status).toBe(400);
    expect(await (await storage()).exec("SELECT COUNT(*) AS n FROM jobs")).toEqual([{ n: 0 }]);
  });
});
