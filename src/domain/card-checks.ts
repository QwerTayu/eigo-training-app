// カードの確かめ。カードの画面を通して録った音を文字にし、カードごとに、言った英語が意味の通じる正しい文かを LLM が確かめる。
// 自分で付ける「言えた」は、言い方の違いや小さな文法の間違いを見分けにくいので、あとから確かめて、間違っていればカードを戻す。
import type { CardId, ReviewResult } from "./cards.ts";
import type { Day } from "./day.ts";
import type { GrammarId } from "./grammar.ts";
import type { Job } from "./jobs.ts";
import type { MistakeCategory } from "./mistakes.ts";
import { InvalidInput, readInteger, readRecord } from "./parse.ts";
import type { TimedWord } from "./recordings.ts";

/** 帳面が付ける、確かめの番号。 */
export type CardCheckId = number & { readonly __brand: "CardCheckId" };

/** 1 回に録る長さの上限。届いたら画面が止めて送る。iPhone が録った音を WAV に直すときの重さも、これで抑える。 */
export const MAX_CHECK_MS = 5 * 60_000;
/** 1 回に確かめるカードの上限。1 回の LLM への頼みに収める。 */
export const MAX_CHECK_CARDS = 40;

/**
 * カード 1 枚を出してから答えるまで。ミリ秒は、録音の始まりから。
 * 話すのは、出してからめくるまで。同じカードを「もう一度」にして、また出せば、もう 1 つ並ぶ。
 */
export interface CardAttempt {
  readonly cardId: CardId;
  readonly shownMs: number;
  readonly flippedMs: number;
  readonly answeredMs: number;
  /** 自分で付けた答え。 */
  readonly result: ReviewResult;
}

/** 確かめるカード 1 枚。出したときのカードの文を写しておく。カードがあとで消えても、確かめた中身は残る。 */
export interface CheckedCard extends CardAttempt {
  readonly ja: string;
  readonly en: string;
  readonly alt: string | null;
  readonly grammar: GrammarId | null;
}

/**
 * LLM の判定。
 * - `ok`: 意味が通じ、文法も正しい。言い方は見本と違ってよい。
 * - `grammar-mistake`: 意味は通じるが、聞き手の気づく文法の間違いがある。
 * - `meaning-off`: 日本語の意味と違う、または足りない。
 * - `not-said`: このカードの英語を言っていない。
 */
export type Verdict = "ok" | "grammar-mistake" | "meaning-off" | "not-said";

export const VERDICTS: readonly Verdict[] = ["ok", "grammar-mistake", "meaning-off", "not-said"];

/** カード 1 枚の判定。`said` は、そのカードを出してからめくるまでに聞き取れた英語。何も聞き取れなければ空。 */
export type Judgment =
  | { readonly verdict: "ok" | "not-said"; readonly said: string }
  | {
      readonly verdict: "grammar-mistake";
      readonly said: string;
      /** 言った文を、直すところだけ直した英文。 */
      readonly corrected: string;
      /** なぜ直すか。日本語で短く。LLM が使える文を書かなかったら null。 */
      readonly reason: string | null;
      readonly category: MistakeCategory;
    }
  | { readonly verdict: "meaning-off"; readonly said: string; readonly corrected: string; readonly reason: string | null };

/** 判定と、言えたにしていたカードを、そのためにもう一度に戻したか。 */
export type CardVerdict = Judgment & { readonly returned: boolean };

/** 判定で、もう一度に戻すか。自分では言えたにしたのに、意味がずれたか文法を間違えていたカード。 */
export function overturns(result: ReviewResult, { verdict }: Judgment): boolean {
  return result === "said" && (verdict === "grammar-mistake" || verdict === "meaning-off");
}

/**
 * 通して録ったカードの録音 1 回。音そのものは、文字にするまでしか持たない。
 * `transcribed` は文字にできたか、`verdicts` は確かめられたら `cards` と同じ順に入る。
 */
export interface CardCheck {
  readonly id: CardCheckId;
  readonly day: Day;
  readonly createdAt: number;
  readonly durationMs: number;
  readonly cards: readonly CheckedCard[];
  readonly transcribed: boolean;
  readonly verdicts: readonly CardVerdict[] | null;
}

/** 文字にする仕事と、確かめる仕事に渡すもの。中身は、動かすときに帳面から読む。 */
export interface CardCheckJobInput {
  readonly checkId: CardCheckId;
}

