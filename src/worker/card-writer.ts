// カードの文を LLM に頼む文面と、LLM の答えをカードに直す関数。
import { type CardDraft, englishKey, type GenerateCardsInput } from "../domain/cards.ts";
import { JobFailure } from "./job-failure.ts";
import { isRecord, type JsonSchema, type LlmRequest } from "./llm.ts";

const SYSTEM = `You write speaking-practice cards for an adult Japanese learner of English.
Each card is one moment in a scene: a short Japanese sentence the learner wants to say, and the English a fluent speaker would actually say in that moment.

Write the English:
- as people speak, not as they write: contractions, everyday words, no idioms only native speakers know
- at CEFR B1 to B2, usually 6 to 16 words, in one or two short sentences
- for work (reporting progress, asking for advice, giving an opinion in a meeting) and daily life abroad (shops, transport, problems at home, small talk), as the scene says

Write the Japanese as the learner would think it in that moment, in natural Japanese, not as a word-for-word translation of the English.

Spread the cards across the given scenes, and set each card's scene to one of the given names exactly as written.
Vary the kind of sentence: reports, requests, questions, explanations, opinions.
Do not repeat or closely paraphrase any sentence in "avoid". Do not use real names of people or companies.`;

const MAX_JA = 80;
const MAX_EN = 160;
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

/** `avoid` は、もう帳面にある英文。同じ文を作らないように見せる。 */
export function cardRequest({ scenes, count }: GenerateCardsInput, avoid: readonly string[]): LlmRequest {
  return {
    system: SYSTEM,
    user: `Write ${count} cards.\n\n${JSON.stringify({ scenes, avoid })}`,
    schema: {
      type: "object",
      properties: {
        cards: {
          type: "array",
          items: {
            type: "object",
            properties: { scene: { type: "string", enum: scenes }, ja: { type: "string" }, en: { type: "string" } },
            required: ["scene", "ja", "en"],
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
 * 1 枚ずつ見て、知らない場面・空の文・長すぎる文・日本語と英語が入れ替わった文・同じ英文の 2 枚目は落とす。
 * 使えるカードが 1 枚もなければ badOutput。頼んだ数より多ければ、前から頼んだ数だけ使う。
 */
export function parseCardDrafts(text: string, { scenes, count }: GenerateCardsInput): CardDraft[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new JobFailure("badOutput", "The answer was not JSON");
  }
  if (!isRecord(value) || !Array.isArray(value.cards)) throw new JobFailure("badOutput", 'The answer had no "cards" list');
  const known = new Set(scenes);
  const seen = new Set<string>();
  const drafts: CardDraft[] = [];
  for (const item of value.cards as unknown[]) {
    const draft = readDraft(item, known);
    if (!draft || seen.has(englishKey(draft.en))) continue;
    seen.add(englishKey(draft.en));
    drafts.push(draft);
  }
  if (drafts.length === 0) throw new JobFailure("badOutput", "The answer had no usable cards");
  return drafts.slice(0, count);
}

function readDraft(item: unknown, scenes: ReadonlySet<string>): CardDraft | null {
  if (!isRecord(item)) return null;
  const scene = trimmed(item.scene);
  const ja = trimmed(item.ja);
  const en = trimmed(item.en);
  if (!scenes.has(scene) || ja === "" || en === "" || ja.length > MAX_JA || en.length > MAX_EN) return null;
  if (!JAPANESE.test(ja) || JAPANESE.test(en)) return null;
  return { scene, ja, en };
}

function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
