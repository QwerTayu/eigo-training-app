import { describe, expect, test } from "vitest";
import type { Day } from "../domain/day.ts";
import { clock, improved, markChanges, shortDate } from "./recording-screen.ts";

describe("clock と shortDate", () => {
  test("ミリ秒を 分:秒 にし、秒の端数は切り捨てる。日は 月日 にする", () => {
    expect([0, 999, 58_400, 125_000, -5].map(clock)).toEqual(["0:00", "0:00", "0:58", "2:05", "0:00"]);
    expect(shortDate("2026-02-05" as Day)).toBe("2月5日");
  });
});

describe("improved", () => {
  test("語数は多いほど、沈黙と間違いは少ないほど良い。同じなら良くなっていない", () => {
    expect(improved(92, 84, "more")).toBe(true);
    expect(improved(80, 84, "more")).toBe(false);
    expect(improved(4, 7, "fewer")).toBe(true);
    expect(improved(7, 7, "fewer")).toBe(false);
  });
});

describe("markChanges", () => {
  const changed = (said: string, rewrite: string) =>
    markChanges(said, rewrite)
      .filter((piece) => piece.changed)
      .map(({ text }) => text);

  test("話した言い方になかった語に印を付け、隣り合う語は間の空白ごとまとめる", () => {
    expect(changed("I go to the park with my friend", "I went to the park with a friend")).toEqual(["went", "a"]);
    expect(changed("it was very fun day", "it was a really fun day")).toEqual(["a really"]);
  });

  test("大文字と小文字、文末の記号の違いは変わったと見ない。つなぐと言い直しの文に戻る", () => {
    const rewrite = "Last weekend, I went to the park.";
    const pieces = markChanges("last weekend I go to the park", rewrite);
    expect(pieces.map(({ text }) => text).join("")).toBe(rewrite);
    expect(pieces.filter(({ changed }) => changed).map(({ text }) => text)).toEqual(["went"]);
  });

  test("同じ言い方なら印はなく、話したものが空なら全部に印を付ける", () => {
    expect(markChanges("We played badminton.", "We played badminton.")).toEqual([{ text: "We played badminton.", changed: false }]);
    expect(markChanges("", "Hello there")).toEqual([{ text: "Hello there", changed: true }]);
  });
});
