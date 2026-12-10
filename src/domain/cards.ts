import type { CardCheckSummary } from "./card-checks.ts";
import { addDays, type Day } from "./day.ts";
import type { GrammarId } from "./grammar.ts";
import type { JobOf } from "./jobs.ts";
import type { Level, LevelChange } from "./level.ts";
import { MAX_AMOUNT } from "./menu.ts";
import type { RecordingId } from "./recordings.ts";

/** 帳面が付ける、カードの番号。 */
export type CardId = number & { readonly __brand: "CardId" };

/** 場面の日本語の文と、その場で口にする英語。 */
export interface Card {
  readonly id: CardId;
  /** 場面の名前。作ったときの設定の場面のどれか。録音の間違いから作ったカードは、録音のお題の名前。 */
  readonly scene: string;
  readonly ja: string;
  readonly en: string;
  /** 作った時刻（ミリ秒）。 */
  readonly createdAt: number;
  /** 同じことの、もう 1 つの自然な言い方。裏の欄を足す前に作ったカードと、LLM が書かなかったカードにはない。 */
  readonly alt: string | null;
  /** このカードで練習する文法。 */
  readonly grammar: CardGrammar | null;
  /** 英文の中の決まった言い回しと、その意味。決まった言い回しがなければ null。 */
  readonly phrase: Phrase | null;
  /** 録音の添削の間違いから作ったカードなら、その間違い。LLM が場面から作ったカードは null。 */
  readonly origin: MistakeOrigin | null;
}

/** カードにした、録音の添削の間違い。 */
export interface MistakeOrigin {
  readonly recordingId: RecordingId;
  /** 録音で話した言い方。 */
  readonly said: string;
  /** なぜ直したか。日本語。 */
  readonly why: string;
}

export interface CardGrammar {
  readonly id: GrammarId;
  /** この文での使い方を、日本語で 1 行。 */
  readonly rule: string | null;
}

export interface Phrase {
  readonly en: string;
  readonly ja: string;
}

/** 番号が付く前のカード。LLM の答えから作る。 */
export type CardDraft = Omit<Card, "id" | "createdAt">;

/** 言えたか、もう一度か。 */
export type ReviewResult = "said" | "again";

/** Leitner の箱。1 は毎日出し、箱が上がるほど間を空ける。 */
export type Box = 1 | 2 | 3 | 4 | 5;

/** 言えたときに、今いる箱の日数だけ先に送ってから、1 つ上の箱に移す。 */
export const INTERVAL_DAYS: Readonly<Record<Box, number>> = { 1: 1, 2: 2, 3: 4, 4: 8, 5: 16 };

/** 一度でも答えたカードの、復習の状態。まだ答えていないカードには、ない。 */
export interface ReviewState {
  readonly box: Box;
  /** この日から出す。 */
  readonly due: Day;
  /** 最後に答えた日と時刻。「もう一度」にしたカードを、答えた順に後ろへ並べる。 */
  readonly reviewedOn: Day;
  readonly reviewedAt: number;
  /** 初めて答えた日。1 日に出す新しいカードの数を数える。 */
  readonly introducedOn: Day;
}

export interface CardWithState {
  readonly card: Card;
  readonly state: ReviewState | null;
}

/** 1 日に初めて出すカードの上限。 */
export const DAILY_NEW_CARDS = 10;
/** 1 回の仕事で作る文の数。 */
export const CARDS_PER_BATCH = 10;

/** 文を作る仕事に渡すもの。 */
export interface GenerateCardsInput {
  readonly scenes: readonly string[];
  readonly count: number;
  readonly level: Level;
  /** 練習する文法。1 つか 2 つで、最初のものを主に練習する。 */
  readonly grammar: readonly GrammarId[];
  /** 答えに合わせて、設定の難しさから変えた向き。 */
  readonly levelChange: LevelChange;
  /** `grammar` の最初の文法を、録音の添削の間違いが多いので選んだか。 */
  readonly fromMistakes: boolean;
  /**
   * 最近カードで言えなかった言い回しの、多いものから。いくつかの文で使ってもらう。
   * この欄を足す前に並べた仕事にはない。
   */
  readonly missed?: readonly string[];
}

/** 文を作る仕事の結果。`skipped` は、前からある英文と同じだったので入れなかった数。 */
export interface GenerateCardsResult {
  readonly added: number;
  readonly skipped: number;
}

/**
 * 答えたあとの状態。今日出す番でないカード（今日もう言えたもの、まだ先のもの）には null を返し、何も変えない。
 * 同じ答えを 2 度送っても、箱は 1 つしか進まない。
 */
