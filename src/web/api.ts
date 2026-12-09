import type { TodayView } from "../domain/today.ts";

/** うまくいかなかったわけ。`signIn` は Access のログインが切れたもの。 */
export type Failure = "signIn" | "notUndoable" | "offline" | "failed";

export class ApiError extends Error {
  override readonly name = "ApiError";
  readonly failure: Failure;

  constructor(failure: Failure) {
    super(failure);
    this.failure = failure;
  }
}

/** 自分の Worker の答えなので、形は TodayView のとおりに届く。 */
async function call(path: string, body?: unknown): Promise<TodayView> {
  const init: RequestInit =
    body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const response = await fetch(path, init).catch(() => {
    throw new ApiError("offline");
  });
  if (response.ok) return (await response.json()) as TodayView;
  const { reason } = (await response.json().catch(() => ({}))) as { reason?: unknown };
  throw new ApiError(reason === "signIn" || reason === "notUndoable" ? reason : "failed");
}

export const fetchToday = () => call("/api/today");
export const logPractice = (itemId: string, amount: number) => call("/api/log", { itemId, amount });
export const undoEntry = (entryId: number) => call("/api/log/undo", { entryId });

export function failureOf(error: unknown): Failure {
  return error instanceof ApiError ? error.failure : "failed";
}
