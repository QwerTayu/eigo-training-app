// 今日の画面の、練習のシートに出す文と選び。画面の部品は PracticeSheet.tsx にある。
import type { Day } from "../domain/day.ts";
import type { JobErrorReason } from "../domain/jobs.ts";
import type { Candidate, MaterialLevel, MaterialsView } from "../domain/materials.ts";
import { MAX_AMOUNT, type MinutesTarget, type PracticeItem, type ScreenActivity } from "../domain/menu.ts";
import { InvalidInput } from "../domain/parse.ts";
import { type Difficulty, type ItemSource, parseSource, type Source } from "../domain/sources.ts";
import type { DailyProgress, WeeklyProgress } from "../domain/today.ts";
import { range, shortUrl } from "./format.ts";
import { shortDate } from "./recording-screen.ts";

export type Progress = DailyProgress | WeeklyProgress;

/** アプリの中で練習する画面。シートと、今日の画面の下のボタンから進む。 */
export const ACTIVITY: Readonly<Record<ScreenActivity, { hash: string; next: string; start: string; without: string }>> = {
  cards: { hash: "#cards", next: "カードの続きから", start: "カードの画面で始める", without: "カードを使わずに" },
  recording: { hash: "#recording", next: "録音の画面へ", start: "録音の画面で始める", without: "録音せずに" },
};

/** 練習を結び付けた、アプリの中の画面。通話のまとめを結び付けた練習と、結び付けていない練習は undefined。 */
export function screenOf(item: PracticeItem): ScreenActivity | undefined {
  return item.cadence === "daily" && item.activity !== "call" ? item.activity : undefined;
}

export const unitOf = (item: PracticeItem) => (item.cadence === "daily" ? "分" : "回");

/** シートで選べる分数。下の分数の 5 分前から 5 分ずつ 4 つ。1 分より少なくも、MAX_AMOUNT より多くもしない。 */
export function minuteChoices({ min }: MinutesTarget): number[] {
  return [min - 5, min, min + 5, min + 10, min + 15].filter((minutes) => minutes >= 1 && minutes <= MAX_AMOUNT).slice(0, 4);
}

/** ストップウォッチで測った分数が下の札になければ、後ろに足した札の並び。手で選び直せる。 */
export function withChoice(choices: readonly number[], minutes: number): number[] {
  return choices.includes(minutes) ? [...choices] : [...choices, minutes];
}

/** シートの見出しの下の一言。`毎日 10 分、今日は 10 分 済み`、`今週 1 / 1〜2 回` */
export function sheetNote(progress: Progress): string {
  if ("count" in progress) return `今週 ${progress.count} / ${range(progress.item.target)} 回`;
  const { item, minutes, met } = progress;
  return `${item.optional ? "任意、" : ""}毎日 ${range(item.target)} 分、今日は ${minutes} 分${met ? " 済み" : ""}`;
}

/** 教材の欄に書いたもの。URL が空なら教材は付けない。URL の形が違えば送らない。 */
export type SourceInput = { readonly kind: "empty" } | { readonly kind: "ready"; readonly source: Source } | { readonly kind: "invalid" };

export function readSourceInput(url: string, memo: string): SourceInput {
  if (url.trim() === "") return { kind: "empty" };
  try {
    return { kind: "ready", source: parseSource({ url, memo }, "source") };
  } catch (error) {
    if (error instanceof InvalidInput) return { kind: "invalid" };
    throw error;
  }
}

/** 貼り付けたか選んだ URL に添えるメモ。その練習で前に使った教材なら、メモを書いたいちばん新しい記録のメモ。 */
export function memoFor(sources: readonly ItemSource[] | null, url: string): string {
  const input = readSourceInput(url, "");
  if (input.kind !== "ready") return "";
  return sources?.find((source) => source.url === input.source.url)?.memo ?? "";
}

/** シートに並べる、前に使った教材の数。 */
const MAX_PICKS = 5;

