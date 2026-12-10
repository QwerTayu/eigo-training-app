import { describe, expect, test } from "vitest";
import {
  type AgainReason,
  againHistory,
  englishWords,
  MISSED_SHOWN,
  missedPhrases,
  missedRanking,
  parseCardReply,
  type ReasonedAnswer,
} from "./again-reasons.ts";
import { addDays, type Day } from "./day.ts";
import { InvalidInput } from "./parse.ts";

const TODAY = "2026-12-10" as Day;
const words = (day: Day, ...missed: string[]): ReasonedAnswer => ({ day, reason: { kind: "words", missed } });
const other = (day: Day, reason: AgainReason): ReasonedAnswer => ({ day, reason });

describe("englishWords", () => {
  test("空白で区切り、語の前後の記号を外す。語の中の ' と - は残し、記号だけのものは札にしない", () => {
    expect(englishWords("Could we push the deadline back a little?")).toEqual(["Could", "we", "push", "the", "deadline", "back", "a", "little"]);
    expect(englishWords("“I'm not sure,” she said — it's a well-known place.")).toEqual([
      "I'm",
      "not",
      "sure",
      "she",
      "said",
      "it's",
      "a",
      "well-known",
      "place",
    ]);
    expect(englishWords("  ")).toEqual([]);
  });
});

describe("missedPhrases", () => {
  const words = englishWords("Could we push the deadline back a little?");

  test("続けて選んだ語は 1 つの言い回しにし、英文の順に並べる", () => {
    expect(missedPhrases(words, new Set([5, 2, 3, 4, 0]))).toEqual(["Could", "push the deadline back"]);
    expect(missedPhrases(words, new Set([2, 5]))).toEqual(["push", "back"]);
  });

  test("選ばなければ空。札にない番号は使わない", () => {
    expect(missedPhrases(words, new Set())).toEqual([]);
    expect(missedPhrases(words, new Set([-1, 8, 99]))).toEqual([]);
  });
});

describe("parseCardReply", () => {
  test("言えたはわけなし、もう一度はわけがあってもなくてもよい", () => {
    expect(parseCardReply({ result: "said" })).toEqual({ result: "said" });
    expect(parseCardReply({ result: "again" })).toEqual({ result: "again", reason: null });
    expect(parseCardReply({ result: "again", reason: null })).toEqual({ result: "again", reason: null });
    expect(parseCardReply({ result: "again", reason: { kind: "slow" } })).toEqual({ result: "again", reason: { kind: "slow" } });
    expect(parseCardReply({ result: "again", reason: { kind: "grammar", category: "article" } })).toEqual({
      result: "again",
      reason: { kind: "grammar", category: "article" },
    });
  });

  test("言えなかった言い回しは、前後の空白を外し、間の空白を 1 つにする。選ばなかったなら空", () => {
    expect(parseCardReply({ result: "again", reason: { kind: "words", missed: [" push  the\tdeadline ", "Could"] } })).toEqual({
      result: "again",
      reason: { kind: "words", missed: ["push the deadline", "Could"] },
    });
    expect(parseCardReply({ result: "again", reason: { kind: "words", missed: [] } })).toEqual({
      result: "again",
      reason: { kind: "words", missed: [] },
    });
  });

  test("形の違う答えは InvalidInput", () => {
    const bad: unknown[] = [
      "again",
      {},
      { result: "maybe" },
      { result: "said", reason: { kind: "slow" } },
      { result: "said", reason: null },
      { result: "again", reason: "slow" },
      { result: "again", reason: { kind: "tired" } },
      { result: "again", reason: { kind: "grammar" } },
      { result: "again", reason: { kind: "grammar", category: "spelling" } },
      { result: "again", reason: { kind: "words" } },
      { result: "again", reason: { kind: "words", missed: "push back" } },
      { result: "again", reason: { kind: "words", missed: [""] } },
      { result: "again", reason: { kind: "words", missed: [3] } },
      { result: "again", reason: { kind: "words", missed: ["a".repeat(161)] } },
      { result: "again", reason: { kind: "words", missed: Array.from({ length: 21 }, () => "a") } },
    ];
    for (const value of bad) expect(() => parseCardReply(value), JSON.stringify(value).slice(0, 80)).toThrow(InvalidInput);
  });
});

describe("missedRanking", () => {
  test("直近 4 週の言えなかった言い回しを、多い順に数える。同じ数なら、最後に言えなかったのが新しい順", () => {
    const answers = [
      words(addDays(TODAY, -3), "push back", "the"),
      words(addDays(TODAY, -2), "by card"),
      other(addDays(TODAY, -2), { kind: "slow" }),
      other(addDays(TODAY, -1), { kind: "grammar", category: "article" }),
      words(addDays(TODAY, -1), "push back"),
      words(TODAY, "the"),
      words(TODAY, "on time"),
    ];
    expect(missedRanking(answers, TODAY)).toEqual([
      { phrase: "the", count: 2 },
      { phrase: "push back", count: 2 },
      { phrase: "on time", count: 1 },
      { phrase: "by card", count: 1 },
    ]);
  });

  test("大文字と小文字、引用符の形だけ違うものは同じに数え、いちばん新しい書き方で出す。1 回の答えの中の 2 つ目は数えない", () => {
    const answers = [words(addDays(TODAY, -1), "I’m", "Could you", "could you"), words(TODAY, "I'm", "the", "the")];
    expect(missedRanking(answers, TODAY)).toEqual([
      { phrase: "I'm", count: 2 },
      { phrase: "the", count: 1 },
      { phrase: "could you", count: 1 },
    ]);
  });

  test("27 日前までを数え、28 日前と、今日より後の日は数えない", () => {
    const answers = [words(addDays(TODAY, -28), "too old"), words(addDays(TODAY, -27), "kept"), words(addDays(TODAY, 1), "tomorrow")];
    expect(missedRanking(answers, TODAY)).toEqual([{ phrase: "kept", count: 1 }]);
  });
});

describe("againHistory", () => {
  test("言えなかった言い回しは多い順に 8 つまで。詰まったは直近 4 週の数", () => {
    const many = Array.from({ length: MISSED_SHOWN + 2 }, (_, i) => words(TODAY, `phrase ${i}`));
    const slow = (day: Day) => other(day, { kind: "slow" });
    const view = againHistory([...many, slow(TODAY), slow(addDays(TODAY, -27)), slow(addDays(TODAY, -28)), words(TODAY, "phrase 0")], TODAY);
    expect(view.missed).toHaveLength(MISSED_SHOWN);
    expect(view.missed[0]).toEqual({ phrase: "phrase 0", count: 2 });
    expect(view.slow).toBe(2);
  });

  test("わけがなければ空", () => {
    expect(againHistory([], TODAY)).toEqual({ missed: [], slow: 0 });
  });
});
