import { type CardAnswer, firstTries, saidShare } from "./cards.ts";

/** カードの英文の難しさ。やさしいほど短く、よく使う語だけで書く。 */
export type Level = "easy" | "normal" | "hard";

export interface LevelInfo {
  /** 画面に出す名前。 */
  readonly name: string;
  readonly cefr: "A2" | "B1" | "B2";
  /** 英文の語数の目安。LLM にはこの幅で頼む。 */
  readonly words: readonly [min: number, max: number];
}

/** やさしい順。 */
export const LEVELS: readonly Level[] = ["easy", "normal", "hard"];

export const LEVEL_INFO: Readonly<Record<Level, LevelInfo>> = {
  easy: { name: "やさしい", cefr: "A2", words: [4, 8] },
  normal: { name: "ふつう", cefr: "B1", words: [6, 12] },
  hard: { name: "難しい", cefr: "B2", words: [8, 16] },
};

export const DEFAULT_LEVEL: Level = "easy";

/** 目安の語数の上限を、これだけ超えた英文までは使う。もっと長い文は、難しさに合わないので落とす。 */
export const WORD_SLACK = 2;

export function isLevel(value: unknown): value is Level {
  return typeof value === "string" && Object.hasOwn(LEVEL_INFO, value);
}

/** 英文の語数。空白で区切って数え、I'll のような縮めた形は 1 語にする。 */
export function wordCount(en: string): number {
  return en.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

/** 難しさに合う長さか。 */
export function fitsLevel(en: string, level: Level): boolean {
  return wordCount(en) <= LEVEL_INFO[level].words[1] + WORD_SLACK;
}

/** 見るのは、最近の最初の答えのうち、これだけ。 */
export const LEVEL_WINDOW = 20;
/** 最初の答えがこれだけそろうまでは、難しさを変えない。1 回に作る文の数と同じ。 */
export const LEVEL_MIN_ANSWERS = 10;
/** 言えたがこの割合以上なら、1 段難しくする。 */
export const HARDER_AT = 0.8;
/** もう一度がこの割合以上なら、1 段やさしくする。 */
export const EASIER_AT = 0.4;

/** 答えに合わせて変えた向き。変えなければ null。 */
export type LevelChange = "harder" | "easier" | null;

/**
 * 次に作る文の難しさ。`answers` は、今の難しさで作ったカードへの答えで、古い順。
 * カードごと・日ごとの最初の答えだけを数え、最近の LEVEL_WINDOW 回で決める。
 * LEVEL_MIN_ANSWERS 回に届かなければ変えない。一番やさしい・一番難しいより先へは動かない。
 */
export function nextLevel(level: Level, answers: readonly CardAnswer[]): { level: Level; change: LevelChange } {
  const recent = firstTries(answers).slice(-LEVEL_WINDOW);
  if (recent.length < LEVEL_MIN_ANSWERS) return { level, change: null };
  const said = saidShare(recent);
  const index = LEVELS.indexOf(level);
  const harder = LEVELS[index + 1];
  const easier = LEVELS[index - 1];
  if (said >= HARDER_AT && harder) return { level: harder, change: "harder" };
  if (1 - said >= EASIER_AT && easier) return { level: easier, change: "easier" };
  return { level, change: null };
}
