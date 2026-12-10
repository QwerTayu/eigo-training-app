// 今日の画面の、練習のシートに出す文と選び。画面の部品は PracticeSheet.tsx にある。
import type { Day } from "../domain/day.ts";
import { type Activity, MAX_AMOUNT, type MinutesTarget, type PracticeItem } from "../domain/menu.ts";
import { InvalidInput } from "../domain/parse.ts";
import { type Difficulty, type ItemSource, parseSource, type Source } from "../domain/sources.ts";
import type { DailyProgress, WeeklyProgress } from "../domain/today.ts";
import { range, shortUrl } from "./format.ts";
import { shortDate } from "./recording-screen.ts";

export type Progress = DailyProgress | WeeklyProgress;

/** アプリの中で練習する画面。シートと、今日の画面の下のボタンから進む。 */
export const ACTIVITY: Readonly<Record<Activity, { hash: string; next: string; start: string; without: string }>> = {
  cards: { hash: "#cards", next: "カードの続きから", start: "カードの画面で始める", without: "カードを使わずに" },
  recording: { hash: "#recording", next: "録音の画面へ", start: "録音の画面で始める", without: "録音せずに" },
};

export const unitOf = (item: PracticeItem) => (item.cadence === "daily" ? "分" : "回");

/** シートで選べる分数。下の分数の 5 分前から 5 分ずつ 4 つ。1 分より少なくも、MAX_AMOUNT より多くもしない。 */
export function minuteChoices({ min }: MinutesTarget): number[] {
  return [min - 5, min, min + 5, min + 10, min + 15].filter((minutes) => minutes >= 1 && minutes <= MAX_AMOUNT).slice(0, 4);
}

/** シートの見出しの下の一言。`毎日 10 分、今日は 10 分 済み`、`今週 1 / 1〜2 回` */
export function sheetNote(progress: Progress): string {
  if ("count" in progress) return `今週 ${progress.count} / ${range(progress.item.target)} 回`;
  const { item, minutes, met } = progress;
  return `${item.optional ? "任意、" : ""}毎日 ${range(item.target)} 分、今日は ${minutes} 分${met ? " 済み" : ""}`;
}

/** 教材の欄に書いたもの。URL が空なら教材は付けない。URL の形が違えば送らない。 */
export type SourceInput = { readonly kind: "empty" } | { readonly kind: "ready"; readonly source: Source } | { readonly kind: "invalid" };

export function readSourceInput(url: string, memo: string): SourceInput {
  if (url.trim() === "") return { kind: "empty" };
  try {
    return { kind: "ready", source: parseSource({ url, memo }, "source") };
  } catch (error) {
    if (error instanceof InvalidInput) return { kind: "invalid" };
    throw error;
  }
}

/** 貼り付けたか選んだ URL に添えるメモ。その練習で前に使った教材なら、メモを書いたいちばん新しい記録のメモ。 */
export function memoFor(sources: readonly ItemSource[] | null, url: string): string {
  const input = readSourceInput(url, "");
  if (input.kind !== "ready") return "";
  return sources?.find((source) => source.url === input.source.url)?.memo ?? "";
}

/** シートに並べる、前に使った教材の数。 */
const MAX_PICKS = 5;

/** 難しさの感想の札。シートに、この順で並べる。 */
export const DIFFICULTY_TEXT: Readonly<Record<Difficulty, string>> = { right: "ちょうど", fast: "速すぎ", easy: "易しい" };

/** 前に使った教材の 1 行。題はメモか短くした URL、一言は `12月9日まで 2 日使った`。感想を付けていれば `・速すぎ` を足す。 */
export interface Pick {
  readonly source: ItemSource;
  readonly title: string;
  readonly note: string;
}

/** シートに並べる、その練習で前に使った教材。最後に付けたのが新しい順に MAX_PICKS まで。 */
export function picksOf(sources: readonly ItemSource[], today: Day): Pick[] {
  return sources.slice(0, MAX_PICKS).map((source) => ({
    source,
    title: source.memo ?? shortUrl(source.url),
    note: `${source.lastDay === today ? "今日" : shortDate(source.lastDay)}まで ${source.days} 日使った${source.difficulty === null ? "" : `・${DIFFICULTY_TEXT[source.difficulty]}`}`,
  }));
}
