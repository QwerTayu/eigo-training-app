import { describe, expect, test } from "vitest";
import { addDays, type Day, parseDay } from "./day.ts";
import { type Menu, parseMenu } from "./menu.ts";
import type { Feedback, Mistake } from "./recordings.ts";
import sample from "./sample-menu.json" with { type: "json" };
import {
  DUE_CARDS_TO_SUGGEST,
  MEASURE_EVERY_DAYS,
  mostCommonMistake,
  type NextSignals,
  RECORDING_GAP_DAYS,
} from "./suggest.ts";
import { type LogEntry, todayView } from "./today.ts";

const day = (value: string) => parseDay(value) ?? expect.unreachable(value);

/** 2026-12-09 は水曜で、その週は日曜まで今日を入れて 5 日残る。 */
const WEDNESDAY = day("2026-12-09");
const SUNDAY = day("2026-12-13");
const menu: Menu = parseMenu(sample);
const ago = (days: number, from = WEDNESDAY) => addDays(from, -days);

/** どの決まりにも当たらない帳面。どの練習も昨日やり、録音も測る録音も今日した。 */
const CALM: NextSignals = {
  dueCards: 0,
  lastDone: { shadowing: ago(1), "ja-to-en": ago(1), "record-review": ago(1), talk: ago(1) },
  lastRecorded: WEDNESDAY,
  lastMistake: null,
  lastMeasured: WEDNESDAY,
};

let nextId = 1;
const entry = (itemId: string, unit: LogEntry["unit"], amount: number, on: Day = WEDNESDAY): LogEntry => ({
  id: nextId++,
  day: on,
  itemId,
  unit,
  amount,
});

const next = (signals: Partial<NextSignals>, entries: readonly LogEntry[] = [], today = WEDNESDAY, of = menu) =>
  todayView({ menu: of, today, entries, practiced: new Set(), signals: { ...CALM, ...signals } }).next;
const itemOf = (signals: Partial<NextSignals>, entries: readonly LogEntry[] = [], today = WEDNESDAY) =>
  next(signals, entries, today)?.item.id;

describe("suggestNext のカードの決まり", () => {
  test(`復習のカードが ${DUE_CARDS_TO_SUGGEST} 枚以上なら、カードの画面の練習を、枚数をわけにすすめる`, () => {
    expect(next({ dueCards: 12 })).toEqual({ item: menu[1], reason: { kind: "dueCards", cards: 12 } });
    expect(itemOf({ dueCards: DUE_CARDS_TO_SUGGEST })).toBe("ja-to-en");
  });

  test("枚数が足りなければ、この決まりではすすめない", () => {
    expect(next({ dueCards: DUE_CARDS_TO_SUGGEST - 1 })?.reason?.kind).not.toBe("dueCards");
  });

  test("カードの練習が今日の分に届いていれば、たまっていてもすすめない", () => {
    expect(itemOf({ dueCards: 30 }, [entry("ja-to-en", "minutes", 10)])).toBe("shadowing");
  });

  test("カードの画面に結び付いた練習がメニューになければ、ほかの決まりに進む", () => {
    const plain = parseMenu(sample.map(({ activity: _, ...item }) => item));
    expect(next({ dueCards: 30 }, [], WEDNESDAY, plain)?.reason?.kind).not.toBe("dueCards");
  });
});

describe("suggestNext の録音の決まり", () => {
  test(`録音から ${RECORDING_GAP_DAYS} 日以上空いたら、任意でも録音の練習をすすめ、前に多かった間違いを添える`, () => {
    expect(next({ lastRecorded: ago(4), lastMistake: "article" })).toEqual({
      item: menu[2],
      reason: { kind: "recordingGap", days: 4, mistake: "article" },
    });
    expect(itemOf({ lastRecorded: ago(RECORDING_GAP_DAYS) })).toBe("record-review");
  });

  test("まだ録音していなければ、日数を null ですすめる", () => {
    expect(next({ lastRecorded: null, lastMeasured: null })?.reason).toEqual({ kind: "recordingGap", days: null, mistake: null });
  });

  test("空いたのが 2 日までならすすめない", () => {
    expect(itemOf({ lastRecorded: ago(RECORDING_GAP_DAYS - 1) })).not.toBe("record-review");
  });

  test("カードの決まりが先に当たる", () => {
    expect(itemOf({ dueCards: 12, lastRecorded: ago(10) })).toBe("ja-to-en");
  });

  test("録音の練習が今日の分に届いていれば、すすめない", () => {
    expect(itemOf({ lastRecorded: ago(10) }, [entry("record-review", "minutes", 5)])).not.toBe("record-review");
  });
});

