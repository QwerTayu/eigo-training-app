import { type AgainHistory, againHistory, type ReasonedAnswer } from "./again-reasons.ts";
import type { CardCheck } from "./card-checks.ts";
import { addDays, type Day } from "./day.ts";
import type { GrammarId } from "./grammar.ts";
import type { Job } from "./jobs.ts";
import type { PictureId } from "./pictures.ts";
import type { Menu } from "./menu.ts";
import { type MistakeCategory, type MistakeTable, mistakeTable } from "./mistakes.ts";
import type { Topic } from "./settings.ts";
import type { SourceUrl } from "./sources.ts";
import { dailyGoal } from "./today.ts";

/** 帳面が付ける、録音の番号。 */
export type RecordingId = number & { readonly __brand: "RecordingId" };

/**
 * `measured` は測る録音。準備は頭の中で 30 秒だけ、録り直さず、記録の画面で回ごとに比べる。
 * `practice` は練習の録音で、録り直してよい。どちらになるかは、お題で決まる。
 */
export type RecordingMode = "measured" | "practice";

/** 録音を文字にするもの。今は Workers AI の whisper だけ。 */
export type TranscriberName = "workersAi";

/** 測る録音の、頭の中で準備する秒数。 */
export const PREP_SECONDS = 30;
/** 1 回の録音の長さの上限。届いたら画面が止める。 */
export const MAX_RECORDING_MS = 3 * 60_000;
/** これより短い録音は受けない。 */
export const MIN_RECORDING_MS = 1000;
/** 語と語の間がこれだけ空いたら、沈黙と数える。 */
export const SILENCE_SECONDS = 2;
/** 記録の画面に並べる日数。 */
export const HISTORY_DAYS = 28;

/** 文字にした 1 語。秒は録音の始まりから。 */
export interface TimedWord {
  readonly word: string;
  readonly start: number;
  readonly end: number;
}

/** 録音から数えた値。 */
export interface SpeechNumbers {
  /** 話した語の数。記号だけのものは数えない。 */
  readonly words: number;
  /** 最初の語の始まりから、最後の語の終わりまでの秒数。止めるのが遅れても、1 分あたりの語数は変わらない。 */
  readonly speakingSeconds: number;
  readonly wordsPerMinute: number;
  /** 語と語の間が SILENCE_SECONDS 以上空いた回数。話し始める前と、話し終えたあとは数えない。 */
  readonly silences: number;
}

/** 文字にしたものと、そこから数えた値。 */
export interface Speech {
  readonly transcript: string;
  readonly numbers: SpeechNumbers;
}

/**
 * 文法や語の使い方の間違い 1 つ。`category`・`grammar`・`sentence` は、あとから足した。
 * 足す前に添削した録音の間違いでは、どれも null。
 */
export interface Mistake {
  /** 話した言い方。文字にしたものの一部。 */
  readonly said: string;
  readonly better: string;
  /** なぜ直すか。日本語。 */
  readonly why: string;
  readonly category: MistakeCategory | null;
  /** 間違えた文法の型。GRAMMAR のどれにも当たらない間違い（冠詞、前置詞など）では null。 */
  readonly grammar: GrammarId | null;
  /** 言おうとした文を直した英文と、言いたかったことの日本語。カードにする。LLM が使える文を書かなかったら null。 */
  readonly sentence: { readonly en: string; readonly ja: string } | null;
}

/** 次に使える表現。 */
export interface Phrase {
  readonly en: string;
  /** 意味か、使う場面。日本語。 */
  readonly ja: string;
}

/** LLM の添削。 */
export interface Feedback {
  /** 話した中身のまま、自然な英語に言い直したもの。 */
  readonly rewrite: string;
  /** 間違いの数は、この長さ。 */
  readonly mistakes: readonly Mistake[];
  readonly phrases: readonly Phrase[];
  /**
   * 絵を説明する録音で、絵にあって言わなかったものと、その英語。`en` が英語、`ja` が日本語。
   * 絵のお題でない録音と、これを足す前に添削した録音にはない。
   */
  readonly missed?: readonly Phrase[];
  /**
   * 同じ絵の前の録音で言わなかったものを、今回言えたか。同じ絵を 2 回目以降に説明した録音だけにある。
   * `en`・`ja` は前の添削のまま。
   */
  readonly recalled?: readonly Recalled[];
}

