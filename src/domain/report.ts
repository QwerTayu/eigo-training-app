import type { Day } from "./day.ts";
import { mistakesOf, type Recording } from "./recordings.ts";
import { dayWith, type ItemSource, type SourceUrl } from "./sources.ts";
import type { TodayView } from "./today.ts";

/** ブラウザにも Worker にもある WHATWG の URL。domain は ES の型だけで確かめるので、使うところだけを書く。 */
declare const URL: new (input: string) => { readonly hostname: string };

/**
 * 日報に載せる、1 日の英語の練習。外の日報の仕組みが読む。
 * `lines` は、日報のカードにそのまま 1 行ずつ載せる日本語。`numbers` は、行の元の数。文字にしたものと添削の文は入れない。
 */
export interface Report {
  readonly day: Day;
  readonly lines: readonly string[];
  readonly numbers: ReportNumbers;
}

export interface ReportNumbers {
  /** その日の分数。メニューにない練習の記録も入る。 */
  readonly minutes: number;
  /** 毎日の目標の分数。今のメニューから出す。 */
  readonly goal: number;
  /** 今日の画面が、その日に出す続いた日数。その日に記録がなければ、前の日までの分。 */
  readonly streak: number;
  /** 今のメニューの毎日の練習ごとの、その日の分数。 */
  readonly daily: readonly { readonly itemId: string; readonly label: string; readonly minutes: number; readonly met: boolean }[];
  /** 今のメニューの毎週の練習ごとの、その週（月曜からその日まで）の回数。 */
  readonly weekly: readonly { readonly itemId: string; readonly label: string; readonly count: number; readonly met: boolean }[];
  /** その日に答えたカードの数。 */
  readonly cardsAnswered: number;
  /** そのうち、その日に言えたカードの数。カードの画面の「今日言えた」と同じ数え方。 */
  readonly cardsSaid: number;
  /** その日の、文字にできた測る録音。古い順。 */
  readonly measured: readonly ReportMeasured[];
  /** その日の記録に付けた教材。練習と URL ごとに 1 つで、最後に付けたのが新しい順。 */
  readonly sources: readonly ReportSource[];
}

export interface ReportMeasured {
  /** 録ったときのお題の名前。 */
  readonly topic: string;
  readonly wordsPerMinute: number;
  readonly words: number;
  readonly silences: number;
  /** 添削の間違いの数。まだ添削していなければ null。 */
  readonly mistakes: number | null;
}

export interface ReportSource {
  readonly itemId: string;
  /** 今のメニューでの練習の名前。メニューから消した練習なら null。 */
  readonly item: string | null;
  readonly url: SourceUrl;
  /** メモを書いた、その練習のいちばん新しい記録のメモ。 */
  readonly memo: string | null;
  /** その練習でこの教材を付けた、その日までの日数。その日も入る。 */
  readonly dayCount: number;
}

/** 教材の行は、この数まで。 */
export const REPORT_SOURCE_LINES = 2;

/**
 * `view` は、報告する日を今日として出した今日の画面。`today` は本当の今日で、記録のない日を「まだ」か「お休み」かに分ける。
 * `measured` はその日の測る録音（文字にできていないものが混ざっていてよい）、`sourced` はその日に付けた教材で、新しい順。
 * `used` は、その練習に付けた教材の、その日までのまとめ。
 */
export function reportOf(input: {
  readonly today: Day;
  readonly view: TodayView;
  readonly cards: { readonly answered: number; readonly said: number };
  readonly measured: readonly Recording[];
  readonly sourced: readonly { readonly itemId: string; readonly url: SourceUrl; readonly used: readonly ItemSource[] }[];
}): Report {
  const { view, cards } = input;
  const labels = new Map([...view.daily, ...view.weekly].map(({ item }) => [item.id, item.label]));
  const measured = input.measured.flatMap((recording): ReportMeasured[] => {
    if (!recording.speech) return [];
    const { wordsPerMinute, words, silences } = recording.speech.numbers;
    return [{ topic: recording.topicTitle, wordsPerMinute, words, silences, mistakes: mistakesOf(recording) }];
  });
  const sources = input.sourced.map(({ itemId, url, used }) => ({
    itemId,
    item: labels.get(itemId) ?? null,
    url,
    memo: used.find((source) => source.url === url)?.memo ?? null,
    dayCount: dayWith(used, url, view.today),
  }));
  const lines = [
    practiceLine(view, input.today),
    ...(cards.answered > 0 ? [`瞬間英作文は${cards.said}枚言えた`] : []),
    ...measuredLine(measured),
    ...sources.slice(0, REPORT_SOURCE_LINES).map(sourceLine),
  ];
  return {
    day: view.today,
    lines,
    numbers: {
      minutes: view.minutes,
      goal: view.goal,
      streak: view.streak,
      daily: view.daily.map(({ item, minutes, met }) => ({ itemId: item.id, label: item.label, minutes, met })),
      weekly: view.weekly.map(({ item, count, met }) => ({ itemId: item.id, label: item.label, count, met })),
      cardsAnswered: cards.answered,
      cardsSaid: cards.said,
      measured,
      sources,
    },
  };
}

/** 記録のない日は、今日なら「まだ」、終わった日なら「お休み」。今日の「まだ」には、昨日まで続いた日数を添える。 */
function practiceLine({ today: day, minutes, goal, streak }: TodayView, today: Day): string {
  if (minutes > 0) return `英語の練習は${minutes}分（${goal > 0 ? `目標${goal}分、` : ""}${streak}日つづいた）`;
  if (day < today) return "英語の練習はお休み";
  return streak > 0 ? `英語の練習はまだ（昨日まで${streak}日つづいた）` : "英語の練習はまだ";
}

/** 測る録音は 1 行にまとめ、いちばん新しい回の速さを出す。 */
function measuredLine(measured: readonly ReportMeasured[]): string[] {
  const last = measured.at(-1);
  if (!last) return [];
  const others = measured.length > 1 ? `、ほか${measured.length - 1}回` : "";
  return [`測る録音は${last.wordsPerMinute}語/分（${clip(last.topic, 14)}${others}）`];
}

/** メモがあればメモを題にし、なければ教材のホスト名を出す。 */
function sourceLine({ item, url, memo, dayCount }: ReportSource): string {
  const title = memo === null ? ` ${clip(new URL(url).hostname.replace(/^www\./, ""), 20)} の教材` : `『${clip(memo, 14)}』`;
  return `${clip(item ?? "練習", 10)}は${title}（${dayCount}日目）`;
}

/** 日報の 1 行に収まるように、長い名前を `max` 文字で切る。 */
function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}