/** 確かめる仕事の結果。`returned` は、もう一度に戻したカードの数。 */
export interface JudgeCardCheckResult {
  readonly judged: number;
  readonly returned: number;
}

/** 確かめが、いまどこまで進んだか。 */
export type CheckStage = "transcribing" | "transcribeFailed" | "judging" | "judgeFailed" | "done";

/** `job` は、その確かめのいちばん新しい仕事。 */
export function checkStageOf(check: Pick<CardCheck, "transcribed" | "verdicts">, job: Job | null): CheckStage {
  if (check.verdicts) return "done";
  if (job?.status === "failed") return job.kind === "transcribeCardCheck" ? "transcribeFailed" : "judgeFailed";
  return check.transcribed ? "judging" : "transcribing";
}

/** 確かめ 1 回の画面に出すもの。 */
export interface CardCheckView {
  readonly check: CardCheck;
  readonly job: Job | null;
}

/** カードの画面に出す、いちばん新しい確かめ。 */
export interface CardCheckSummary {
  readonly id: CardCheckId;
  readonly day: Day;
  readonly stage: CheckStage;
  readonly cards: number;
  /** もう一度に戻したカードの数。確かめるまでは null。 */
  readonly returned: number | null;
}

export function summaryOfCheck({ check, job }: CardCheckView): CardCheckSummary {
  const { id, day, cards, verdicts } = check;
  return {
    id,
    day,
    stage: checkStageOf(check, job),
    cards: cards.length,
    returned: verdicts === null ? null : verdicts.filter(({ returned }) => returned).length,
  };
}

/**
 * 届いたカードの並びを確かめる。1 枚から MAX_CHECK_CARDS 枚まで、時刻は出す・めくる・答えるの順で、
 * 出したのは録っている間（`durationMs` まで）。答えた時刻は、録音を止めた少しあとでもよい。
 */
export function parseAttempts(value: unknown, path: string, durationMs: number): CardAttempt[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CHECK_CARDS) {
    throw new InvalidInput(`Write ${path} as a list of 1 to ${MAX_CHECK_CARDS} cards`);
  }
  return value.map((item: unknown, i) => {
    const at = `${path}[${i}]`;
    const { cardId, shownMs, flippedMs, answeredMs, result } = readRecord(item, at);
    const shown = readInteger(shownMs, `${at}.shownMs`, 0, durationMs);
    const flipped = readInteger(flippedMs, `${at}.flippedMs`, shown, MAX_CHECK_MS * 2);
    const answered = readInteger(answeredMs, `${at}.answeredMs`, flipped, MAX_CHECK_MS * 2);
    if (result !== "said" && result !== "again") throw new InvalidInput(`Set ${at}.result to "said" or "again"`);
    return {
      cardId: readInteger(cardId, `${at}.cardId`, 1, Number.MAX_SAFE_INTEGER) as CardId,
      shownMs: shown,
      flippedMs: flipped,
      answeredMs: answered,
      result,
    };
  });
}

/** 出す少し前から聞く。whisper の語の時刻は、少し早めに出ることがある。 */
export const SPEAK_LEAD_MS = 300;
/** めくった少しあとまで聞く。言い終わる前にめくることがある。めくったあとに英語を読み上げた分は、入れない。 */
export const SPEAK_TAIL_MS = 800;

/**
 * 文字にした語を、カードごとの話した英語にする。語は、その真ん中の時刻が、出す SPEAK_LEAD_MS 前から
 * めくった SPEAK_TAIL_MS あとまでに入るカードのものにする。2 枚に入るときは、出してからめくるまでに近い方。
 * どのカードにも入らない語（めくったあとに読み上げた英語など）は捨てる。`cards` と同じ順に返す。
 */
export function heardPerCard(words: readonly TimedWord[], cards: readonly CardAttempt[]): string[] {
  const heard: string[][] = cards.map(() => []);
  for (const { word, start, end } of words.toSorted((a, b) => a.start - b.start)) {
    const mid = ((start + end) / 2) * 1000;
    let best = -1;
    let nearest = Number.POSITIVE_INFINITY;
    for (const [index, { shownMs, flippedMs }] of cards.entries()) {
      if (mid < shownMs - SPEAK_LEAD_MS || mid > flippedMs + SPEAK_TAIL_MS) continue;
      const distance = Math.max(shownMs - mid, mid - flippedMs, 0);
      if (distance < nearest) [best, nearest] = [index, distance];
    }
    heard[best]?.push(word);
  }
  return heard.map((list) => list.join(" "));
}