/** 前に言わなかったものを、今回言えたか。 */
export interface Recalled extends Phrase {
  readonly mentioned: boolean;
}

/**
 * 録音 1 回。音そのものは、文字にするまでしか持たない。
 * `speech` は文字にできたら、`feedback` は添削できたら入る。`feedback` があれば、`speech` もある。
 */
export interface Recording {
  readonly id: RecordingId;
  readonly day: Day;
  readonly createdAt: number;
  readonly topicId: string;
  /** 録ったときのお題の名前。お題の名前を変えても、前の録音の名前は変わらない。 */
  readonly topicTitle: string;
  readonly mode: RecordingMode;
  readonly durationMs: number;
  /** 今日の画面のシートで教材の URL を書いてから録った録音なら、その URL。 */
  readonly sourceUrl: SourceUrl | null;
  /** 絵を説明するお題で録った録音なら、見せた絵。 */
  readonly pictureId: PictureId | null;
  readonly speech: Speech | null;
  readonly feedback: Feedback | null;
}

/** 文字にする仕事と、添削する仕事に渡すもの。中身は、動かすときに帳面から読む。 */
export interface RecordingJobInput {
  readonly recordingId: RecordingId;
}

export interface CorrectRecordingResult {
  readonly mistakes: number;
}

/** 録音が、いまどこまで進んだか。 */
export type RecordingStage = "transcribing" | "transcribeFailed" | "correcting" | "correctFailed" | "done";

/** `job` は、その録音のいちばん新しい仕事。 */
export function stageOf(recording: Recording, job: Job | null): RecordingStage {
  if (recording.feedback) return "done";
  if (job?.status === "failed") return job.kind === "transcribeRecording" ? "transcribeFailed" : "correctFailed";
  return recording.speech ? "correcting" : "transcribing";
}

export function mistakesOf(recording: Recording): number | null {
  return recording.feedback?.mistakes.length ?? null;
}

/** 録音 1 回の画面に出すもの。 */
export interface RecordingView {
  readonly recording: Recording;
  readonly job: Job | null;
  /** 測る録音なら、このお題の何回目か。練習なら null。 */
  readonly ordinal: number | null;
  /**
   * 比べる 1 つ前の録音。文字にできたものだけを見る。同じ絵をもう一度説明した録音なら、その絵の前の録音。
   * ほかは、同じお題で同じ測り方の録音。
   */
  readonly previous: { readonly numbers: SpeechNumbers; readonly mistakes: number | null } | null;
  /** 同じ絵をもう一度説明した録音なら、前に説明してから何日たったか。ほかは null。 */
  readonly repeatOf: { readonly days: number } | null;
  /** この録音の添削の間違いから作ったカードの数。 */
  readonly cards: number;
}

/** 録音の画面の、お題を選ぶところに出すもの。 */
export interface RecordingsView {
  readonly topics: readonly Topic[];
  /** 新しい順。 */
  readonly recent: readonly RecordingSummary[];
  /** 録音の画面で練習した分を記録する、メニューの練習の id。 */
  readonly logTo: string | null;
}

export interface RecordingSummary {
  readonly id: RecordingId;
  readonly day: Day;
  readonly topicTitle: string;
  readonly mode: RecordingMode;
  readonly stage: RecordingStage;
  readonly wordsPerMinute: number | null;
}

export function summaryOf(recording: Recording, job: Job | null): RecordingSummary {
  const { id, day, topicTitle, mode, speech } = recording;
  return { id, day, topicTitle, mode, stage: stageOf(recording, job), wordsPerMinute: speech?.numbers.wordsPerMinute ?? null };
}

const SPOKEN = /[\p{L}\p{N}]/u;

