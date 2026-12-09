import { describe, expect, test } from "vitest";
import type { CardAnswer, CardId, ReviewResult } from "./cards.ts";
import { parseDay } from "./day.ts";
import { fitsLevel, nextLevel, wordCount } from "./level.ts";

const TODAY = parseDay("2026-12-09") ?? expect.unreachable();
const TOMORROW = parseDay("2026-12-10") ?? expect.unreachable();

/** 1 枚ずつ別のカードに、その日初めて答えた答え。 */
const tries = (said: number, again: number): CardAnswer[] =>
  [...Array<ReviewResult>(said).fill("said"), ...Array<ReviewResult>(again).fill("again")].map((result, i) => ({
    cardId: (i + 1) as CardId,
    day: TODAY,
    result,
  }));

describe("nextLevel", () => {
  test("最初の答えが 10 回に届くまでは、どれだけ言えても変えない", () => {
    expect(nextLevel("easy", tries(9, 0))).toEqual({ level: "easy", change: null });
    expect(nextLevel("normal", tries(0, 9))).toEqual({ level: "normal", change: null });
  });

  test("言えたが 8 割以上なら 1 段難しく、もう一度が 4 割以上なら 1 段やさしくする", () => {
    expect(nextLevel("easy", tries(8, 2))).toEqual({ level: "normal", change: "harder" });
    expect(nextLevel("normal", tries(8, 2))).toEqual({ level: "hard", change: "harder" });
    expect(nextLevel("hard", tries(6, 4))).toEqual({ level: "normal", change: "easier" });
    expect(nextLevel("normal", tries(6, 4))).toEqual({ level: "easy", change: "easier" });
  });

  test("その間なら変えない", () => {
    expect(nextLevel("normal", tries(7, 3))).toEqual({ level: "normal", change: null });
  });

  test("一番難しい・一番やさしいより先へは動かない", () => {
    expect(nextLevel("hard", tries(10, 0))).toEqual({ level: "hard", change: null });
    expect(nextLevel("easy", tries(0, 10))).toEqual({ level: "easy", change: null });
  });

  test("同じ日に同じカードへ 2 回目からした答えは数えない", () => {
    const struggled = tries(7, 3);
    const retried = struggled.filter(({ result }) => result === "again").map((answer) => ({ ...answer, result: "said" as const }));
    // 3 枚をその日のうちに言い直しても、最初の答え（7 / 10）で見るので上げない。
    expect(nextLevel("easy", [...struggled, ...retried])).toEqual({ level: "easy", change: null });
    // 次の日の最初の答えは、また数える。
    const nextDay = tries(10, 0).map((answer) => ({ ...answer, day: TOMORROW }));
    expect(nextLevel("easy", [...struggled, ...nextDay])).toEqual({ level: "normal", change: "harder" });
  });

  test("見るのは最近の 20 回だけ", () => {
    const early = tries(0, 20);
    const late = tries(20, 0).map((answer) => ({ ...answer, cardId: (answer.cardId + 100) as CardId }));
    expect(nextLevel("normal", [...early, ...late])).toEqual({ level: "hard", change: "harder" });
  });
});

describe("fitsLevel", () => {
  test("語数の目安の上限を 2 語まで超えた文は使い、それより長い文は使わない", () => {
    expect(wordCount("I'll send you the draft today.")).toBe(6);
    expect(wordCount("So basically — we need to decide, right?")).toBe(7);
    const ten = "one two three four five six seven eight nine ten";
    expect(fitsLevel(ten, "easy")).toBe(true);
    expect(fitsLevel(`${ten} eleven`, "easy")).toBe(false);
    expect(fitsLevel(`${ten} eleven`, "normal")).toBe(true);
  });
});
