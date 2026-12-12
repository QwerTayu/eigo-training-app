/** TIME_ZONE での暦の 1 日。`YYYY-MM-DD`。 */
export type Day = string & { readonly __brand: "Day" };

const DAY_MS = 86_400_000;

/** `instant` が `timeZone` で何日か。 */
export function dayAt(instant: number, timeZone: string): Day {
  // en-CA は、年・月・日を YYYY-MM-DD の順に並べる。
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    instant,
  ) as Day;
}

/** 正しい暦の日だけを Day にする。 */
export function parseDay(value: string): Day | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value ? null : (value as Day);
}

export function addDays(day: Day, days: number): Day {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10) as Day;
}

/** `from` から `to` まで何日か。`to` が前なら負になる。 */
export function daysBetween(from: Day, to: Day): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** 月曜を 0、日曜を 6 とした曜日。 */
export function weekdayOf(day: Day): number {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/** `day` を含む週の月曜。 */
export function weekStart(day: Day): Day {
  return addDays(day, -weekdayOf(day));
}
