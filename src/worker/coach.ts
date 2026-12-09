// 文字にした録音の添削を LLM に頼む文面と、LLM の答えを添削に直す関数。
import type { Feedback, Mistake, Phrase } from "../domain/recordings.ts";
import { JobFailure } from "./job-failure.ts";
import { isRecord, type JsonSchema, type LlmRequest } from "./llm.ts";

const SYSTEM = `You coach an adult Japanese learner of English, around CEFR B1, on speaking.
You get the topic of a short talk and a speech-recognition transcript of it. The learner spoke without notes.
The transcript has no reliable punctuation and drops filler words, so never count punctuation, capital letters or fillers as mistakes.

Return three things:
- rewrite: the whole talk as a fluent speaker would say it. Keep the learner's ideas and their order. Use spoken English with contractions and everyday words, about as long as the original.
- mistakes: every grammar or word-usage error a listener would notice, in the order they appear. "said" is the learner's words copied exactly from the transcript, only the few words around the error. "better" is the corrected words. "why" is one short sentence in Japanese that explains the rule. Leave out things that are correct but could sound more natural; the rewrite covers those. If there are none, return an empty list.
- phrases: two or three useful expressions for this topic that the learner did not use. "en" is the expression, and "ja" says in Japanese what it means or when to use it.`;

const MAX_REWRITE = 4000;
const MAX_ENGLISH = 300;
const MAX_JAPANESE = 200;
const MAX_MISTAKES = 30;
const MAX_PHRASES = 5;
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

const STRING = { type: "string" } as const;

export function correctionRequest(topic: string, transcript: string): LlmRequest {
  return {
    system: SYSTEM,
    user: JSON.stringify({ topic, transcript }),
    schema: {
      type: "object",
      properties: {
        rewrite: STRING,
        mistakes: {
          type: "array",
          items: {
            type: "object",
            properties: { said: STRING, better: STRING, why: STRING },
            required: ["said", "better", "why"],
            additionalProperties: false,
          },
        },
        phrases: {
          type: "array",
          items: {
            type: "object",
            properties: { en: STRING, ja: STRING },
            required: ["en", "ja"],
            additionalProperties: false,
          },
        },
      },
      required: ["rewrite", "mistakes", "phrases"],
      additionalProperties: false,
    } satisfies JsonSchema,
  };
}

/**
 * LLM の答えを添削に直す。全体の形が違うか、言い直しが使えなければ badOutput で失敗にする。
 * 間違いと表現は 1 つずつ見て、空の文・長すぎる文・英語と日本語が入れ替わったものは落とす。
 */
export function parseFeedback(text: string): Feedback {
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
  return {
    rewrite,
    mistakes: (value.mistakes as unknown[]).flatMap(readMistake).slice(0, MAX_MISTAKES),
    phrases: (value.phrases as unknown[]).flatMap(readPhrase).slice(0, MAX_PHRASES),
  };
}

function readMistake(item: unknown): Mistake[] {
  if (!isRecord(item)) return [];
  const said = english(item.said, MAX_ENGLISH);
  const better = english(item.better, MAX_ENGLISH);
  const why = japanese(item.why);
  return said && better && why ? [{ said, better, why }] : [];
}

function readPhrase(item: unknown): Phrase[] {
  if (!isRecord(item)) return [];
  const en = english(item.en, MAX_ENGLISH);
  const ja = japanese(item.ja);
  return en && ja ? [{ en, ja }] : [];
}

function english(value: unknown, max: number): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text !== "" && text.length <= max && !JAPANESE.test(text) ? text : null;
}

function japanese(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length <= MAX_JAPANESE && JAPANESE.test(text) ? text : null;
}
