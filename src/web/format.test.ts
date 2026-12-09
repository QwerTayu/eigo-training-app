import { describe, expect, test } from "vitest";
import { parseDay } from "../domain/day.ts";
import type { DailyItem } from "../domain/menu.ts";
import { dailyNote, formatDay, range, shortUrl } from "./format.ts";

const shadowing: DailyItem = {
  id: "shadowing",
  label: "シャドーイング",
  cadence: "daily",
  target: { kind: "minutes", min: 10 },
  optional: false,
  steps: [],
  takesSource: false,
};

describe("formatDay", () => {
  test("月と日と曜日を、0 を付けずに出す", () => {
    expect(formatDay(parseDay("2026-12-09") ?? expect.unreachable())).toBe("12月9日 水曜");
    expect(formatDay(parseDay("2027-01-04") ?? expect.unreachable())).toBe("1月4日 月曜");
  });
});

describe("range", () => {
  test("上があれば幅で、なければ下だけ", () => {
    expect(range({ kind: "minutes", min: 10 })).toBe("10");
    expect(range({ kind: "minutes", min: 5, max: 30 })).toBe("5〜30");
    expect(range({ kind: "times", min: 2, max: 2 })).toBe("2");
  });
});

describe("dailyNote", () => {
  test("まだ・途中・済みで言い方が変わる", () => {
    expect(dailyNote({ item: shadowing, minutes: 0, met: false, lastEntry: null })).toBe("10 分");
    expect(dailyNote({ item: shadowing, minutes: 4, met: false, lastEntry: { id: 1, amount: 4 } })).toBe("いま 4 / 10 分");
    expect(dailyNote({ item: shadowing, minutes: 15, met: true, lastEntry: { id: 2, amount: 15 } })).toBe("15 分 済み");
  });

  test("任意の練習は、まだのときにそう書く", () => {
    const optional: DailyItem = { ...shadowing, optional: true, target: { kind: "minutes", min: 5, max: 30 } };
    expect(dailyNote({ item: optional, minutes: 0, met: false, lastEntry: null })).toBe("任意、5〜30 分");
  });
});

describe("shortUrl", () => {
  test("http(s):// と www. を落とし、場所と問いを残す。場所が / だけなら書かない", () => {
    expect(shortUrl("https://www.example.com/articles/one")).toBe("example.com/articles/one");
    expect(shortUrl("https://video.example.com/watch?v=abc#t=10")).toBe("video.example.com/watch?v=abc");
    expect(shortUrl("http://example.com/")).toBe("example.com");
  });
});