export function review(
  state: ReviewState | null,
  result: ReviewResult,
  today: Day,
  now: number,
): ReviewState | null {
  if (state !== null && state.due > today) return null;
  const box = state?.box ?? 1;
  const answered = { reviewedOn: today, reviewedAt: now, introducedOn: state?.introducedOn ?? today };
  if (result === "again") return { box: 1, due: today, ...answered };
  return { box: Math.min(box + 1, 5) as Box, due: addDays(today, INTERVAL_DAYS[box]), ...answered };
}

/** 帳面に残る、カードへの答え 1 回。 */
export interface CardAnswer {
  readonly cardId: CardId;
  readonly day: Day;
  readonly result: ReviewResult;
}

/**
 * カードごと・日ごとの最初の答えだけを、元の順に残す。
 * その日の 2 回目からは、さっき見た英語を覚えていて言えることがあるので、言えるかどうかの手がかりにしない。
 */
export function firstTries<T extends CardAnswer>(answers: readonly T[]): T[] {
  const seen = new Set<string>();
  return answers.filter(({ cardId, day }) => {
    const key = `${cardId} ${day}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 言えたの割合。空なら 0。 */
export function saidShare(answers: readonly CardAnswer[]): number {
  return answers.length === 0 ? 0 : answers.filter(({ result }) => result === "said").length / answers.length;
}

/** 今日のカードの残りと、進み。 */
export interface CardQueue {
  /**
   * 出す順。今日出す番のカード、新しいカード（1 日の上限まで）、今日「もう一度」にしたカード。
   * 新しいカードは、録音の間違いから作ったものを先に出す。
   */
  readonly queue: readonly Card[];
  /** 今日言えたカードの数。 */
  readonly cleared: number;
  /** まだ一度も答えていないカードの数。 */
  readonly unseen: number;
  /** そのうち、作り直すときに捨てるカードの数。録音の間違いから作ったカードは捨てないので、数えない。 */
  readonly replaceable: number;
}

export function todayQueue(cards: readonly CardWithState[], today: Day, newLimit = DAILY_NEW_CARDS): CardQueue {
  const due: { card: Card; state: ReviewState }[] = [];
  const again: { card: Card; state: ReviewState }[] = [];
  const fresh: Card[] = [];
  let introduced = 0;
  let cleared = 0;
  for (const { card, state } of cards) {
    if (state === null) {
      fresh.push(card);
      continue;
    }
    if (state.introducedOn === today) introduced++;
    if (state.due > today) {
      if (state.reviewedOn === today) cleared++;
    } else {
      (state.reviewedOn === today ? again : due).push({ card, state });
    }
  }
  due.sort((a, b) => compare(a.state.due, b.state.due) || a.state.box - b.state.box || a.card.id - b.card.id);
  again.sort((a, b) => a.state.reviewedAt - b.state.reviewedAt);
  fresh.sort((a, b) => Number(b.origin !== null) - Number(a.origin !== null) || a.id - b.id);
  return {
    queue: [
      ...due.map(({ card }) => card),
      ...fresh.slice(0, Math.max(0, newLimit - introduced)),
      ...again.map(({ card }) => card),
    ],
    cleared,
    unseen: fresh.length,
    replaceable: fresh.filter(({ origin }) => origin === null).length,
  };
}

/**
 * 同じ英文かを見分ける鍵。大文字と小文字、空白の数、文末の記号、引用符の形の違いは同じと見る。
 * 帳面は、この鍵が同じカードを 2 枚目として入れない。
 */
export function englishKey(en: string): string {
  return en
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .replace(/[\s.!?]+$/, "")
    .trim();
}

/** 操作のない時間は、ここまでしか練習に数えない。画面を開いたまま置いても、分が増えすぎない。 */
export const IDLE_LIMIT_MS = 3 * 60_000;

/** カードの画面で練習した時間を、記録する分にする。1 枚でも答えたなら 1 分以上。 */
export function sessionMinutes(activeMs: number, reviewed: number): number {
  const minutes = Math.min(Math.round(activeMs / 60_000), MAX_AMOUNT);
  return reviewed > 0 ? Math.max(1, minutes) : minutes;
}

/** カードの画面に出すもの全部。 */
export interface CardSession extends CardQueue {
  readonly today: Day;
  /** 帳面にあるカードの数。 */
  readonly cardCount: number;
  /** いちばん新しい、文を作る仕事。 */
  readonly job: JobOf<"generateCards"> | null;
  /** カードの画面で練習した分を記録する、メニューの練習の id。結び付いた練習がなければ null。 */
  readonly logTo: string | null;
  /** いちばん新しい、通して録ったカードの確かめ。 */
  readonly check: CardCheckSummary | null;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
