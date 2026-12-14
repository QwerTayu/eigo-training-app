import { describe, expect, test } from "vitest";
import type { Day } from "./day.ts";
import type { Job, JobId } from "./jobs.ts";
import { parseMenu } from "./menu.ts";
import {
  type Feedback,
  HISTORY_DAYS,
  historyView,
  measureSpeech,
  type Recording,
  type RecordingId,
  type SpeechNumbers,
  stageOf,
  type TimedWord,
} from "./recordings.ts";
import type { Topic } from "./settings.ts";

/** `text` の語を、`at` の秒から 0.4 秒ずつ並べる。 */
function spoken(text: string, at: number): TimedWord[] {
  return text.split(" ").map((word, i) => ({ word, start: at + i * 0.4, end: at + i * 0.4 + 0.3 }));
}

describe("measureSpeech", () => {
  test("語の数を、最初の語の始まりから最後の語の終わりまでの分で割る", () => {
    // 10 語を 0.4 秒ずつ。1 秒目から 4.9 秒目まで話したので、3.9 秒。
    expect(measureSpeech(spoken("I went to the park and played badminton with friends", 1))).toEqual({
      words: 10,
      speakingSeconds: 3.9,
      wordsPerMinute: 154,
      silences: 0,
    });
  });

  test("語と語の間が 2 秒以上空いたところを、沈黙と数える。ちょうど 2 秒も数え、1.9 秒は数えない", () => {
    const words = [
      ...spoken("So", 0), // 0.3 秒に終わる
      ...spoken("I think", 2.3), // 2 秒空いて、3 秒に終わる
      ...spoken("it was", 5.3), // 2.3 秒空いて、6 秒に終わる
      ...spoken("fun", 7.9), // 1.9 秒空く
    ];
    expect(measureSpeech(words).silences).toBe(2);
  });

  test("記号だけの語は数えない。順が入れ替わっていても、時刻の順に見る", () => {
    const words: TimedWord[] = [
      { word: "world.", start: 3, end: 3.5 },
      { word: "...", start: 1.2, end: 1.4 },
      { word: "Hello", start: 0.5, end: 1 },
    ];
    expect(measureSpeech(words)).toEqual({ words: 2, speakingSeconds: 3, wordsPerMinute: 40, silences: 1 });
  });

  test("話した語がなければ、どれも 0", () => {
    expect(measureSpeech([])).toEqual({ words: 0, speakingSeconds: 0, wordsPerMinute: 0, silences: 0 });
  });
});

const NUMBERS: SpeechNumbers = { words: 90, speakingSeconds: 60, wordsPerMinute: 90, silences: 3 };
const FEEDBACK: Feedback = {
  rewrite: "I went to the park.",
  mistakes: [
    {
      said: "I go to the park",
      better: "I went to the park",
      why: "過去のことなので過去形にする",
      category: "tense",
      grammar: "past",
      sentence: { en: "I went to the park.", ja: "公園に行きました。" },
    },
  ],
  phrases: [],
};

function recording(fields: Omit<Partial<Recording>, "id"> & { id: number }): Recording {
  return {
    day: "2026-12-01" as Day,
    createdAt: fields.id,
    topicId: "town",
    topicTitle: "町を紹介する",
    mode: "measured",
    durationMs: 60_000,
    sourceUrl: null,
    pictureId: null,
    speech: { transcript: "I go to the park.", numbers: NUMBERS },
    feedback: FEEDBACK,
    ...fields,
    id: fields.id as RecordingId,
  };
}

function job(kind: "transcribeRecording" | "correctRecording", status: "queued" | "failed"): Job {
  const base = { id: 1 as JobId, kind, input: { recordingId: 1 as RecordingId }, attempts: 1, createdAt: 0 };
  const provider = kind === "transcribeRecording" ? "workersAi" : "claude";
  return status === "queued"
    ? ({ ...base, provider, status, startedAt: null, finishedAt: null, result: null, error: null } as Job)
    : ({ ...base, provider, status, startedAt: 1, finishedAt: 2, result: null, error: { reason: "providerError", detail: "x" } } as Job);
}

