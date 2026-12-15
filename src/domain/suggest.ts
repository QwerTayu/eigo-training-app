// 今日の画面の下のボタンで、次にどの練習をすすめるかと、そのわけを決める。
import { type PartPlan, partReason } from "./book.ts";
import { type Day, daysBetween, weekdayOf } from "./day.ts";
import type { Activity, DailyItem, PracticeItem } from "./menu.ts";
import { categoryName, MISTAKE_CATEGORIES, type MistakeCategory } from "./mistakes.ts";
import type { Feedback } from "./recordings.ts";
import type { DailyProgress, WeeklyProgress } from "./today.ts";

/** 復習のカードがこの枚数たまったら、カードの練習をすすめる。 */
export const DUE_CARDS_TO_SUGGEST = 10;
/** 録音からこの日数空いたら、録音の練習をすすめる。 */
export const RECORDING_GAP_DAYS = 3;
/** 前に測ってからこの日数たったら、測る録音をすすめる。 */
export const MEASURE_EVERY_DAYS = 28;
/** 前の録音の間違いの種類を、わけに添えるのに要る数。1 度だけの言い間違いは添えない。 */
export const MISTAKES_TO_NAME = 2;

/** おすすめを決めるのに、帳面から読むもの。日はどれも今日まで。 */
export interface NextSignals {
  /** 期日が来て、今日まだ答えていない復習のカードの数。 */
  readonly dueCards: number;
  /** 練習ごとの、最後に記録した日。記録のない練習は入らない。 */
  readonly lastDone: Readonly<Record<string, Day>>;
  /** いちばん新しい録音の日。測る録音も練習の録音も数える。 */
  readonly lastRecorded: Day | null;
  /** 添削したいちばん新しい録音で、多かった間違いの種類（mostCommonMistake）。 */
  readonly lastMistake: MistakeCategory | null;
  /** いちばん新しい測る録音の日。 */
  readonly lastMeasured: Day | null;
}

/** すすめるわけ。日数が null なのは、まだ一度もないとき。 */
export type NextReason =
  | { readonly kind: "dueCards"; readonly cards: number }
  | { readonly kind: "recordingGap"; readonly days: number | null; readonly mistake: MistakeCategory | null }
  | { readonly kind: "weeklyBehind"; readonly left: number; readonly daysLeft: number }
  | { readonly kind: "measuredDue"; readonly days: number | null }
  | { readonly kind: "gap"; readonly days: number | null }
  /** 区切りのある練習の、次の区切り。ほかにわけがないとき、todayView が gap の代わりに付ける。 */
  | { readonly kind: "part"; readonly plan: PartPlan };

/** 次にすすめる練習。昨日やった練習を、ほかにわけがなくてすすめるときは、わけを添えない。 */
export interface Suggestion {
  readonly item: PracticeItem;
  readonly reason: NextReason | null;
}

/**
 * 今日まだすることの残る練習（今日の分に届いていない毎日の練習と、今週の回数に届いていない毎週の練習）から、次の 1 つを選ぶ。
 * 決まりは上から順に見る。
 * 1. 復習のカードが DUE_CARDS_TO_SUGGEST 枚以上なら、カードの画面の練習。
 * 2. 録音から RECORDING_GAP_DAYS 日以上空いたか、まだ録音していなければ、録音の画面の練習。
 * 3. 今週の残りの回数が、今日を入れた残りの日数以上ある毎週の練習。遅れのいちばん大きいもの。
 * 4. 前に測ってから MEASURE_EVERY_DAYS 日以上たったか、まだ測っていなければ、録音の画面の練習。
 * 5. 任意でない毎日の練習のうち、最後にやってからいちばん日の空いたもの。まだやっていない練習がいちばん空いている。
 * 1、2、4 は任意の練習でもすすめる。どれにも当たらなければ null で、今日の目標に届いている。
 * 同じ決まりで並んだら、メニューの順で先のもの。
 */
