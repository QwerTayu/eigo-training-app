// 通して録っている間の、カードごとの出す・めくる・答えるの時刻。時刻は performance.now() で受け、録音の始まりからのミリ秒で持つ。
import { type CardAttempt, MAX_CHECK_CARDS, MAX_CHECK_MS } from "../domain/card-checks.ts";
import type { CardId, ReviewResult } from "../domain/cards.ts";

/** 答えたところで、これだけ録っていれば止めて送り、次のカードから録り直す。MAX_CHECK_MS で途中のカードを落とさないため。 */
export const ROTATE_CHECK_MS = MAX_CHECK_MS - 60_000;
/** 出す・めくる・答えるのどれもないまま、これだけ過ぎたら止めて送る。画面を開いたまま置いた間を録らない。 */
export const CHECK_IDLE_MS = 90_000;

export interface Timeline {
  /** 録り始めた時刻。 */
  readonly startedAt: number;
  /** いちばん新しい、出す・めくる・答えるの時刻。 */
  readonly lastAt: number;
  /** 答えたカード。送るのは、これだけ。 */
  readonly attempts: readonly CardAttempt[];
  /** 出しているカード。録っている間に出したカードだけで、まだ答えていない。 */
  readonly current: { readonly cardId: CardId; readonly shownMs: number; readonly flippedMs: number | null } | null;
}

/** 録り始める。`shown` は、そのとき出していて、まだめくっていないカード。 */
export function startTimeline(at: number, shown: CardId | null): Timeline {
  return { startedAt: at, lastAt: at, attempts: [], current: shown === null ? null : { cardId: shown, shownMs: 0, flippedMs: null } };
}

/** カードを出した。答えずに次のカードに替わったら、前のカードは送らない。 */
export function showCard(timeline: Timeline, cardId: CardId, at: number): Timeline {
  return { ...timeline, lastAt: at, current: { cardId, shownMs: msOf(timeline, at), flippedMs: null } };
}

/** めくった。出しているカードの、最初のめくりだけを残す。 */
export function flipCard(timeline: Timeline, cardId: CardId, at: number): Timeline {
  const { current } = timeline;
  if (current?.cardId !== cardId || current.flippedMs !== null) return { ...timeline, lastAt: at };
  return { ...timeline, lastAt: at, current: { ...current, flippedMs: msOf(timeline, at) } };
}

/** 答えた。録っている間に出してめくったカードなら、送るカードに足す。 */
export function answerCard(timeline: Timeline, cardId: CardId, result: ReviewResult, at: number): Timeline {
  const { current } = timeline;
  if (current?.cardId !== cardId || current.flippedMs === null) return { ...timeline, lastAt: at, current: null };
  const attempt: CardAttempt = { cardId, shownMs: current.shownMs, flippedMs: current.flippedMs, answeredMs: msOf(timeline, at), result };
  return { ...timeline, lastAt: at, attempts: [...timeline.attempts, attempt], current: null };
}

/**
 * 今止めて送るなら、そのわけ。
 * - `full`: 答えたところで、確かめる枚数の上限に届いたか、ROTATE_CHECK_MS を過ぎた。次のカードから録り直す。
 * - `long`: MAX_CHECK_MS に届いた。出しているカードは送らない。
 * - `idle`: CHECK_IDLE_MS の間、何もしなかった。出しているカードは送らない。
 */
export function endOf(timeline: Timeline, at: number): "full" | "long" | "idle" | null {
  const elapsed = at - timeline.startedAt;
  if (elapsed >= MAX_CHECK_MS) return "long";
  if (at - timeline.lastAt >= CHECK_IDLE_MS) return "idle";
  if (timeline.current === null && (timeline.attempts.length >= MAX_CHECK_CARDS || elapsed >= ROTATE_CHECK_MS)) return "full";
  return null;
}

const msOf = ({ startedAt }: Timeline, at: number) => Math.max(0, Math.round(at - startedAt));
