// 手元の入口を workerd で動かし、/api の答えを確かめる。帳面は本物の SQLite の Durable Object。
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { TestHarness } from "wrangler";
import { addDays, dayAt } from "../domain/day.ts";
import type { HistoryView } from "../domain/recordings.ts";
import type { ItemSourcesView, SourcesView } from "../domain/sources.ts";
import type { TodayView } from "../domain/today.ts";
import { example, startApp } from "./testing/local.ts";

const ORIGIN = "http://127.0.0.1:8787";
const today = () => dayAt(Date.now(), String(example.vars?.TIME_ZONE));

let app: TestHarness;

beforeAll(async () => {
  app = await startApp({ main: "src/worker/dev.ts" });
}, 60_000);
afterAll(() => app.close());
beforeEach(async () => {
  const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
  await storage.exec("DELETE FROM logs");
  await storage.exec("DELETE FROM menu");
  await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });
});

/** このページの JavaScript から送ったリクエスト。 */
function send(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const { method = "GET", body, headers = {} } = init;
  const fromPage = method === "GET" ? { "Sec-Fetch-Site": "same-origin" } : { Origin: ORIGIN };
  return app.getWorker().fetch(`${ORIGIN}${path}`, {
    method,
    headers: { "CF-Connecting-IP": "127.0.0.1", ...fromPage, ...headers },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}

async function view(response: Response): Promise<TodayView> {
  expect(response.status).toBe(200);
  return (await response.json()) as TodayView;
}

const minutesOf = ({ daily }: TodayView) => Object.fromEntries(daily.map(({ item, minutes }) => [item.id, minutes]));

describe("GET /api/today", () => {
  test("はじめは見本のメニューが並び、どれも 0", async () => {
    const first = await view(await send("/api/today"));
    expect(first).toMatchObject({ today: today(), minutes: 0, goal: 20, streak: 0 });
    expect(first.daily.map(({ item }) => item.label)).toEqual(["シャドーイング", "日本語を見て英語で言う", "録音して添削"]);
    expect(first.weekly.map(({ item, count }) => [item.label, count])).toEqual([["英語で人と話す", 0]]);
  });

  test("下のボタンですすめる練習とわけを、帳面の録音・カード・記録から決めて返す", async () => {
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    const on = today();
    try {
      // まだ録音していない。
      expect((await view(await send("/api/today"))).next).toMatchObject({
        item: { id: "record-review" },
        reason: { kind: "recordingGap", days: null, mistake: null },
      });

      // 4 日前に、測る録音と練習の録音をして、練習の録音で冠詞を 2 つ間違えた。
      const mistake = { said: "a", better: "b", why: "c", category: "article", grammar: null, sentence: null };
      const feedback = JSON.stringify({ rewrite: "", mistakes: [mistake, mistake], phrases: [] });
      await storage.exec(
        `INSERT INTO recordings (day, created_at, topic_id, topic_title, mode, duration_ms, feedback)
         VALUES (?, 0, 't', 'Topic', 'measured', 60000, NULL), (?, 1, 't', 'Topic', 'practice', 60000, ?)`,
        addDays(on, -4),
        addDays(on, -4),
        feedback,
      );
      expect((await view(await send("/api/today"))).next).toMatchObject({
        item: { id: "record-review" },
        reason: { kind: "recordingGap", days: 4, mistake: "article" },
      });

      // 期日の来た復習のカードが 10 枚ある。今日もう答えたカードは数えない。
      for (let i = 0; i < 11; i++) {
        await storage.exec(
          "INSERT INTO cards (id, scene, ja, en, en_key, created_at) VALUES (?, 's', 'ja', ?, ?, 0)",
          1000 + i,
          `Card ${i}.`,
          `card ${i}`,
        );
        await storage.exec(
          "INSERT INTO card_reviews (card_id, box, due, reviewed_on, reviewed_at, introduced_on) VALUES (?, 1, ?, ?, 0, ?)",
          1000 + i,
          on,
          i === 0 ? on : addDays(on, -1),
          addDays(on, -1),
        );
      }
      expect((await view(await send("/api/today"))).next).toMatchObject({
        item: { id: "ja-to-en" },
        reason: { kind: "dueCards", cards: 10 },
      });
    } finally {
      await storage.exec("DELETE FROM card_reviews");
      await storage.exec("DELETE FROM cards");
      await storage.exec("DELETE FROM recordings");
    }
  });

  test("答えはキャッシュさせない", async () => {
    const response = await send("/api/today");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Content-Type")).toMatch(/^application\/json/);
  });
});

describe("POST /api/call-notes", () => {
  const cardsOf = async () => {
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    return [...(await storage.exec<{ scene: string; ja: string; en: string }>("SELECT scene, ja, en FROM cards ORDER BY id"))];
  };
  beforeEach(async () => {
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    await storage.exec("DELETE FROM cards");
  });

  test("毎週の練習に 1 回を付け、選んだ表現をカードにする。同じ英文のカードは 2 枚目を作らない", async () => {
    const body = { itemIds: ["talk"], minutes: 30, cards: [{ ja: "決めにくい選択", en: "tough call" }, { ja: "お金を貯める", en: "save up money" }] };
    const response = await send("/api/call-notes", { method: "POST", body });
    expect(response.status).toBe(200);
    const first = (await response.json()) as { today: TodayView; added: number; skipped: number };
    expect(first).toMatchObject({ added: 2, skipped: 0 });
    expect(first.today.weekly[0]).toMatchObject({ count: 1 });
    expect(first.today.minutes).toBe(0);
    expect(await cardsOf()).toEqual([
      { scene: "通話のまとめ", ja: "決めにくい選択", en: "tough call" },
      { scene: "通話のまとめ", ja: "お金を貯める", en: "save up money" },
    ]);

    const again = (await (await send("/api/call-notes", { method: "POST", body: { ...body, cards: [{ ja: "決めにくい", en: "Tough call." }] } })).json()) as {
      today: TodayView;
      added: number;
      skipped: number;
    };
    expect(again).toMatchObject({ added: 0, skipped: 1 });
    expect(again.today.weekly[0]).toMatchObject({ count: 2 });
  });

  test("毎日の練習に付けると、通話の分を今日の分に足す", async () => {
    const response = await send("/api/call-notes", { method: "POST", body: { itemIds: ["shadowing"], minutes: 30, cards: [] } });
    expect(((await response.json()) as { today: TodayView }).today).toMatchObject({ minutes: 30 });
  });

  test("毎日の練習と毎週の練習を両方渡すと、分と 1 回を両方記録する", async () => {
    const response = await send("/api/call-notes", { method: "POST", body: { itemIds: ["record-review", "talk"], minutes: 54, cards: [] } });
    const { today: view } = (await response.json()) as { today: TodayView };
    expect(view).toMatchObject({ minutes: 54, streak: 1 });
    expect(view.weekly[0]).toMatchObject({ count: 1 });
  });

  test("同じ練習を 2 度、3 つ以上の練習、空の並びは断る", async () => {
    for (const itemIds of [["talk", "talk"], ["talk", "shadowing", "ja-to-en"], []]) {
      expect((await send("/api/call-notes", { method: "POST", body: { itemIds, minutes: 30, cards: [] } })).status).toBe(400);
    }
    expect((await view(await send("/api/today"))).weekly[0]).toMatchObject({ count: 0 });
  });

  test("ない練習と、形の違うカードは断り、記録もカードも書かない", async () => {
    expect((await send("/api/call-notes", { method: "POST", body: { itemIds: ["talk", "nothing"], minutes: 30, cards: [] } })).status).toBe(400);
    const reversed = { itemIds: ["talk"], minutes: 30, cards: [{ ja: "tough call", en: "決めにくい選択" }] };
    expect((await send("/api/call-notes", { method: "POST", body: reversed })).status).toBe(400);
    expect((await view(await send("/api/today"))).weekly[0]).toMatchObject({ count: 0 });
    expect(await cardsOf()).toEqual([]);
  });
});

describe("POST /api/log", () => {
  test("記録すると、今日の分数・練習ごとの分数・続いた日数が増える", async () => {
    const after = await view(await send("/api/log", { method: "POST", body: { itemId: "shadowing", amount: 10 } }));
    expect(after).toMatchObject({ minutes: 10, streak: 1 });
    expect(after.daily[0]).toMatchObject({ minutes: 10, met: true });

    const again = await view(await send("/api/log", { method: "POST", body: { itemId: "shadowing", amount: 5 } }));
    expect(minutesOf(again)).toEqual({ shadowing: 15, "ja-to-en": 0, "record-review": 0 });
    expect(await view(await send("/api/today"))).toEqual(again);
  });

  test("毎週の練習は回で数える", async () => {
    const after = await view(await send("/api/log", { method: "POST", body: { itemId: "talk", amount: 1 } }));
    expect(after.weekly[0]).toMatchObject({ count: 1, met: true });
    expect(after).toMatchObject({ minutes: 0, streak: 0 });
  });

  test("昨日まで続いていれば、今日の記録で 1 日のびる", async () => {
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    for (const back of [1, 2]) {
      await storage.exec(
        "INSERT INTO logs (day, item_id, unit, amount, created_at) VALUES (?, 'shadowing', 'minutes', 10, 0)",
        addDays(today(), -back),
      );
    }
    expect((await view(await send("/api/today"))).streak).toBe(2);
    expect((await view(await send("/api/log", { method: "POST", body: { itemId: "ja-to-en", amount: 3 } }))).streak).toBe(3);
  });

  test("形の違う本文は 400 で断り、何も記録しない", async () => {
    for (const body of [
      "not json",
      [],
      {},
      { itemId: "shadowing" },
      { itemId: "shadowing", amount: 0 },
      { itemId: "shadowing", amount: 2.5 },
      { itemId: "shadowing", amount: "10" },
      { itemId: "shadowing", amount: 601 },
      { itemId: "Bad Id", amount: 10 },
      "x".repeat(70_000),
    ]) {
      const response = await send("/api/log", { method: "POST", body });
      expect(response.status, JSON.stringify(body).slice(0, 40)).toBe(400);
      expect(await response.json()).toMatchObject({ reason: "badRequest" });
    }
    expect((await view(await send("/api/today"))).minutes).toBe(0);
  });

  test("メニューにない練習は 400 の unknownItem", async () => {
    const response = await send("/api/log", { method: "POST", body: { itemId: "juggling", amount: 10 } });
    expect([response.status, await response.json()]).toEqual([400, { reason: "unknownItem" }]);
  });
});

describe("POST /api/log/undo", () => {
  const log = async (itemId: string, amount: number) =>
    view(await send("/api/log", { method: "POST", body: { itemId, amount } }));
  const undo = (entryId: number | null) => send("/api/log/undo", { method: "POST", body: { entryId } });

  test("今日のその練習の最後の記録を消す。送り直しても、2 件目は消えない", async () => {
    await log("shadowing", 10);
    const last = (await log("shadowing", 5)).daily[0]?.lastEntry?.id ?? null;

    const undone = await view(await undo(last));
    expect(minutesOf(undone).shadowing).toBe(10);
    expect(minutesOf(await view(await undo(last))).shadowing).toBe(10);
  });

  test("最後でない記録と、昨日の記録は 409 で断る", async () => {
    const first = (await log("shadowing", 10)).daily[0]?.lastEntry?.id ?? null;
    await log("shadowing", 5);
    const response = await undo(first);
    expect([response.status, await response.json()]).toEqual([409, { reason: "notUndoable" }]);

    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    await storage.exec(
      "INSERT INTO logs (id, day, item_id, unit, amount, created_at) VALUES (999, ?, 'ja-to-en', 'minutes', 10, 0)",
      addDays(today(), -1),
    );
    expect((await undo(999)).status).toBe(409);
    expect((await view(await send("/api/today"))).minutes).toBe(15);
  });

  test("番号のない本文は 400", async () => {
    expect((await undo(null)).status).toBe(400);
    expect((await send("/api/log/undo", { method: "POST", body: { itemId: "shadowing" } })).status).toBe(400);
  });
});

describe("教材", () => {
  const log = (body: unknown) => send("/api/log", { method: "POST", body });
  const sources = async (query = "") => {
    const response = await send(`/api/sources${query}`);
    expect(response.status).toBe(200);
    return ((await response.json()) as SourcesView).entries;
  };

  test("記録に付けた教材を、新しい順に、練習の名前と一緒に返す。教材のない記録は入らない", async () => {
    await view(await log({ itemId: "shadowing", amount: 10, source: { url: "https://example.com/audio/1", memo: " 1 本目 " } }));
    await view(await log({ itemId: "shadowing", amount: 5 }));
    const talked = await view(await log({ itemId: "talk", amount: 1, source: { url: "https://example.com/article" } }));
    expect(talked.weekly[0]?.count).toBe(1);

    const entries = await sources();
    expect(entries.map(({ url, memo, itemId, itemLabel, day }) => [url, memo, itemId, itemLabel, day])).toEqual([
      ["https://example.com/article", null, "talk", "英語で人と話す", today()],
      ["https://example.com/audio/1", "1 本目", "shadowing", "シャドーイング", today()],
    ]);
  });

  test("url を付けると、URL の形に直してから、その教材の記録だけを返す", async () => {
    await log({ itemId: "shadowing", amount: 10, source: { url: "https://Example.com/audio/1" } });
    await log({ itemId: "shadowing", amount: 10, source: { url: "https://example.com/audio/2" } });
    await log({ itemId: "talk", amount: 1, source: { url: "https://example.com/audio/1", memo: "また" } });

    const same = await sources(`?url=${encodeURIComponent("https://EXAMPLE.com/audio/1")}`);
    expect(same.map(({ itemId, memo }) => [itemId, memo])).toEqual([
      ["talk", "また"],
      ["shadowing", null],
    ]);
    expect(await sources(`?url=${encodeURIComponent("https://example.com/never")}`)).toEqual([]);
    const wrong = await send(`/api/sources?url=${encodeURIComponent("javascript:alert(1)")}`);
    expect([wrong.status, await wrong.json()]).toMatchObject([400, { reason: "badRequest" }]);
  });

  test("形の違う教材は 400 で断り、記録しない", async () => {
    for (const source of [
      null,
      "https://example.com/a",
      { memo: "題だけ" },
      { url: "javascript:alert(1)" },
      { url: "ftp://example.com/a" },
      { url: "https://example.com/a", memo: "x".repeat(201) },
    ]) {
      const response = await log({ itemId: "shadowing", amount: 10, source });
      expect(response.status, JSON.stringify(source).slice(0, 40)).toBe(400);
    }
    expect((await view(await send("/api/today"))).minutes).toBe(0);
    expect(await sources()).toEqual([]);
  });

  test("取り消した記録の教材は消える。メニューから消した練習の名前は null", async () => {
    const logged = await view(await log({ itemId: "shadowing", amount: 10, source: { url: "https://example.com/a" } }));
    const entryId = logged.daily[0]?.lastEntry?.id ?? null;
    await log({ itemId: "talk", amount: 1, source: { url: "https://example.com/b" } });
    await view(await send("/api/log/undo", { method: "POST", body: { entryId } }));
    await send("/api/menu", { method: "PUT", body: [{ id: "reading", label: "音読", cadence: "daily", target: { kind: "minutes", min: 15 } }] });

    expect((await sources()).map(({ url, itemLabel }) => [url, itemLabel])).toEqual([["https://example.com/b", null]]);
  });

  test("練習ごとに、教材を URL ごとにまとめ、記録した日の数・最後の日・メモを、最後に付けた順に返す", async () => {
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    const clip = "https://example.com/clip";
    for (const [back, itemId, url, memo] of [
      [3, "shadowing", clip, "TED の 1 分"],
      [3, "shadowing", clip, null],
      [2, "shadowing", clip, null],
      [2, "talk", clip, null],
      [1, "shadowing", "https://example.com/other", "別の音声"],
    ] as const) {
      await storage.exec(
        "INSERT INTO logs (day, item_id, unit, amount, created_at, source_url, source_memo) VALUES (?, ?, 'minutes', 10, 0, ?, ?)",
        addDays(today(), -back),
        itemId,
        url,
        memo,
      );
    }
    await view(await log({ itemId: "shadowing", amount: 10, source: { url: "https://EXAMPLE.com/clip" } }));
    await view(await log({ itemId: "shadowing", amount: 5 }));

    const itemSources = async (item: string) => {
      const response = await send(`/api/sources/${item}`);
      expect(response.status).toBe(200);
      return ((await response.json()) as ItemSourcesView).sources;
    };
    expect(await itemSources("shadowing")).toEqual([
      { url: clip, memo: "TED の 1 分", days: 3, lastDay: today(), difficulty: null },
      { url: "https://example.com/other", memo: "別の音声", days: 1, lastDay: addDays(today(), -1), difficulty: null },
    ]);
    expect(await itemSources("talk")).toEqual([{ url: clip, memo: null, days: 1, lastDay: addDays(today(), -2), difficulty: null }]);
    expect(await itemSources("reading")).toEqual([]);
    const wrong = await send("/api/sources/Not_An_Id");
    expect([wrong.status, await wrong.json()]).toMatchObject([400, { reason: "badRequest" }]);
  });

  test("難しさの感想を教材と一緒に記録し、教材ごとに、いちばん新しい感想を返す。押さなかった記録は前の感想を消さない", async () => {
    const clip = { url: "https://example.com/clip", memo: "会話" };
    await view(await log({ itemId: "shadowing", amount: 10, source: clip, difficulty: "fast" }));
    await view(await log({ itemId: "shadowing", amount: 10, source: { url: "https://example.com/other" }, difficulty: null }));
    await view(await log({ itemId: "talk", amount: 1, source: clip, difficulty: "easy" }));
    await view(await log({ itemId: "shadowing", amount: 5, source: clip }));

    const response = await send("/api/sources/shadowing");
    const { sources: shadowing } = (await response.json()) as ItemSourcesView;
    expect(shadowing.map(({ url, difficulty }) => [url, difficulty])).toEqual([
      ["https://example.com/clip", "fast"],
      ["https://example.com/other", null],
    ]);
    await view(await log({ itemId: "shadowing", amount: 5, source: clip, difficulty: "right" }));
    const again = (await (await send("/api/sources/shadowing")).json()) as ItemSourcesView;
    expect(again.sources[0]?.difficulty).toBe("right");
  });

  test("難しいと遅すぎも受け、5 つの感想を別の値で帳面に残す", async () => {
    const feelings = ["fast", "hard", "right", "easy", "slow"];
    for (const [i, difficulty] of feelings.entries()) {
      await view(await log({ itemId: "shadowing", amount: 5, source: { url: `https://example.com/clip/${i}` }, difficulty }));
    }
    const { sources: used } = (await (await send("/api/sources/shadowing")).json()) as ItemSourcesView;
    expect(used.map(({ url, difficulty }) => [url, difficulty])).toEqual(
      feelings.map((difficulty, i) => [`https://example.com/clip/${i}`, difficulty]).reverse(),
    );
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    expect(await storage.exec("SELECT difficulty FROM logs ORDER BY id")).toEqual(feelings.map((difficulty) => ({ difficulty })));
  });

  test("教材のない感想と、5 つのほかの感想は 400 で断り、記録しない", async () => {
    for (const body of [
      { itemId: "shadowing", amount: 10, difficulty: "fast" },
      { itemId: "shadowing", amount: 10, source: { url: "https://example.com/a" }, difficulty: "difficult" },
    ]) {
      const response = await log(body);
      expect([response.status, await response.json()]).toMatchObject([400, { reason: "badRequest" }]);
    }
    expect((await view(await send("/api/today"))).minutes).toBe(0);
  });

  test("教材の列を足す前の帳面も、前の記録のまま読め、教材を付けて記録できる", async () => {
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    await storage.exec("DROP INDEX logs_by_source");
    await storage.exec("ALTER TABLE logs DROP COLUMN difficulty");
    await storage.exec("ALTER TABLE logs DROP COLUMN source_memo");
    await storage.exec("ALTER TABLE logs DROP COLUMN source_url");
    await storage.exec("INSERT INTO logs (day, item_id, unit, amount, created_at) VALUES (?, 'shadowing', 'minutes', 10, 0)", today());
    await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });

    expect((await view(await send("/api/today"))).minutes).toBe(10);
    await view(await log({ itemId: "shadowing", amount: 5, source: { url: "https://example.com/a" }, difficulty: "easy" }));
    expect((await sources()).map(({ url }) => url)).toEqual(["https://example.com/a"]);
    const { sources: used } = (await (await send("/api/sources/shadowing")).json()) as ItemSourcesView;
    expect(used.map(({ difficulty }) => difficulty)).toEqual(["easy"]);
  });
});

