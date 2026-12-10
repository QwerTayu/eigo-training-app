import { describe, expect, test } from "vitest";
import { parseDay } from "../domain/day.ts";
import { parseMenu } from "../domain/menu.ts";
import sample from "../domain/sample-menu.json" with { type: "json" };
import { type Difficulty, type ItemSource, parseSourceUrl } from "../domain/sources.ts";
import type { DailyProgress, WeeklyProgress } from "../domain/today.ts";
import { memoFor, minuteChoices, picksOf, readSourceInput, sheetNote } from "./practice-sheet.ts";

const [shadowing, , review, talk] = parseMenu(sample);
const day = (value: string) => parseDay(value) ?? expect.unreachable(value);

describe("minuteChoices", () => {
  test("下の分数の 5 分前から 5 分ずつ 4 つ。1 分より少ない分は出さない", () => {
    expect(minuteChoices({ kind: "minutes", min: 10 })).toEqual([5, 10, 15, 20]);
    expect(minuteChoices({ kind: "minutes", min: 5, max: 30 })).toEqual([5, 10, 15, 20]);
    expect(minuteChoices({ kind: "minutes", min: 3 })).toEqual([3, 8, 13, 18]);
    expect(minuteChoices({ kind: "minutes", min: 30 })).toEqual([25, 30, 35, 40]);
  });

  test("記録できる上限より多い分は出さない", () => {
    expect(minuteChoices({ kind: "minutes", min: 600 })).toEqual([595, 600]);
  });
});

describe("sheetNote", () => {
  test("毎日の練習は目標と今日の分数、毎週の練習は今週の回数", () => {
    const daily = (minutes: number, met: boolean): DailyProgress => ({
      item: shadowing as DailyProgress["item"],
      minutes,
      met,
      lastEntry: null,
    });
    expect(sheetNote(daily(0, false))).toBe("毎日 10 分、今日は 0 分");
    expect(sheetNote(daily(15, true))).toBe("毎日 10 分、今日は 15 分 済み");
    expect(sheetNote({ item: review as DailyProgress["item"], minutes: 0, met: false, lastEntry: null })).toBe(
      "任意、毎日 5〜30 分、今日は 0 分",
    );
    const weekly: WeeklyProgress = { item: talk as WeeklyProgress["item"], count: 1, met: true, lastEntry: null };
    expect(sheetNote(weekly)).toBe("今週 1 / 1〜2 回");
  });
});

describe("readSourceInput", () => {
  test("URL が空なら教材を付けず、書いてあれば URL の形に直す。メモは空なら null", () => {
    expect(readSourceInput("  ", "メモだけ")).toEqual({ kind: "empty" });
    expect(readSourceInput(" https://Example.com/a ", " ")).toEqual({ kind: "ready", source: { url: "https://example.com/a", memo: null } });
    expect(readSourceInput("https://example.com/a", " 題 ")).toEqual({ kind: "ready", source: { url: "https://example.com/a", memo: "題" } });
  });

  test("http と https でない URL は送らない", () => {
    for (const url of ["example.com/a", "javascript:alert(1)", "ftp://example.com/a"]) {
      expect(readSourceInput(url, "")).toEqual({ kind: "invalid" });
    }
  });
});

describe("picksOf", () => {
  const today = day("2026-12-10");
  const source = (url: string, memo: string | null, days: number, lastDay: string, difficulty: Difficulty | null = null): ItemSource => ({
    url: parseSourceUrl(url, "url"),
    memo,
    days,
    lastDay: day(lastDay),
    difficulty,
  });

  test("最後に付けたのが新しい順に 5 つまで。題はメモか短くした URL、一言は最後の日と日の数", () => {
    const sources = [
      source("https://example.com/clip/1", "TED の 1 分", 3, "2026-12-10"),
      source("https://www.example.com/watch?v=2", null, 5, "2026-12-07"),
      source("https://example.com/clip/3", "ニュース", 4, "2026-12-02"),
      source("https://example.com/clip/4", null, 5, "2026-11-27"),
      source("https://example.com/clip/5", "朝の会話", 1, "2026-11-20"),
      source("https://example.com/clip/6", "出ない", 5, "2026-11-15"),
    ];
    expect(picksOf(sources, today).map(({ source, title, note }) => [source.url, title, note])).toEqual([
      ["https://example.com/clip/1", "TED の 1 分", "今日まで 3 日使った"],
      ["https://www.example.com/watch?v=2", "example.com/watch?v=2", "12月7日まで 5 日使った"],
      ["https://example.com/clip/3", "ニュース", "12月2日まで 4 日使った"],
      ["https://example.com/clip/4", "example.com/clip/4", "11月27日まで 5 日使った"],
      ["https://example.com/clip/5", "朝の会話", "11月20日まで 1 日使った"],
    ]);
    expect(picksOf([], today)).toEqual([]);
  });

  test("難しさの感想を付けた教材は、いちばん新しい感想を一言の後ろに添える", () => {
    const sources = [
      source("https://example.com/clip/1", "速い会話", 2, "2026-12-10", "fast"),
      source("https://example.com/clip/2", "ゆっくり", 5, "2026-12-08", "easy"),
      source("https://example.com/clip/3", "講演", 4, "2026-12-03", "right"),
    ];
    expect(picksOf(sources, today).map(({ note }) => note)).toEqual([
      "今日まで 2 日使った・速すぎ",
      "12月8日まで 5 日使った・易しい",
      "12月3日まで 4 日使った・ちょうど",
    ]);
  });
});

describe("memoFor", () => {
  const sources: ItemSource[] = [
    { url: parseSourceUrl("https://example.com/clip", "url"), memo: "TED の 1 分", days: 2, lastDay: day("2026-12-09"), difficulty: null },
    { url: parseSourceUrl("https://example.com/no-memo", "url"), memo: null, days: 1, lastDay: day("2026-12-08"), difficulty: null },
  ];

  test("前に使った教材なら、そのメモ。大文字が混ざっていても同じ教材として見る", () => {
    expect(memoFor(sources, "https://example.com/clip")).toBe("TED の 1 分");
    expect(memoFor(sources, " https://EXAMPLE.com/clip ")).toBe("TED の 1 分");
  });

  test("メモのない教材、初めての教材、URL でない文字、読めていない一覧では空", () => {
    expect(memoFor(sources, "https://example.com/no-memo")).toBe("");
    expect(memoFor(sources, "https://example.com/new")).toBe("");
    expect(memoFor(sources, "TED の 1 分")).toBe("");
    expect(memoFor(null, "https://example.com/clip")).toBe("");
  });
});
