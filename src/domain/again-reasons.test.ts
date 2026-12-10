import { describe, expect, test } from "vitest";
import { englishWords, missedPhrases, parseCardReply } from "./again-reasons.ts";
import { InvalidInput } from "./parse.ts";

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
