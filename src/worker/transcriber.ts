// 録音を文字にするもの。どれにも同じ形で頼み、語ごとの時刻を受け取る。
// 今は Workers AI の whisper だけ。手元の whisper.cpp などに替えるときは、Transcriber をもう 1 つ作る。
import type { TimedWord } from "../domain/recordings.ts";
import { encodeWav, type Pcm } from "../domain/wav.ts";
import { ConfigError } from "./config.ts";
import { JobFailure } from "./job-failure.ts";
import { isRecord } from "./llm.ts";

export interface Transcript {
  readonly text: string;
  /** 秒は録音の始まりから。 */
  readonly words: readonly TimedWord[];
}

export interface Transcriber {
  /** `terms` は設定のよく使う固有名詞で、聞き取りの手がかりにする。うまくいかなければ JobFailure を投げる。 */
  transcribe(audio: Pcm, terms: readonly string[]): Promise<Transcript>;
}

export const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";

/** Workers AI の whisper に渡すもの。話すのは英語と決めて、言葉を当てさせない。 */
export interface WhisperInput {
  /** WAV を base64 にしたもの。 */
  readonly audio: string;
  readonly task: "transcribe";
  readonly language: "en";
  /** 固有名詞を「, 」でつないだもの。whisper は、ここにある書き方で聞き取りやすくなる。固有名詞がなければ付けない。 */
  readonly initial_prompt?: string;
}

/** whisper を呼ぶ口。本番は AI バインディングの run、手元とテストは偽の HTTP。 */
export type RunWhisper = (input: WhisperInput) => Promise<unknown>;

export interface TranscriberEnv {
  /** Workers AI のバインディング。 */
  readonly AI?: { run(model: string, input: unknown): Promise<unknown> };
}

/** 本番の入口が使う、Workers AI の whisper。バインディングがなければ ConfigError。 */
export function connectTranscriber(env: TranscriberEnv): Transcriber {
  const { AI: ai } = env;
  if (!ai) throw new ConfigError("Add the AI binding (Workers AI) to transcribe recordings");
  return whisper((input) => ai.run(WHISPER_MODEL, input));
}

/**
 * 1 回に送る長さの上限。Workers AI は、受ける音の長さも大きさも書いていない。
 * 16 kHz の WAV で 30 秒は 1 MB に満たず、whisper が一度に聞く長さとも同じ。
 */
export const CHUNK_SECONDS = 30;
/** 切る場所は、上限の手前のこの秒数の中で、いちばん静かなところにする。語の途中で切らないため。 */
const CUT_WINDOW_SECONDS = 5;
const FRAME_SECONDS = 0.1;

/** 録音を切る場所。標本の番号で、最初は 0、最後は標本の数。 */
export function chunkBounds({ samples, sampleRate }: Pcm, maxSeconds = CHUNK_SECONDS): number[] {
  const max = Math.round(maxSeconds * sampleRate);
  const window = Math.round(CUT_WINDOW_SECONDS * sampleRate);
  const frame = Math.round(FRAME_SECONDS * sampleRate);
  const bounds = [0];
  for (let start = 0; samples.length - start > max; ) {
    const limit = start + max;
    let cut = limit;
    let quietest = Number.POSITIVE_INFINITY;
    for (let at = Math.max(start + frame, limit - window); at + frame <= limit; at += frame) {
      let energy = 0;
      for (let i = at; i < at + frame; i++) energy += (samples[i] ?? 0) ** 2;
      if (energy <= quietest) {
        quietest = energy;
        cut = at + Math.floor(frame / 2);
      }
    }
    bounds.push(cut);
    start = cut;
  }
  bounds.push(samples.length);
  return bounds;
}

/**
 * Workers AI の whisper。録音を CHUNK_SECONDS ごとに切って順に送り、語の時刻を録音の始まりからに直してつなぐ。
 * 固有名詞は、切ったどれにも initial_prompt として付ける。長さは設定の上限（MAX_TERMS_LENGTH）で収まっている。
 */
export function whisper(run: RunWhisper): Transcriber {
  return {
    async transcribe(audio, terms) {
      const { samples, sampleRate } = audio;
      const prompt = terms.length === 0 ? {} : { initial_prompt: terms.join(", ") };
      const bounds = chunkBounds(audio);
      const texts: string[] = [];
      const words: TimedWord[] = [];
      for (let i = 0; i + 1 < bounds.length; i++) {
        const from = bounds[i] ?? 0;
        const to = bounds[i + 1] ?? samples.length;
        const wav = encodeWav({ samples: samples.subarray(from, to), sampleRate });
        let output: unknown;
        try {
          output = await run({ audio: toBase64(wav), task: "transcribe", language: "en", ...prompt });
        } catch (error) {
          throw new JobFailure("providerError", `Workers AI failed: ${String(error).slice(0, 120)}`);
        }
        const part = readOutput(output, (to - from) / sampleRate);
        const offset = from / sampleRate;
        if (part.text !== "") texts.push(part.text);
        for (const { word, start, end } of part.words) words.push({ word, start: round(start + offset), end: round(end + offset) });
      }
      return { text: texts.join(" "), words };
    },
  };
}

/** whisper の答えから、文と語の時刻を取る。時刻は、送った音の長さの中に収める。 */
function readOutput(output: unknown, seconds: number): Transcript {
  if (!isRecord(output) || !Array.isArray(output.segments)) throw new JobFailure("badOutput", "The transcription had no segments");
  const words: TimedWord[] = [];
  for (const segment of output.segments as unknown[]) {
    if (!isRecord(segment) || !Array.isArray(segment.words)) continue;
    for (const item of segment.words as unknown[]) {
      if (!isRecord(item) || typeof item.word !== "string" || !isTime(item.start) || !isTime(item.end)) continue;
      const word = item.word.trim();
      const start = Math.min(Math.max(item.start, 0), seconds);
      if (word !== "") words.push({ word, start, end: Math.min(Math.max(item.end, start), seconds) });
    }
  }
  const text = typeof output.text === "string" ? output.text.trim() : "";
  if (text !== "" && words.length === 0) throw new JobFailure("badOutput", "The transcription had no word timestamps");
  return { text: text === "" ? words.map(({ word }) => word).join(" ") : text, words };
}

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

const round = (seconds: number) => Math.round(seconds * 1000) / 1000;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
