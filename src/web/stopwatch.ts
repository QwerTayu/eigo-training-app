// 練習のシートのストップウォッチ。時刻の差で数え、この端末のブラウザに練習ごとに覚えるので、アプリを閉じても数え続ける。
import { MAX_AMOUNT } from "../domain/menu.ts";

/** 止めた分までの長さと、動いていれば動かし始めた時刻（Date.now の値）。押していない練習には、ない。 */
export interface Stopwatch {
  readonly elapsedMs: number;
  readonly startedAt: number | null;
}

const MINUTE_MS = 60_000;

/** `now` までに数えた長さ。端末の時計が戻っても、負にしない。 */
export function elapsedOf({ elapsedMs, startedAt }: Stopwatch, now: number): number {
  return elapsedMs + (startedAt === null ? 0 : Math.max(0, now - startedAt));
}

/** 始めるか、止めたところから続ける。 */
export const startWatch = (watch: Stopwatch | null, now: number): Stopwatch => ({ elapsedMs: watch?.elapsedMs ?? 0, startedAt: now });

/** 止める。続けると、止めたところから数える。 */
export const stopWatch = (watch: Stopwatch, now: number): Stopwatch => ({ elapsedMs: elapsedOf(watch, now), startedAt: null });

/** やった分数に入れる分。いちばん近い分にし、1 分より少なくも、MAX_AMOUNT より多くもしない。7:42 は 8、7:20 は 7。 */
export function minutesOf(elapsedMs: number): number {
  return Math.min(MAX_AMOUNT, Math.max(1, Math.round(elapsedMs / MINUTE_MS)));
}

/** `07:42`。1 時間を超えても分で数える（`75:03`）。 */
export function clockText(elapsedMs: number): string {
  const seconds = Math.floor(elapsedMs / 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
}

/** 覚えておく場所。ブラウザでは localStorage で、読むだけで投げることがあるので、関数で渡す。テストでは代わりを渡す。 */
export type WatchStorage = () => Pick<Storage, "getItem" | "setItem" | "removeItem">;

const keyOf = (itemId: string) => `stopwatch.${itemId}`;

/** 覚えたストップウォッチを読む。読めないか、形が違えば、押していないものとする。 */
export function loadWatch(storage: WatchStorage, itemId: string): Stopwatch | null {
  try {
    const value: unknown = JSON.parse(storage().getItem(keyOf(itemId)) ?? "null");
    if (typeof value !== "object" || value === null) return null;
    const { elapsedMs, startedAt } = value as Record<string, unknown>;
    const time = (number: unknown) => typeof number === "number" && Number.isFinite(number) && number >= 0;
    if (!time(elapsedMs) || !(startedAt === null || time(startedAt))) return null;
    return { elapsedMs: elapsedMs as number, startedAt: startedAt as number | null };
  } catch {
    return null;
  }
}

/** 覚える。null なら消す。書けなければ（プライベートブラウズなど）、シートを開いている間だけ数える。 */
export function saveWatch(storage: WatchStorage, itemId: string, watch: Stopwatch | null): void {
  try {
    if (watch === null) storage().removeItem(keyOf(itemId));
    else storage().setItem(keyOf(itemId), JSON.stringify(watch));
  } catch {
    // 書けない。開いている間だけ数える。
  }
}
