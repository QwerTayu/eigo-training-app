import { describe, expect, test } from "vitest";
import { parseDay } from "./day.ts";
import { InvalidInput } from "./parse.ts";
import { dayWith, type ItemSource, MAX_MEMO, MAX_URL, parseSource, parseSourceUrl } from "./sources.ts";

const day = (value: string) => parseDay(value) ?? expect.unreachable(value);

describe("parseSourceUrl", () => {
  test("http と https の URL を、前後の空白を落として URL の形に直す", () => {
    expect(parseSourceUrl("  https://Example.com/articles/one?x=1#part ", "url")).toBe("https://example.com/articles/one?x=1#part");
    expect(parseSourceUrl("http://example.com", "url")).toBe("http://example.com/");
  });

  test("ほかの種類の URL、URL でない文字、長すぎる URL、文字でないものは断る", () => {
    for (const value of [
      "javascript:alert(1)",
      "data:text/html,hi",
      "ftp://example.com/file",
      "example.com/no-scheme",
      "https://",
      "",
      "   ",
      `https://example.com/${"a".repeat(MAX_URL)}`,
      42,
      null,
    ]) {
      expect(() => parseSourceUrl(value, "url"), String(value).slice(0, 30)).toThrow(InvalidInput);
    }
  });
});

describe("parseSource", () => {
  test("メモは前後の空白を落とし、書かないか空なら null", () => {
    expect(parseSource({ url: "https://example.com/a", memo: " 記事の題 " }, "source")).toEqual({
      url: "https://example.com/a",
      memo: "記事の題",
    });
    for (const memo of [undefined, null, "", "  "]) {
      expect(parseSource({ url: "https://example.com/a", memo }, "source").memo).toBeNull();
    }
  });

  test("URL のない教材、長すぎるメモ、文字でないメモは断る", () => {
    expect(() => parseSource({ memo: "題だけ" }, "source")).toThrow(InvalidInput);
    expect(() => parseSource({ url: "https://example.com/a", memo: "x".repeat(MAX_MEMO + 1) }, "source")).toThrow(InvalidInput);
    expect(() => parseSource({ url: "https://example.com/a", memo: 3 }, "source")).toThrow(InvalidInput);
    expect(() => parseSource("https://example.com/a", "source")).toThrow(InvalidInput);
  });
});

describe("dayWith", () => {
  const today = day("2026-12-10");
  const sources: ItemSource[] = [
    { url: parseSourceUrl("https://example.com/clip", "url"), memo: null, days: 2, lastDay: day("2026-12-09") },
    { url: parseSourceUrl("https://example.com/done-today", "url"), memo: null, days: 3, lastDay: today },
  ];

  test("今日まだ記録していなければ、記録した日の数に今日を足す", () => {
    expect(dayWith(sources, parseSourceUrl("https://example.com/clip", "url"), today)).toBe(3);
  });

  test("今日もう記録していれば、今日を 2 度数えない", () => {
    expect(dayWith(sources, parseSourceUrl("https://example.com/done-today", "url"), today)).toBe(3);
  });

  test("書いた URL は URL の形に直してから比べる。付けたことのない教材は 1 日目", () => {
    expect(dayWith(sources, parseSourceUrl(" https://EXAMPLE.com/clip ", "url"), today)).toBe(3);
    expect(dayWith(sources, parseSourceUrl("https://example.com/new", "url"), today)).toBe(1);
    expect(dayWith([], parseSourceUrl("https://example.com/clip", "url"), today)).toBe(1);
  });
});
