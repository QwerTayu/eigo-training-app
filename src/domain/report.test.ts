import { describe, expect, test } from "vitest";
import { addDays, type Day, parseDay } from "./day.ts";
import { type Menu, parseMenu } from "./menu.ts";
import type { Recording, RecordingId, SpeechNumbers } from "./recordings.ts";
import { reportOf } from "./report.ts";
import sample from "./sample-menu.json" with { type: "json" };
import type { ItemSource, SourceUrl } from "./sources.ts";
import { type LogEntry, todayView } from "./today.ts";

const day = (value: string) => parseDay(value) ?? expect.unreachable(value);
const TODAY = day("2026-12-09");
const menu: Menu = parseMenu(sample);

let nextId = 1;
const minutes = (on: Day, itemId: string, amount: number): LogEntry => ({ id: nextId++, day: on, itemId, unit: "minutes", amount });

/** `on` を今日とした今日の画面。`practiced` は分を記録した日。 */
const viewOf = (on: Day, entries: readonly LogEntry[], practiced: readonly Day[] = entries.map(({ day }) => day)) =>
  todayView({ menu, today: on, entries, practiced: new Set(practiced), signals: { dueCards: 0, lastDone: {}, lastRecorded: null, lastMistake: null, lastMeasured: null } });

const numbers = (wordsPerMinute: number): SpeechNumbers => ({ words: wordsPerMinute, speakingSeconds: 60, wordsPerMinute, silences: 2 });

/** 文字にしたもの・言い直し・間違いのわけには、日報に出てはいけない印を入れる。 */
function measured(id: number, speech: SpeechNumbers | null, mistakes: number | null = null): Recording {
  return {
    id: id as RecordingId,
    day: TODAY,
    createdAt: id,
    topicId: "town",
    topicTitle: "住んでいる町を紹介する",
    mode: "measured",
    durationMs: 60_000,
    sourceUrl: null,
    pictureId: null,
    speech: speech && { transcript: "SECRET transcript", numbers: speech },
    feedback:
      mistakes === null
        ? null
        : {
            rewrite: "SECRET rewrite",
            mistakes: Array.from({ length: mistakes }, () => ({
              said: "SECRET said",
              better: "SECRET better",
              why: "SECRET why",
              category: null,
              grammar: null,
              sentence: null,
            })),
            phrases: [],
          },
  };
}

const url = (value: string) => value as SourceUrl;
const used = (source: string, memo: string | null, days: number, lastDay = TODAY): ItemSource => ({ url: url(source), memo, days, lastDay, difficulty: null });

const noCards = { answered: 0, said: 0 };

