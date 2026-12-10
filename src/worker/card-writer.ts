// カードの文を LLM に頼む文面と、LLM の答えをカードに直す関数。
import { type CardDraft, type CardGrammar, englishKey, type GenerateCardsInput, type Phrase } from "../domain/cards.ts";
import { type GrammarId, grammarOf } from "../domain/grammar.ts";
import { fitsLevel, LEVEL_INFO, type Level } from "../domain/level.ts";
import { JobFailure } from "./job-failure.ts";
import { isRecord, type JsonSchema, type LlmRequest } from "./llm.ts";

const SYSTEM = `You write speaking-practice cards for an adult Japanese learner of English. The learner drills one grammar pattern at a time: they read a short Japanese sentence and say it in English within a few seconds.
Each card is one moment in a scene: a short Japanese sentence the learner wants to say, and the English a fluent speaker would actually say in that moment.

Write the English:
- as people speak, not as they write: contractions and everyday words
- in plain English that a learner can reuse: no idioms or slang that only native speakers know
- at the level and length the request gives
- so that saying it practices the card's grammar pattern
- for work (reporting progress, asking for advice, giving an opinion in a meeting) and daily life abroad (shops, transport, problems at home, small talk), as the scene says

Write the Japanese as the learner would think it in that moment, in natural Japanese, not as a word-for-word translation of the English. Keep it short enough to read at a glance.

For each card, also write:
- grammar: the id of the pattern the card practices
- alt: one other natural way to say the same thing, at the same level
- rule: one line in Japanese, under 40 characters, on how the pattern works in this sentence, such as 「昨日のことなので go を過去形の went にする」
- phrase and phraseJa: when the English uses a fixed expression the learner may not know, such as "run late" or "push back", that expression and its meaning in a few Japanese words. Otherwise, two empty strings. Give at most one expression per card.

Spread the cards across the given scenes, and set each card's scene to one of the given names exactly as written.
Vary the kind of sentence: reports, requests, questions, explanations, opinions.
Do not repeat or closely paraphrase any sentence in "avoid". Do not use real names of people or companies.`;

/** 難しさごとの、英文の書き方。語数の目安は LEVEL_INFO から足す。 */
const LEVEL_STYLE: Readonly<Record<Level, string>> = {
  easy: "one short sentence that uses only the most common everyday words",
  normal: "one sentence, or two short ones, with common words",
  hard: "one or two sentences; less common words are fine when a fluent speaker would use them",
};

/** 最近言えなかった言い回しを、新しい文でもう一度言ってもらう頼み。 */
const REUSE = `On recent cards, the learner could not come up with the words and phrases in "reuse". Use each of them in one card where it fits a scene naturally, in a new sentence, so the learner says it again. Skip any that do not fit the scenes or the level.`;

const MAX_JA = 80;
const MAX_EN = 160;
const MAX_RULE = 60;
const MAX_PHRASE = 40;
const MAX_PHRASE_JA = 30;
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

/**
 * `avoid` は、もう帳面にある英文。同じ文を作らないように見せる。
 * 最近言えなかった言い回し（`missed`）があれば `reuse` として見せ、場面に合うものを 1 つずつ、新しい文で使ってもらう。
 */
