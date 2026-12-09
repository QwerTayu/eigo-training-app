import { describe, expect, test } from "vitest";
import {
  type Card,
  type CardId,
  type CardWithState,
  englishKey,
  type ReviewState,
  review,
  sessionMinutes,
  todayQueue,
} from "./cards.ts";
import { type Day, parseDay } from "./day.ts";
import type { RecordingId } from "./recordings.ts";

const day = (value: string) => parseDay(value) ?? expect.unreachable(value);
const TODAY = day("2026-12-09");
const NOW = Date.parse("2026-12-09T10:00:00Z");

const card = (id: number): Card => ({
  id: id as CardId,
  scene: "店で頼む",
  ja: `文 ${id}`,
  en: `Sentence ${id}.`,
  createdAt: id,
  alt: null,
  grammar: null,
  phrase: null,
  origin: null,
});
const state = (fields: Partial<ReviewState> & Pick<ReviewState, "box" | "due">): ReviewState => ({
  reviewedOn: day("2026-12-01"),
  reviewedAt: 0,
  introducedOn: day("2026-12-01"),
  ...fields,
});

/** 毎日「言えた」と答えたときに、次に出る日を順に並べる。 */
function scheduleOfSaying(times: number): Day[] {
  const dues: Day[] = [];
  let current: ReviewState | null = null;
  let on = TODAY;
  for (let i = 0; i < times; i++) {
    current = review(current, "said", on, NOW) ?? expect.unreachable();
    dues.push(current.due);
    on = current.due;
  }
  return dues;
}

describe("review", () => {
  test("言えるたびに 1、2、4、8、16 日と間が延び、5 の箱からは 16 日ごと", () => {
    expect(scheduleOfSaying(6)).toEqual([
      "2026-12-10",
      "2026-12-12",
      "2026-12-16",
      "2026-12-24",
      "2027-01-09",
      "2027-01-25",
    ]);
  });

  test("新しいカードは、言えたら 2 の箱に入って明日出る", () => {
    expect(review(null, "said", TODAY, NOW)).toEqual({
      box: 2,
      due: "2026-12-10",
      reviewedOn: TODAY,
      reviewedAt: NOW,
      introducedOn: TODAY,
    });
  });

  test("もう一度は 1 の箱に戻して今日のうちにまた出し、そのあと言えたら明日出る", () => {
    const high = state({ box: 4, due: TODAY });
    const again = review(high, "again", TODAY, NOW) ?? expect.unreachable();
    expect(again).toMatchObject({ box: 1, due: TODAY, introducedOn: "2026-12-01" });
    expect(review(again, "said", TODAY, NOW + 1)).toMatchObject({ box: 2, due: "2026-12-10" });
  });

  test("今日もう言えたカードと、まだ先のカードは変えない。2 度押しても 1 箱しか進まない", () => {
    const said = review(null, "said", TODAY, NOW) ?? expect.unreachable();
    expect(review(said, "said", TODAY, NOW + 1)).toBeNull();
    expect(review(said, "again", TODAY, NOW + 1)).toBeNull();
  });

  test("出す日を過ぎたカードも答えられる", () => {
    expect(review(state({ box: 3, due: day("2026-12-01") }), "said", TODAY, NOW)).toMatchObject({ box: 4, due: "2026-12-13" });
  });
});