describe("区切り", () => {
  const book = {
    id: "book",
    label: "文法の本",
    cadence: "daily",
    target: { kind: "minutes", min: 20 },
    parts: [
      { id: "p1", name: "品詞 (1)", questions: 10 },
      { id: "p2", name: "品詞 (2)", questions: 10, grammar: "comparison" },
    ],
  };
  const log = (part: unknown) => send("/api/log", { method: "POST", body: { itemId: "book", amount: 20, part } });
  const partsInLogs = async () =>
    (await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" })).exec(
      "SELECT part_id, part_score, part_questions FROM logs ORDER BY id",
    );

  beforeEach(async () => {
    expect((await send("/api/menu", { method: "PUT", body: [book] })).status).toBe(200);
  });

  test("区切りと点数を記録に付けると、問題の数も残し、今日の画面が次の区切りをすすめる", async () => {
    expect((await view(await send("/api/today"))).daily[0]?.part).toMatchObject({ kind: "firstLap", part: { id: "p1" }, done: 0 });
    const after = await view(await log({ partId: "p1", score: 7 }));
    expect(after.daily[0]?.part).toMatchObject({ kind: "firstLap", part: { id: "p2" }, done: 1, total: 2 });
    await view(await log({ partId: "p2" }));
    expect(await partsInLogs()).toEqual([
      { part_id: "p1", part_score: 7, part_questions: 10 },
      { part_id: "p2", part_score: null, part_questions: 10 },
    ]);
  });

  test("取り消すと、区切りと点数も消え、その区切りに戻る", async () => {
    await view(await log({ partId: "p1", score: 7 }));
    const { daily } = await view(await log({ partId: "p2", score: 9 }));
    const entryId = daily[0]?.lastEntry?.id ?? expect.unreachable();
    const undone = await view(await send("/api/log/undo", { method: "POST", body: { entryId } }));
    expect(undone.daily[0]?.part).toMatchObject({ kind: "firstLap", part: { id: "p2" } });
    expect(await partsInLogs()).toEqual([{ part_id: "p1", part_score: 7, part_questions: 10 }]);
  });

  test("その練習にない区切りは 400 の unknownPart、問題の数を超える点数と形の違う区切りは 400 で断り、記録しない", async () => {
    const unknown = await log({ partId: "p9", score: 3 });
    expect([unknown.status, await unknown.json()]).toEqual([400, { reason: "unknownPart" }]);
    for (const part of [{ partId: "p1", score: 11 }, { partId: "p1", score: -1 }, { partId: "P1" }, "p1"]) {
      const response = await log(part);
      expect([response.status, await response.json()]).toMatchObject([400, { reason: "badRequest" }]);
    }
    expect(await partsInLogs()).toEqual([]);
  });

  test("区切りの列を足す前の帳面も、前の記録のまま読め、区切りを付けて記録できる", async () => {
    const storage = await app.getWorker().getDurableObjectStorage("NOTEBOOK", { name: "me" });
    for (const column of ["part_questions", "part_score", "part_id"]) await storage.exec(`ALTER TABLE logs DROP COLUMN ${column}`);
    await storage.exec("INSERT INTO logs (day, item_id, unit, amount, created_at) VALUES (?, 'book', 'minutes', 10, 0)", today());
    await app.getWorker().evictDurableObject("NOTEBOOK", { name: "me" });

    expect((await view(await send("/api/today"))).minutes).toBe(10);
    await view(await log({ partId: "p1", score: 10 }));
    expect(await partsInLogs()).toEqual([
      { part_id: null, part_score: null, part_questions: null },
      { part_id: "p1", part_score: 10, part_questions: 10 },
    ]);
  });
});

