import { InvalidInput, readInteger, readMatching, readRecord, readText } from "./parse.ts";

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
}

/** 毎日の練習は分で、毎週の練習は回で数える。 */
export interface DailyItem extends ItemBase {
  readonly cadence: "daily";
  readonly target: MinutesTarget;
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
const MAX_ITEMS = 30;
const MAX_LABEL = 40;
export const ITEM_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** 届いたメニューを確かめて型に直す。1 か所でも間違っていれば InvalidInput にする。 */
export function parseMenu(value: unknown): Menu {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ITEMS) {
    throw new InvalidInput(`Write the menu as a list of 1 to ${MAX_ITEMS} items`);
  }
  const menu = value.map((item: unknown, i) => readItem(item, `menu[${i}]`));
  const ids = new Set(menu.map(({ id }) => id));
  if (ids.size !== menu.length) throw new InvalidInput("Give each menu item its own id");
  return menu;
}

function readItem(value: unknown, path: string): PracticeItem {
  const { id, label, cadence, target, optional = false } = readRecord(value, path);
  const base = {
    id: readMatching(id, `${path}.id`, ITEM_ID, "lower-case letters, digits and -"),
    label: readText(label, `${path}.label`, MAX_LABEL),
    optional: readBoolean(optional, `${path}.optional`),
  };
  const targetPath = `${path}.target`;
  const { kind, min, max } = readRecord(target, targetPath);
  if (cadence === "daily" && kind === "minutes") {
    const least = readInteger(min, `${targetPath}.min`, 1, MAX_AMOUNT);
    if (max === undefined) return { ...base, cadence, target: { kind, min: least } };
    return { ...base, cadence, target: { kind, min: least, max: readInteger(max, `${targetPath}.max`, least, MAX_AMOUNT) } };
  }
  if (cadence === "weekly" && kind === "times") {
    const least = readInteger(min, `${targetPath}.min`, 1, MAX_AMOUNT);
    return { ...base, cadence, target: { kind, min: least, max: readInteger(max, `${targetPath}.max`, least, MAX_AMOUNT) } };
  }
  throw new InvalidInput(`Give ${path} cadence "daily" with target kind "minutes", or "weekly" with "times"`);
}

function readBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw new InvalidInput(`Set ${path} to true or false`);
  return value;
}
