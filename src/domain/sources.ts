import type { Day } from "./day.ts";
import { InvalidInput, readRecord, readText } from "./parse.ts";

/** 教材の URL。http か https で、URL の形に直したもの（`new URL().href`）。同じ教材かは、この文字で比べる。 */
export type SourceUrl = string & { readonly __brand: "SourceUrl" };

/** ブラウザにも Worker にもある WHATWG の URL。domain は ES の型だけで確かめるので、使うところだけを書く。 */
declare const URL: new (input: string) => { readonly protocol: string; readonly href: string };

export const MAX_URL = 2048;
export const MAX_MEMO = 200;

/** 記録に付ける教材。メモは、記事の題など。 */
export interface Source {
  readonly url: SourceUrl;
  readonly memo: string | null;
}

/** 教材を付けた記録 1 件。 */
export interface SourceEntry extends Source {
  readonly entryId: number;
  readonly day: Day;
  readonly itemId: string;
  /** 今のメニューでの練習の名前。メニューから消した練習なら null。 */
  readonly itemLabel: string | null;
}

/** 教材を付けた記録。新しい順。 */
export interface SourcesView {
  readonly entries: readonly SourceEntry[];
}

/**
 * 教材の難しさの感想。fast は「速すぎ」（話すのが速い）、hard は「難しい」（語や中身が難しい）、right は「ちょうど」、
 * easy は「易しい」、slow は「遅すぎ」（話すのが遅い）。
 */
export type Difficulty = "fast" | "hard" | "right" | "easy" | "slow";
export const DIFFICULTIES: readonly Difficulty[] = ["fast", "hard", "right", "easy", "slow"];

/** 記録に付ける教材と、そのときの難しさの感想。感想は押さなければ null。教材のない記録に感想は付かない。 */
export interface SourceLog {
  readonly source: Source;
  readonly difficulty: Difficulty | null;
}

/** 1 つの練習に付けた教材を、URL ごとにまとめたもの。メモは、メモを書いたいちばん新しい記録のもの。 */
export interface ItemSource extends Source {
  /** この教材を付けた記録のある日の数。今日の記録も入る。 */
  readonly days: number;
  /** この教材を付けた、いちばん新しい記録の日。 */
  readonly lastDay: Day;
  /** 感想を付けた、いちばん新しい記録の感想。付けたことがなければ null。 */
  readonly difficulty: Difficulty | null;
}

/** 1 つの練習に付けた教材。最後に付けたのが新しい順。 */
export interface ItemSourcesView {
  readonly sources: readonly ItemSource[];
}

/** 今日この教材で練習すると、何日目になるか。今日もう記録していれば、今日を 2 度数えない。付けたことがなければ 1。 */
export function dayWith(sources: readonly ItemSource[], url: SourceUrl, today: Day): number {
  const used = sources.find((source) => source.url === url);
  if (used === undefined) return 1;
  return used.lastDay === today ? used.days : used.days + 1;
}

/** 届いた URL を確かめて、URL の形に直す。http と https のほかは断る。 */
export function parseSourceUrl(value: unknown, path: string): SourceUrl {
  const url = readUrl(readText(value, path, MAX_URL));
  if (url?.protocol !== "http:" && url?.protocol !== "https:") {
    throw new InvalidInput(`Write ${path} as a URL that starts with http:// or https://`);
  }
  if (url.href.length > MAX_URL) throw new InvalidInput(`Keep ${path} within ${MAX_URL} characters`);
  return url.href as SourceUrl;
}

function readUrl(text: string) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** 届いた教材を確かめる。メモは書かないか、空なら null。 */
export function parseSource(value: unknown, path: string): Source {
  const { url, memo } = readRecord(value, path);
  const blank = memo === undefined || memo === null || (typeof memo === "string" && memo.trim() === "");
  return { url: parseSourceUrl(url, `${path}.url`), memo: blank ? null : readText(memo, `${path}.memo`, MAX_MEMO) };
}

/** 記録に付けて届いた教材と感想を確かめる。どちらもなければ null。感想は、教材と一緒にだけ受ける。 */
export function parseSourceLog(source: unknown, difficulty: unknown): SourceLog | null {
  const felt = difficulty === undefined || difficulty === null ? null : difficulty;
  if (source === undefined) {
    if (felt !== null) throw new InvalidInput("Send difficulty only with a source");
    return null;
  }
  if (felt !== null && !DIFFICULTIES.includes(felt as Difficulty)) throw new InvalidInput(`Set difficulty to one of ${DIFFICULTIES.map((d) => `"${d}"`).join(", ")}`);
  return { source: parseSource(source, "source"), difficulty: felt as Difficulty | null };
}
