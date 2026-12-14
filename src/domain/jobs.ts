import type { CardCheckJobInput, JudgeCardCheckResult } from "./card-checks.ts";
import type { GenerateCardsInput, GenerateCardsResult } from "./cards.ts";
import type { FindMaterialsInput, FindMaterialsResult } from "./materials.ts";
import type { DrawPictureInput, DrawPictureResult } from "./pictures.ts";
import type { CorrectRecordingResult, RecordingJobInput, SpeechNumbers, TranscriberName } from "./recordings.ts";
import type { ProviderName } from "./settings.ts";

/** 帳面が付ける、仕事の番号。 */
export type JobId = number & { readonly __brand: "JobId" };

/** 仕事の種類ごとの、入力と結果と、仕事を頼む先。種類を足すときは、ここに 1 つ足す。 */
export interface JobKinds {
  readonly generateCards: { readonly input: GenerateCardsInput; readonly result: GenerateCardsResult; readonly provider: ProviderName };
  /** 録音を文字にして、1 分あたりの語数と沈黙を数える。 */
  readonly transcribeRecording: { readonly input: RecordingJobInput; readonly result: SpeechNumbers; readonly provider: TranscriberName };
  /** 文字にした録音を、LLM に添削してもらう。 */
  readonly correctRecording: {
    readonly input: RecordingJobInput;
    readonly result: CorrectRecordingResult;
    readonly provider: ProviderName;
  };
  /** 通して録ったカードの録音を文字にする。`words` は聞き取れた語の数。 */
  readonly transcribeCardCheck: {
    readonly input: CardCheckJobInput;
    readonly result: { readonly words: number };
    readonly provider: TranscriberName;
  };
  /** 文字にしたものをカードごとに分け、LLM に確かめてもらう。 */
  readonly judgeCardCheck: { readonly input: CardCheckJobInput; readonly result: JudgeCardCheckResult; readonly provider: ProviderName };
  /** 教材の候補を Claude に Web で探してもらい、リンクを確かめる。Web 検索は Claude だけができるので、設定の LLM によらない。 */
  readonly findMaterials: { readonly input: FindMaterialsInput; readonly result: FindMaterialsResult; readonly provider: "claude" };
  /** 絵を説明するお題の絵を、Workers AI に描いてもらう。 */
  readonly drawPicture: { readonly input: DrawPictureInput; readonly result: DrawPictureResult; readonly provider: TranscriberName };
}

export type JobKind = keyof JobKinds;

export type JobStatus = "queued" | "running" | "done" | "failed";

/**
 * 仕事が失敗したわけ。画面は `reason` で出す文を選ぶ。
 * - `misconfigured`: 鍵や vars が足りない・違う。
 * - `unreachable`: LLM につながらないか、時間内に答えがない。
 * - `providerError`: LLM がエラーを返した。
 * - `refused`: LLM が答えを断った。
 * - `badOutput`: 答えの形が違う。
 * - `duplicates`: 作った文が、どれも前からあるものと同じだった。
 * - `noSpeech`: 録音から、話した語が 1 つも取れなかった。
 * - `timedOut`: 動かしている途中で止まり、並べ直しても終わらなかった。
 */
export type JobErrorReason =
  | "misconfigured"
  | "unreachable"
  | "providerError"
  | "refused"
  | "badOutput"
  | "duplicates"
  | "noSpeech"
  | "timedOut";

/** `detail` は調べるときのための一言。秘密の値と、LLM や文字起こしの答えそのものは入れない。 */
export interface JobError {
  readonly reason: JobErrorReason;
  readonly detail: string;
}

interface JobBase<K extends JobKind> {
  readonly id: JobId;
  readonly kind: K;
  /** 仕事を頼む先。LLM の仕事は、並べたときの設定の LLM。 */
  readonly provider: JobKinds[K]["provider"];
  readonly input: JobKinds[K]["input"];
  /** 動かし始めた回数。 */
  readonly attempts: number;
  readonly createdAt: number;
}

/** 状態ごとに、持つ値が決まる。動かす前の仕事に結果はなく、失敗した仕事には必ずわけがある。 */
type Phase<K extends JobKind> =
  | { readonly status: "queued"; readonly startedAt: null; readonly finishedAt: null; readonly result: null; readonly error: null }
  | { readonly status: "running"; readonly startedAt: number; readonly finishedAt: null; readonly result: null; readonly error: null }
  | {
      readonly status: "done";
      readonly startedAt: number;
      readonly finishedAt: number;
      readonly result: JobKinds[K]["result"];
      readonly error: null;
    }
  | { readonly status: "failed"; readonly startedAt: number; readonly finishedAt: number; readonly result: null; readonly error: JobError };

