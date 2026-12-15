import { describe, expect, test } from "vitest";
import {
  checkPartLog,
  GRAMMAR_DAYS,
  MAX_PARTS,
  type Part,
  type PartResult,
  parsePartLog,
  parseParts,
  partNote,
  partReason,
  planParts,
  REVIEW_AFTER_DAYS,
  recentGrammar,
} from "./book.ts";
import { addDays, parseDay } from "./day.ts";
import { parseMenu } from "./menu.ts";
import { InvalidInput } from "./parse.ts";
import sample from "./sample-menu.json" with { type: "json" };

const day = (value: string) => parseDay(value) ?? expect.unreachable(value);
const TODAY = day("2026-12-20");
const ago = (days: number) => addDays(TODAY, -days);

const parts: Part[] = parseParts(
  [
    { id: "p1", name: "品詞 (1)", questions: 10 },
    { id: "p2", name: "品詞 (2)", questions: 10, grammar: "comparison" },
    { id: "p3", name: "動詞 (1)", questions: 10, grammar: "gerund" },
  ],
  "parts",
);
const result = (partId: string, score: number | null, daysAgo: number, questions = 10): PartResult => ({
  day: ago(daysAgo),
  partId,
  score,
  questions,
});

describe("parseParts", () => {
  test("名前の前後の空白を落とし、文法を書かなければ結ばない", () => {
    expect(parseParts([{ id: "a", name: " 前置詞 ", questions: 10 }], "parts")).toEqual([
      { id: "a", name: "前置詞", questions: 10, grammar: null },
    ]);
  });

  test("同じ id、使えない id、空の名前、問題の数の外れ、知らない文法、多すぎる区切りは断る", () => {
    const one = { id: "a", name: "前置詞", questions: 10 };
    expect(() => parseParts([one, { ...one, name: "もう一度" }], "parts")).toThrow(InvalidInput);
    expect(() => parseParts([{ ...one, id: "A" }], "parts")).toThrow(InvalidInput);
    expect(() => parseParts([{ ...one, name: " " }], "parts")).toThrow(InvalidInput);
    for (const questions of [0, 51, 1.5, "10"]) expect(() => parseParts([{ ...one, questions }], "parts")).toThrow(InvalidInput);
    expect(() => parseParts([{ ...one, grammar: "tense" }], "parts")).toThrow(InvalidInput);
    const many = Array.from({ length: MAX_PARTS + 1 }, (_, i) => ({ ...one, id: `p${i}` }));
    expect(() => parseParts(many, "parts")).toThrow(InvalidInput);
  });

  test("メニューの練習に区切りを書ける。見本のメニューには区切りがない", () => {
    const [item] = parseMenu([
      { id: "book", label: "文法の本", cadence: "daily", target: { kind: "minutes", min: 20 }, parts: [{ id: "a", name: "前置詞", questions: 10 }] },
    ]);
    expect(item?.parts).toEqual([{ id: "a", name: "前置詞", questions: 10, grammar: null }]);
    expect(parseMenu(sample).every((menuItem) => menuItem.parts.length === 0)).toBe(true);
  });
});

describe("parsePartLog と checkPartLog", () => {
  test("点数を書かなければ null。区切りにない区切りと、問題の数を超える点数は、わけを返す", () => {
    expect(parsePartLog(undefined)).toBeNull();
    expect(parsePartLog({ partId: "p1" })).toEqual({ partId: "p1", score: null });
    expect(() => parsePartLog({ partId: "p1", score: -1 })).toThrow(InvalidInput);
    expect(checkPartLog(parts, { partId: "p1", score: 10 })).toBe(parts[0]);
    expect(checkPartLog(parts, { partId: "nope", score: 3 })).toBe("unknownPart");
    expect(checkPartLog(parts, { partId: "p1", score: 11 })).toBe("tooHigh");
  });
});

