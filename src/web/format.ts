import { type Day, weekdayOf } from "../domain/day.ts";
import type { MinutesTarget, TimesTarget } from "../domain/menu.ts";
import { categoryName } from "../domain/mistakes.ts";
import type { NextReason } from "../domain/suggest.ts";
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
export function dailyNote({ item, minutes, met }: DailyProgress): string {
  if (met) return `${minutes} 分 済み`;
  if (minutes > 0) return `いま ${minutes} / ${item.target.min} 分`;
  return item.optional ? `任意、${range(item.target)} 分` : `${range(item.target)} 分`;
}

/** 下のボタンに添える、すすめるわけの一言。`復習のカードが 12 枚たまっている` */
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
  }
}
