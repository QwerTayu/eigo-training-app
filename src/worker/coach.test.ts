import { describe, expect, test } from "vitest";
import { correctionRequest, parseFeedback } from "./coach.ts";
import { JobFailure } from "./job-failure.ts";

/** LLM が答える形の間違い。 */
const ANSWERED = {
  said: "I go to the park",
  better: "I went to the park",
  why: "過去のことなので過去形にする。",
  category: "tense",
  grammar: "past",
  sentence: "I went to the park last weekend.",
  sentenceJa: "先週末、公園に行きました。",
};
/** その間違いを、添削に直したもの。 */
const MISTAKE = {
  said: "I go to the park",
  better: "I went to the park",
  why: "過去のことなので過去形にする。",
  category: "tense",
  grammar: "past",
  sentence: { en: "I went to the park last weekend.", ja: "先週末、公園に行きました。" },
};
const PHRASE = { en: "It was a nice change of pace.", ja: "気分転換になった、という意味。" };
const ANSWER = { rewrite: "I went to the park last weekend.", mistakes: [ANSWERED], phrases: [PHRASE] };
const FEEDBACK = { rewrite: ANSWER.rewrite, mistakes: [MISTAKE], phrases: [PHRASE] };

function failureOf(run: () => unknown): JobFailure {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(JobFailure);
    return error as JobFailure;
  }
  throw new Error("It didn't fail");
}

const mistakeOf = (fields: Record<string, unknown>) =>
  parseFeedback(JSON.stringify({ ...ANSWER, mistakes: [{ ...ANSWERED, ...fields }] })).mistakes[0];

describe("correctionRequest", () => {
  test("お題と文字にしたものと固有名詞を渡し、言い直し・間違い・表現の形で答えるよう頼む", () => {
    const request = correctionRequest("週末の話", "I go to the park", ["Example Kit"]);
    expect(JSON.parse(request.user)).toEqual({ topic: "週末の話", transcript: "I go to the park", names: ["Example Kit"] });
    expect(request.system).toContain("names");
    expect(request.schema).toMatchObject({ required: ["rewrite", "mistakes", "phrases"], additionalProperties: false });
  });

  test("間違いごとに、種類・文法・カードにする文と日本語を、決まった選びの中から答えるよう頼む", () => {
    const { schema } = correctionRequest("週末の話", "I go to the park", []);
    const item = (schema as { properties: { mistakes: { items: { required: string[]; properties: Record<string, { enum?: string[] }> } } } })
      .properties.mistakes.items;
    expect(item.required).toEqual(["said", "better", "why", "category", "grammar", "sentence", "sentenceJa"]);
    expect(item.properties.category?.enum).toEqual(["tense", "article", "preposition", "word-order", "agreement", "word-choice", "other"]);
    expect(item.properties.grammar?.enum).toContain("past");
    expect(item.properties.grammar?.enum).toContain("none");
  });
});

describe("絵を説明する録音の添削", () => {
  const image = { mediaType: "image/jpeg" as const, base64: "AAAA" };

  test("絵を付けて頼むと、絵を見せ、言わなかったものも答えるよう頼む。絵がなければ頼まない", () => {
    const request = correctionRequest("a small cafe", "There is two people", [], image);
    expect(request.image).toEqual(image);
    expect(request.system).toContain("missed: one to three");
    expect(request.schema).toMatchObject({ required: ["rewrite", "mistakes", "phrases", "missed"] });
    const plain = correctionRequest("週末の話", "I go to the park", []);
    expect(plain.image).toBeUndefined();
    expect(plain.system).not.toContain("missed");
  });

  test("言わなかったものを読み、形の違うものは落とす。missed のない答えには付けない", () => {
    const answer = { rewrite: "There are two people.", mistakes: [], phrases: [] };
    const missed = [{ en: "a man walking a dog", ja: "犬の散歩をしている男の人" }, { en: "", ja: "空" }, { en: "奥に", ja: "in the back" }];
    expect(parseFeedback(JSON.stringify({ ...answer, missed })).missed).toEqual([{ en: "a man walking a dog", ja: "犬の散歩をしている男の人" }]);
    expect(parseFeedback(JSON.stringify(answer))).not.toHaveProperty("missed");
    const many = Array.from({ length: 5 }, (_, i) => ({ en: `thing ${i}`, ja: `もの ${i}` }));
    expect(parseFeedback(JSON.stringify({ ...answer, missed: many })).missed).toHaveLength(3);
  });
});

