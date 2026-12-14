import { describe, expect, test } from "vitest";
import { type Day, parseDay } from "./day.ts";
import { parseMenu } from "./menu.ts";
import { InvalidInput } from "./parse.ts";
import {
  type ClockTime,
  clockAt,
  dueReminder,
  MAX_REMINDERS,
  minutesLeft,
  parseReminderTimes,
  REMINDER_TAG,
  reminderOf,
  testReminderOf,
} from "./reminders.ts";
import sample from "./sample-menu.json" with { type: "json" };
import type { NextSignals } from "./suggest.ts";
import { type LogEntry, todayView } from "./today.ts";

const TODAY = (parseDay("2026-12-09") ?? expect.unreachable()) as Day;
const menu = parseMenu(sample);
const QUIET: NextSignals = { dueCards: 0, lastDone: {}, lastRecorded: TODAY, lastMistake: null, lastMeasured: TODAY };
const t = (value: string) => value as ClockTime;

let nextId = 1;
const minutes = (itemId: string, amount: number): LogEntry => ({ id: nextId++, day: TODAY, itemId, unit: "minutes", amount });
const view = (entries: LogEntry[], signals: NextSignals = QUIET) => todayView({ menu, today: TODAY, entries, practiced: new Set(), signals });

describe("parseReminderTimes", () => {
  test("HH:MM の時刻を早い順に並べる", () => {
    expect(parseReminderTimes(["21:00", "06:00", "12:30"], "reminders")).toEqual(["06:00", "12:30", "21:00"]);
    expect(parseReminderTimes([], "reminders")).toEqual([]);
  });

  test("形の違う時刻、同じ時刻の 2 つ目、多すぎる時刻は断る", () => {
    for (const bad of [["6:00"], ["24:00"], ["12:60"], ["12:00", "12:00"], "06:00", Array.from({ length: MAX_REMINDERS + 1 }, (_, i) => `0${i}:00`)]) {
      expect(() => parseReminderTimes(bad, "reminders"), JSON.stringify(bad)).toThrow(InvalidInput);
    }
  });
});

describe("clockAt", () => {
  test("タイムゾーンでの日と時刻を出す。0 時は 00 と書く", () => {
    expect(clockAt(Date.UTC(2026, 11, 8, 21, 5), "Asia/Tokyo")).toEqual({ day: "2026-12-09", time: "06:05" });
    expect(clockAt(Date.UTC(2026, 11, 8, 15, 0), "Asia/Tokyo")).toEqual({ day: "2026-12-09", time: "00:00" });
  });
});

describe("dueReminder", () => {
  const times = [t("06:00"), t("12:00"), t("18:00"), t("21:00")];

  test("過ぎてから 30 分のうちで、まだ送っていない時刻を返す", () => {
    expect(dueReminder(times, new Set(), t("05:55"))).toBeNull();
    expect(dueReminder(times, new Set(), t("06:00"))).toBe("06:00");
    expect(dueReminder(times, new Set(), t("06:29"))).toBe("06:00");
    expect(dueReminder(times, new Set(), t("06:30"))).toBeNull();
    expect(dueReminder(times, new Set([t("06:00")]), t("06:05"))).toBeNull();
  });

  test("時刻が近く、どちらもまだなら、遅い方だけを返す", () => {
    expect(dueReminder([t("06:00"), t("06:10")], new Set(), t("06:15"))).toBe("06:10");
  });
});

describe("reminderOf", () => {
  test("任意でない毎日の練習の、残りの分数と、次にすすめる練習とわけを書く", () => {
    const message = reminderOf(view([minutes("shadowing", 4)], { ...QUIET, dueCards: 12 }));
    expect(message).toEqual({
      title: "英語の練習",
      body: "今日はあと 16 分。次は日本語を見て英語で言う（復習のカードが 12 枚たまっている）",
      tag: REMINDER_TAG,
    });
  });

  test("目標を超えた練習の分は、ほかの練習の残りから引かない", () => {
    expect(minutesLeft(view([minutes("shadowing", 30)]))).toBe(10);
  });

  test("任意でない毎日の練習が全部届いていれば送らない。任意の練習と毎週の練習は見ない", () => {
    expect(reminderOf(view([minutes("shadowing", 10), minutes("ja-to-en", 10)]))).toBeNull();
  });

  test("試しの通知は、届いていても送る", () => {
    expect(testReminderOf(view([minutes("shadowing", 10), minutes("ja-to-en", 10)])).body).toBe("試しの通知。今日の目標に届いている。");
    expect(testReminderOf(view([])).body).toMatch(/^試しの通知。今日はあと 20 分。/);
  });
});
