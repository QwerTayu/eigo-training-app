import { type Day, parseDay } from "./day.ts";
import { InvalidInput, readRecord, readText } from "./parse.ts";

/**
 * 英会話の通話のあとに AI が書く、まとめの Markdown を読む。形は次のとおりで、同じ日の 2 回目は同じファイルの下に続く。
 *
 * ```md
 * # 英語練習まとめ（2026-01-05 通話・約30分）
 * ## 聞き直したもの（意味を質問した表現）
 * - **tough call** — 「決めにくい選択」。迷う場面で使う。
 * ## 言い直してもらったもの
 * - **I don't have enough money.** — 「お金が足りない」。言ったのは: I have no money enough
 * ## その他出てきた表現・アドバイス
 * - **fill out the form** — フォームに記入する
 * ## 話した内容（メモ）
 * ## フィードバック
 * ```
 *
 * 記録に付けるのは、通話の日と分。カードの候補にするのは、聞き直したもの・言い直してもらったもの・表現の見出しの下の
 * `- **英語** — 「日本語」` の行。
 */

/** まとめの 1 回分の通話。見出しに日付や分がなければ null。 */
export interface CallSession {
  readonly day: Day | null;
  readonly minutes: number | null;
}

/** カードにできそうな表現。 */
export interface CallPhrase {
  /** カードの英語の面。 */
  readonly en: string;
  /** カードの日本語の面。読み取れなければ空で、画面で書いてもらう。 */
  readonly ja: string;
  /** 行の — の後ろ全部。画面で、日本語の面の下に小さく出す。 */
  readonly note: string;
  /** 初めから選んでおくか。日本語が「」で書いてある行と、短い訳だけの行は選び、説明の文の行は選ばない。 */
  readonly suggested: boolean;
}

export interface CallNotes {
  readonly sessions: readonly CallSession[];
  readonly phrases: readonly CallPhrase[];
}

/** 貼れる長さの上限。1 日に何回か話したまとめでも収まる。 */
export const MAX_CALL_NOTES = 40_000;
/** 1 回で足せるカードの枚数。 */
export const MAX_CALL_CARDS = 40;
export const MAX_CALL_JA = 80;
export const MAX_CALL_EN = 160;

const JAPANESE = /[぀-ヿ㐀-鿿]/;
const LATIN = /[A-Za-z]/;
/** 英語と日本語の間の区切り。em ダッシュ・en ダッシュ・前後に空白のある -・コロン。 */
const SEPARATOR = /^\s*(?:[—–]|\s-\s|[:：])\s*/;

export function parseCallNotes(markdown: string): CallNotes {
  const sessions: CallSession[] = [];
  const phrases: CallPhrase[] = [];
  const seen = new Set<string>();
  let collecting = false;
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const title = /^#\s+(.+)$/.exec(line);
    if (title?.[1] !== undefined) {
      sessions.push(sessionOf(title[1]));
      collecting = false;
      continue;
    }
    const section = /^##\s+(.+)$/.exec(line);
    if (section?.[1] !== undefined) {
      collecting = /聞き直した|言い直して|表現/.test(section[1]);
      continue;
    }
    if (!collecting) continue;
    const bullet = /^\s*[-*+]\s+(.+)$/.exec(line);
    const phrase = bullet?.[1] === undefined ? null : phraseOf(bullet[1]);
    if (phrase === null || seen.has(phrase.en.toLowerCase())) continue;
    seen.add(phrase.en.toLowerCase());
    phrases.push(phrase);
  }
  return { sessions, phrases };
}

function sessionOf(title: string): CallSession {
  const date = /(\d{4}-\d{2}-\d{2})/.exec(title)?.[1];
  const minutes = /(\d{1,3})\s*分/.exec(title)?.[1];
  return { day: date === undefined ? null : parseDay(date), minutes: minutes === undefined ? null : Number(minutes) };
}

function phraseOf(text: string): CallPhrase | null {
  const bold = /^\*\*(.+?)\*\*(.*)$/.exec(text.trim());
  if (bold?.[1] === undefined || bold[2] === undefined) return null;
  const head = bold[1].trim();
  const note = bold[2].replace(SEPARATOR, "").trim();
  if (!LATIN.test(head)) return null;
  if (JAPANESE.test(head)) {
    // 「harshness の例文 — "..."」のように、見出しが説明で、英文が後ろにある行。日本語は書いてもらう。
    const quoted = /["“]([^"”]*[A-Za-z][^"”]*)["”]/.exec(note)?.[1]?.trim();
    return quoted === undefined || JAPANESE.test(quoted) ? null : { en: quoted, ja: "", note, suggested: false };
  }
  const en = head.replace(/^["“]|["”]$/g, "");
  const quoted = /「([^」]+)」/.exec(note)?.[1]?.trim();
  if (quoted !== undefined) return { en, ja: quoted, note, suggested: JAPANESE.test(quoted) };
  // 「忘年会。研究室のは来週」のように訳の後ろに説明が続く行は、初めの文を訳と見る。後ろの（）の補足は落とす。
  const sentences = note.split("。").filter((part) => part.trim() !== "");
  const gloss = (sentences[0] ?? "").replace(/\s*[（(][^）)]*[）)]\s*$/, "").trim();
  const ja = JAPANESE.test(gloss) && gloss.length <= MAX_CALL_JA ? gloss : "";
  // 英文の行（文の終わりの記号がある）の後ろは、訳ではなく説明のことが多い。
  const suggested = ja !== "" && sentences.length === 1 && !/[.!?]$/.test(en);
  return { en, ja, note, suggested };
}

/** 通話のまとめから作ったカードの場面。カードの画面で、表の上に出す。 */
export const CALL_SCENE = "通話のまとめ";

/** 画面から届いた、カードにする表現。 */
export interface CallCard {
  readonly ja: string;
  readonly en: string;
}

/** 1 回で記録を付けられる練習の数。毎日の練習に分を、毎週の練習に 1 回を、両方付けられる。 */
export const MAX_CALL_ITEMS = 2;

/** 届いたカードの並びを確かめて型に直す。日本語の面は日本語を、英語の面は日本語を含まない文を求める。 */
export function parseCallCards(value: unknown, path: string): CallCard[] {
  if (!Array.isArray(value) || value.length > MAX_CALL_CARDS) {
    throw new InvalidInput(`Write ${path} as a list of up to ${MAX_CALL_CARDS} cards`);
  }
  return value.map((card: unknown, i) => {
    const { ja, en } = readRecord(card, `${path}[${i}]`);
    const front = readText(ja, `${path}[${i}].ja`, MAX_CALL_JA);
    const back = readText(en, `${path}[${i}].en`, MAX_CALL_EN);
    if (!JAPANESE.test(front)) throw new InvalidInput(`Write ${path}[${i}].ja in Japanese`);
    if (JAPANESE.test(back) || !LATIN.test(back)) throw new InvalidInput(`Write ${path}[${i}].en in English`);
    return { ja: front, en: back };
  });
}
