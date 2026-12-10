// もう一度のわけ。カードの画面で「もう一度」を押したあとに、自分で 1 つ選ぶ。選ばずに飛ばしてもよい。
// 言えなかった語と言い回しは、次に作る文に混ぜてもらい、記録の画面に並べる。文法の間違いは、記録の画面の間違いの表に数える。
import { isMistakeCategory, type MistakeCategory } from "./mistakes.ts";
import { InvalidInput, readRecord, readText } from "./parse.ts";

/**
 * もう一度にしたわけ。
 * - `words`: 単語・言い回しが出なかった。`missed` は見本の英文の中の、出なかった語と言い回し。続けて選んだ語は 1 つの言い回しにする。
 *   選ばなければ空。
 * - `grammar`: 文法を間違えた。`category` は、録音の添削と同じ間違いの種類。
 * - `slow`: 言えたが、詰まって遅かった。
 */
export type AgainReason =
  | { readonly kind: "words"; readonly missed: readonly string[] }
  | { readonly kind: "grammar"; readonly category: MistakeCategory }
  | { readonly kind: "slow" };

/** カードへの答え。わけは、もう一度にだけ付く。わけを飛ばしたもう一度は null。 */
export type CardReply = { readonly result: "said" } | { readonly result: "again"; readonly reason: AgainReason | null };

/** 1 回の答えに付けられる、言えなかった言い回しの数。カードの英文の語の数より十分多い。 */
const MAX_MISSED = 20;
/** 言い回し 1 つの長さの上限。カードの英文の長さの上限と同じ。 */
const MAX_PHRASE_LENGTH = 160;

/** 語の前と後ろの、文字でも数字でもないもの。 */
const EDGE = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

/** 見本の英文を、語の札に分ける。空白で区切り、語の前後の記号（, . ? ! " など）を外す。記号だけのものは札にしない。 */
export function englishWords(en: string): string[] {
  return en
    .split(/\s+/)
    .map((word) => word.replace(EDGE, ""))
    .filter((word) => word !== "");
}

/** 選んだ札の番号から、言えなかった言い回し。続いた番号の語は、空白でつないで 1 つにする。英文の順に並べる。 */
export function missedPhrases(words: readonly string[], chosen: ReadonlySet<number>): string[] {
  const phrases: string[][] = [];
  words.forEach((word, i) => {
    if (!chosen.has(i)) return;
    const last = phrases.at(-1);
    if (last && chosen.has(i - 1)) last.push(word);
    else phrases.push([word]);
  });
  return phrases.map((phrase) => phrase.join(" "));
}

/** `POST /api/cards/:id/review` の本文。わけは、もう一度にだけ付けられ、なくてもよい。 */
export function parseCardReply(value: unknown): CardReply {
  const { result, reason } = readRecord(value, "the body");
  if (result === "said") {
    if (reason !== undefined) throw new InvalidInput('Leave out reason when result is "said"');
    return { result };
  }
  if (result !== "again") throw new InvalidInput('Set result to "said" or "again"');
  return { result, reason: reason === undefined || reason === null ? null : parseAgainReason(reason) };
}

function parseAgainReason(value: unknown): AgainReason {
  const { kind, missed, category } = readRecord(value, "reason");
  switch (kind) {
    case "words":
      if (!Array.isArray(missed) || missed.length > MAX_MISSED) {
        throw new InvalidInput(`Write reason.missed as a list of up to ${MAX_MISSED} phrases`);
      }
      return { kind, missed: missed.map((phrase: unknown, i) => readText(phrase, `reason.missed[${i}]`, MAX_PHRASE_LENGTH).replace(/\s+/g, " ")) };
    case "grammar":
      if (!isMistakeCategory(category)) throw new InvalidInput("Set reason.category to a mistake category");
      return { kind, category };
    case "slow":
      return { kind };
    default:
      throw new InvalidInput('Set reason.kind to "words", "grammar" or "slow"');
  }
}
