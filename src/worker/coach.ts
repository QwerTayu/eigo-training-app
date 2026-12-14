// 文字にした録音の添削を LLM に頼む文面と、LLM の答えを添削に直す関数。
import { GRAMMAR, isGrammarId } from "../domain/grammar.ts";
import { fitsLevel } from "../domain/level.ts";
import { isMistakeCategory, MISTAKE_CATEGORIES } from "../domain/mistakes.ts";
import type { Feedback, Mistake, Phrase, Recalled } from "../domain/recordings.ts";
import { JobFailure } from "./job-failure.ts";
import { isRecord, type JsonSchema, type LlmRequest } from "./llm.ts";

/** 間違いの文法が、GRAMMAR のどれにも当たらないときの答え。 */
const NO_GRAMMAR = "none";

const SYSTEM = `You coach an adult Japanese learner of English, around CEFR B1, on speaking.
You get the topic of a short talk and a speech-recognition transcript of it. The learner spoke without notes.
The transcript has no reliable punctuation and drops filler words, so never count punctuation, capital letters or fillers as mistakes.
You also get names: proper nouns the learner often says, such as their own projects and tools, spelled correctly. Speech recognition may mishear them. When words in the transcript sound like one of these names, read them as that name and write the name as given in the rewrite. Never count these names, or how the transcript spells them, as mistakes.

Return three things:
- rewrite: the whole talk as a fluent speaker would say it. Keep the learner's ideas and their order. Use spoken English with contractions and everyday words, about as long as the original.
- mistakes: every grammar or word-usage error a listener would notice, in the order they appear. "said" is the learner's words copied exactly from the transcript, only the few words around the error. "better" is the corrected words. "why" is one short sentence in Japanese that explains the rule. Leave out things that are correct but could sound more natural; the rewrite covers those. If there are none, return an empty list.
- phrases: two or three useful expressions for this topic that the learner did not use. "en" is the expression, and "ja" says in Japanese what it means or when to use it.

For each mistake, also give:
- category: the kind of error, one of the categories below.
- grammar: the grammar pattern below that the error belongs to, or "${NO_GRAMMAR}" when none fits, as with most article and preposition errors.
- sentence: the whole sentence the learner was trying to say, corrected, as a fluent speaker would say it. One sentence of at most 16 words that makes sense on its own. The learner practises saying it later.
- sentenceJa: what the learner meant by that sentence, in natural Japanese as they would think it, not a word-for-word translation. The learner reads it and says the sentence in English.

Categories:
${MISTAKE_CATEGORIES.map(({ id, prompt }) => `- ${id}: ${prompt}`).join("\n")}

Grammar patterns:
${GRAMMAR.map(({ id, prompt }) => `- ${id}: ${prompt}`).join("\n")}`;

/** 絵を説明する録音で、言い足す指示。絵は頼みに付けて見せる。 */
const PICTURE_SYSTEM = `

This talk describes the attached picture. The topic is the scene of the picture. Judge the English the same way as above, and also return:
- missed: one to three of the most noticeable things in the picture that the learner did not mention: a person's or an animal's action, a main object, or where something is. Leave out small details. "en" is a short English expression for it as a fluent speaker would say it when describing the picture, such as "a man walking a dog" or "next to the window". "ja" is what it is in Japanese. If the learner mentioned all the main things, return an empty list.`;

/** 同じ絵の 2 回目以降で、前に言わなかったものを今回言えたかも確かめてもらう指示。 */
const RECALL_SYSTEM = `

The learner described this same picture before. "earlierMissed" lists things they did not mention then. Also return:
- recalled: one item for each entry of earlierMissed, in the same order. "en" is that entry's "en" copied exactly. "mentioned" is true if the learner mentioned that thing this time in any words, even with mistakes, and false if not.`;

const MAX_REWRITE = 4000;
const MAX_MISSED = 3;
const MAX_ENGLISH = 300;
const MAX_JAPANESE = 200;
const MAX_MISTAKES = 30;
const MAX_PHRASES = 5;
/** カードにする文の長さ。カードの文と同じにそろえる。 */
const MAX_SENTENCE = 160;
const MAX_SENTENCE_JA = 80;
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

const STRING = { type: "string" } as const;
/** 前に言わなかったものを、今回言えたか。 */
const RECALLED = {
  type: "array",
  items: {
    type: "object",
    properties: { en: STRING, mentioned: { type: "boolean" } },
    required: ["en", "mentioned"],
    additionalProperties: false,
  },
} as const;

/** 英語の言い方と、その日本語の並び。表現と、絵で言わなかったものに使う。 */
const PHRASES = {
  type: "array",
  items: {
    type: "object",
    properties: { en: STRING, ja: STRING },
    required: ["en", "ja"],
    additionalProperties: false,
  },
} as const;

/**
 * `names` は設定のよく使う固有名詞。正しい書き方として渡し、間違いにさせない。
 * `image` は絵を説明する録音の絵。渡すと絵を見せ、絵にあって言わなかったものも挙げてもらう。
 */
