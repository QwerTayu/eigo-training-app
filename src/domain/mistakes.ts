import type { ReasonedAnswer } from "./again-reasons.ts";
import type { CardCheck } from "./card-checks.ts";
import type { CardDraft } from "./cards.ts";
import { addDays, type Day } from "./day.ts";
import type { GrammarId } from "./grammar.ts";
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

/** 間違いを数える 1 回の日数。記録の画面の、ほかの「直近 4 週」と同じ。 */
export const MISTAKE_WINDOW_DAYS = 28;

/** 直近 MISTAKE_WINDOW_DAYS 日と、その前の同じ日数での数。 */
export interface MistakeCount {
  readonly recent: number;
  readonly before: number;
}

/** 記録の画面の、間違いの種類ごとの数。 */
export interface MistakeTable {
  /** 添削した録音の数。 */
  readonly recordings: MistakeCount;
  /** 確かめた、通して録ったカードの録音の数。 */
  readonly checks: MistakeCount;
  /** カードのもう一度に、自分で「文法を間違えた」とわけを付けた数。直近だけを数える。 */
  readonly own: number;
  /**
   * 種類ごとの間違いの数。`recent` と `before` は、録音の添削の間違いと、カードの確かめで文法の間違いとしたカード。
   * `own` は、自分で付けたわけ。同じ答えを確かめも数えることがあるので、足さずに分けておく。
   * 直近の多い順で、同じならその前の多い順、自分で付けた多い順、それも同じなら MISTAKE_CATEGORIES の順。
   * どの数もない種類は入れない。種類を足す前に添削した間違いは `category` が null で、いちばん後ろに置く。
   */
  readonly rows: readonly MistakeRow[];
}

export interface MistakeRow extends MistakeCount {
  readonly category: MistakeCategory | null;
  readonly own: number;
}

/**
 * `recordings` は添削した録音、`checks` はカードの確かめ、`reasoned` はわけを付けたもう一度で、どれも確かめる前のものや
 * 期間の外のものが混ざっていてよい。今日の分は直近に入れる。
 */
export function mistakeTable(
  recordings: readonly Pick<Recording, "day" | "feedback">[],
  checks: readonly Pick<CardCheck, "day" | "verdicts">[],
  reasoned: readonly ReasonedAnswer[],
  today: Day,
): MistakeTable {
  const recentFrom = addDays(today, 1 - MISTAKE_WINDOW_DAYS);
  const beforeFrom = addDays(recentFrom, -MISTAKE_WINDOW_DAYS);
  const counted = new Map<MistakeCategory | null, { recent: number; before: number; own: number }>();
  const row = (category: MistakeCategory | null) => {
    const found = counted.get(category) ?? { recent: 0, before: 0, own: 0 };
    counted.set(category, found);
    return found;
  };
  const totals = { recordings: { recent: 0, before: 0 }, checks: { recent: 0, before: 0 } };
  const count = (source: keyof typeof totals, day: Day, categories: readonly (MistakeCategory | null)[]) => {
    if (day > today || day < beforeFrom) return;
    const period = day >= recentFrom ? "recent" : "before";
    totals[source][period]++;
    for (const category of categories) row(category)[period]++;
  };
  for (const { day, feedback } of recordings) if (feedback) count("recordings", day, feedback.mistakes.map(({ category }) => category));
  for (const { day, verdicts } of checks) {
    if (verdicts) count("checks", day, verdicts.flatMap((verdict) => (verdict.verdict === "grammar-mistake" ? [verdict.category] : [])));
  }
  let own = 0;
  for (const { day, reason } of reasoned) {
    if (reason.kind !== "grammar" || day > today || day < recentFrom) continue;
    own++;
    row(reason.category).own++;
  }
  const order = (category: MistakeCategory | null) =>
    category === null ? MISTAKE_CATEGORIES.length : MISTAKE_CATEGORIES.findIndex(({ id }) => id === category);
  const rows = [...counted]
    .map(([category, count]) => ({ category, ...count }))
    .sort(
      (a, b) =>
        Number(a.category === null) - Number(b.category === null) ||
        b.recent - a.recent ||
        b.before - a.before ||
        b.own - a.own ||
        order(a.category) - order(b.category),
    );
  return { ...totals, own, rows };
}

/** 録音の間違いから先に練習する文法を決めるのに要る、直近の間違いの数。1 度だけの言い間違いでは変えない。 */
export const WEAK_MIN_MISTAKES = 2;

/**
 * 直近 MISTAKE_WINDOW_DAYS 日の添削で、間違いがいちばん多い文法の型。同じ数なら、新しい間違いのある方。
 * いちばん多くても WEAK_MIN_MISTAKES に届かなければ null。文法の型の分からない間違いは数えない。
 * `recordings` は添削した録音で、古い順。期間の外のものが混ざっていてよい。
 */
export function weakGrammar(recordings: readonly Pick<Recording, "day" | "feedback">[], today: Day): GrammarId | null {
  const from = addDays(today, 1 - MISTAKE_WINDOW_DAYS);
  const counted = new Map<GrammarId, { count: number; last: number }>();
  let at = 0;
  for (const { day, feedback } of recordings) {
    if (!feedback || day > today || day < from) continue;
    for (const { grammar } of feedback.mistakes) {
      at++;
      if (grammar !== null) counted.set(grammar, { count: (counted.get(grammar)?.count ?? 0) + 1, last: at });
    }
  }
  const [weakest] = [...counted].sort(([, a], [, b]) => b.count - a.count || b.last - a.last);
  return weakest && weakest[1].count >= WEAK_MIN_MISTAKES ? weakest[0] : null;
}
