import { addDays, type Day, weekStart } from "./day.ts";
import type { DailyItem, Menu, PracticeItem, WeeklyItem } from "./menu.ts";
import { type NextSignals, type Suggestion, suggestNext } from "./suggest.ts";

/** 記録 1 件。`unit` は、記録したときの練習の数え方。 */
export interface LogEntry {
  readonly id: number;
  readonly day: Day;
  readonly itemId: string;
  readonly unit: PracticeItem["target"]["kind"];
  readonly amount: number;
}

/** 今日のこの練習の、最後の記録。取り消せるのはこれだけ。 */
export type LastEntry = Pick<LogEntry, "id" | "amount">;

export interface DailyProgress {
  readonly item: DailyItem;
  /** 今日の分数。 */
  readonly minutes: number;
  readonly met: boolean;
  readonly lastEntry: LastEntry | null;
}

export interface WeeklyProgress {
  readonly item: WeeklyItem;
  /** 今週（月曜から）の回数。 */
  readonly count: number;
  readonly met: boolean;
  /** 今週でなく、今日の記録から選ぶ。 */
  readonly lastEntry: LastEntry | null;
}

/** 今日の画面に出すもの全部。 */
export interface TodayView {
  readonly today: Day;
  /** 今日の分数。メニューにない練習の記録も入る。 */
  readonly minutes: number;
  /** 毎日の目標の分数。 */
  readonly goal: number;
  readonly streak: number;
  readonly daily: readonly DailyProgress[];
  readonly weekly: readonly WeeklyProgress[];
  /** 下のボタンですすめる練習。null なら、今日の目標に届いている。 */
  readonly next: Suggestion | null;
}

/** 任意でない毎日の練習の、下の分数の合計。 */
export function dailyGoal(menu: Menu): number {
  return menu.reduce((sum, item) => (item.cadence === "daily" && !item.optional ? sum + item.target.min : sum), 0);
}

/**
 * 1 分でも記録した日が、今日か昨日から何日続いているか。
 * 今日がまだでも、昨日まで続いていれば切れていない。
 */
export function streak(practiced: ReadonlySet<Day>, today: Day): number {
  let day = practiced.has(today) ? today : addDays(today, -1);
  let length = 0;
  while (practiced.has(day)) {
    length++;
    day = addDays(day, -1);
  }
  return length;
}

/**
 * `entries` は今週の記録、`practiced` は分を記録した日。どちらも、ほかの日のものが混ざっていてよい。
 */
export function todayView(input: {
  readonly menu: Menu;
  readonly today: Day;
  readonly entries: readonly LogEntry[];
  readonly practiced: ReadonlySet<Day>;
  readonly signals: NextSignals;
}): TodayView {
  const { menu, today } = input;
  const monday = weekStart(today);
  const thisWeek = input.entries.filter(({ day }) => day >= monday && day <= today);
  const ofToday = thisWeek.filter(({ day }) => day === today);
  const sum = (entries: readonly LogEntry[], itemId: string, unit: LogEntry["unit"]) =>
    entries.reduce((total, entry) => (entry.itemId === itemId && entry.unit === unit ? total + entry.amount : total), 0);
  const lastEntry = (itemId: string): LastEntry | null =>
    ofToday.reduce<LastEntry | null>(
      (last, { id, itemId: of, amount }) => (of === itemId && id > (last?.id ?? 0) ? { id, amount } : last),
      null,
    );

  const daily = menu
    .filter((item): item is DailyItem => item.cadence === "daily")
    .map((item) => {
      const minutes = sum(ofToday, item.id, "minutes");
      return { item, minutes, met: minutes >= item.target.min, lastEntry: lastEntry(item.id) };
    });
  const weekly = menu
    .filter((item): item is WeeklyItem => item.cadence === "weekly")
    .map((item) => {
      const count = sum(thisWeek, item.id, "times");
      return { item, count, met: count >= item.target.min, lastEntry: lastEntry(item.id) };
    });

  return {
    today,
    minutes: ofToday.reduce((total, { unit, amount }) => (unit === "minutes" ? total + amount : total), 0),
    goal: dailyGoal(menu),
    streak: streak(input.practiced, today),
    daily,
    weekly,
    next: suggestNext({ today, daily, weekly }, input.signals),
  };
}
