import { describe, expect, test } from "vitest";
import type { Day } from "./day.ts";
import type { GrammarId } from "./grammar.ts";
import { type MistakeCategory, mistakeDrafts, mistakeTable, weakGrammar } from "./mistakes.ts";
import type { Feedback, Mistake, RecordingId } from "./recordings.ts";

const RECORDING = { id: 12 as RecordingId, topicTitle: "週末にしたことを話す" };

const mistake = (fields: Partial<Mistake>): Mistake => ({
  said: "I go to the park",
  better: "I went to the park",
  why: "先週末のことなので、過去形にする。",
  category: "tense",
  grammar: "past",
  sentence: { en: "I went to the park last weekend.", ja: "先週末、公園に行きました。" },
  ...fields,
});

describe("mistakeDrafts", () => {
  test("言いたかったことを表に、直した英文を答えにし、場面は録音のお題、元の間違いを付ける", () => {
    expect(mistakeDrafts(RECORDING, [mistake({})])).toEqual([
      {
        scene: "週末にしたことを話す",
        ja: "先週末、公園に行きました。",
        en: "I went to the park last weekend.",
        alt: null,
        grammar: { id: "past", rule: null },
        phrase: null,
        origin: { recordingId: 12, said: "I go to the park", why: "先週末のことなので、過去形にする。" },
      },
    ]);
  });

  test("カードにする文のない間違いは飛ばし、出てきた順に並べる。文法のない間違いは、文法なしのカード", () => {
    const drafts = mistakeDrafts(RECORDING, [
      mistake({ sentence: null }),
      mistake({ said: "played the badminton", grammar: null, sentence: { en: "We played badminton.", ja: "バドミントンをしました。" } }),
      mistake({ said: "eat lunch", sentence: { en: "We ate lunch.", ja: "お昼を食べました。" } }),
    ]);
    expect(drafts.map(({ en, grammar, origin }) => [en, grammar?.id ?? null, origin?.said])).toEqual([
      ["We played badminton.", null, "played the badminton"],
      ["We ate lunch.", "past", "eat lunch"],
    ]);
  });

  test("間違いがなければ、カードもない", () => {
    expect(mistakeDrafts(RECORDING, [])).toEqual([]);
  });
});

describe("mistakeTable", () => {
  const today = "2026-12-10" as Day;
  /** その日に添削した録音。間違いの種類を並べる。 */
  const corrected = (day: string, ...categories: (MistakeCategory | null)[]) => ({
    day: day as Day,
    feedback: { rewrite: "Fine.", mistakes: categories.map((category) => mistake({ category })), phrases: [] } satisfies Feedback,
  });

  test("今日までの 28 日と、その前の 28 日で、種類ごとの間違いと、添削した録音を数える。期間の外は数えない", () => {
    const table = mistakeTable(
      [
        corrected("2026-12-10", "tense", "article"),
        corrected("2026-11-13", "tense"),
        corrected("2026-11-12", "tense", "preposition"),
        corrected("2026-10-16", "article"),
        corrected("2026-10-15", "tense"),
        corrected("2026-12-11", "tense"),
      ],
      today,
    );
    expect(table).toEqual({
      recordings: { recent: 2, before: 2 },
      rows: [
        { category: "tense", recent: 2, before: 1 },
        { category: "article", recent: 1, before: 1 },
        { category: "preposition", recent: 0, before: 1 },
      ],
    });
  });

  test("直近の多い順、同じならその前の多い順、それも同じなら種類の順。種類のない前の間違いは後ろ", () => {
    const table = mistakeTable(
      [
        corrected("2026-12-01", null, null, null, "other", "word-choice", "agreement"),
        corrected("2026-11-01", "agreement"),
      ],
      today,
    );
    expect(table.rows.map(({ category }) => category)).toEqual(["agreement", "word-choice", "other", null]);
  });

  test("添削していない録音は数えない。間違いのない添削は、録音の数にだけ入る", () => {
    expect(mistakeTable([{ day: today, feedback: null }, corrected("2026-12-09")], today)).toEqual({
      recordings: { recent: 1, before: 0 },
      rows: [],
    });
  });
});

describe("weakGrammar", () => {
  const today = "2026-12-10" as Day;
  /** その日に添削した録音。間違いの文法を並べる。 */
  const corrected = (day: string, ...grammar: (GrammarId | null)[]) => ({
    day: day as Day,
    feedback: { rewrite: "Fine.", mistakes: grammar.map((id) => mistake({ grammar: id })), phrases: [] } satisfies Feedback,
  });

  test("直近 28 日で、間違いがいちばん多い文法", () => {
    expect(weakGrammar([corrected("2026-11-20", "past", "modal"), corrected("2026-12-09", "past", null, null, null)], today)).toBe("past");
  });

  test("同じ数なら、新しい間違いのある方", () => {
    expect(weakGrammar([corrected("2026-11-20", "past", "modal", "modal", "past")], today)).toBe("past");
    expect(weakGrammar([corrected("2026-11-20", "past", "past"), corrected("2026-12-01", "modal", "modal")], today)).toBe("modal");
  });

  test("いちばん多くても 1 つだけなら、先にしない。文法の分からない間違いは数えない", () => {
    expect(weakGrammar([corrected("2026-12-09", "past", "modal", null, null)], today)).toBeNull();
    expect(weakGrammar([], today)).toBeNull();
  });

  test("28 日より前の間違いは数えない", () => {
    expect(weakGrammar([corrected("2026-11-12", "past", "past"), corrected("2026-11-13", "modal", "modal")], today)).toBe("modal");
    expect(weakGrammar([corrected("2026-11-12", "past", "past", "past")], today)).toBeNull();
  });
});
