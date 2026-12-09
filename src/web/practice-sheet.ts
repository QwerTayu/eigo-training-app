// 今日の画面の、練習のシートに出す文と選び。画面の部品は PracticeSheet.tsx にある。
import type { Day } from "../domain/day.ts";
import { type Activity, MAX_AMOUNT, type MinutesTarget, type PracticeItem } from "../domain/menu.ts";
import { InvalidInput } from "../domain/parse.ts";
import { parseSource, type Source } from "../domain/sources.ts";
import type { DailyProgress, WeeklyProgress } from "../domain/today.ts";
import { range } from "./format.ts";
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

/** 同じ教材を前にも記録していたときの一言。`前にも記録した（11月28日）` */
export function seenNote(day: Day, today: Day): string {
  return `前にも記録した（${day === today ? "今日" : shortDate(day)}）`;
}
