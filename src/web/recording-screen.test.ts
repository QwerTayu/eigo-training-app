import { describe, expect, test } from "vitest";
import type { Day } from "../domain/day.ts";
import { clock, diffRewrite, improved, shortDate } from "./recording-screen.ts";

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

describe("diffRewrite", () => {
  test("変えた語の前に、話した語を置く。間には空白を 1 つ挟み、隣り合う変えた語は間の空白ごとまとめる", () => {
    expect(diffRewrite("I go to the park with my friend", "I went to the park with a friend")).toEqual([
      { kind: "same", text: "I " },
      { kind: "said", text: "go" },
      { kind: "same", text: " " },
      { kind: "better", text: "went" },
      { kind: "same", text: " to the park with " },
      { kind: "said", text: "my" },
      { kind: "same", text: " " },
      { kind: "better", text: "a" },
      { kind: "same", text: " friend" },
    ]);
    expect(diffRewrite("it was very fun day", "it was a really fun day")).toEqual([
      { kind: "same", text: "it was " },
      { kind: "said", text: "very" },
      { kind: "same", text: " " },
      { kind: "better", text: "a really" },
      { kind: "same", text: " fun day" },
    ]);
  });

  test("足しただけの語は印だけ、落としただけの語は話した語だけを出す", () => {
    expect(diffRewrite("I went to park", "I went to the park")).toEqual([
      { kind: "same", text: "I went to " },
      { kind: "better", text: "the" },
      { kind: "same", text: " park" },
    ]);
    expect(diffRewrite("We played the badminton", "We played badminton.")).toEqual([
      { kind: "same", text: "We played " },
      { kind: "said", text: "the" },
      { kind: "same", text: " badminton." },
    ]);
  });

  test("話した語は、言い直しの頭と終わりにも置き、前後の記号を落とす", () => {
    expect(diffRewrite("So, I went home. Okay.", "I went home.")).toEqual([
      { kind: "said", text: "So" },
      { kind: "same", text: " I went home. " },
      { kind: "said", text: "Okay" },
    ]);
  });

  test("大文字と小文字、記号の違いは変えたと見ない。つなぐと、言い直しの文の変えた語の前に話した語が入る", () => {
    const rewrite = "Last weekend, I went to the park. It was a really fun day, and I'd love to go again.";
    const pieces = diffRewrite("last weekend I go to the park it was very fun day and I want to go again", rewrite);
    expect(pieces.map(({ text }) => text).join("")).toBe(
      "Last weekend, I go went to the park. It was very a really fun day, and I want I'd love to go again.",
    );
    expect(pieces.filter(({ kind }) => kind !== "same").map(({ kind, text }) => `${kind}:${text}`)).toEqual([
      "said:go",
      "better:went",
      "said:very",
      "better:a really",
      "said:I want",
      "better:I'd love",
    ]);
  });

  test("同じ言い方なら全部 same、話したものが空なら全部 better", () => {
    expect(diffRewrite("We played badminton.", "We played badminton.")).toEqual([{ kind: "same", text: "We played badminton." }]);
    expect(diffRewrite("", "Hello there")).toEqual([{ kind: "better", text: "Hello there" }]);
  });
});