describe("/api/materials", () => {
  test("Claude の鍵がなければ、探す仕事を並べずに 500 の misconfigured で断る", async () => {
    const response = await send("/api/materials/shadowing/find", { method: "POST", body: { asked: true } });
    expect([response.status, await response.json()]).toMatchObject([500, { reason: "misconfigured", problem: expect.stringContaining("ANTHROPIC_API_KEY") }]);
    const view = await send("/api/materials/shadowing");
    expect(await view.json()).toEqual({ job: null, found: null, due: true, canAsk: true });
  });
});

describe("/api/menu", () => {
  const menu = [
    { id: "reading", label: "音読", cadence: "daily", target: { kind: "minutes", min: 15 } },
    { id: "podcast", label: "ポッドキャスト", cadence: "weekly", target: { kind: "times", min: 2, max: 3 } },
  ];

  test("PUT で丸ごと入れ替え、GET と今日の画面に出る。前の記録は残る", async () => {
    await send("/api/log", { method: "POST", body: { itemId: "shadowing", amount: 10 } });
    const put = await send("/api/menu", { method: "PUT", body: menu });
    expect(put.status).toBe(200);
    expect(await (await send("/api/menu")).json()).toEqual(menu.map((item) => ({ ...item, optional: false, steps: [], takesSource: false, parts: [] })));

    const after = await view(await send("/api/today"));
    expect(after).toMatchObject({ goal: 15, minutes: 10, streak: 1 });
    expect(after.daily.map(({ item }) => item.id)).toEqual(["reading"]);
    const history = (await (await send("/api/history")).json()) as HistoryView;
    expect(history.days.at(-1)).toEqual({ day: today(), minutes: 10 });
  });

  test("毎日の練習を回で数えるメニューは 400 で断り、前のメニューのまま", async () => {
    const wrong = [{ ...menu[0], target: { kind: "times", min: 1, max: 2 } }];
    const response = await send("/api/menu", { method: "PUT", body: wrong });
    expect(response.status).toBe(400);
    expect(((await (await send("/api/menu")).json()) as unknown[]).length).toBe(4);
  });
});

describe("手元の入口が断るもの", () => {
  test("ほかのページからの書き込み、ページでない GET、ほかのマシンからのリクエスト", async () => {
    const foreign = await send("/api/log", {
      method: "POST",
      body: { itemId: "shadowing", amount: 10 },
      headers: { Origin: "http://evil.example.com" },
    });
    expect([foreign.status, await foreign.json()]).toEqual([403, { reason: "foreignPage" }]);
    expect((await send("/api/today", { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
    expect((await send("/api/today", { headers: { "CF-Connecting-IP": "192.0.2.1" } })).status).toBe(403);
    expect((await view(await send("/api/today"))).minutes).toBe(0);
  });

  test("ない経路は 404、使えないメソッドは 405", async () => {
    expect((await send("/api/nothing")).status).toBe(404);
    const wrongMethod = await send("/api/today", { method: "POST", body: {} });
    expect([wrongMethod.status, wrongMethod.headers.get("Allow")]).toEqual([405, "GET"]);
  });
});