export function cardRequest({ scenes, count, level, grammar, missed = [] }: GenerateCardsInput, avoid: readonly string[]): LlmRequest {
  const { cefr, words } = LEVEL_INFO[level];
  const [main, mixed] = grammar;
  const patterns = grammar.map((id) => `- ${id}: ${grammarOf(id).prompt}`).join("\n");
  const share =
    mixed === undefined
      ? "Build every card around this pattern."
      : `Build about ${Math.round(count * 0.7)} cards around ${main}, and the rest around ${mixed}.`;
  return {
    system: SYSTEM,
    user: [
      `Write ${count} cards.`,
      `Level: CEFR ${cefr}. Write each English sentence in about ${words[0]} to ${words[1]} words: ${LEVEL_STYLE[level]}.`,
      `Grammar patterns:\n${patterns}\n${share}`,
      ...(missed.length === 0 ? [] : [REUSE]),
      JSON.stringify(missed.length === 0 ? { scenes, avoid } : { scenes, avoid, reuse: missed }),
    ].join("\n\n"),
    schema: {
      type: "object",
      properties: {
        cards: {
          type: "array",
          items: {
            type: "object",
            properties: {
              scene: { type: "string", enum: scenes },
              grammar: { type: "string", enum: grammar },
              ja: { type: "string" },
              en: { type: "string" },
              alt: { type: "string" },
              rule: { type: "string" },
              phrase: { type: "string" },
              phraseJa: { type: "string" },
            },
            required: ["scene", "grammar", "ja", "en", "alt", "rule", "phrase", "phraseJa"],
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
 * LLM の答えをカードに直す。全体の形が違えば badOutput で失敗にする。
 * 1 枚ずつ見て、知らない場面・空の文・長すぎる文・難しさの語数を超えた文・日本語と英語が入れ替わった文・同じ英文の 2 枚目は落とす。
 * 裏の欄（ほかの言い方・文法・言い回し）は、形が違えばその欄だけを空にして、カードは使う。
 * 使えるカードが 1 枚もなければ badOutput。頼んだ数より多ければ、前から頼んだ数だけ使う。
 */
export function parseCardDrafts(text: string, input: GenerateCardsInput): CardDraft[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new JobFailure("badOutput", "The answer was not JSON");
  }
  if (!isRecord(value) || !Array.isArray(value.cards)) throw new JobFailure("badOutput", 'The answer had no "cards" list');
  const seen = new Set<string>();
  const drafts: CardDraft[] = [];
  for (const item of value.cards as unknown[]) {
    const draft = readDraft(item, input);
    if (!draft || seen.has(englishKey(draft.en))) continue;
    seen.add(englishKey(draft.en));
    drafts.push(draft);
  }
  if (drafts.length === 0) throw new JobFailure("badOutput", "The answer had no usable cards");
  return drafts.slice(0, input.count);
}

function readDraft(item: unknown, { scenes, level, grammar }: GenerateCardsInput): CardDraft | null {
  if (!isRecord(item)) return null;
  const scene = trimmed(item.scene);
  const ja = trimmed(item.ja);
  const en = english(item.en, level);
  if (!scenes.includes(scene) || en === null || !isJapanese(ja, MAX_JA)) return null;
  const alt = english(item.alt, level);
  return {
    scene,
    ja,
    en,
    alt: alt !== null && englishKey(alt) !== englishKey(en) ? alt : null,
    grammar: readGrammar(item.grammar, item.rule, grammar),
    phrase: readPhrase(item.phrase, item.phraseJa),
    origin: null,
  };
}

function readGrammar(id: unknown, rule: unknown, asked: readonly GrammarId[]): CardGrammar | null {
  const found = asked.find((each) => each === id);
  if (found === undefined) return null;
  const text = trimmed(rule);
  return { id: found, rule: isJapanese(text, MAX_RULE) ? text : null };
}

function readPhrase(en: unknown, ja: unknown): Phrase | null {
  const phrase = trimmed(en);
  const meaning = trimmed(ja);
  if (phrase === "" || phrase.length > MAX_PHRASE || JAPANESE.test(phrase) || !isJapanese(meaning, MAX_PHRASE_JA)) return null;
  return { en: phrase, ja: meaning };
}

/** 難しさに合う、日本語を含まない英文。合わなければ null。 */
function english(value: unknown, level: Level): string | null {
  const text = trimmed(value);
  return text !== "" && text.length <= MAX_EN && !JAPANESE.test(text) && fitsLevel(text, level) ? text : null;
}

function isJapanese(text: string, maxLength: number): boolean {
  return text !== "" && text.length <= maxLength && JAPANESE.test(text);
}

function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
