import type { CardDraft } from "./cards.ts";
import type { Mistake, Recording } from "./recordings.ts";

/**
 * 録音の添削の間違いの種類。添削する LLM が、間違い 1 つに 1 つ選ぶ。
 * `name` は画面に出す名前、`prompt` は LLM に渡す説明。
 */
export const MISTAKE_CATEGORIES = [
  { id: "tense", name: "時制", prompt: "tense and verb form, such as go for went or did for have done" },
  { id: "article", name: "冠詞", prompt: "a, an, the, or no article" },
  { id: "preposition", name: "前置詞", prompt: "in, on, at, to, for and other prepositions" },
  { id: "word-order", name: "語順", prompt: "word order, in questions too" },
  { id: "agreement", name: "数の一致", prompt: "subject-verb agreement, and singular or plural nouns" },
  { id: "word-choice", name: "語の選び方", prompt: "a word that is wrong or unnatural for the meaning" },
  { id: "other", name: "その他", prompt: "anything else" },
] as const satisfies readonly { readonly id: string; readonly name: string; readonly prompt: string }[];

export type MistakeCategory = (typeof MISTAKE_CATEGORIES)[number]["id"];

const NAMES: ReadonlyMap<unknown, string> = new Map(MISTAKE_CATEGORIES.map(({ id, name }) => [id, name]));

export function isMistakeCategory(value: unknown): value is MistakeCategory {
  return NAMES.has(value);
}

export function categoryName(id: MistakeCategory): string {
  return NAMES.get(id) ?? id;
}

/** 録音 1 回の添削から作るカードの上限。帳面にもう同じ英文があれば、その間違いは飛ばして次から数える。 */
export const CARDS_PER_RECORDING = 3;

/**
 * 添削の間違いから作るカード。カードにする文のある間違いだけを、出てきた順に並べる。
 * 表は言いたかったことの日本語、答えは直した英文、場面は録音のお題の名前にする。
 * 文法の型が分かる間違いは、その文法のカードにする。なぜ直したかは、カードの裏に録音の間違いとして出す。
 */
export function mistakeDrafts(recording: Pick<Recording, "id" | "topicTitle">, mistakes: readonly Mistake[]): CardDraft[] {
  return mistakes.flatMap(({ said, why, grammar, sentence }) =>
    sentence === null
      ? []
      : [
          {
            scene: recording.topicTitle,
            ja: sentence.ja,
            en: sentence.en,
            alt: null,
            grammar: grammar === null ? null : { id: grammar, rule: null },
            phrase: null,
            origin: { recordingId: recording.id, said, why },
          },
        ],
  );
}