describe("同じ絵の 2 回目の添削", () => {
  const image = { mediaType: "image/jpeg" as const, base64: "AAAA" };
  const earlier = [
    { en: "a man walking a dog", ja: "犬の散歩をしている男の人" },
    { en: "next to the window", ja: "窓のそばに" },
  ];

  test("前に言わなかったものの英語を渡し、今回言えたかを答えるよう頼む。前の一覧がなければ頼まない", () => {
    const request = correctionRequest("a park", "A man walks a dog.", [], image, earlier);
    expect(JSON.parse(request.user).earlierMissed).toEqual([{ en: "a man walking a dog" }, { en: "next to the window" }]);
    expect(request.system).toContain("earlierMissed");
    expect(request.schema).toMatchObject({ required: ["rewrite", "mistakes", "phrases", "missed", "recalled"] });
    expect(correctionRequest("a park", "x", [], image).schema).toMatchObject({ required: ["rewrite", "mistakes", "phrases", "missed"] });
  });

  test("答えを前の順に並べて日本語を付け、答えにないものと形の違うものは落とす", () => {
    const answer = { rewrite: "A man is walking a dog.", mistakes: [], phrases: [], missed: [] };
    const recalled = [{ en: "next to the window", mentioned: false }, { en: "a man walking a dog", mentioned: true }, { en: "x", mentioned: "yes" }];
    expect(parseFeedback(JSON.stringify({ ...answer, recalled }), earlier).recalled).toEqual([
      { ...earlier[0], mentioned: true },
      { ...earlier[1], mentioned: false },
    ]);
    expect(parseFeedback(JSON.stringify(answer), earlier)).not.toHaveProperty("recalled");
  });
});

describe("parseFeedback", () => {
  test("答えを添削に直す。前後の空白は落とし、カードにする文は英文と日本語の組にする", () => {
    const padded = { ...ANSWER, rewrite: `  ${ANSWER.rewrite} ` };
    expect(parseFeedback(JSON.stringify(padded))).toEqual(FEEDBACK);
  });

  test("空の文、英語の欄の日本語、日本語の欄の英語の間違いと表現は落とす。間違いの数は残ったものの数", () => {
    const answer = {
      ...ANSWER,
      mistakes: [
        ANSWERED,
        { ...ANSWERED, said: "" },
        { ...ANSWERED, better: "公園に行った" },
        { ...ANSWERED, why: "Use the past tense." },
        "I go",
      ],
      phrases: [PHRASE, { en: "", ja: "空" }, { en: "Nice.", ja: "nice" }],
    };
    expect(parseFeedback(JSON.stringify(answer))).toEqual(FEEDBACK);
  });

  test("文法が none か、知らない文法なら null。知らない種類は other", () => {
    expect(mistakeOf({ grammar: "none" })?.grammar).toBeNull();
    expect(mistakeOf({ grammar: "articles" })?.grammar).toBeNull();
    expect(mistakeOf({ category: "spelling" })?.category).toBe("other");
    expect(mistakeOf({ category: undefined, grammar: undefined })).toMatchObject({ category: "other", grammar: null });
  });

  test("カードにする文が空・長すぎる・言語が入れ替わっていれば、文だけを null にして、間違いは残す", () => {
    const long = Array.from({ length: 19 }, () => "word").join(" ");
    for (const fields of [
      { sentence: "" },
      { sentenceJa: "" },
      { sentence: long },
      { sentence: "公園に行きました。" },
      { sentenceJa: "I went to the park." },
      { sentence: undefined, sentenceJa: undefined },
    ]) {
      expect(mistakeOf(fields), JSON.stringify(fields)).toEqual({ ...MISTAKE, sentence: null });
    }
  });

  test("間違いがなければ、空の一覧", () => {
    expect(parseFeedback(JSON.stringify({ ...ANSWER, mistakes: [] })).mistakes).toEqual([]);
  });

  test("JSON でない答え、一覧のない答え、使える言い直しのない答えは badOutput", () => {
    for (const text of [
      "Sure, here is my feedback.",
      JSON.stringify({ rewrite: "Fine.", mistakes: [] }),
      JSON.stringify({ ...ANSWER, rewrite: " " }),
      JSON.stringify({ ...ANSWER, rewrite: "公園に行った。" }),
      JSON.stringify([ANSWER]),
    ]) {
      expect(failureOf(() => parseFeedback(text)).reason, text).toBe("badOutput");
    }
  });
});
