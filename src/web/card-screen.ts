import { type Card, type CardId, type CardSession, DAILY_NEW_CARDS, type ReviewResult } from "../domain/cards.ts";
import type { JobError, JobOf } from "../domain/jobs.ts";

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
