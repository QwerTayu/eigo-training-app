import { describe, expect, test } from "vitest";
import type { CardCheckId, CardCheckSummary, CardVerdict, CheckedCard } from "../domain/card-checks.ts";
import type { Card, CardId, CardSession } from "../domain/cards.ts";
import { type Day, parseDay } from "../domain/day.ts";
import type { JobId, JobOf } from "../domain/jobs.ts";
import {
  afterAnswer,
  batchText,
  checkInHash,
  checkLinkState,
  checkNotice,
  checkSummaryText,
  levelChangeText,
  screenOf,
} from "./card-screen.ts";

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

const empty: CardSession = {
  today: parseDay("2026-12-09") ?? expect.unreachable(),
  queue: [],
  cleared: 0,
  unseen: 0,
  replaceable: 0,
  cardCount: 0,
  job: null,
  logTo: "ja-to-en",
  check: null,
};

type Job = JobOf<"generateCards">;

const job = (fields: Partial<Job>): Job =>
  ({
    id: 7 as JobId,
    kind: "generateCards",
    provider: "claude",
    input: { scenes: ["店で頼む"], count: 10 },
    attempts: 1,
    createdAt: 0,
    status: "running",
    startedAt: 1,
    finishedAt: null,
    result: null,
    error: null,
    ...fields,
  }) as Job;

describe("screenOf", () => {
  test("残りがあれば先頭のカードと、言えた数と全部の数を出す。文を作っている間も同じ", () => {
    const session = { ...empty, queue: [card(3), card(4)], cleared: 5, cardCount: 7, job: job({ status: "running" }) };
    expect(screenOf(session)).toEqual({ kind: "card", card: card(3), cleared: 5, total: 7 });
  });

  test("残りがなく、仕事が並んでいるか動いていれば、文を作っている", () => {
    for (const status of ["queued", "running"] as const) {
      expect(screenOf({ ...empty, job: job({ status }) }).kind).toBe("generating");
    }
  });

  test("残りがなく、いちばん新しい仕事が失敗していれば、そのわけを出す", () => {
    const error = { reason: "badOutput", detail: "The answer was not JSON" } as const;
    expect(screenOf({ ...empty, cardCount: 4, job: job({ status: "failed", finishedAt: 2, error }) })).toEqual({ kind: "failed", error });
  });

  test("カードが 1 枚もなければ空。あって残りがなければ今日は終わりで、新しいカードが少なければ文を足せる", () => {
    const done = job({ status: "done", finishedAt: 2, result: { added: 10, skipped: 0 } });
    expect(screenOf({ ...empty, job: done }).kind).toBe("empty");
    expect(screenOf({ ...empty, cardCount: 30, cleared: 10, unseen: 12, job: done })).toEqual({
      kind: "done",
      cleared: 10,
      unseen: 12,
      canAdd: false,
    });
    expect(screenOf({ ...empty, cardCount: 30, cleared: 10, unseen: 3 })).toMatchObject({ kind: "done", canAdd: true });
  });
});

describe("afterAnswer", () => {
  const session = { ...empty, queue: [card(1), card(2), card(3)], cleared: 2, cardCount: 5 };

  test("言えたカードは外して言えた数を増やし、もう一度のカードは後ろに回す", () => {
    expect(afterAnswer(session, card(1).id, "said")).toMatchObject({ queue: [card(2), card(3)], cleared: 3 });
    expect(afterAnswer(session, card(1).id, "again")).toMatchObject({ queue: [card(2), card(3), card(1)], cleared: 2 });
  });

  test("残りにないカードへの答えは、何も変えない", () => {
    expect(afterAnswer(session, 99 as CardId, "said")).toBe(session);
  });
});

