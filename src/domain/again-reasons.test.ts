import { describe, expect, test } from "vitest";
import { parseCardReply } from "./again-reasons.ts";
import { InvalidInput } from "./parse.ts";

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