export function suggestNext(
  view: { readonly today: Day; readonly daily: readonly DailyProgress[]; readonly weekly: readonly WeeklyProgress[] },
  signals: NextSignals,
): Suggestion | null {
  const { today } = view;
  const open = view.daily.filter(({ met }) => !met);
  const since = (day: Day | null) => (day === null ? null : daysBetween(day, today));
  const linked = (activity: Activity): DailyItem | undefined => open.find(({ item }) => item.activity === activity)?.item;

  const cards = linked("cards");
  if (cards && signals.dueCards >= DUE_CARDS_TO_SUGGEST) return { item: cards, reason: { kind: "dueCards", cards: signals.dueCards } };

  const recording = linked("recording");
  const recorded = since(signals.lastRecorded);
  if (recording && (recorded === null || recorded >= RECORDING_GAP_DAYS)) {
    return { item: recording, reason: { kind: "recordingGap", days: recorded, mistake: signals.lastMistake } };
  }

  const daysLeft = 7 - weekdayOf(today);
  const behind = view.weekly
    .map(({ item, count }) => ({ item, left: item.target.min - count }))
    .filter(({ left }) => left > 0 && left >= daysLeft)
    .reduce<{ item: PracticeItem; left: number } | null>((most, next) => (most === null || next.left > most.left ? next : most), null);
  if (behind) return { item: behind.item, reason: { kind: "weeklyBehind", left: behind.left, daysLeft } };

  const measured = since(signals.lastMeasured);
  if (recording && (measured === null || measured >= MEASURE_EVERY_DAYS)) {
    return { item: recording, reason: { kind: "measuredDue", days: measured } };
  }

  const gapOf = (item: PracticeItem) => since(signals.lastDone[item.id] ?? null) ?? Number.POSITIVE_INFINITY;
  const longest = open
    .filter(({ item }) => !item.optional)
    .reduce<DailyItem | null>((most, { item }) => (most === null || gapOf(item) > gapOf(most) ? item : most), null);
  if (!longest) return null;
  const gap = gapOf(longest);
  if (gap === Number.POSITIVE_INFINITY) return { item: longest, reason: { kind: "gap", days: null } };
  return { item: longest, reason: gap >= 2 ? { kind: "gap", days: gap } : null };
}

/** 添削でいちばん多かった間違いの種類。「その他」と種類のない間違いは数えず、MISTAKES_TO_NAME に届かなければ null。同じ数なら種類の並びで先のもの。 */
export function mostCommonMistake(feedback: Feedback | null): MistakeCategory | null {
  if (!feedback) return null;
  const counts = new Map<MistakeCategory, number>();
  for (const { category } of feedback.mistakes) {
    if (category !== null && category !== "other") counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  const [most] = MISTAKE_CATEGORIES.map(({ id }) => ({ id, count: counts.get(id) ?? 0 })).sort((a, b) => b.count - a.count);
  return most && most.count >= MISTAKES_TO_NAME ? most.id : null;
}

/** 下のボタンと通知に添える、すすめるわけの一言。`復習のカードが 12 枚たまっている` */
export function nextReason(reason: NextReason): string {
  switch (reason.kind) {
    case "dueCards":
      return `復習のカードが ${reason.cards} 枚たまっている`;
    case "recordingGap": {
      const gap = reason.days === null ? "まだ録音していない" : `録音から ${reason.days} 日空いている`;
      return reason.mistake === null ? gap : `${gap}。前は${categoryName(reason.mistake)}の間違いが多かった`;
    }
    case "weeklyBehind":
      return `今週あと ${reason.left} 回、残り ${reason.daysLeft} 日`;
    case "measuredDue":
      return reason.days === null ? "まだ測る録音をしていない" : `前に測ってから ${Math.floor(reason.days / 7)} 週たった`;
    case "gap":
      return reason.days === null ? "まだやっていない" : `前にやってから ${reason.days} 日空いている`;
    case "part":
      return partReason(reason.plan);
  }
}