describe("planParts", () => {
  test("区切りがなければ null。記録がなければ、最初の区切りから 1 周目", () => {
    expect(planParts([], [], TODAY)).toBeNull();
    expect(planParts(parts, [], TODAY)).toEqual({ kind: "firstLap", part: parts[0], done: 0, total: 3 });
  });

  test("1 周目は、並びで最初の記録のない区切り。飛ばした区切りがあれば、そこへ戻る", () => {
    expect(planParts(parts, [result("p1", 7, 1)], TODAY)).toMatchObject({ kind: "firstLap", part: { id: "p2" }, done: 1 });
    expect(planParts(parts, [result("p2", 7, 1)], TODAY)).toMatchObject({ kind: "firstLap", part: { id: "p1" }, done: 1 });
  });

  test("今の区切りにない区切りの記録は数えない", () => {
    expect(planParts(parts, [result("gone", 10, 1)], TODAY)).toMatchObject({ kind: "firstLap", part: { id: "p1" }, done: 0 });
  });

  test("1 周目のあとは、9 割に届かない区切りを、割合の低い順に解き直す", () => {
    const results = [result("p1", 8, 5), result("p2", 6, 4), result("p3", 10, 3)];
    expect(planParts(parts, results, TODAY)).toEqual({ kind: "review", part: parts[1], score: 6, questions: 10, days: 4 });
  });

  test("いちばん新しい記録の点数で決める。解き直して届けば、次の区切りへ", () => {
    const results = [result("p1", 8, 5), result("p2", 6, 4), result("p3", 10, 3), result("p2", 9, 2)];
    expect(planParts(parts, results, TODAY)).toMatchObject({ kind: "review", part: { id: "p1" }, score: 8 });
  });

  test(`解いてから ${REVIEW_AFTER_DAYS} 日たたない区切りは、点が低くても待つ`, () => {
    const results = [result("p1", 9, 5), result("p2", 3, REVIEW_AFTER_DAYS - 1), result("p3", 7, REVIEW_AFTER_DAYS)];
    expect(planParts(parts, results, TODAY)).toMatchObject({ kind: "review", part: { id: "p3" } });
  });

  test("点数を入れなかった区切りは、点数のある区切りのあと。同じ割合なら前に解いた区切りから", () => {
    const results = [result("p1", null, 9), result("p2", 5, 3), result("p3", 5, 4)];
    expect(planParts(parts, results, TODAY)).toMatchObject({ kind: "review", part: { id: "p3" } });
    const unknown = [result("p1", null, 9), result("p2", 10, 3), result("p3", 10, 4)];
    expect(planParts(parts, unknown, TODAY)).toEqual({ kind: "review", part: parts[0], score: null, questions: 10, days: 9 });
  });

  test("割合は、記録したときの問題の数で出す", () => {
    const results = [result("p1", 9, 5, 20), result("p2", 8, 4), result("p3", 10, 3)];
    expect(planParts(parts, results, TODAY)).toMatchObject({ kind: "review", part: { id: "p1" }, score: 9, questions: 20 });
  });

  test("どれも届いたか、解いたばかりなら、いちばん前に解いた区切りをもう一度", () => {
    const results = [result("p1", 10, 6), result("p2", 9, 8), result("p3", 3, 0)];
    expect(planParts(parts, results, TODAY)).toEqual({ kind: "again", part: parts[1], days: 8 });
  });
});

describe("recentGrammar", () => {
  test(`文法を結んだ区切りを ${GRAMMAR_DAYS} 日のうちに記録していれば、いちばん新しい記録の文法`, () => {
    expect(recentGrammar(parts, [result("p2", 7, 1), result("p3", 8, 0)], TODAY)).toBe("gerund");
    expect(recentGrammar(parts, [result("p3", 8, 1), result("p1", 8, 0)], TODAY)).toBe("gerund");
    expect(recentGrammar(parts, [result("p2", 7, GRAMMAR_DAYS - 1)], TODAY)).toBe("comparison");
  });

  test("古い記録、文法を結ばない区切り、記録がなければ null", () => {
    expect(recentGrammar(parts, [result("p2", 7, GRAMMAR_DAYS)], TODAY)).toBeNull();
    expect(recentGrammar(parts, [result("p1", 7, 0)], TODAY)).toBeNull();
    expect(recentGrammar(parts, [], TODAY)).toBeNull();
  });
});

describe("partNote と partReason", () => {
  test("1 周目は何区切り目か、解き直しは前の点数、もう一度は何日前かを書く", () => {
    const first = planParts(parts, [result("p1", 7, 1), result("p2", 7, 1)], TODAY) ?? expect.unreachable();
    expect(partNote(first)).toBe("今日は 動詞 (1)。1 周目 3 / 3");
    expect(partReason(first)).toBe("1 周目の続き、今日は 動詞 (1)");
    expect(partReason({ kind: "firstLap", part: parts[0] as Part, done: 0, total: 3 })).toBe("1 周目を始める。今日は 品詞 (1)");
    const review = { kind: "review", part: parts[1] as Part, score: 6, questions: 10, days: 4 } as const;
    expect(partNote(review)).toBe("今日は 品詞 (2) の解き直し");
    expect(partReason(review)).toBe("品詞 (2) のテストが 6 / 10 だった");
    expect(partReason({ ...review, score: null })).toBe("品詞 (2) は 4 日前に解き、点数を入れていない");
    expect(partReason({ kind: "again", part: parts[1] as Part, days: 8 })).toBe("どの区切りも 9 割に届いた。品詞 (2) は 8 日前");
  });
});
