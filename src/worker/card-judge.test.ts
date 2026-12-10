import { describe, expect, test } from "vitest";
import type { CheckedCard } from "../domain/card-checks.ts";
import type { CardId } from "../domain/cards.ts";
import { type JudgeItem, judgeRequest, parseJudgments } from "./card-judge.ts";
import { JobFailure } from "./job-failure.ts";

const card = (en: string, fields: Partial<CheckedCard> = {}): CheckedCard => ({
  cardId: 1 as CardId,
  shownMs: 0,
  flippedMs: 3000,
  answeredMs: 3500,
  result: "said",
  ja: "昨日、公園に行きました。",
  en,
  alt: null,
  grammar: "past",
  ...fields,
});

const ITEMS: JudgeItem[] = [
  { card: card("I went to the park yesterday.", { alt: "Yesterday I went to the park." }), said: "I go to the park yesterday" },
  { card: card("Can I pay by card?", { ja: "カードで払えますか。", grammar: null }), said: "can I pay with card" },
];

const answer = (...cards: unknown[]) => JSON.stringify({ cards });

function failureOf(run: () => unknown): JobFailure {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(JobFailure);
    return error as JobFailure;
  }
  throw new Error("It didn't fail");
}

describe("judgeRequest", () => {
  test("カードごとに、日本語・見本・別の言い方・文法・言った英語を、番号を付けて渡す", () => {
    expect(JSON.parse(judgeRequest(ITEMS).user)).toEqual({
      cards: [
        {
          index: 0,
          japanese: "昨日、公園に行きました。",
          model: "I went to the park yesterday.",
          alternative: "Yesterday I went to the park.",
          grammar: "simple past, including was and were",
          said: "I go to the park yesterday",
        },
        { index: 1, japanese: "カードで払えますか。", model: "Can I pay by card?", alternative: "", grammar: "", said: "can I pay with card" },
      ],
    });
  });

  test("判定と間違いの種類は、決まった選びの中から答えるよう頼む", () => {
    const { schema } = judgeRequest(ITEMS);
    const item = (schema as { properties: { cards: { items: { required: string[]; properties: Record<string, { enum?: string[] }> } } } })
      .properties.cards.items;
    expect(item.required).toEqual(["index", "verdict", "corrected", "reason", "category"]);
    expect(item.properties.verdict?.enum).toEqual(["ok", "grammar-mistake", "meaning-off", "not-said"]);
    expect(item.properties.category?.enum).toContain("tense");
    expect(item.properties.category?.enum).toContain("none");
  });
});

describe("parseJudgments", () => {
  test("番号の順にかかわらず、渡したカードと同じ順の判定にする。言った英語は、渡したものを使う", () => {
    const text = answer(
      { index: 1, verdict: "ok", corrected: "", reason: "", category: "none" },
      { index: 0, verdict: "grammar-mistake", corrected: "I went to the park yesterday", reason: "昨日のことなので過去形にする。", category: "tense" },
    );
    expect(parseJudgments(text, ITEMS)).toEqual([
      {
        verdict: "grammar-mistake",
        said: "I go to the park yesterday",
        corrected: "I went to the park yesterday",
        reason: "昨日のことなので過去形にする。",
        category: "tense",
      },
      { verdict: "ok", said: "can I pay with card" },
    ]);
  });

  test("直した英文が使えなければ見本の英語、わけが使えなければ null、種類が分からなければ other", () => {
    const text = answer(
      { index: 0, verdict: "grammar-mistake", corrected: "", reason: "wrong tense", category: "none" },
      { index: 1, verdict: "meaning-off", corrected: "カードで払えますか", reason: "", category: "tense" },
    );
    expect(parseJudgments(text, ITEMS)).toEqual([
      { verdict: "grammar-mistake", said: "I go to the park yesterday", corrected: "I went to the park yesterday.", reason: null, category: "other" },
      { verdict: "meaning-off", said: "can I pay with card", corrected: "Can I pay by card?", reason: null },
    ]);
  });

  test("同じ番号に 2 つ答えたら、前の答えを使う", () => {
    const ok = { index: 0, verdict: "ok", corrected: "", reason: "", category: "none" };
    const text = answer(ok, { ...ok, verdict: "not-said" }, { ...ok, index: 1 });
    expect(parseJudgments(text, ITEMS).map(({ verdict }) => verdict)).toEqual(["ok", "ok"]);
  });

  test("JSON でない、cards がない、カードの答えが足りない、知らない判定は badOutput", () => {
    const ok = { index: 0, verdict: "ok", corrected: "", reason: "", category: "none" };
    for (const text of ["not json", JSON.stringify({ verdicts: [] }), answer(ok), answer(ok, { ...ok, index: 1, verdict: "fine" })]) {
      expect(failureOf(() => parseJudgments(text, ITEMS)).reason, text).toBe("badOutput");
    }
  });
});