type Shaped<K extends JobKind> = JobBase<K> & Phase<K>;
/** 種類を 1 つに決めた仕事。種類を並べて渡すと、種類ごとの仕事のどれか（Job と同じ形）になる。 */
export type JobOf<K extends JobKind> = K extends JobKind ? Shaped<K> : never;
export type Job = { [K in JobKind]: JobOf<K> }[JobKind];

/** 仕事に起きること。`at` はその時刻（ミリ秒）。 */
export type JobEvent<K extends JobKind> =
  | { readonly type: "start"; readonly at: number }
  | { readonly type: "succeed"; readonly at: number; readonly result: JobKinds[K]["result"] }
  | { readonly type: "fail"; readonly at: number; readonly error: JobError }
  /** 動かしている途中のまま、RUNNING_TIMEOUT_MS が過ぎた。 */
  | { readonly type: "timeOut"; readonly at: number };

/** 今の状態で起きてはいけない出来事。 */
export class IllegalTransition extends Error {
  override readonly name = "IllegalTransition";
}

/** 動かし始めてから、これだけ過ぎても終わらない仕事は、止まったものと見る。LLM を待つ時間より長くする。 */
export const RUNNING_TIMEOUT_MS = 10 * 60_000;
/** 止まった仕事を並べ直すのは、動かし始めた回数がこれに届くまで。届いたら timedOut で失敗にする。 */
export const MAX_ATTEMPTS = 2;

/**
 * 仕事の状態を 1 つ進める。進めてよいのは次の 5 つだけで、ほかは IllegalTransition にする。
 * queued → running、running → done、running → failed、running → queued（止まって並べ直す）、running → failed（timedOut）
 */
export function advance<K extends JobKind>(job: JobOf<K>, event: JobEvent<K>): JobOf<K>;
export function advance<K extends JobKind>(job: Shaped<K>, event: JobEvent<K>): Shaped<K> {
  const base: JobBase<K> = {
    id: job.id,
    kind: job.kind,
    provider: job.provider,
    input: job.input,
    attempts: job.attempts,
    createdAt: job.createdAt,
  };
  if (job.status === "queued" && event.type === "start") {
    return { ...base, attempts: job.attempts + 1, status: "running", startedAt: event.at, finishedAt: null, result: null, error: null };
  }
  if (job.status === "running") {
    const { startedAt } = job;
    switch (event.type) {
      case "succeed":
        return { ...base, status: "done", startedAt, finishedAt: event.at, result: event.result, error: null };
      case "fail":
        return { ...base, status: "failed", startedAt, finishedAt: event.at, result: null, error: event.error };
      case "timeOut":
        if (job.attempts < MAX_ATTEMPTS) {
          return { ...base, status: "queued", startedAt: null, finishedAt: null, result: null, error: null };
        }
        return {
          ...base,
          status: "failed",
          startedAt,
          finishedAt: event.at,
          result: null,
          error: { reason: "timedOut", detail: `Stopped while running, ${job.attempts} times` },
        };
      case "start":
        break;
    }
  }
  throw new IllegalTransition(`Job ${job.id} can't take "${event.type}" while ${job.status}`);
}

/** その種類の仕事か。 */
export const isKind =
  <K extends JobKind>(kind: K) =>
  (job: Job): job is JobOf<K> =>
    job.kind === kind;

/** まだ終わっていない仕事。 */
export function isOpen(job: Job): boolean {
  return job.status === "queued" || job.status === "running";
}

/** 動かしている途中のまま、時間が過ぎた仕事。 */
export function isStale(job: Job, now: number): boolean {
  return job.status === "running" && now - job.startedAt >= RUNNING_TIMEOUT_MS;
}

/**
 * 次に仕事を見に起きる時刻。並んだ仕事があればすぐ、動かしている仕事があれば、それが止まったと見る時刻。
 * どちらもなければ null で、起きなくてよい。
 */
export function nextWake(jobs: readonly Job[], now: number): number | null {
  let wake: number | null = null;
  for (const job of jobs) {
    const at = job.status === "queued" ? now : job.status === "running" ? job.startedAt + RUNNING_TIMEOUT_MS : null;
    if (at !== null && (wake === null || at < wake)) wake = at;
  }
  return wake === null ? null : Math.max(wake, now);
}
