import type { CardId, CardSession, ReviewResult } from "../domain/cards.ts";
import type { Job, JobId, JobOf } from "../domain/jobs.ts";
import type { TodayView } from "../domain/today.ts";

/** うまくいかなかったわけ。`signIn` は Access のログインが切れたもの。`misconfigured` は LLM の設定が足りないもの。 */
export type Failure = "signIn" | "notUndoable" | "misconfigured" | "offline" | "failed";

export const FAILURE_TEXT: Readonly<Record<Failure, string>> = {
  signIn: "ログインが切れた。読み込み直すと、ログインの画面に進む",
  notUndoable: "あとの記録があるので、取り消せなかった",
  misconfigured: "LLM の設定が足りない。Worker の vars と secret を確かめる",
  offline: "つながらなかった。電波のあるところで、もう一度",
  failed: "うまくいかなかった。もう一度",
};

const KNOWN_REASONS: ReadonlySet<unknown> = new Set<Failure>(["signIn", "notUndoable", "misconfigured"]);

export class ApiError extends Error {
  override readonly name = "ApiError";
  readonly failure: Failure;

  constructor(failure: Failure) {
    super(failure);
    this.failure = failure;
  }
}

/** 自分の Worker の答えなので、形は T のとおりに届く。 */
async function call<T>(path: string, write?: { readonly body: unknown; readonly keepalive: boolean }): Promise<T> {
  const init: RequestInit =
    write === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(write.body),
          keepalive: write.keepalive,
        };
  const response = await fetch(path, init).catch(() => {
    throw new ApiError("offline");
  });
  if (response.ok) return (await response.json()) as T;
  const { reason } = (await response.json().catch(() => ({}))) as { reason?: unknown };
  throw new ApiError(KNOWN_REASONS.has(reason) ? (reason as Failure) : "failed");
}

/**
 * 書き込みは送った順に 1 つずつ送り、読むのは送った書き込みの答えが届いてから。
 * カードの答えが入れ替わらず、カードの画面を離れたときの記録を今日の画面が読み落とさない。
 */
let writes: Promise<unknown> = Promise.resolve();

/** `keepalive` の書き込みは画面を離れる間際に送るので、前の書き込みを待たずにすぐ送る。 */
function write<T>(path: string, body: unknown, { keepalive = false } = {}): Promise<T> {
  const sent = keepalive ? call<T>(path, { body, keepalive }) : writes.then(() => call<T>(path, { body, keepalive }));
  writes = Promise.all([writes, sent.catch(() => undefined)]);
  return sent;
}

const read = <T>(path: string): Promise<T> => writes.then(() => call<T>(path));

export const fetchToday = () => read<TodayView>("/api/today");
export const logPractice = (itemId: string, amount: number) => write<TodayView>("/api/log", { itemId, amount });
export const undoEntry = (entryId: number) => write<TodayView>("/api/log/undo", { entryId });

export const fetchCards = () => read<CardSession>("/api/cards/session");
export const reviewCard = (cardId: CardId, result: ReviewResult) => write<CardSession>(`/api/cards/${cardId}/review`, { result });
export const generateCards = () => write<JobOf<"generateCards">>("/api/cards/generate", {});
export const fetchJob = (jobId: JobId) => read<Job>(`/api/jobs/${jobId}`);
/** カードの画面で練習した分を記録する。画面を閉じる間際でも届くように keepalive で送る。 */
export const logMinutes = (itemId: string, minutes: number) => write<TodayView>("/api/log", { itemId, amount: minutes }, { keepalive: true });

export function failureOf(error: unknown): Failure {
  return error instanceof ApiError ? error.failure : "failed";
}