describe("todayQueue", () => {
  const ids = (cards: readonly CardWithState[], limit?: number) => todayQueue(cards, TODAY, limit).queue.map(({ id }) => id);

  test("出す日の来たカードを先に、日の古い順、箱の低い順で並べ、そのあとに新しいカードを作った順に並べる", () => {
    const cards: CardWithState[] = [
      { card: card(1), state: null },
      { card: card(2), state: state({ box: 3, due: TODAY }) },
      { card: card(3), state: state({ box: 2, due: TODAY }) },
      { card: card(4), state: state({ box: 5, due: day("2026-12-05") }) },
      { card: card(5), state: state({ box: 2, due: day("2026-12-10") }) },
      { card: card(6), state: null },
    ];
    expect(ids(cards)).toEqual([4, 3, 2, 1, 6]);
  });

  test("新しいカードは、今日初めて答えたカードと合わせて 1 日の上限まで", () => {
    const fresh = [1, 2, 3, 4, 5].map((id) => ({ card: card(id), state: null }));
    const introducedToday = { card: card(9), state: state({ box: 2, due: day("2026-12-10"), reviewedOn: TODAY, introducedOn: TODAY }) };
    expect(ids(fresh, 3)).toEqual([1, 2, 3]);
    expect(ids([...fresh, introducedToday], 3)).toEqual([1, 2]);
    expect(todayQueue([...fresh, introducedToday], TODAY, 3)).toMatchObject({ cleared: 1, unseen: 5 });
  });

  test("今日もう一度にしたカードは、ほかのカードのあとに、答えた順で出る", () => {
    const againLater = { card: card(1), state: state({ box: 1, due: TODAY, reviewedOn: TODAY, reviewedAt: NOW + 5, introducedOn: TODAY }) };
    const againFirst = { card: card(2), state: state({ box: 1, due: TODAY, reviewedOn: TODAY, reviewedAt: NOW, introducedOn: TODAY }) };
    const due = { card: card(3), state: state({ box: 2, due: TODAY }) };
    const fresh = { card: card(4), state: null };
    expect(ids([againLater, againFirst, due, fresh])).toEqual([3, 4, 2, 1]);
  });

  test("今日言えたカードは残りから外れ、言えた数に入る。カードがなければ空", () => {
    const said = review(null, "said", TODAY, NOW) ?? expect.unreachable();
    expect(todayQueue([{ card: card(1), state: said }, { card: card(2), state: null }], TODAY)).toEqual({
      queue: [card(2)],
      cleared: 1,
      unseen: 1,
      replaceable: 1,
    });
    expect(todayQueue([], TODAY)).toEqual({ queue: [], cleared: 0, unseen: 0, replaceable: 0 });
  });

  test("新しいカードは、録音の間違いから作ったものを先に、作った順に出す。1 日の上限は同じ", () => {
    const fromRecording = (id: number): Card => ({ ...card(id), origin: { recordingId: 1 as RecordingId, said: "I go", why: "過去のこと" } });
    const cards: CardWithState[] = [
      { card: card(1), state: null },
      { card: card(2), state: null },
      { card: fromRecording(4), state: null },
      { card: card(3), state: state({ box: 2, due: TODAY }) },
      { card: fromRecording(5), state: null },
    ];
    expect(ids(cards)).toEqual([3, 4, 5, 1, 2]);
    expect(ids(cards, 3)).toEqual([3, 4, 5, 1]);
    expect(ids(cards, 1)).toEqual([3, 4]);
  });

  test("作り直すときに捨てるカードには、録音の間違いから作ったカードを数えない", () => {
    const fromRecording: Card = { ...card(3), origin: { recordingId: 1 as RecordingId, said: "I go", why: "過去のこと" } };
    const cards: CardWithState[] = [
      { card: card(1), state: null },
      { card: card(2), state: state({ box: 2, due: TODAY }) },
      { card: fromRecording, state: null },
    ];
    expect(todayQueue(cards, TODAY)).toMatchObject({ unseen: 2, replaceable: 1 });
  });

  test("答えを 1 つずつ返すと、残りが減って言えた数が増える", () => {
    let cards: CardWithState[] = [1, 2, 3].map((id) => ({ card: card(id), state: null }));
    const answer = (id: number, result: "said" | "again", at: number) => {
      cards = cards.map((entry) =>
        entry.card.id === id ? { card: entry.card, state: review(entry.state, result, TODAY, at) ?? entry.state } : entry,
      );
      return todayQueue(cards, TODAY);
    };
    expect(answer(1, "again", NOW)).toMatchObject({ queue: [card(2), card(3), card(1)], cleared: 0 });
    expect(answer(2, "said", NOW + 1)).toMatchObject({ queue: [card(3), card(1)], cleared: 1 });
    expect(answer(1, "said", NOW + 2)).toMatchObject({ queue: [card(3)], cleared: 2 });
  });
});

describe("englishKey", () => {
  test("大文字と小文字、空白、文末の記号、引用符の形が違うだけの英文は同じ鍵", () => {
    const key = englishKey("I'm about two days behind schedule.");
    for (const same of ["i'm about two  days behind schedule", "I’m about two days behind schedule!", "  I'm about two days behind schedule ?"]) {
      expect(englishKey(same)).toBe(key);
    }
    expect(englishKey("I'm about three days behind schedule.")).not.toBe(key);
  });
});

describe("sessionMinutes", () => {
  test("分に丸める。1 枚でも答えていれば 1 分以上", () => {
    expect(sessionMinutes(150_000, 3)).toBe(3);
    expect(sessionMinutes(20_000, 1)).toBe(1);
    expect(sessionMinutes(20_000, 0)).toBe(0);
    expect(sessionMinutes(100_000, 0)).toBe(2);
  });

  test("1 回の記録の上限を超えない", () => {
    expect(sessionMinutes(1000 * 60_000, 5)).toBe(600);
  });
});
