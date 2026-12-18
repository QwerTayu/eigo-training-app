import { type Part, parseParts } from "./book.ts";
import { InvalidInput, readBoolean, readInteger, readMatching, readRecord, readText } from "./parse.ts";

/** 1 日に何分か。`max` がなければ、上はない。 */
export interface MinutesTarget {
  readonly kind: "minutes";
  readonly min: number;
  readonly max?: number;
}

/** 1 週に何回か。 */
export interface TimesTarget {
  readonly kind: "times";
  readonly min: number;
  readonly max: number;
}

interface ItemBase {
  /** 記録が指す名前。メニューを入れ替えても、同じ練習には同じ id を使う。 */
  readonly id: string;
  readonly label: string;
  /** 任意の練習。毎日の目標の分数に入らない。 */
  readonly optional: boolean;
  /** すること。今日の画面のシートに、この順で番号を付けて出す。空なら出さない。 */
  readonly steps: readonly string[];
  /** 記録に教材の URL とメモを付ける練習。シートに URL の欄を出す。 */
  readonly takesSource: boolean;
  /** 本などの区切り。並びの順に進める。空でなければ、シートで区切りとテストの点数を記録に付ける。 */
  readonly parts: readonly Part[];
}

/** アプリの中の練習の画面。その画面で練習した分を、結び付けた毎日の練習に記録する。 */
export type ScreenActivity = "cards" | "recording";
/**
 * 練習に結び付けるもの。アプリの中の練習の画面か、英会話の通話のまとめ（`call`）。
 * `call` を結び付けた練習のシートには、まとめを貼る欄を出し、通話の分をその練習に記録する。
 */
export type Activity = ScreenActivity | "call";
const ACTIVITIES: ReadonlySet<unknown> = new Set<Activity>(["cards", "recording", "call"]);

/** 毎日の練習は分で、毎週の練習は回で数える。 */
export interface DailyItem extends ItemBase {
  readonly cadence: "daily";
  readonly target: MinutesTarget;
  /** この練習をする画面。書かなければ、どの画面とも結び付かない。 */
  readonly activity?: Activity;
}

export interface WeeklyItem extends ItemBase {
  readonly cadence: "weekly";
  readonly target: TimesTarget;
}

export type PracticeItem = DailyItem | WeeklyItem;

/** 画面に出す順に並ぶ。 */
export type Menu = readonly PracticeItem[];

/** 記録 1 件で足せる量の上限。 */
export const MAX_AMOUNT = 600;
export const MAX_ITEMS = 30;
export const MAX_LABEL = 40;
export const MAX_STEPS = 8;
export const MAX_STEP = 80;
export const ITEM_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** 届いたメニューを確かめて型に直す。1 か所でも間違っていれば InvalidInput にする。 */
export function parseMenu(value: unknown): Menu {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ITEMS) {
    throw new InvalidInput(`Write the menu as a list of 1 to ${MAX_ITEMS} items`);
  }
  const menu = value.map((item: unknown, i) => readItem(item, `menu[${i}]`));
  const ids = new Set(menu.map(({ id }) => id));
  if (ids.size !== menu.length) throw new InvalidInput("Give each menu item its own id");
  const linked = menu.flatMap((item) => (item.cadence === "daily" && item.activity !== undefined ? [item.activity] : []));
  if (new Set(linked).size !== linked.length) throw new InvalidInput("Link each activity to one menu item at most");
  return menu;
}

/** その画面で練習した分を記録する、毎日の練習。 */
export function itemFor(menu: Menu, activity: Activity): DailyItem | undefined {
  return menu.find((item): item is DailyItem => item.cadence === "daily" && item.activity === activity);
}

function readItem(value: unknown, path: string): PracticeItem {
  const { id, label, cadence, target, optional = false, steps = [], takesSource = false, parts = [], activity } = readRecord(value, path);
  const base = {
    id: readMatching(id, `${path}.id`, ITEM_ID, "lower-case letters, digits and -"),
    label: readText(label, `${path}.label`, MAX_LABEL),
    optional: readBoolean(optional, `${path}.optional`),
    steps: readSteps(steps, `${path}.steps`),
    takesSource: readBoolean(takesSource, `${path}.takesSource`),
    parts: parseParts(parts, `${path}.parts`),
  };
  const targetPath = `${path}.target`;
  const { kind, min, max } = readRecord(target, targetPath);
  if (cadence === "daily" && kind === "minutes") {
    const least = readInteger(min, `${targetPath}.min`, 1, MAX_AMOUNT);
    const minutes: MinutesTarget =
      max === undefined ? { kind, min: least } : { kind, min: least, max: readInteger(max, `${targetPath}.max`, least, MAX_AMOUNT) };
    const linked = activity === undefined ? {} : { activity: readActivity(activity, `${path}.activity`) };
    return { ...base, cadence, target: minutes, ...linked };
  }
  if (activity !== undefined) throw new InvalidInput(`Link ${path} to an activity only when it is a daily item`);
  if (cadence === "weekly" && kind === "times") {
    const least = readInteger(min, `${targetPath}.min`, 1, MAX_AMOUNT);
    return { ...base, cadence, target: { kind, min: least, max: readInteger(max, `${targetPath}.max`, least, MAX_AMOUNT) } };
  }
  throw new InvalidInput(`Give ${path} cadence "daily" with target kind "minutes", or "weekly" with "times"`);
}

function readSteps(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.length > MAX_STEPS) throw new InvalidInput(`Write ${path} as a list of up to ${MAX_STEPS} lines`);
  return value.map((step: unknown, i) => readText(step, `${path}[${i}]`, MAX_STEP));
}

function readActivity(value: unknown, path: string): Activity {
  if (!ACTIVITIES.has(value)) throw new InvalidInput(`Set ${path} to "cards", "recording" or "call"`);
  return value as Activity;
}
