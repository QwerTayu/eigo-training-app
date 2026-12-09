import { describe, expect, test } from "vitest";
import { correctionRequest, parseFeedback } from "./coach.ts";
import { JobFailure } from "./job-failure.ts";

const MISTAKE = { said: "I go to the park", better: "I went to the park", why: "過去のことなので過去形にする。" };
const PHRASE = { en: "It was a nice change of pace.", ja: "気分転換になった、という意味。" };
const ANSWER = { rewrite: "I went to the park last weekend.", mistakes: [MISTAKE], phrases: [PHRASE] };

function failureOf(run: () => unknown): JobFailure {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(JobFailure);
    return error as JobFailure;
  }
  throw new Error("It didn't fail");
}

describe("correctionRequest", () => {
  test("お題と文字にしたものを渡し、言い直し・間違い・表現の形で答えるよう頼む", () => {
    const request = correctionRequest("週末の話", "I go to the park");
    expect(JSON.parse(request.user)).toEqual({ topic: "週末の話", transcript: "I go to the park" });
    expect(request.schema).toMatchObject({ required: ["rewrite", "mistakes", "phrases"], additionalProperties: false });
  });
});

describe("parseFeedback", () => {
  test("答えを添削に直す。前後の空白は落とす", () => {
    const padded = { ...ANSWER, rewrite: `  ${ANSWER.rewrite} ` };
    expect(parseFeedback(JSON.stringify(padded))).toEqual(ANSWER);
  });

  test("空の文、英語の欄の日本語、日本語の欄の英語の間違いと表現は落とす。間違いの数は残ったものの数", () => {
    const answer = {
      ...ANSWER,
      mistakes: [
        MISTAKE,
        { ...MISTAKE, said: "" },
        { ...MISTAKE, better: "公園に行った" },
        { ...MISTAKE, why: "Use the past tense." },
        "I go",
      ],
      phrases: [PHRASE, { en: "", ja: "空" }, { en: "Nice.", ja: "nice" }],
    };
    expect(parseFeedback(JSON.stringify(answer))).toEqual(ANSWER);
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
