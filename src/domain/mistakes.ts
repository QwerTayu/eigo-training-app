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
