// カードの確かめを LLM に頼む文面と、LLM の答えをカードごとの判定に直す関数。
import { type CheckedCard, type Judgment, VERDICTS } from "../domain/card-checks.ts";
import { grammarOf } from "../domain/grammar.ts";
import { isMistakeCategory, MISTAKE_CATEGORIES } from "../domain/mistakes.ts";
import { JobFailure } from "./job-failure.ts";
import { isRecord, type JsonSchema, type LlmRequest } from "./llm.ts";

/** 文法の間違いでない判定の、種類の答え。 */
const NO_CATEGORY = "none";

const SYSTEM = `You check an adult Japanese learner's answers in a speaking drill, around CEFR B1.
For each card, the learner read a short Japanese sentence and said it in English from memory within a few seconds, then looked at the model answer.
You get, for each card, the Japanese, the model English, another natural English answer when there is one, the grammar pattern the card practices, and "said": a speech-recognition transcript of what the learner said for that card.
The transcript has no reliable punctuation or capitals and drops filler words, so never count punctuation, capitals or fillers. The learner may restart or correct themselves; judge their last complete attempt.

Give each card one verdict:
- ok: the English says what the Japanese means, with correct grammar. A wording different from the model is fine when a fluent speaker would accept it.
- grammar-mistake: the meaning comes across, but there is a grammar or word-usage error that a listener would notice, such as tense, articles, prepositions, word order or agreement.
- meaning-off: the English says something different from the Japanese, or leaves out an important part of it.
- not-said: "said" has no attempt at this sentence, such as only fillers, Japanese, or a few unrelated words.
When a sentence has both a meaning problem and a grammar error, choose meaning-off.

Also give:
- corrected: for grammar-mistake, the learner's sentence with only the errors fixed. For meaning-off, a natural English sentence for the Japanese that stays close to what the learner said. Otherwise an empty string.
- reason: for grammar-mistake and meaning-off, one short sentence in Japanese that says what was wrong. Otherwise an empty string.
- category: for grammar-mistake, the kind of error, one of the categories below. Otherwise "${NO_CATEGORY}".
Answer every card once, with its index.

Categories:
${MISTAKE_CATEGORIES.map(({ id, prompt }) => `- ${id}: ${prompt}`).join("\n")}`;

const MAX_CORRECTED = 300;
const MAX_REASON = 120;
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

const STRING = { type: "string" } as const;

/** 確かめるカード 1 枚。`said` は、そのカードの間に聞き取れた英語で、空でない。 */
export interface JudgeItem {
  readonly card: CheckedCard;
  readonly said: string;
}

export function judgeRequest(items: readonly JudgeItem[]): LlmRequest {
  return {
    system: SYSTEM,
    user: JSON.stringify({
      cards: items.map(({ card, said }, index) => ({
        index,
        japanese: card.ja,
        model: card.en,
        alternative: card.alt ?? "",
        grammar: card.grammar === null ? "" : grammarOf(card.grammar).prompt,
        said,
      })),
    }),
    schema: {
      type: "object",
      properties: {
        cards: {
          type: "array",
          items: {
            type: "object",
            properties: {
              index: { type: "integer" },
              verdict: { type: "string", enum: VERDICTS },
              corrected: STRING,
              reason: STRING,
              category: { type: "string", enum: [...MISTAKE_CATEGORIES.map(({ id }) => id), NO_CATEGORY] },
            },
            required: ["index", "verdict", "corrected", "reason", "category"],
            additionalProperties: false,
          },
        },
      },
      required: ["cards"],
      additionalProperties: false,
    } satisfies JsonSchema,
  };
}

/**
 * LLM の答えを、`items` と同じ順の判定に直す。形が違うか、どれかのカードに使える判定がなければ badOutput で失敗にする。
 * 同じカードに 2 つ答えたら、前の答えを使う。直した英文が使えなければ見本の英語にし、わけが使えなければ null、
 * 間違いの種類が分からなければ other にする。
 */
export function parseJudgments(text: string, items: readonly JudgeItem[]): Judgment[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new JobFailure("badOutput", "The answer was not JSON");
  }
  if (!isRecord(value) || !Array.isArray(value.cards)) throw new JobFailure("badOutput", 'The answer had no "cards" list');
  const answers = new Map<number, Readonly<Record<string, unknown>>>();
  for (const answer of value.cards as unknown[]) {
    if (isRecord(answer) && typeof answer.index === "number" && !answers.has(answer.index)) answers.set(answer.index, answer);
  }
  return items.map(({ card, said }, index) => {
    const answer = answers.get(index);
    const verdict = VERDICTS.find((each) => each === answer?.verdict);
    if (!answer || !verdict) throw new JobFailure("badOutput", `The answer had no usable verdict for card ${index}`);
    switch (verdict) {
      case "ok":
      case "not-said":
        return { verdict, said };
      case "meaning-off":
        return { verdict, said, corrected: english(answer.corrected) ?? card.en, reason: japanese(answer.reason) };
      case "grammar-mistake":
        return {
          verdict,
          said,
          corrected: english(answer.corrected) ?? card.en,
          reason: japanese(answer.reason),
          category: isMistakeCategory(answer.category) ? answer.category : "other",
        };
    }
  });
}

function english(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text !== "" && text.length <= MAX_CORRECTED && !JAPANESE.test(text) ? text : null;
}

function japanese(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length <= MAX_REASON && JAPANESE.test(text) ? text : null;
}
