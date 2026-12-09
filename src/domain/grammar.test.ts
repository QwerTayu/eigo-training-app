import { describe, expect, test } from "vitest";
import type { CardId, ReviewResult } from "./cards.ts";
import { parseDay } from "./day.ts";
import { chooseGrammar, GRAMMAR, type GrammarAnswer, type GrammarId } from "./grammar.ts";

const TODAY = parseDay("2026-12-09") ?? expect.unreachable();
let nextCard = 1;

/** 別々のカードに、その日初めて答えた答え。 */
function tries(grammar: GrammarId, said: number, again = 0): GrammarAnswer[] {
  return [...Array<ReviewResult>(said).fill("said"), ...Array<ReviewResult>(again).fill("again")].map((result) => ({
    cardId: nextCard++ as CardId,
    day: TODAY,
    result,
    grammar,
  }));
}

describe("chooseGrammar", () => {
  test("単元を決めていれば、答えに関わらずその文法だけ", () => {
    expect(chooseGrammar("passive", [])).toEqual(["passive"]);
    expect(chooseGrammar("passive", tries("passive", 10))).toEqual(["passive"]);
  });

  test("まだ答えがなければ、最初の文法から始める", () => {
    expect(chooseGrammar(null, [])).toEqual([GRAMMAR[0].id]);
  });

  test("最初の答えの 8 割を言えるまでは、同じ文法を続ける", () => {
    expect(chooseGrammar(null, tries("present", 7, 3))).toEqual(["present"]);
    // 9 回では、全部言えてもまだ数が足りない。
    expect(chooseGrammar(null, tries("present", 9))).toEqual(["present"]);
  });

  test("身に付いたら次の文法へ進み、前の文法を 1 つ混ぜる", () => {
    expect(chooseGrammar(null, tries("present", 8, 2))).toEqual(["past", "present"]);
  });

  test("混ぜるのは、身に付いた文法のうち、いちばん長く練習していないもの", () => {
    const answers = [...tries("present", 10), ...tries("past", 10), ...tries("present", 2)];
    expect(chooseGrammar(null, answers)).toEqual(["progressive", "past"]);
  });

  test("身に付いた文法の答えが崩れたら、その文法に戻る", () => {
    const answers = [...tries("present", 10), ...tries("past", 10), ...tries("present", 0, 10)];
    expect(chooseGrammar(null, answers)).toEqual(["present"]);
  });

  test("全部身に付いたら、いちばん長く練習していない 2 つ", () => {
    const answers = GRAMMAR.flatMap(({ id }) => tries(id, 10));
    expect(chooseGrammar(null, answers)).toEqual(["present", "past"]);
  });
});

describe("chooseGrammar で、録音の間違いが多い文法を先にする", () => {
  test("間違いの多い文法を主にし、答えから選んだ文法を混ぜる", () => {
    expect(chooseGrammar(null, [], "past")).toEqual(["past", "present"]);
    expect(chooseGrammar(null, tries("present", 8, 2), "subjunctive")).toEqual(["subjunctive", "past"]);
  });

  test("答えから選んだ文法と同じなら、答えから選んだとおり", () => {
    expect(chooseGrammar(null, tries("present", 8, 2), "past")).toEqual(["past", "present"]);
    expect(chooseGrammar(null, tries("present", 8, 2), "present")).toEqual(["present", "past"]);
  });

  test("全部身に付いていれば、間違いの多い文法と、いちばん長く練習していない文法", () => {
    const answers = GRAMMAR.flatMap(({ id }) => tries(id, 10));
    expect(chooseGrammar(null, answers, "passive")).toEqual(["passive", "present"]);
    expect(chooseGrammar(null, answers, "present")).toEqual(["present", "past"]);
  });

  test("単元を決めていれば、間違いに関わらずその文法だけ", () => {
    expect(chooseGrammar("passive", [], "past")).toEqual(["passive"]);
  });
});