describe("reportOf", () => {
  test("練習した日は、分数・目標・続いた日数、カード、測る録音の回数、教材を付けた練習の回数を 1 行ずつ出す。名前は行に出さない", () => {
    const entries = [minutes(TODAY, "shadowing", 10), minutes(TODAY, "ja-to-en", 15)];
    const report = reportOf({
      today: TODAY,
      view: viewOf(TODAY, entries, [addDays(TODAY, -2), addDays(TODAY, -1), TODAY]),
      cards: { answered: 20, said: 18 },
      measured: [measured(1, numbers(80), 3), measured(2, numbers(92), 2), measured(3, null)],
      sourced: [{ itemId: "shadowing", url: url("https://example.com/clip"), used: [used("https://example.com/clip", "TED の 1 分", 3)] }],
      sessions: new Map([["shadowing", 1], ["ja-to-en", 2]]),
    });
    expect(report.day).toBe(TODAY);
    expect(report.lines).toEqual([
      "英語の練習は25分（目標20分、3日つづいた）",
      "瞬間英作文は18枚言えた",
      "測る録音は2回（いちばん速くて92語/分）",
      "シャドーイングは1回",
    ]);
    expect(report.numbers).toEqual({
      minutes: 25,
      goal: 20,
      streak: 3,
      daily: [
        { itemId: "shadowing", label: "シャドーイング", minutes: 10, met: true },
        { itemId: "ja-to-en", label: "日本語を見て英語で言う", minutes: 15, met: true },
        { itemId: "record-review", label: "録音して添削", minutes: 0, met: false },
      ],
      weekly: [{ itemId: "talk", label: "英語で人と話す", count: 0, met: false }],
      cardsAnswered: 20,
      cardsSaid: 18,
      measured: [
        { topic: "住んでいる町を紹介する", wordsPerMinute: 80, words: 80, silences: 2, mistakes: 3 },
        { topic: "住んでいる町を紹介する", wordsPerMinute: 92, words: 92, silences: 2, mistakes: 2 },
      ],
      sources: [{ itemId: "shadowing", item: "シャドーイング", url: "https://example.com/clip", memo: "TED の 1 分", dayCount: 3 }],
    });
    expect(JSON.stringify(report)).not.toContain("SECRET");
    for (const line of report.lines) expect(line).not.toMatch(/住んでいる町|TED|example\.com/);
  });

  test("今日まだ記録がなければ「まだ」で、昨日まで続いた日数を添える。続いていなければ添えない", () => {
    const yesterday = addDays(TODAY, -1);
    const streaking = reportOf({ today: TODAY, view: viewOf(TODAY, [], [addDays(TODAY, -2), yesterday]), cards: noCards, measured: [], sourced: [], sessions: new Map() });
    expect(streaking.lines).toEqual(["英語の練習はまだ（昨日まで2日つづいた）"]);
    expect(streaking.numbers).toMatchObject({ minutes: 0, streak: 2 });
    expect(reportOf({ today: TODAY, view: viewOf(TODAY, []), cards: noCards, measured: [], sourced: [], sessions: new Map() }).lines).toEqual(["英語の練習はまだ"]);
  });

  test("終わった日に記録がなければ「お休み」", () => {
    const past = addDays(TODAY, -1);
    const report = reportOf({ today: TODAY, view: viewOf(past, [], [addDays(TODAY, -3), addDays(TODAY, -2)]), cards: noCards, measured: [], sourced: [], sessions: new Map() });
    expect(report.day).toBe(past);
    expect(report.lines).toEqual(["英語の練習はお休み"]);
  });

  test("カードに答えて 1 枚も言えなければ 0 枚と出す。文字にできた測る録音がなければ、録音の行は出さない", () => {
    const report = reportOf({
      today: TODAY,
      view: viewOf(TODAY, [minutes(TODAY, "ja-to-en", 5)]),
      cards: { answered: 4, said: 0 },
      measured: [measured(1, null)],
      sourced: [],
      sessions: new Map(),
    });
    expect(report.lines).toEqual(["英語の練習は5分（目標20分、1日つづいた）", "瞬間英作文は0枚言えた"]);
    expect(report.numbers.measured).toEqual([]);
  });

  test("教材を付けた練習の行は新しい 2 つまでで、名前のない練習は「練習」。教材の名前と URL は数にだけ入る", () => {
    const sourced = [
      { itemId: "shadowing", url: url("https://www.example.com/clip"), used: [used("https://www.example.com/clip", null, 1)] },
      {
        itemId: "dropped",
        url: url("https://example.org/a"),
        used: [used("https://example.org/a", "とても長い題の記事でニュースの英語を読む", 2), used("https://example.org/b", "別", 5)],
      },
      { itemId: "talk", url: url("https://example.net/"), used: [used("https://example.net/", "会話", 1)] },
    ];
    const report = reportOf({ today: TODAY, view: viewOf(TODAY, [minutes(TODAY, "shadowing", 10)]), cards: noCards, measured: [], sourced, sessions: new Map([["shadowing", 2]]) });
    expect(report.lines.slice(1)).toEqual(["シャドーイングは2回", "練習は1回"]);
    expect(report.numbers.sources.map(({ item, memo, dayCount }) => [item, memo, dayCount])).toEqual([
      ["シャドーイング", null, 1],
      [null, "とても長い題の記事でニュースの英語を読む", 2],
      ["英語で人と話す", "会話", 1],
    ]);
  });
});