/** 難しさの感想の札。シートに、この順で並べる。 */
export const DIFFICULTY_TEXT: Readonly<Record<Difficulty, string>> = {
  fast: "速すぎ",
  hard: "難しい",
  right: "ちょうど",
  easy: "易しい",
  slow: "遅すぎ",
};

/** 前に使った教材の 1 行。題はメモか短くした URL、一言は `12月9日まで 2 日使った`。感想を付けていれば `・速すぎ` を足す。 */
export interface Pick {
  readonly source: ItemSource;
  readonly title: string;
  readonly note: string;
}

/** シートに並べる、その練習で前に使った教材。最後に付けたのが新しい順に MAX_PICKS まで。 */
export function picksOf(sources: readonly ItemSource[], today: Day): Pick[] {
  return sources.slice(0, MAX_PICKS).map((source) => ({
    source,
    title: source.memo ?? shortUrl(source.url),
    note: `${source.lastDay === today ? "今日" : shortDate(source.lastDay)}まで ${source.days} 日使った${source.difficulty === null ? "" : `・${DIFFICULTY_TEXT[source.difficulty]}`}`,
  }));
}

/** 教材の段階の名前。 */
export const MATERIAL_LEVEL_TEXT: Readonly<Record<MaterialLevel, string>> = { learner: "学ぶ人向け", talk: "講演", show: "トーク番組" };

const FIND_ERROR_TEXT: Readonly<Record<JobErrorReason, string>> = {
  misconfigured: "Claude の設定が足りなかった。Worker の vars と secret を確かめる",
  unreachable: "Claude につながらなかったか、時間内に答えがなかった",
  providerError: "Claude がエラーを返した",
  refused: "Claude が探すのを断った",
  badOutput: "Claude の答えの形が違った",
  duplicates: "前と同じ答えだった",
  noSpeech: "答えがなかった",
  timedOut: "途中で止まり、やり直しても終わらなかった",
};

/** 候補の 1 行の添え書き。`Example Talks・講演`。チャンネルがわからなければ段階だけ。 */
export function candidateNote({ channel, level }: Candidate): string {
  return channel === null ? MATERIAL_LEVEL_TEXT[level] : `${channel}・${MATERIAL_LEVEL_TEXT[level]}`;
}

/** 探している途中か。 */
export const isSearching = (view: MaterialsView) => view.job?.status === "queued" || view.job?.status === "running";

/**
 * 教材の候補の欄の下の一言。探している途中、失敗、いつどの段階で探したか、候補が残らなかったわけ。
 * 探したことがなく、探してもいなければ null。
 */
export function findsNote(view: MaterialsView, today: Day): string | null {
  const { job, found } = view;
  if (isSearching(view)) return "Claude が Web で候補を探している。1 分ほどかかる";
  if (job?.status === "failed") return `候補を探せなかった。${FIND_ERROR_TEXT[job.error.reason]}`;
  if (found === null) return null;
  const when = `${found.day === today ? "今日" : shortDate(found.day)}、${MATERIAL_LEVEL_TEXT[found.level]}の段階で探した`;
  const left = found.dropped === 0 ? "" : `リンクを確かめられなかったか、もう使った教材だった ${found.dropped} 本は外した。`;
  if (found.candidates.length > 0) return `${when}。${left}`;
  if (found.taken > 0) return `${when}。候補は、どれも記録に付けた`;
  if (found.dropped > 0) return `${when}が、挙げた ${found.dropped} 本は、どれもリンクを確かめられなかったか、もう使った教材だった`;
  return `${when}が、合う教材は見つからなかった`;
}

/** 今日もう探して、押しても探せないときの一言。 */
export function nextAskNote(view: MaterialsView, today: Day): string | null {
  return !view.canAsk && !isSearching(view) && view.job?.input.day === today ? "押して探せるのは 1 日 1 回。次は明日" : null;
}

/** 押して探すボタンの文字。探せないときは null で、ボタンを出さない。 */
export function askLabel(view: MaterialsView): string | null {
  if (!view.canAsk) return null;
  return view.found === null ? "教材の候補を探す" : "ほかの候補を探す";
}