/** 文字にした語から、1 分あたりの語数と沈黙の回数を数える。 */
export function measureSpeech(timed: readonly TimedWord[]): SpeechNumbers {
  const words = timed.filter(({ word }) => SPOKEN.test(word)).toSorted((a, b) => a.start - b.start);
  const [first] = words;
  if (!first) return { words: 0, speakingSeconds: 0, wordsPerMinute: 0, silences: 0 };
  let silences = 0;
  let reached = first.end;
  for (const { start, end } of words.slice(1)) {
    // ミリ秒にそろえてから比べる。2.3 - 0.3 は、浮動小数点では 2 より少し小さい。
    if (Math.round((start - reached) * 1000) >= SILENCE_SECONDS * 1000) silences++;
    reached = Math.max(reached, end);
  }
  const speakingSeconds = Math.round((reached - first.start) * 100) / 100;
  const wordsPerMinute = speakingSeconds > 0 ? Math.round(words.length / (speakingSeconds / 60)) : 0;
  return { words: words.length, speakingSeconds, wordsPerMinute, silences };
}

/** 記録の画面に出すもの。 */
export interface HistoryView {
  readonly today: Day;
  /** 毎日の目標の分数。 */
  readonly goal: number;
  /** 直近 HISTORY_DAYS 日の分数。古い順で、最後が今日。 */
  readonly days: readonly { readonly day: Day; readonly minutes: number }[];
  /** 今の設定の測るお題と、設定から外したが測る録音のあるお題。 */
  readonly topics: readonly TopicHistory[];
  /** 録音の添削とカードの確かめの間違いの、種類ごとの数。測る録音も練習の録音も数える。カードのもう一度に付けたわけも分けて数える。 */
  readonly mistakes: MistakeTable;
  /** カードのもう一度に付けた、言えなかった言い回しと詰まったの数。 */
  readonly again: AgainHistory;
}

export interface TopicHistory {
  readonly topicId: string;
  readonly title: string;
  /** 文字にできた測る録音。古い順。 */
  readonly points: readonly MeasuredPoint[];
}

export interface MeasuredPoint {
  readonly recordingId: RecordingId;
  readonly day: Day;
  readonly numbers: SpeechNumbers;
  readonly mistakes: number | null;
}

/**
 * `minutes` は日ごとの分数で、ほかの日のものが混ざっていてよい。`measured` は測る録音で、順は問わない。
 * `corrected` は添削した録音、`checks` は確かめたカードの録音、`reasoned` はわけを付けたもう一度で、間違いを数える期間の外の
 * ものが混ざっていてよい。
 */
export function historyView(input: {
  readonly today: Day;
  readonly menu: Menu;
  readonly topics: readonly Topic[];
  readonly minutes: ReadonlyMap<Day, number>;
  readonly measured: readonly Recording[];
  readonly corrected: readonly Recording[];
  readonly checks: readonly Pick<CardCheck, "day" | "verdicts">[];
  readonly reasoned: readonly ReasonedAnswer[];
}): HistoryView {
  const { today, topics, minutes } = input;
  const days = Array.from({ length: HISTORY_DAYS }, (_, i) => {
    const day = addDays(today, i - HISTORY_DAYS + 1);
    return { day, minutes: minutes.get(day) ?? 0 };
  });
  const byTopic = new Map<string, Recording[]>();
  for (const recording of input.measured.toSorted((a, b) => a.createdAt - b.createdAt || a.id - b.id)) {
    if (recording.mode !== "measured" || !recording.speech) continue;
    byTopic.set(recording.topicId, [...(byTopic.get(recording.topicId) ?? []), recording]);
  }
  const current = topics.filter(({ measured }) => measured).map(({ id, title }) => ({ topicId: id, title }));
  const dropped = [...byTopic.keys()]
    .filter((id) => !current.some(({ topicId }) => topicId === id))
    .map((id) => ({ topicId: id, title: byTopic.get(id)?.at(-1)?.topicTitle ?? id }));
  return {
    today,
    goal: dailyGoal(input.menu),
    days,
    topics: [...current, ...dropped].map(({ topicId, title }) => ({
      topicId,
      title,
      points: (byTopic.get(topicId) ?? []).flatMap((recording) =>
        recording.speech
          ? [{ recordingId: recording.id, day: recording.day, numbers: recording.speech.numbers, mistakes: mistakesOf(recording) }]
          : [],
      ),
    })),
    mistakes: mistakeTable(input.corrected, input.checks, input.reasoned, today),
    again: againHistory(input.reasoned, today),
  };
}
