import { type GrammarId, isGrammarId } from "./grammar.ts";
import { DEFAULT_LEVEL, isLevel, type Level } from "./level.ts";
import { ITEM_ID } from "./menu.ts";
import { InvalidInput, readBoolean, readMatching, readRecord, readText } from "./parse.ts";

/** 文を作る LLM。claude は Anthropic の API、qwen は Cloudflare Mesh の先の Ollama。 */
export type ProviderName = "claude" | "qwen";
const PROVIDERS: ReadonlySet<unknown> = new Set<ProviderName>(["claude", "qwen"]);

/** 録音のお題。 */
export interface Topic {
  /** 録音が指す名前。設定を入れ替えても、同じお題には同じ id を使う。 */
  readonly id: string;
  readonly title: string;
  /** 測るお題。録る前に頭の中で 30 秒だけ準備し、録り直さない。記録の画面で、回ごとの数を比べる。 */
  readonly measured: boolean;
}

/** 帳面に置く設定。`PUT /api/settings` で丸ごと入れ替える。 */
export interface Settings {
  /** これから作る仕事が使う LLM。動いている仕事は、作ったときの LLM のまま。 */
  readonly provider: ProviderName;
  /** カードの文を作る場面。LLM は、この中から場面を選ぶ。 */
  readonly scenes: readonly string[];
  /** 録音のお題。画面に出す順に並ぶ。 */
  readonly topics: readonly Topic[];
  /** これから作る文の難しさ。文を作るときに、答えに合わせて 1 段ずつ変わる。 */
  readonly level: Level;
  /** 本などで今学んでいる文法の単元。null なら、進み具合と答えから選ぶ。 */
  readonly unit: GrammarId | null;
  /**
   * よく使う固有名詞（自分のプロジェクトや道具の名前）を、正しい書き方で。
   * 録音を文字にする whisper には聞き取りの手がかりとして、添削する LLM には直さない名前として渡す。
   */
  readonly terms: readonly string[];
}

/** 誰のものでもない見本。自分の場面とお題は `PUT /api/settings` で入れる。 */
export const DEFAULT_SETTINGS: Settings = {
  provider: "claude",
  scenes: [
    "職場で進み具合を報告する",
    "上司に相談する",
    "会議で意見を言う",
    "店で頼む",
    "道や交通で困る",
    "住まいのトラブルを伝える",
    "雑談で自分のことを話す",
  ],
  topics: [
    { id: "town", title: "住んでいる町を紹介する", measured: true },
    { id: "tool", title: "よく使う道具を説明する", measured: true },
    { id: "weekend", title: "週末にしたことを話す", measured: false },
    { id: "plans", title: "今日の予定を話す", measured: false },
  ],
  level: DEFAULT_LEVEL,
  unit: null,
  terms: [],
};

export const MAX_SCENES = 20;
export const MAX_SCENE = 30;
export const MAX_TOPICS = 12;
export const MAX_TOPIC = 40;
/**
 * 固有名詞の数と長さ。whisper は initial_prompt を 223 トークンまでしか読まず、超えた分は前から捨てる。
 * 名前を「, 」でつなぐと、道具の名前ふうの 200 文字は 85 トークンほど、でたらめな英字の 200 文字でも 190 トークンほどに収まる。
 */
export const MAX_TERMS = 40;
export const MAX_TERM = 30;
/** 名前の文字を合わせた長さの上限。区切りは数えない。 */
export const MAX_TERMS_LENGTH = 200;
/** 固有名詞に使えない、かなと漢字。 */
export const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const CONTROL = /\p{Cc}/u;

/**
 * 届いた設定を確かめて型に直す。1 か所でも間違っていれば InvalidInput にする。
 * level と unit がなければ、はじめの値（やさしい、単元なし）にする。難しさを足す前の帳面の設定も、そのまま読める。
 * terms がなければ空にする。固有名詞を足す前の帳面の設定も、そのまま読める。
 */
export function parseSettings(value: unknown): Settings {
  const { provider, scenes, topics, level = DEFAULT_LEVEL, unit = null, terms = [] } = readRecord(value, "the settings");
  if (!PROVIDERS.has(provider)) throw new InvalidInput('Set provider to "claude" or "qwen"');
  if (!Array.isArray(scenes) || scenes.length === 0 || scenes.length > MAX_SCENES) {
    throw new InvalidInput(`Write scenes as a list of 1 to ${MAX_SCENES} names`);
  }
  const names = scenes.map((scene: unknown, i) => readText(scene, `scenes[${i}]`, MAX_SCENE));
  if (new Set(names).size !== names.length) throw new InvalidInput("Give each scene its own name");
  if (!Array.isArray(topics) || topics.length === 0 || topics.length > MAX_TOPICS) {
    throw new InvalidInput(`Write topics as a list of 1 to ${MAX_TOPICS} topics`);
  }
  const list = topics.map((topic: unknown, i) => readTopic(topic, `topics[${i}]`));
  if (new Set(list.map(({ id }) => id)).size !== list.length) throw new InvalidInput("Give each topic its own id");
  if (!isLevel(level)) throw new InvalidInput('Set level to "easy", "normal" or "hard"');
  if (unit !== null && !isGrammarId(unit)) throw new InvalidInput("Set unit to null or a grammar id");
  return { provider: provider as ProviderName, scenes: names, topics: list, level, unit, terms: readTerms(terms) };
}

function readTerms(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_TERMS) throw new InvalidInput(`Write terms as a list of up to ${MAX_TERMS} names`);
  const terms = value.map((term: unknown, i) => {
    const text = readText(term, `terms[${i}]`, MAX_TERM);
    if (JAPANESE.test(text) || CONTROL.test(text)) throw new InvalidInput(`Write terms[${i}] on one line, without Japanese characters`);
    return text;
  });
  if (new Set(terms).size !== terms.length) throw new InvalidInput("Give each term its own spelling");
  if (terms.join("").length > MAX_TERMS_LENGTH) throw new InvalidInput(`Keep the terms to ${MAX_TERMS_LENGTH} characters in all`);
  return terms;
}

function readTopic(value: unknown, path: string): Topic {
  const { id, title, measured } = readRecord(value, path);
  return {
    id: readMatching(id, `${path}.id`, ITEM_ID, "lower-case letters, digits and -"),
    title: readText(title, `${path}.title`, MAX_TOPIC),
    measured: readBoolean(measured, `${path}.measured`),
  };
}
