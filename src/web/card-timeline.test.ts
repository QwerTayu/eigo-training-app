import { describe, expect, test } from "vitest";
import { MAX_CHECK_CARDS, MAX_CHECK_MS } from "../domain/card-checks.ts";
import type { CardId } from "../domain/cards.ts";
import { answerCard, CHECK_IDLE_MS, endOf, flipCard, ROTATE_CHECK_MS, showCard, startTimeline } from "./card-timeline.ts";

const A = 1 as CardId;
const B = 2 as CardId;
const START = 10_000;

describe("カードごとの時刻", () => {
  test("録り始めたときに出していたカードは 0 ミリ秒に出したことにし、出す・めくる・答えるを録音の始まりからの時刻で残す", () => {
    let timeline = startTimeline(START, A);
    timeline = flipCard(timeline, A, START + 2400.4);
    timeline = answerCard(timeline, A, "said", START + 3000);
    timeline = showCard(timeline, B, START + 3010);
    timeline = flipCard(timeline, B, START + 6000);
    timeline = flipCard(timeline, B, START + 7000);
    timeline = answerCard(timeline, B, "again", START + 7500);
    expect(timeline.attempts).toEqual([
      { cardId: A, shownMs: 0, flippedMs: 2400, answeredMs: 3000, result: "said" },
      { cardId: B, shownMs: 3010, flippedMs: 6000, answeredMs: 7500, result: "again" },
    ]);
    expect(timeline).toMatchObject({ current: null, lastAt: START + 7500 });
  });

  test("同じカードをもう一度出したら、別の 1 回として足す", () => {
    let timeline = startTimeline(START, A);
    for (const [shown, result] of [
      [0, "again"],
      [4000, "said"],
    ] as const) {
      if (shown > 0) timeline = showCard(timeline, A, START + shown);
      timeline = answerCard(flipCard(timeline, A, START + shown + 1000), A, result, START + shown + 2000);
    }
    expect(timeline.attempts.map(({ shownMs, result }) => [shownMs, result])).toEqual([
      [0, "again"],
      [4000, "said"],
    ]);
  });

  test("録り始める前にめくったカード、めくらずに答えたカード、出したのと違うカードへの答えは送らない", () => {
    expect(answerCard(flipCard(startTimeline(START, null), A, START + 1000), A, "said", START + 2000).attempts).toEqual([]);
    expect(answerCard(startTimeline(START, A), A, "said", START + 2000).attempts).toEqual([]);
    expect(answerCard(flipCard(startTimeline(START, A), A, START + 1000), B, "said", START + 2000).attempts).toEqual([]);
  });
});

describe("endOf", () => {
  const answered = (count: number, at: number) => {
    let timeline = startTimeline(START, null);
    for (let i = 0; i < count; i++) {
      timeline = answerCard(flipCard(showCard(timeline, A, at - 300), A, at - 200), A, "said", at - 100);
    }
    return timeline;
  };

  test("答えたところで、上限の枚数に届いたか、録り直す長さを過ぎていたら full", () => {
    expect(endOf(answered(MAX_CHECK_CARDS, START + 60_000), START + 60_000)).toBe("full");
    expect(endOf(answered(MAX_CHECK_CARDS - 1, START + 60_000), START + 60_000)).toBeNull();
    expect(endOf(answered(1, START + ROTATE_CHECK_MS), START + ROTATE_CHECK_MS)).toBe("full");
    // カードを出している途中では、録り直さない。
    expect(endOf(showCard(answered(1, START + ROTATE_CHECK_MS), B, START + ROTATE_CHECK_MS), START + ROTATE_CHECK_MS)).toBeNull();
  });

  test("上限の長さに届いたら long、しばらく何もしなければ idle", () => {
    const showing = showCard(startTimeline(START, null), A, START + MAX_CHECK_MS - 10_000);
    expect(endOf(showing, START + MAX_CHECK_MS)).toBe("long");
    const left = startTimeline(START, A);
    expect(endOf(left, START + CHECK_IDLE_MS - 1)).toBeNull();
    expect(endOf(left, START + CHECK_IDLE_MS)).toBe("idle");
    expect(endOf(flipCard(left, A, START + 60_000), START + CHECK_IDLE_MS)).toBeNull();
  });
});
