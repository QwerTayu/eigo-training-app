import { describe, expect, test } from "vitest";
import type { CardDraft, GenerateCardsInput } from "../domain/cards.ts";
import { cardRequest, parseCardDrafts } from "./card-writer.ts";
import { JobFailure } from "./job-failure.ts";

const INPUT: GenerateCardsInput = {
  scenes: ["店で頼む", "上司に相談する"],
  count: 3,
  level: "easy",
  grammar: ["modal", "present"],
  levelChange: null,
  fromMistakes: false,
};

/** LLM が返すカード 1 枚。 */
const ORDER = {
  scene: "店で頼む",
  grammar: "modal",
  ja: "これを 2 つください。",
  en: "Can I get two of these?",
  alt: "I'd like two of these, please.",
  rule: "頼むときは Can I get 〜? が使いやすい",
  phrase: "",
  phraseJa: "",
};
const ASK = {
  scene: "上司に相談する",
  grammar: "present",
  ja: "締め切りを延ばしたいです。",
  en: "I want to push the deadline back.",
  alt: "Can we move the deadline?",
  rule: "今の気持ちなので現在形の want を使う",
  phrase: "push back",
  phraseJa: "後ろにずらす",
};

/** 上の 2 枚から作るカード。 */
const ORDER_DRAFT: CardDraft = {
  scene: ORDER.scene,
  ja: ORDER.ja,
  en: ORDER.en,
  alt: ORDER.alt,
  grammar: { id: "modal", rule: ORDER.rule },
  phrase: null,
  origin: null,
};
const ASK_DRAFT: CardDraft = {
  scene: ASK.scene,
  ja: ASK.ja,
  en: ASK.en,
  alt: ASK.alt,
  grammar: { id: "present", rule: ASK.rule },
  phrase: { en: "push back", ja: "後ろにずらす" },
  origin: null,
};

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
  test("頼む数・難しさ・文法・場面・避ける英文を渡し、場面と文法は渡したものだけに縛る", () => {
    const request = cardRequest(INPUT, ["Thanks for waiting."]);
    expect(request.user).toContain("Write 3 cards.");
    expect(request.user).toContain("CEFR A2");
    expect(request.user).toContain("about 4 to 8 words");
    expect(request.user).toMatch(/- modal: .*\n- present: /);
    expect(request.user).toContain(JSON.stringify({ scenes: INPUT.scenes, avoid: ["Thanks for waiting."] }));
    expect(request.schema).toMatchObject({
      required: ["cards"],
      properties: {
        cards: {
          items: {
            properties: { scene: { enum: INPUT.scenes }, grammar: { enum: INPUT.grammar } },
            required: ["scene", "grammar", "ja", "en", "alt", "rule", "phrase", "phraseJa"],
          },
        },
      },
    });
  });

  test("最近言えなかった言い回しがあれば reuse として渡し、新しい文で使うよう頼む。なければ何も足さない", () => {
    const reuse = cardRequest({ ...INPUT, missed: ["push back", "by card"] }, []).user;
    expect(reuse).toContain(JSON.stringify({ scenes: INPUT.scenes, avoid: [], reuse: ["push back", "by card"] }));
    expect(reuse).toContain('could not come up with the words and phrases in "reuse"');
    for (const input of [{ ...INPUT, missed: [] }, INPUT]) {
      const user = cardRequest(input, []).user;
      expect(user).toContain(JSON.stringify({ scenes: INPUT.scenes, avoid: [] }));
      expect(user).not.toContain("reuse");
    }
  });

  test("難しさごとに、目安の語数を変える", () => {
    expect(cardRequest({ ...INPUT, level: "normal" }, []).user).toContain("CEFR B1. Write each English sentence in about 6 to 12 words");
    expect(cardRequest({ ...INPUT, level: "hard" }, []).user).toContain("CEFR B2. Write each English sentence in about 8 to 16 words");
  });
});

describe("parseCardDrafts", () => {
  test("正しい答えは、裏の欄ごとカードになる。前後の空白は落とす", () => {
    expect(parseCardDrafts(answer([ORDER, { ...ASK, en: "  I want to push the deadline back. " }]), INPUT)).toEqual([
      ORDER_DRAFT,
      ASK_DRAFT,
    ]);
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
    expect(parseCardDrafts(answer([...wrong, ASK]), INPUT)).toEqual([ASK_DRAFT]);
    expect(failureOf(() => parseCardDrafts(answer(wrong), INPUT)).reason).toBe("badOutput");
    expect(failureOf(() => parseCardDrafts(answer([]), INPUT)).reason).toBe("badOutput");
  });

  test("難しさの目安より 3 語以上長い英文は落とす。ほかの言い方が長ければ、その欄だけ空にする", () => {
    const long = { ...ORDER, en: "Could I get two of these in a bag for my friend?" };
    expect(parseCardDrafts(answer([long, ASK]), INPUT)).toEqual([ASK_DRAFT]);
    expect(parseCardDrafts(answer([long, ASK]), { ...INPUT, level: "normal" })).toHaveLength(2);
    const longAlt = { ...ORDER, alt: "Could I get two of these in a bag for my friend?" };
    expect(parseCardDrafts(answer([longAlt]), INPUT)).toEqual([{ ...ORDER_DRAFT, alt: null }]);
  });

  test("裏の欄の形が違えば、その欄だけを空にしてカードは使う", () => {
    const cases: [Record<string, unknown>, Partial<CardDraft>][] = [
      [{ alt: "" }, { alt: null }],
      [{ alt: "これを 2 つ" }, { alt: null }],
      [{ alt: "can I get two of these" }, { alt: null }],
      [{ grammar: "passive" }, { grammar: null }],
      [{ grammar: undefined }, { grammar: null }],
      [{ rule: "" }, { grammar: { id: "modal", rule: null } }],
      [{ rule: "Use can to ask." }, { grammar: { id: "modal", rule: null } }],
      [{ rule: "あ".repeat(61) }, { grammar: { id: "modal", rule: null } }],
      [{ phrase: "two of", phraseJa: "" }, { phrase: null }],
      [{ phrase: "", phraseJa: "2 つ" }, { phrase: null }],
      [{ phrase: "二つ", phraseJa: "2 つ" }, { phrase: null }],
    ];
    for (const [change, expected] of cases) {
      expect(parseCardDrafts(answer([{ ...ORDER, ...change }]), INPUT), JSON.stringify(change)).toEqual([
        { ...ORDER_DRAFT, ...expected },
      ]);
    }
  });

  test("同じ英文の 2 枚目は落とす。大文字と小文字や文末の記号だけの違いも同じと見る", () => {
    const again = { ...ORDER, ja: "これを 2 つお願いします。", en: "can I get two of these" };
    expect(parseCardDrafts(answer([ORDER, again, ASK]), INPUT)).toEqual([ORDER_DRAFT, ASK_DRAFT]);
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
