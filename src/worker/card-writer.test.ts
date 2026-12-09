import { describe, expect, test } from "vitest";
import type { GenerateCardsInput } from "../domain/cards.ts";
import { cardRequest, parseCardDrafts } from "./card-writer.ts";
import { JobFailure } from "./job-failure.ts";

const INPUT: GenerateCardsInput = { scenes: ["店で頼む", "上司に相談する"], count: 3 };
const ORDER = { scene: "店で頼む", ja: "これを 2 つください。", en: "Can I get two of these?" };
const ASK = { scene: "上司に相談する", ja: "少し相談してもいいですか。", en: "Do you have a minute to talk?" };

const answer = (cards: unknown) => JSON.stringify({ cards });

function failureOf(run: () => unknown): JobFailure {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(JobFailure);
    return error as JobFailure;
  }
  return expect.unreachable("it should fail");
}

describe("cardRequest", () => {
  test("頼む数・場面・避ける英文を渡し、場面は渡した名前だけに縛る", () => {
    const request = cardRequest(INPUT, ["Thanks for waiting."]);
    expect(request.user).toContain("Write 3 cards.");
    expect(request.user).toContain(JSON.stringify({ scenes: INPUT.scenes, avoid: ["Thanks for waiting."] }));
    expect(request.schema).toMatchObject({
      required: ["cards"],
      properties: { cards: { items: { properties: { scene: { enum: INPUT.scenes } }, required: ["scene", "ja", "en"] } } },
    });
  });
});

describe("parseCardDrafts", () => {
  test("正しい答えは、そのままカードになる。前後の空白は落とす", () => {
    expect(parseCardDrafts(answer([ORDER, { ...ASK, en: "  Do you have a minute to talk? " }]), INPUT)).toEqual([ORDER, ASK]);
  });

  test("JSON でない答え、cards の一覧がない答えは badOutput で失敗にする", () => {
    for (const text of ["", "Sure! Here are your cards:", '{"cards":[', "[]", '{"items":[]}', '{"cards":{}}', "null"]) {
      expect(failureOf(() => parseCardDrafts(text, INPUT)).reason, text).toBe("badOutput");
    }
  });

  test("形の違うカードは落とし、残りを使う。1 枚も残らなければ badOutput", () => {
    const wrong = [
      "not a card",
      { ...ORDER, scene: "空港で" },
      { ...ORDER, ja: "" },
      { ...ORDER, en: 42 },
      { scene: ORDER.scene, ja: ORDER.ja },
      { ...ORDER, ja: ORDER.en, en: ORDER.ja },
      { ...ORDER, en: "x".repeat(161) },
    ];
    expect(parseCardDrafts(answer([...wrong, ASK]), INPUT)).toEqual([ASK]);
    expect(failureOf(() => parseCardDrafts(answer(wrong), INPUT)).reason).toBe("badOutput");
    expect(failureOf(() => parseCardDrafts(answer([]), INPUT)).reason).toBe("badOutput");
  });

  test("同じ英文の 2 枚目は落とす。大文字と小文字や文末の記号だけの違いも同じと見る", () => {
    const again = { ...ORDER, ja: "これを 2 つお願いします。", en: "can I get two of these" };
    expect(parseCardDrafts(answer([ORDER, again, ASK]), INPUT)).toEqual([ORDER, ASK]);
  });

  test("頼んだ数より多ければ、前から頼んだ数だけ使う", () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ ...ORDER, en: `Can I get ${i + 2} of these?` }));
    expect(parseCardDrafts(answer(many), INPUT).map(({ en }) => en)).toEqual([
      "Can I get 2 of these?",
      "Can I get 3 of these?",
      "Can I get 4 of these?",
    ]);
  });
});