describe("suggestNext の毎週の決まり", () => {
  const SATURDAY = day("2026-12-12");
  /** その日に録音も測る録音もした帳面。 */
  const recordedOn = (today: Day): Partial<NextSignals> => ({ lastRecorded: today, lastMeasured: today });

  test("残りの回数が、今日を入れた残りの日数以上なら、その練習をすすめる", () => {
    // 日曜は今日だけが残り、1 回も話していない。
    expect(next(recordedOn(SUNDAY), [], SUNDAY)).toEqual({ item: menu[3], reason: { kind: "weeklyBehind", left: 1, daysLeft: 1 } });
  });

  test("残りの日数の方が多ければ、すすめない", () => {
    expect(next(recordedOn(SATURDAY), [], SATURDAY)?.item.id).toBe("shadowing");
  });

  test("今週もう届いていれば、すすめない", () => {
    expect(next(recordedOn(SUNDAY), [entry("talk", "times", 1, day("2026-12-08"))], SUNDAY)?.item.id).toBe("shadowing");
  });

  test("録音の決まりが先に当たる", () => {
    expect(itemOf({ lastRecorded: ago(5, SUNDAY) }, [], SUNDAY)).toBe("record-review");
  });

  test("いちばん遅れた練習を選ぶ", () => {
    const two = parseMenu([...sample, { id: "club", label: "英語の会", cadence: "weekly", target: { kind: "times", min: 3, max: 3 } }]);
    expect(next(recordedOn(SATURDAY), [], SATURDAY, two)).toMatchObject({
      item: { id: "club" },
      reason: { kind: "weeklyBehind", left: 3, daysLeft: 2 },
    });
  });

  test("測る録音の決まりより先に当たる", () => {
    expect(next({ lastRecorded: SUNDAY, lastMeasured: null }, [], SUNDAY)?.item.id).toBe("talk");
  });
});

describe("suggestNext の測る録音の決まり", () => {
  test(`前に測ってから ${MEASURE_EVERY_DAYS} 日たったら、録音の練習を、たった日数をわけにすすめる`, () => {
    expect(next({ lastMeasured: ago(MEASURE_EVERY_DAYS) })).toEqual({
      item: menu[2],
      reason: { kind: "measuredDue", days: MEASURE_EVERY_DAYS },
    });
  });

  test("録音はしたが、まだ測っていなければすすめる", () => {
    expect(next({ lastMeasured: null })?.reason).toEqual({ kind: "measuredDue", days: null });
  });

  test("たったのが 27 日ならすすめない", () => {
    expect(itemOf({ lastMeasured: ago(MEASURE_EVERY_DAYS - 1) })).not.toBe("record-review");
  });
});

describe("suggestNext の、日の空いた練習の決まり", () => {
  test("任意でない毎日の練習のうち、最後にやってからいちばん日の空いたものを、日数をわけにすすめる", () => {
    expect(next({ lastDone: { shadowing: ago(1), "ja-to-en": ago(3) } })).toEqual({
      item: menu[1],
      reason: { kind: "gap", days: 3 },
    });
  });

  test("まだやっていない練習がいちばん空いている。並んだらメニューの順", () => {
    expect(next({ lastDone: { "ja-to-en": ago(9) } })).toEqual({ item: menu[0], reason: { kind: "gap", days: null } });
    expect(next({ lastDone: {} })).toEqual({ item: menu[0], reason: { kind: "gap", days: null } });
  });

  test("昨日か今日やった練習には、わけを添えない", () => {
    expect(next({})).toEqual({ item: menu[0], reason: null });
    expect(next({ lastDone: { shadowing: WEDNESDAY, "ja-to-en": WEDNESDAY } })).toEqual({ item: menu[0], reason: null });
  });

  test("任意の練習は、この決まりではすすめない", () => {
    expect(itemOf({}, [entry("shadowing", "minutes", 10), entry("ja-to-en", "minutes", 10)])).toBeUndefined();
  });

  test("毎日の目標に届き、どの決まりにも当たらなければ null", () => {
    expect(next({}, [entry("shadowing", "minutes", 10), entry("ja-to-en", "minutes", 10)])).toBeNull();
  });

  test("毎日の目標に届いていても、ほかの決まりに当たればすすめる", () => {
    expect(itemOf({ lastRecorded: ago(4) }, [entry("shadowing", "minutes", 10), entry("ja-to-en", "minutes", 10)])).toBe(
      "record-review",
    );
  });
});

describe("mostCommonMistake", () => {
  const mistake = (category: Mistake["category"]): Mistake => ({ said: "a", better: "b", why: "c", category, grammar: null, sentence: null });
  const feedback = (...categories: Mistake["category"][]): Feedback => ({ rewrite: "", mistakes: categories.map(mistake), phrases: [] });

  test("いちばん多い種類を返す", () => {
    expect(mostCommonMistake(feedback("tense", "article", "article", "preposition"))).toBe("article");
  });

  test("同じ数なら、種類の並びで先のもの", () => {
    expect(mostCommonMistake(feedback("preposition", "article", "preposition", "article"))).toBe("article");
  });

  test("1 つずつしかないか、その他と種類のない間違いだけなら null", () => {
    expect(mostCommonMistake(feedback("tense", "article"))).toBeNull();
    expect(mostCommonMistake(feedback("other", "other", null, null))).toBeNull();
    expect(mostCommonMistake(null)).toBeNull();
  });
});
