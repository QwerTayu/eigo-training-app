import { describe, expect, test } from "vitest";
import {
  type CardAttempt,
  type CardCheckId,
  checkStageOf,
  heardPerCard,
  MAX_CHECK_CARDS,
  overturns,
  parseAttempts,
  summaryOfCheck,
} from "./card-checks.ts";
import type { CardId } from "./cards.ts";
import type { Day } from "./day.ts";
import type { Job, JobId } from "./jobs.ts";
import { InvalidInput } from "./parse.ts";
import type { TimedWord } from "./recordings.ts";

const attempt = (cardId: number, shownMs: number, flippedMs: number, answeredMs = flippedMs + 500): CardAttempt => ({
  cardId: cardId as CardId,
  shownMs,
  flippedMs,
  answeredMs,
  result: "said",
});

/** `text` の語を、`at` の秒から 0.4 秒ずつ並べる。 */
function spoken(text: string, at: number): TimedWord[] {
  return text.split(" ").map((word, i) => ({ word, start: at + i * 0.4, end: at + i * 0.4 + 0.3 }));
}

describe("heardPerCard", () => {
  test("出してからめくるまでに話した語を、そのカードの英語にする。めくったあとに読み上げた英語は入れない", () => {
    const cards = [attempt(1, 0, 4000, 8000), attempt(2, 8000, 12_000, 13_000)];
    const words = [
      ...spoken("I went to the park", 1), // 1〜2.9 秒。1 枚目
      ...spoken("I went to the park", 5), // めくったあと（4 秒）に、5〜6.9 秒で読み上げた
      ...spoken("Can I pay by card", 9), // 2 枚目
    ];
    expect(heardPerCard(words, cards)).toEqual(["I went to the park", "Can I pay by card"]);
  });

  test("出す少し前と、めくった少しあとの語も、そのカードに入れる。2 枚に入るなら、出してからめくるまでに近い方", () => {
    const cards = [attempt(1, 0, 3000, 3500), attempt(2, 3500, 6000)];
    const words: TimedWord[] = [
      { word: "late", start: 3.4, end: 3.6 }, // 真ん中は 3.5 秒。1 枚目のめくった 0.5 秒あとで、2 枚目を出したところ
      { word: "early", start: 3.25, end: 3.35 }, // 真ん中は 3.3 秒。2 枚目を出す 0.2 秒前で、1 枚目のめくった 0.3 秒あと
      { word: "first", start: 1, end: 1.2 },
    ];
    expect(heardPerCard(words, cards)).toEqual(["first", "early late"]);
    expect(heardPerCard([{ word: "after", start: 6.9, end: 7.1 }], cards)).toEqual(["", ""]);
    expect(heardPerCard([{ word: "tail", start: 6.6, end: 6.8 }], cards)).toEqual(["", "tail"]);
  });

  test("語がなければ、どのカードも空", () => {
    expect(heardPerCard([], [attempt(1, 0, 2000)])).toEqual([""]);
  });
});

describe("parseAttempts", () => {
  const item = { cardId: 3, shownMs: 0, flippedMs: 2500, answeredMs: 3000, result: "said" };

  test("出す・めくる・答えるの順の時刻と、自分の答えを読む", () => {
    expect(parseAttempts([item, { ...item, shownMs: 3000, flippedMs: 3000, answeredMs: 9000, result: "again" }], "cards", 8000)).toEqual([
      item,
      { ...item, shownMs: 3000, flippedMs: 3000, answeredMs: 9000, result: "again" },
    ]);
  });

  test("空、多すぎる、順の違う時刻、録音の外で出したカード、知らない答えは断る", () => {
    const bad = [
      [],
      Array.from({ length: MAX_CHECK_CARDS + 1 }, () => item),
      [{ ...item, flippedMs: -1 }],
      [{ ...item, answeredMs: 2000 }],
      [{ ...item, shownMs: 9000, flippedMs: 9500, answeredMs: 9600 }],
      [{ ...item, result: "maybe" }],
      [{ ...item, cardId: 0 }],
      [{ ...item, shownMs: 0.5 }],
      { cards: [item] },
    ];
    for (const value of bad) expect(() => parseAttempts(value, "cards", 8000), JSON.stringify(value).slice(0, 80)).toThrow(InvalidInput);
  });
});

describe("overturns", () => {
  test("言えたにしたのに、文法を間違えたか意味がずれたカードだけを戻す", () => {
    const mistake = { verdict: "grammar-mistake", said: "I go", corrected: "I went", reason: null, category: "tense" } as const;
    const off = { verdict: "meaning-off", said: "I went", corrected: "I'll go", reason: null } as const;
    expect(overturns("said", mistake)).toBe(true);
    expect(overturns("said", off)).toBe(true);
    expect(overturns("again", mistake)).toBe(false);
    expect(overturns("said", { verdict: "ok", said: "I went" })).toBe(false);
    expect(overturns("said", { verdict: "not-said", said: "" })).toBe(false);
  });
});

describe("checkStageOf と summaryOfCheck", () => {
  const job = (kind: Job["kind"], status: "running" | "failed"): Job =>
    ({
      id: 1 as JobId,
      kind,
      provider: "claude",
      input: { checkId: 1 },
      attempts: 1,
      createdAt: 0,
      status,
      startedAt: 0,
      finishedAt: status === "failed" ? 1 : null,
      result: null,
      error: status === "failed" ? { reason: "unreachable", detail: "" } : null,
    }) as Job;
  const check = { id: 4 as CardCheckId, day: "2026-12-10" as Day, createdAt: 0, durationMs: 9000, cards: [] };

  test("文字にする前、文字にできなかった、確かめている、確かめられなかった、済んだ", () => {
    expect(checkStageOf({ transcribed: false, verdicts: null }, job("transcribeCardCheck", "running"))).toBe("transcribing");
    expect(checkStageOf({ transcribed: false, verdicts: null }, job("transcribeCardCheck", "failed"))).toBe("transcribeFailed");
    expect(checkStageOf({ transcribed: true, verdicts: null }, job("judgeCardCheck", "running"))).toBe("judging");
    expect(checkStageOf({ transcribed: true, verdicts: null }, job("judgeCardCheck", "failed"))).toBe("judgeFailed");
    expect(checkStageOf({ transcribed: true, verdicts: [] }, null)).toBe("done");
  });

  test("いちばん新しい確かめの、カードの数と、もう一度に戻した数", () => {
    const cards = [{ ...attempt(1, 0, 1000), ja: "あ", en: "A.", alt: null, grammar: null }];
    const judged = {
      ...check,
      cards: [...cards, ...cards],
      transcribed: true,
      verdicts: [
        { verdict: "meaning-off", said: "B", corrected: "A.", reason: null, returned: true },
        { verdict: "ok", said: "A", returned: false },
      ],
    } as const;
    expect(summaryOfCheck({ check: judged, job: null })).toEqual({ id: 4, day: "2026-12-10", stage: "done", cards: 2, returned: 1 });
    expect(summaryOfCheck({ check: { ...check, cards, transcribed: false, verdicts: null }, job: null })).toMatchObject({
      stage: "transcribing",
      returned: null,
    });
  });
});
