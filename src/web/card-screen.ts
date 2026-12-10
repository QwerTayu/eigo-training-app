import type { CardCheckId, CardCheckSummary, CardVerdict, CheckedCard, CheckStage } from "../domain/card-checks.ts";
import { type Card, type CardId, type CardSession, DAILY_NEW_CARDS, type GenerateCardsInput, type ReviewResult } from "../domain/cards.ts";
import { grammarOf } from "../domain/grammar.ts";
import type { JobError, JobOf } from "../domain/jobs.ts";
import { EASIER_AT, HARDER_AT, LEVEL_INFO } from "../domain/level.ts";

/** カードの画面に出すもの。 */
export type CardScreen =
  /** 今日の残りの先頭のカード。`cleared / total` が進み。 */
  | { readonly kind: "card"; readonly card: Card; readonly cleared: number; readonly total: number }
  /** 文を作っている。 */
  | { readonly kind: "generating"; readonly job: JobOf<"generateCards"> }
  /** 文を作れなかった。 */
  | { readonly kind: "failed"; readonly error: JobError }
  /** まだ 1 枚もない。 */
  | { readonly kind: "empty" }
  /** 今日の分は終わり。新しいカードが 1 日の上限より少なければ、文を足せる。 */
  | { readonly kind: "done"; readonly cleared: number; readonly unseen: number; readonly canAdd: boolean };

/** 今日の残りがあれば、文を作っている間もカードを出す。残りがなければ、いちばん新しい仕事の様子を出す。 */
export function screenOf(session: CardSession): CardScreen {
  const { queue, cleared, unseen, cardCount, job } = session;
  const [card] = queue;
  if (card) return { kind: "card", card, cleared, total: cleared + queue.length };
  if (job?.status === "queued" || job?.status === "running") return { kind: "generating", job };
  if (job?.status === "failed") return { kind: "failed", error: job.error };
  if (cardCount === 0) return { kind: "empty" };
  return { kind: "done", cleared, unseen, canAdd: unseen < DAILY_NEW_CARDS };
}

/**
 * 答えを送ってから届くまでの間に出す、今日の分。帳面と同じく、言えたカードは外し、もう一度のカードは後ろに回す。
 * 届いた答えで置き換える。
 */
export function afterAnswer(session: CardSession, cardId: CardId, result: ReviewResult): CardSession {
  const card = session.queue.find(({ id }) => id === cardId);
  if (!card) return session;
  const rest = session.queue.filter(({ id }) => id !== cardId);
  return result === "said" ? { ...session, queue: rest, cleared: session.cleared + 1 } : { ...session, queue: [...rest, card] };
}

/**
 * 文を作っている間に出す、作る文の難しさと文法。録音の間違いが多いので選んだ文法は、そう書く。
 * 言えなかった言い回しを混ぜてもらうなら、その数も書く。
 */
export function batchText({ level, grammar, count, fromMistakes, missed = [] }: GenerateCardsInput): string {
  const { name, cefr } = LEVEL_INFO[level];
  const names = grammar.map((id) => `「${grammarOf(id).name}」`);
  const patterns = fromMistakes ? `録音で間違いの多い${names.join("と、")}` : names.join("と");
  const reuse = missed.length === 0 ? "" : `最近言えなかった言い回し ${missed.length} つも、場面に合えば使う。`;
  return `${name}（${cefr}）で、${patterns}を練習する文を ${count} 組作る。${reuse}`;
}

/** 答えに合わせて難しさを変えたときの知らせ。変えていなければ null。 */
export function levelChangeText({ level, levelChange }: GenerateCardsInput): string | null {
  const { name } = LEVEL_INFO[level];
  switch (levelChange) {
    case "harder":
      return `言えたが ${tenths(HARDER_AT)} 割以上だったので、難しさを「${name}」に上げた`;
    case "easier":
      return `もう一度が ${tenths(EASIER_AT)} 割以上だったので、難しさを「${name}」に下げた`;
    case null:
      return null;
  }
}

const tenths = (ratio: number) => Math.round(ratio * 10);

/** `#cards/check/12` なら 12。 */
export function checkInHash(hash: string): CardCheckId | null {
  const match = /^#cards\/check\/(\d{1,15})$/.exec(hash);
  return match ? (Number(match[1]) as CardCheckId) : null;
}

/** 文字にしているか、確かめている途中か。 */
export function isWorking(stage: CheckStage): boolean {
  return stage === "transcribing" || stage === "judging";
}

/** 確かめが済んだか、できなかったときの知らせ。 */
export function checkNotice({ stage, returned }: CardCheckSummary): string {
  if (stage !== "done") return "前回の確かめができなかった";
  return returned ? `前回の確かめが済んだ。${returned} 枚を、もう一度に戻した` : "前回の確かめが済んだ。戻したカードはない";
}

/** 前回の確かめへのリンクに添える、いまの様子。済んで、戻したカードがなければ null。 */
export function checkLinkState({ stage, returned }: CardCheckSummary): string | null {
  if (isWorking(stage)) return "確かめている";
  if (stage !== "done") return "できなかった";
  return returned ? `${returned} 枚を戻した` : null;
}

/** 確かめた結果の一言。言えたにしたカードのうち、いくつを戻したか。 */
export function checkSummaryText(cards: readonly CheckedCard[], verdicts: readonly CardVerdict[]): string {
  const said = cards.filter(({ result }) => result === "said").length;
  const returned = verdicts.filter(({ returned }) => returned).length;
  if (returned > 0) return `言えたにした ${said} 枚のうち ${returned} 枚に直すところがあったので、もう一度に戻した。`;
  if (said > 0) return `言えたにした ${said} 枚に、戻すカードはなかった。`;
  return "どのカードも、もう一度にしていた。";
}