describe("batchText と levelChangeText", () => {
  const input = {
    scenes: ["店で頼む"],
    count: 10,
    level: "normal",
    grammar: ["past", "present"],
    levelChange: null,
    fromMistakes: false,
  } as const;

  test("作る文の難しさと文法を出す", () => {
    expect(batchText(input)).toBe("ふつう（B1）で、「過去形」と「現在形」を練習する文を 10 組作る。");
  });

  test("録音の間違いが多いので選んだ文法は、そう書く", () => {
    expect(batchText({ ...input, fromMistakes: true })).toBe("ふつう（B1）で、録音で間違いの多い「過去形」と、「現在形」を練習する文を 10 組作る。");
  });

  test("言えなかった言い回しを混ぜてもらうなら、その数を書く", () => {
    expect(batchText({ ...input, missed: ["push back", "by card"] })).toBe(
      "ふつう（B1）で、「過去形」と「現在形」を練習する文を 10 組作る。最近言えなかった言い回し 2 つも、場面に合えば使う。",
    );
    expect(batchText({ ...input, missed: [] })).toBe("ふつう（B1）で、「過去形」と「現在形」を練習する文を 10 組作る。");
  });

  test("難しさを変えたときだけ、変えたわけと新しい難しさを知らせる", () => {
    expect(levelChangeText(input)).toBeNull();
    expect(levelChangeText({ ...input, levelChange: "harder" })).toBe("言えたが 8 割以上だったので、難しさを「ふつう」に上げた");
    expect(levelChangeText({ ...input, level: "easy", levelChange: "easier" })).toBe(
      "もう一度が 4 割以上だったので、難しさを「やさしい」に下げた",
    );
  });
});

describe("カードの確かめ", () => {
  const summary = (fields: Partial<CardCheckSummary>): CardCheckSummary => ({
    id: 3 as CardCheckId,
    day: "2026-12-10" as Day,
    stage: "done",
    cards: 4,
    returned: 0,
    ...fields,
  });

  test("#cards/check/<番号> だけを、確かめの結果の画面にする", () => {
    expect(checkInHash("#cards/check/12")).toBe(12);
    for (const hash of ["#cards", "#cards/check/", "#cards/check/1x", "#cards/settings", "#recording/12"]) expect(checkInHash(hash)).toBeNull();
  });

  test("リンクには、確かめている間・できなかった・戻した数を添え、戻したカードがなければ何も添えない", () => {
    expect(checkLinkState(summary({ stage: "transcribing", returned: null }))).toBe("確かめている");
    expect(checkLinkState(summary({ stage: "judging", returned: null }))).toBe("確かめている");
    expect(checkLinkState(summary({ stage: "judgeFailed", returned: null }))).toBe("できなかった");
    expect(checkLinkState(summary({ returned: 2 }))).toBe("2 枚を戻した");
    expect(checkLinkState(summary({ returned: 0 }))).toBeNull();
  });

  test("済んだら戻した数を知らせ、できなかったらそう知らせる", () => {
    expect(checkNotice(summary({ returned: 1 }))).toBe("前回の確かめが済んだ。1 枚を、もう一度に戻した");
    expect(checkNotice(summary({ returned: 0 }))).toBe("前回の確かめが済んだ。戻したカードはない");
    expect(checkNotice(summary({ stage: "transcribeFailed", returned: null }))).toBe("前回の確かめができなかった");
  });

  test("結果の一言は、言えたにしたカードの数と、戻した数から作る", () => {
    const card = (result: "said" | "again"): CheckedCard => ({
      cardId: 1 as CardId,
      shownMs: 0,
      flippedMs: 1000,
      answeredMs: 1500,
      result,
      ja: "あ",
      en: "A.",
      alt: null,
      grammar: null,
    });
    const ok: CardVerdict = { verdict: "ok", said: "A", returned: false };
    const back: CardVerdict = { verdict: "meaning-off", said: "B", corrected: "A.", reason: null, returned: true };
    expect(checkSummaryText([card("said"), card("said"), card("again")], [back, ok, ok])).toBe(
      "言えたにした 2 枚のうち 1 枚に直すところがあったので、もう一度に戻した。",
    );
    expect(checkSummaryText([card("said"), card("again")], [ok, ok])).toBe("言えたにした 1 枚に、戻すカードはなかった。");
    expect(checkSummaryText([card("again")], [ok])).toBe("どのカードも、もう一度にしていた。");
  });
});
