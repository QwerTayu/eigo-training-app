// 毎日の目標に届いていない日に送る通知の、時刻と文を決める。
import type { Day } from "./day.ts";
import { InvalidInput } from "./parse.ts";
import { nextReason } from "./suggest.ts";
import type { TodayView } from "./today.ts";

/** TIME_ZONE での時刻。`HH:MM`（24 時間）。 */
export type ClockTime = string & { readonly __brand: "ClockTime" };

/** 通知の時刻の数の上限。 */
export const MAX_REMINDERS = 6;
/**
 * 時刻を過ぎてから、この分だけは送ってよい。Worker の cron は 5 分ごとに起き、遅れることもあるので、それより長くする。
 * これより遅れた時刻は、その日は送らない。
 */
export const REMINDER_WINDOW_MINUTES = 30;

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 通知の題。 */
export const REMINDER_TITLE = "英語の練習";

/** 端末に送る通知の中身。tag が同じ通知は、端末で前のものを置き換える。 */
export interface ReminderMessage {
  readonly title: string;
  readonly body: string;
  readonly tag: string;
}

export const REMINDER_TAG = "daily-reminder";

export function isClockTime(value: unknown): value is ClockTime {
  return typeof value === "string" && CLOCK.test(value);
}

/** 届いた時刻の並びを確かめ、早い順に並べる。同じ時刻の 2 つ目は断る。 */
export function parseReminderTimes(value: unknown, path: string): ClockTime[] {
  if (!Array.isArray(value) || value.length > MAX_REMINDERS) {
    throw new InvalidInput(`Write ${path} as a list of up to ${MAX_REMINDERS} times`);
  }
  const times = value.map((time: unknown, i) => {
    if (!isClockTime(time)) throw new InvalidInput(`Write ${path}[${i}] as HH:MM`);
    return time;
  });
  if (new Set(times).size !== times.length) throw new InvalidInput(`Give each time in ${path} its own value`);
  return times.toSorted();
}

/** `instant` が `timeZone` で何日の何時何分か。 */
export function clockAt(instant: number, timeZone: string): { readonly day: Day; readonly time: ClockTime } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: `${part("year")}-${part("month")}-${part("day")}` as Day, time: `${part("hour")}:${part("minute")}` as ClockTime };
}

const minutesOf = (time: ClockTime) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/**
 * 今送る時刻。過ぎてから REMINDER_WINDOW_MINUTES のうちで、今日まだ送っていない、いちばん遅い時刻。なければ null。
 * 日をまたいだ遅れは数えない（23:50 の時刻を、次の日の 0:10 には送らない）。
 */
export function dueReminder(times: readonly ClockTime[], sent: ReadonlySet<ClockTime>, now: ClockTime): ClockTime | null {
  const at = minutesOf(now);
  const due = times.filter((time) => !sent.has(time) && at >= minutesOf(time) && at - minutesOf(time) < REMINDER_WINDOW_MINUTES);
  return due.at(-1) ?? null;
}

/** 任意でない毎日の練習の、目標まで残っている分数。 */
export function minutesLeft(view: TodayView): number {
  return view.daily.reduce((sum, { item, minutes }) => (item.optional ? sum : sum + Math.max(0, item.target.min - minutes)), 0);
}

/** 今日の目標に届いていなければ、通知の文。届いていれば null。 */
export function reminderOf(view: TodayView): ReminderMessage | null {
  const left = minutesLeft(view);
  if (left === 0) return null;
  const next = view.next === null ? "" : `次は${view.next.item.label}${view.next.reason === null ? "" : `（${nextReason(view.next.reason)}）`}`;
  return { title: REMINDER_TITLE, body: `今日はあと ${left} 分。${next}`, tag: REMINDER_TAG };
}

/** 「試しに送る」の通知。目標に届いていても送る。 */
export function testReminderOf(view: TodayView): ReminderMessage {
  const left = minutesLeft(view);
  const body = left === 0 ? "今日の目標に届いている。" : (reminderOf(view)?.body ?? "");
  return { title: REMINDER_TITLE, body: `試しの通知。${body}`, tag: REMINDER_TAG };
}