describe("stageOf", () => {
  test("文字にしている、添削している、どちらかで失敗した、終わった、を録音と仕事から決める", () => {
    const fresh = recording({ id: 1, speech: null, feedback: null });
    const heard = recording({ id: 1, feedback: null });
    expect(stageOf(fresh, job("transcribeRecording", "queued"))).toBe("transcribing");
    expect(stageOf(fresh, job("transcribeRecording", "failed"))).toBe("transcribeFailed");
    expect(stageOf(heard, job("correctRecording", "queued"))).toBe("correcting");
    expect(stageOf(heard, job("correctRecording", "failed"))).toBe("correctFailed");
    expect(stageOf(recording({ id: 1 }), null)).toBe("done");
  });
});

describe("historyView", () => {
  const menu = parseMenu([
    { id: "drill", label: "練習", cadence: "daily", target: { kind: "minutes", min: 20 } },
    { id: "extra", label: "任意", cadence: "daily", target: { kind: "minutes", min: 5 }, optional: true },
  ]);
  const topics: Topic[] = [
    { id: "town", title: "町を紹介する", measured: true, picture: false },
    { id: "tool", title: "道具を説明する", measured: true, picture: false },
    { id: "weekend", title: "週末の話", measured: false, picture: false },
  ];
  const today = "2026-12-10" as Day;

  test("直近 28 日の分数を古い順に並べ、記録のない日は 0。目標は任意でない練習の合計", () => {
    const minutes = new Map([
      ["2026-12-10" as Day, 12],
      ["2026-11-13" as Day, 30],
      ["2026-11-12" as Day, 99],
    ]);
    const view = historyView({ today, menu, topics, minutes, measured: [], corrected: [], checks: [], reasoned: [] });
    expect(view.goal).toBe(20);
    expect(view.days).toHaveLength(HISTORY_DAYS);
    expect(view.days[0]).toEqual({ day: "2026-11-13", minutes: 30 });
    expect(view.days.at(-1)).toEqual({ day: "2026-12-10", minutes: 12 });
    expect(view.days.slice(1, -1).every(({ minutes }) => minutes === 0)).toBe(true);
  });

  test("測るお題ごとに、文字にできた測る録音を古い順に並べる。練習の録音と、文字にできていない録音は入れない", () => {
    const measured = [
      recording({ id: 3, day: "2026-12-09" as Day, feedback: null }),
      recording({ id: 1, day: "2026-11-20" as Day }),
      recording({ id: 2, speech: null, feedback: null }),
      recording({ id: 4, mode: "practice" }),
      recording({ id: 5, topicId: "tool" }),
    ];
    const view = historyView({ today, menu, topics, minutes: new Map(), measured, corrected: [], checks: [], reasoned: [] });
    expect(view.topics.map(({ topicId, title, points }) => [topicId, title, points.map(({ recordingId }) => recordingId)])).toEqual([
      ["town", "町を紹介する", [1, 3]],
      ["tool", "道具を説明する", [5]],
    ]);
    expect(view.topics[0]?.points).toEqual([
      { recordingId: 1, day: "2026-11-20", numbers: NUMBERS, mistakes: 1 },
      { recordingId: 3, day: "2026-12-09", numbers: NUMBERS, mistakes: null },
    ]);
  });

  test("まだ測っていない測るお題も出す。設定から外したお題は、測る録音があれば録ったときの名前で後ろに出す", () => {
    const measured = [recording({ id: 1, topicId: "old", topicTitle: "前のお題" })];
    const view = historyView({ today, menu, topics, minutes: new Map(), measured, corrected: [], checks: [], reasoned: [] });
    expect(view.topics.map(({ topicId, title, points }) => [topicId, title, points.length])).toEqual([
      ["town", "町を紹介する", 0],
      ["tool", "道具を説明する", 0],
      ["old", "前のお題", 1],
    ]);
  });
});
