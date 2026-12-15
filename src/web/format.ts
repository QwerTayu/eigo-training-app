import { partNote } from "../domain/book.ts";
import { type Day, weekdayOf } from "../domain/day.ts";
import type { MinutesTarget, TimesTarget } from "../domain/menu.ts";
import type { DailyProgress } from "../domain/today.ts";

const WEEKDAYS = ["月", "火", "水", "木", "金", "土", "日"];

/** `12月9日 火曜` */
export function formatDay(day: Day): string {
  const [, month, date] = day.split("-").map(Number);
  return `${month}月${date}日 ${WEEKDAYS[weekdayOf(day)]}曜`;
}

/** `10`、`5〜30` */
export function range({ min, max }: MinutesTarget | TimesTarget): string {
  return max === undefined || max === min ? `${min}` : `${min}〜${max}`;
}

/** 教材の URL を、画面に並べる短い形にする。`example.com/articles/one?id=2` */
export function shortUrl(url: string): string {
  const { host, pathname, search } = new URL(url);
  return `${host.replace(/^www\./, "")}${pathname === "/" ? "" : pathname}${search}`;
}

/** 毎日の練習の下に出す一言。 */
export function dailyNote({ item, minutes, met, part }: DailyProgress): string {
  if (met) return `${minutes} 分 済み`;
  const amount =
    minutes > 0 ? `いま ${minutes} / ${item.target.min} 分` : item.optional ? `任意、${range(item.target)} 分` : `${range(item.target)} 分`;
  return part === null ? amount : `${amount}・${partNote(part)}`;
}

export { nextReason } from "../domain/suggest.ts";
