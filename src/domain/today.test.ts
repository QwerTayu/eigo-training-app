import { describe, expect, test } from "vitest";
import { type Day, parseDay } from "./day.ts";
import { type Menu, parseMenu } from "./menu.ts";
import sample from "./sample-menu.json" with { type: "json" };
import { dailyGoal, type LogEntry, streak, todayView } from "./today.ts";

const day = (value: string) => parseDay(value) ?? expect.unreachable(value);
const days = (...values: string[]): ReadonlySet<Day> => new Set(values.map(day));

/** 2026-12-09 は水曜で、その週は 12-07 の月曜に始まる。 */
const WEDNESDAY = day("2026-12-09");
const menu: Menu = parseMenu(sample);

let nextId = 1;
const entry = (on: string, itemId: string, unit: LogEntry["unit"], amount: number): LogEntry => ({
  id: nextId++,
  day: day(on),
  itemId,
  unit,
  amount,
});

describe("dailyGoal", () => {
  test("任意でない毎日の練習の、下の分数を足す。毎週の練習と任意の練習は入らない", () => {
    expect(dailyGoal(menu)).toBe(20);
  });
});

describe("streak", () => {
  test("今日まで続いた日数を数える", () => {
    expect(streak(days("2026-12-07", "2026-12-08", "2026-12-09"), WEDNESDAY)).toBe(3);
  });

  test("今日がまだでも、昨日までの分は切れない", () => {
    expect(streak(days("2026-12-07", "2026-12-08"), WEDNESDAY)).toBe(2);
  });

  test("昨日も今日もなければ 0。抜けた日より前は数えない", () => {
    expect(streak(days("2026-12-06", "2026-12-07"), WEDNESDAY)).toBe(0);
    expect(streak(days("2026-12-05", "2026-12-07", "2026-12-08", "2026-12-09"), WEDNESDAY)).toBe(3);
    expect(streak(days(), WEDNESDAY)).toBe(0);
  });

  test("月と年をまたいで数える", () => {
    expect(streak(days("2026-12-30", "2026-12-31", "2027-01-01"), day("2027-01-01"))).toBe(3);
  });
});

describe("todayView", () => {
  const view = (entries: readonly LogEntry[], practiced = days()) =>
    todayView({ menu, today: WEDNESDAY, entries, practiced, signals: { dueCards: 0, lastDone: {}, lastRecorded: null, lastMistake: null, lastMeasured: null } });

  test("何も記録していなければ、メニューの順に 0 が並ぶ", () => {
    const empty = view([]);
    expect(empty).toMatchObject({ today: "2026-12-09", minutes: 0, goal: 20, streak: 0 });
    expect(empty.daily.map(({ item, minutes, met, lastEntry }) => [item.id, minutes, met, lastEntry])).toEqual([
      ["shadowing", 0, false, null],
      ["ja-to-en", 0, false, null],
      ["record-review", 0, false, null],
    ]);
    expect(empty.weekly.map(({ item, count, met }) => [item.id, count, met])).toEqual([["talk", 0, false]]);
  });

  test("今日の分数は、今日の記録だけを足す。下の分数に届いた練習は済み", () => {
    const today = view([
      entry("2026-12-08", "shadowing", "minutes", 30),
      entry("2026-12-09", "shadowing", "minutes", 5),
      entry("2026-12-09", "shadowing", "minutes", 5),
      entry("2026-12-09", "ja-to-en", "minutes", 4),
    ]);
    expect(today.minutes).toBe(14);
    expect(today.daily.map(({ item, minutes, met }) => [item.id, minutes, met])).toEqual([
      ["shadowing", 10, true],
      ["ja-to-en", 4, false],
      ["record-review", 0, false],
    ]);
  });

  test("メニューから消えた練習の分も、今日の分数に入る", () => {
    expect(view([entry("2026-12-09", "old-drill", "minutes", 7)]).minutes).toBe(7);
  });

  test("今週の回数は月曜から今日までを数え、先週の分は入らない", () => {
    const week = view([
      entry("2026-12-06", "talk", "times", 1),
      entry("2026-12-07", "talk", "times", 1),
      entry("2026-12-09", "talk", "times", 1),
    ]);
    expect(week.weekly.map(({ count, met }) => [count, met])).toEqual([[2, true]]);
    expect(week.minutes).toBe(0);
  });

  test("取り消せるのは、今日のその練習の最後の記録。その量も返す", () => {
    const yesterday = entry("2026-12-08", "talk", "times", 1);
    const first = entry("2026-12-09", "shadowing", "minutes", 10);
    const last = entry("2026-12-09", "shadowing", "minutes", 5);
    const latest = view([yesterday, first, last]);
    expect(latest.daily[0]?.lastEntry).toEqual({ id: last.id, amount: 5 });
    expect(latest.daily[1]?.lastEntry).toBeNull();
    expect(latest.weekly[0]?.lastEntry).toBeNull();
  });

  test("続いた日数は、分を記録した日から数える", () => {
    expect(view([], days("2026-12-08")).streak).toBe(1);
  });

  test("区切りのある練習は、次の区切りを持ち、ほかにわけがなくてすすめるときは、次の区切りをわけにする", () => {
    const book = {
      id: "book",
      label: "文法の本",
      cadence: "daily",
      target: { kind: "minutes", min: 20 },
      parts: [
        { id: "p1", name: "品詞 (1)", questions: 10 },
        { id: "p2", name: "品詞 (2)", questions: 10 },
      ],
    };
    const withBook = parseMenu([book, ...sample]);
    const signals = (lastDone: Record<string, Day>, dueCards = 0) => ({
      dueCards,
      lastDone,
      lastRecorded: WEDNESDAY,
      lastMistake: null,
      lastMeasured: WEDNESDAY,
    });
    const yesterday = day("2026-12-08");
    const done = { shadowing: yesterday, "ja-to-en": yesterday, "record-review": yesterday, talk: yesterday };
    const results = { book: [{ day: yesterday, partId: "p1", score: 7, questions: 10 }] };
    const viewOf = (lastDone: Record<string, Day>, dueCards = 0) =>
      todayView({ menu: withBook, today: WEDNESDAY, entries: [], practiced: days(), signals: signals(lastDone, dueCards), partResults: results });

    const fresh = viewOf(done);
    expect(fresh.daily[0]?.part).toMatchObject({ kind: "firstLap", part: { id: "p2" }, done: 1, total: 2 });
    expect(fresh.daily[1]?.part).toBeNull();
    expect(fresh.next).toMatchObject({ item: { id: "book" }, reason: { kind: "part", plan: { part: { id: "p2" } } } });
    expect(viewOf({ ...done, book: day("2026-12-05") }).next?.reason).toMatchObject({ kind: "part" });
    // 復習のカードがたまっているなど、ほかのわけがあれば、そのわけのまま。
    expect(viewOf({ ...done, book: yesterday }, 50).next?.reason).toMatchObject({ kind: "dueCards" });
  });
});
