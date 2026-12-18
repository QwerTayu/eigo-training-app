// 設定の画面で書きかけのものと、帳面に送る形をつなぐ。送る前に確かめるのは domain の parse で、ここは入力欄に出す一言を決める。
import { MAX_PART_NAME, MAX_QUESTIONS } from "../domain/book.ts";
import type { GrammarId } from "../domain/grammar.ts";
import { type Activity, itemFor, MAX_AMOUNT, MAX_STEP, MAX_STEPS, type Menu, parseMenu } from "../domain/menu.ts";
import { JAPANESE, MAX_TERM, MAX_TERMS, MAX_TERMS_LENGTH, type Topic } from "../domain/settings.ts";

/** 行ごとの、直すところ。行の名前（お題と練習は id）から、入力欄ごとの一言を引く。 */
export type RowProblems<Field extends string> = ReadonlyMap<string, Partial<Record<Field, string>>>;

/**
 * 新しいお題と練習の id。前に消したお題や練習と同じ id にすると、前の録音や記録がそちらに付くので、乱数で作る。
 * 画面には出さず、変えさせない。
 */
export function newId(prefix: "topic" | "item" | "part"): string {
  return `${prefix}-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

/** `index` の行を 1 つ上（-1）か下（1）に動かす。端では動かさない。 */
export function move<T>(list: readonly T[], index: number, by: -1 | 1): T[] {
  const next = [...list];
  const to = index + by;
  if (to < 0 || to >= list.length) return next;
  const [row] = next.splice(index, 1);
  if (row !== undefined) next.splice(to, 0, row);
  return next;
}

export function topicProblems(topics: readonly Topic[]): RowProblems<"title"> {
  return new Map(topics.flatMap(({ id, title }) => (title.trim() === "" ? [[id, { title: "名前を書く" }]] : [])));
}

/** 場面は id を持たないので、行の名前は並びの番号。 */
export function sceneProblems(scenes: readonly string[]): RowProblems<"text"> {
  const seen = new Set<string>();
  const problems = new Map<string, { text: string }>();
  scenes.forEach((text, i) => {
    const name = text.trim();
    if (name === "") problems.set(String(i), { text: "場面を書く" });
    else if (seen.has(name)) problems.set(String(i), { text: "同じ場面が、上にもある" });
    seen.add(name);
  });
  return problems;
}

/**
 * 1 行に 1 つ書く入力欄（固有名詞、好きなチャンネル、興味）の文字を、並びにする。全角の英数字は半角に、続いた空白は 1 つにする。
 * 空の行と、同じ行の 2 つ目は捨てる。
 */
export function linesOf(text: string): string[] {
  const lines = text.split("\n").map((line) => line.normalize("NFKC").replace(/\s+/g, " ").trim());
  return [...new Set(lines.filter((line) => line !== ""))];
}

/** 名前の文字を合わせた長さ。区切りは数えない。 */
export const termsLength = (terms: readonly string[]) => terms.join("").length;

/** 固有名詞の欄の、直すところの一言。なければ undefined。 */
export function termsProblem(terms: readonly string[]): string | undefined {
  if (terms.length > MAX_TERMS) return `${MAX_TERMS} 個までにする`;
  if (terms.some((term) => term.length > MAX_TERM)) return `1 つを ${MAX_TERM} 文字までにする`;
  if (terms.some((term) => JAPANESE.test(term))) return "かなと漢字を使わず、英語の書き方で書く";
  if (termsLength(terms) > MAX_TERMS_LENGTH) return `合わせて ${MAX_TERMS_LENGTH} 文字までにする`;
  return undefined;
}

/** 1 行に 1 つ書く欄の、直すところの一言。なければ undefined。 */
export function linesProblem(lines: readonly string[], maxCount: number, maxLength: number): string | undefined {
  if (lines.length > maxCount) return `${maxCount} 行までにする`;
  if (lines.some((line) => line.length > maxLength)) return `1 行を ${maxLength} 文字までにする`;
  return undefined;
}

/** 書きかけのメニューの練習。数は入力欄の文字のまま持ち、送るときに確かめる。 */
export interface ItemDraft {
  readonly id: string;
  readonly label: string;
  readonly cadence: "daily" | "weekly";
  readonly min: string;
  /** 毎日の練習では、空なら上はない。 */
  readonly max: string;
  readonly optional: boolean;
  /** すること。入力欄の文字のまま、1 行に 1 つ。 */
  readonly steps: string;
  readonly takesSource: boolean;
  readonly parts: readonly PartDraft[];
}

/** 書きかけの区切り。問題の数は入力欄の文字のまま持つ。 */
export interface PartDraft {
  readonly id: string;
  readonly name: string;
  readonly questions: string;
  readonly grammar: GrammarId | null;
}

/** 新しい区切りの問題の数。区切りの終わりのテストは 10 問のことが多い。 */
export const newPart = (): PartDraft => ({ id: newId("part"), name: "", questions: "10", grammar: null });

/** 書きかけのメニューの、直すところがありうる入力欄。parts は区切りのどれか。 */
export type ItemField = "label" | "min" | "max" | "steps" | "parts";

/** 書きかけのメニュー。画面との結び付けは練習の外に、画面ごとに 1 つ持つ。1 つの画面が 2 つの練習に結び付くことはない。 */
export interface MenuDraft {
  readonly items: readonly ItemDraft[];
  readonly links: Readonly<Record<Activity, string | null>>;
}

export function menuDraft(menu: Menu): MenuDraft {
  return {
    items: menu.map(({ id, label, cadence, target, optional, steps, takesSource, parts }) => ({
      id,
      label,
      cadence,
      min: String(target.min),
      max: target.max === undefined ? "" : String(target.max),
      optional,
      steps: steps.join("\n"),
      takesSource,
      parts: parts.map(({ id: partId, name, questions, grammar }) => ({ id: partId, name, questions: String(questions), grammar })),
    })),
    links: { cards: itemFor(menu, "cards")?.id ?? null, recording: itemFor(menu, "recording")?.id ?? null, call: itemFor(menu, "call")?.id ?? null },
  };
}

export const newItem = (): ItemDraft => ({
  id: newId("item"),
  label: "",
  cadence: "daily",
  min: "10",
  max: "",
  optional: false,
  steps: "",
  takesSource: false,
  parts: [],
});

/** 数え方を変える。毎週にするときは、空の上の回数を下と同じにし、画面との結び付けを外す。 */
export function setCadence(draft: MenuDraft, id: string, cadence: ItemDraft["cadence"]): MenuDraft {
  return {
    items: draft.items.map((item) =>
      item.id === id ? { ...item, cadence, max: cadence === "weekly" && item.max.trim() === "" ? item.min : item.max } : item,
    ),
    links: cadence === "weekly" ? unlink(draft.links, id) : draft.links,
  };
}

/** 画面を練習に結び付ける。その練習がほかの画面と結び付いていれば、そちらは外す。練習 1 つに画面は 1 つまで。 */
export function link(draft: MenuDraft, activity: Activity, id: string | null): MenuDraft {
  return { ...draft, links: { ...(id === null ? draft.links : unlink(draft.links, id)), [activity]: id } };
}

/** 練習を消す。その練習に結び付いていた画面は、どの練習とも結び付かなくなる。 */
export function removeItem(draft: MenuDraft, id: string): MenuDraft {
  return { items: draft.items.filter((item) => item.id !== id), links: unlink(draft.links, id) };
}

function unlink(links: MenuDraft["links"], id: string): MenuDraft["links"] {
  return {
    cards: links.cards === id ? null : links.cards,
    recording: links.recording === id ? null : links.recording,
    call: links.call === id ? null : links.call,
  };
}

/** 書きかけのメニューを、帳面に送るメニューにする。形が違えば InvalidInput。 */
export function menuOf({ items, links }: MenuDraft): Menu {
  const linked = new Map(Object.entries(links).flatMap(([activity, id]) => (id === null ? [] : [[id, activity]])));
  return parseMenu(
    items.map(({ id, label, cadence, min, max, optional, steps, takesSource, parts }) => {
      const daily = cadence === "daily";
      const most = daily && max.trim() === "" ? {} : { max: whole(max) };
      const activity = daily && linked.has(id) ? { activity: linked.get(id) } : {};
      const target = { kind: daily ? "minutes" : "times", min: whole(min), ...most };
      const written = parts.map(({ id: partId, name, questions, grammar }) => ({ id: partId, name, questions: whole(questions), grammar }));
      return { id, label, cadence, target, optional, steps: lines(steps), takesSource, parts: written, ...activity };
    }),
  );
}

export function menuProblems({ items }: MenuDraft): RowProblems<ItemField> {
  const problems = new Map<string, Partial<Record<ItemField, string>>>();
  for (const { id, label, cadence, min, max, steps, parts } of items) {
    const found: Partial<Record<ItemField, string>> = {};
    if (label.trim() === "") found.label = "名前を書く";
    const least = whole(min);
    const leastOk = least !== null && least >= 1 && least <= MAX_AMOUNT;
    if (!leastOk) found.min = `1 から ${MAX_AMOUNT} までの数を書く`;
    if (cadence === "weekly" && max.trim() === "") found.max = "毎週の練習は、上の回数も書く";
    else if (max.trim() !== "") {
      const floor = leastOk ? least : 1;
      const most = whole(max);
      if (most === null || most < floor || most > MAX_AMOUNT) found.max = `${floor} から ${MAX_AMOUNT} までの数を書く`;
    }
    const written = lines(steps);
    if (written.length > MAX_STEPS) found.steps = `${MAX_STEPS} 行までにする`;
    else if (written.some((step) => step.length > MAX_STEP)) found.steps = `1 行を ${MAX_STEP} 文字までにする`;
    const part = partProblem(parts);
    if (part !== undefined) found.parts = part;
    if (Object.keys(found).length > 0) problems.set(id, found);
  }
  return problems;
}

/** 区切りの、いちばん上の直すところ。`区切り 3 の名前を書く` */
function partProblem(parts: readonly PartDraft[]): string | undefined {
  for (const [i, { name, questions }] of parts.entries()) {
    const which = `区切り ${i + 1} の`;
    if (name.trim() === "") return `${which}名前を書く`;
    if (name.trim().length > MAX_PART_NAME) return `${which}名前を ${MAX_PART_NAME} 文字までにする`;
    const count = whole(questions);
    if (count === null || count < 1 || count > MAX_QUESTIONS) return `${which}問題の数を 1 から ${MAX_QUESTIONS} で書く`;
  }
  return undefined;
}

/** することの入力欄の文字を、行ごとに分ける。空の行は捨てる。 */
function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** 入力欄の文字を整数にする。全角の数字も読む。数でなければ null。 */
function whole(text: string): number | null {
  const digits = text.normalize("NFKC").trim();
  return /^\d{1,4}$/.test(digits) ? Number(digits) : null;
}

/** 書きかけの通知の時刻。id は画面の行の名前で、帳面には送らない。時刻は `<input type="time">` の値のまま。 */
export interface ReminderDraft {
  readonly id: string;
  readonly time: string;
}

export const reminderDrafts = (times: readonly string[]): ReminderDraft[] => times.map((time, i) => ({ id: `r${i}`, time }));

/** 通知の時刻の、直すところ。空の時刻と、同じ時刻の 2 つ目。 */
export function reminderProblems(rows: readonly ReminderDraft[]): RowProblems<"time"> {
  const seen = new Set<string>();
  const problems = new Map<string, { time: string }>();
  for (const { id, time } of rows) {
    if (time === "") problems.set(id, { time: "時刻を書く" });
    else if (seen.has(time)) problems.set(id, { time: "同じ時刻が、上にもある" });
    seen.add(time);
  }
  return problems;
}