export function correctionRequest(
  topic: string,
  transcript: string,
  names: readonly string[],
  image?: NonNullable<LlmRequest["image"]>,
  earlierMissed: readonly Phrase[] = [],
): LlmRequest {
  const recall = image !== undefined && earlierMissed.length > 0;
  const missed = image === undefined ? {} : { missed: PHRASES };
  const recalled = recall ? { recalled: RECALLED } : {};
  const required = ["rewrite", "mistakes", "phrases", ...(image === undefined ? [] : ["missed"]), ...(recall ? ["recalled"] : [])];
  return {
    system: image === undefined ? SYSTEM : SYSTEM + PICTURE_SYSTEM + (recall ? RECALL_SYSTEM : ""),
    user: JSON.stringify(recall ? { topic, transcript, names, earlierMissed: earlierMissed.map(({ en }) => ({ en })) } : { topic, transcript, names }),
    ...(image === undefined ? {} : { image }),
    schema: {
      type: "object",
      properties: {
        rewrite: STRING,
        mistakes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              said: STRING,
              better: STRING,
              why: STRING,
              category: { type: "string", enum: MISTAKE_CATEGORIES.map(({ id }) => id) },
              grammar: { type: "string", enum: [...GRAMMAR.map(({ id }) => id), NO_GRAMMAR] },
              sentence: STRING,
              sentenceJa: STRING,
            },
            required: ["said", "better", "why", "category", "grammar", "sentence", "sentenceJa"],
            additionalProperties: false,
          },
        },
        phrases: PHRASES,
        ...missed,
        ...recalled,
      },
      required,
      additionalProperties: false,
    } satisfies JsonSchema,
  };
}

/**
 * LLM の答えを添削に直す。全体の形が違うか、言い直しが使えなければ badOutput で失敗にする。
 * 間違いと表現は 1 つずつ見て、空の文・長すぎる文・英語と日本語が入れ替わったものは落とす。
 * 間違いの種類が分からなければ other、文法が分からなければ null にする。
 * カードにする文は、長すぎるか、英文と日本語のどちらかが使えなければ null にして、間違いは残す。
 */
export function parseFeedback(text: string, earlierMissed: readonly Phrase[] = []): Feedback {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new JobFailure("badOutput", "The answer was not JSON");
  }
  if (!isRecord(value) || !Array.isArray(value.mistakes) || !Array.isArray(value.phrases)) {
    throw new JobFailure("badOutput", 'The answer had no "mistakes" or "phrases" list');
  }
  const rewrite = english(value.rewrite, MAX_REWRITE);
  if (rewrite === null) throw new JobFailure("badOutput", "The answer had no usable rewrite");
  const feedback: Feedback = {
    rewrite,
    mistakes: (value.mistakes as unknown[]).flatMap(readMistake).slice(0, MAX_MISTAKES),
    phrases: (value.phrases as unknown[]).flatMap(readPhrase).slice(0, MAX_PHRASES),
  };
  // 絵で言わなかったものは、絵を見せた頼みの答えにだけある。形の違うものは落とす。
  const withMissed = Array.isArray(value.missed) ? { ...feedback, missed: (value.missed as unknown[]).flatMap(readPhrase).slice(0, MAX_MISSED) } : feedback;
  const recalled = readRecalled(value.recalled, earlierMissed);
  return recalled.length > 0 ? { ...withMissed, recalled } : withMissed;
}

/** 前に言わなかったものを、前の順に並べ、答えの mentioned を付ける。答えにないものは落とす。 */
function readRecalled(value: unknown, earlierMissed: readonly Phrase[]): Recalled[] {
  if (!Array.isArray(value)) return [];
  const answers = new Map(
    value.flatMap((item: unknown) => (isRecord(item) && typeof item.en === "string" && typeof item.mentioned === "boolean" ? [[item.en.trim(), item.mentioned] as const] : [])),
  );
  return earlierMissed.flatMap((phrase) => {
    const mentioned = answers.get(phrase.en);
    return mentioned === undefined ? [] : [{ ...phrase, mentioned }];
  });
}

function readMistake(item: unknown): Mistake[] {
  if (!isRecord(item)) return [];
  const said = english(item.said, MAX_ENGLISH);
  const better = english(item.better, MAX_ENGLISH);
  const why = japanese(item.why, MAX_JAPANESE);
  if (!said || !better || !why) return [];
  const en = english(item.sentence, MAX_SENTENCE);
  const ja = japanese(item.sentenceJa, MAX_SENTENCE_JA);
  return [
    {
      said,
      better,
      why,
      category: isMistakeCategory(item.category) ? item.category : "other",
      grammar: isGrammarId(item.grammar) ? item.grammar : null,
      sentence: en !== null && ja !== null && fitsLevel(en, "hard") ? { en, ja } : null,
    },
  ];
}

function readPhrase(item: unknown): Phrase[] {
  if (!isRecord(item)) return [];
  const en = english(item.en, MAX_ENGLISH);
  const ja = japanese(item.ja, MAX_JAPANESE);
  return en && ja ? [{ en, ja }] : [];
}

function english(value: unknown, max: number): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text !== "" && text.length <= max && !JAPANESE.test(text) ? text : null;
}

function japanese(value: unknown, max: number): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length <= max && JAPANESE.test(text) ? text : null;
}
