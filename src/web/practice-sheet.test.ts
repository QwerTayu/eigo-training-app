import { describe, expect, test } from "vitest";
import { parseDay } from "../domain/day.ts";
import { parseMenu } from "../domain/menu.ts";
import sample from "../domain/sample-menu.json" with { type: "json" };
import type { DailyProgress, WeeklyProgress } from "../domain/today.ts";
import { minuteChoices, readSourceInput, seenNote, sheetNote } from "./practice-sheet.ts";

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

describe("seenNote", () => {
  test("前に記録した日を書く。今日なら今日と書く", () => {
    const today = day("2026-12-10");
    expect(seenNote(day("2026-11-28"), today)).toBe("前にも記録した（11月28日）");
    expect(seenNote(today, today)).toBe("前にも記録した（今日）");
  });
});
