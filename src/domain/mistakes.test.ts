import { describe, expect, test } from "vitest";
import { mistakeDrafts } from "./mistakes.ts";
import type { Mistake, RecordingId } from "./recordings.ts";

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
