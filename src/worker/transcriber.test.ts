// 録音の切り方と、whisper への頼み方・答えの受け取り方を、偽の口で確かめる。Workers AI には送らない。
import { describe, expect, test } from "vitest";
import { durationMs, parseWav, SAMPLE_RATE } from "../domain/wav.ts";
import { ConfigError } from "./config.ts";
import { JobFailure } from "./job-failure.ts";
import { recordingOf } from "./testing/audio.ts";
import { chunkBounds, connectTranscriber, type WhisperInput, WHISPER_MODEL, whisper } from "./transcriber.ts";

const pcm = (parts: Parameters<typeof recordingOf>[0]) => parseWav(recordingOf(parts));

/** 送られた音を WAV に戻したもの。 */
const sent = ({ audio }: WhisperInput) => parseWav(Uint8Array.from(atob(audio), (c) => c.charCodeAt(0)));

async function failureOf(promise: Promise<unknown>): Promise<JobFailure> {
  const error = await promise.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(JobFailure);
  return error as JobFailure;
}

describe("chunkBounds", () => {
  test("30 秒までの録音は切らない", () => {
    const audio = pcm([[30, true]]);
    expect(chunkBounds(audio)).toEqual([0, 30 * SAMPLE_RATE]);
  });

  test("長い録音は、30 秒を超えない範囲の最後の 5 秒のうち、いちばん静かなところで切る", () => {
    const audio = pcm([
      [26, true],
      [0.4, false], // 26.0〜26.4 秒が静か
      [27.6, true],
      [0.4, false], // 54.0〜54.4 秒が静か
      [15.6, true],
    ]);
    const [first, second, third, last] = chunkBounds(audio);
    expect(first).toBe(0);
    expect(second! / SAMPLE_RATE).toBeGreaterThanOrEqual(26);
    expect(second! / SAMPLE_RATE).toBeLessThanOrEqual(26.4);
    expect(third! / SAMPLE_RATE).toBeGreaterThanOrEqual(54);
    expect(third! / SAMPLE_RATE).toBeLessThanOrEqual(54.4);
    expect(last).toBe(70 * SAMPLE_RATE);
  });
});

/** 長い録音を切って WAV にし直すテストは重い。ほかのテストと一緒に流して忙しいときにも、5 秒の既定で切れないようにする。 */
const HEAVY = { timeout: 30_000 };

describe("whisper", () => {
  test("30 秒以下に切った WAV を英語として順に送り、語の時刻を録音の始まりからに直してつなぐ", HEAVY, async () => {
    const inputs: WhisperInput[] = [];
    const transcriber = whisper(async (input) => {
      inputs.push(input);
      const n = inputs.length;
      return { text: ` part ${n} `, segments: [{ words: [{ word: ` w${n}`, start: 1, end: 1.5 }] }] };
    });
    const audio = pcm([
      [26, true],
      [0.4, false],
      [27.6, true],
      [0.4, false],
      [15.6, true],
    ]);
    const { text, words } = await transcriber.transcribe(audio, []);

    expect(inputs.map(({ task, language }) => [task, language])).toEqual([
      ["transcribe", "en"],
      ["transcribe", "en"],
      ["transcribe", "en"],
    ]);
    const lengths = inputs.map((input) => durationMs(sent(input)));
    expect(lengths.every((ms) => ms <= 30_000)).toBe(true);
    expect(lengths.reduce((sum, ms) => sum + ms, 0)).toBe(70_000);
    expect(text).toBe("part 1 part 2 part 3");
    const [first, second, third] = words;
    expect(first).toEqual({ word: "w1", start: 1, end: 1.5 });
    expect(second?.start).toBeCloseTo(lengths[0]! / 1000 + 1, 3);
    expect(third?.start).toBeCloseTo((lengths[0]! + lengths[1]!) / 1000 + 1, 3);
  });

  test("固有名詞があれば、切ったどれにも「, 」でつないで initial_prompt として送る。なければ initial_prompt を付けない", async () => {
    const inputs: WhisperInput[] = [];
    const transcriber = whisper(async (input) => {
      inputs.push(input);
      return { text: "hi", segments: [{ words: [{ word: "hi", start: 0, end: 0.4 }] }] };
    });
    await transcriber.transcribe(pcm([[45, true]]), ["Example Kit", "foo-bar.js"]);
    expect(inputs.map(({ initial_prompt }) => initial_prompt)).toEqual(["Example Kit, foo-bar.js", "Example Kit, foo-bar.js"]);

    inputs.length = 0;
    await transcriber.transcribe(pcm([[2, true]]), []);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).not.toHaveProperty("initial_prompt");
  });

  test("語の時刻は、送った音の長さの中に収める。記号だけの空の語は落とす", async () => {
    const transcriber = whisper(async () => ({
      text: "hello",
      segments: [{ words: [{ word: "hello", start: -0.5, end: 9 }, { word: "  ", start: 1, end: 1 }, { word: "x", start: "1" }] }],
    }));
    expect((await transcriber.transcribe(pcm([[2, true]]), [])).words).toEqual([{ word: "hello", start: 0, end: 2 }]);
  });

  test("whisper が投げたら providerError、答えの形が違えば badOutput にする", async () => {
    const audio = pcm([[2, true]]);
    expect((await failureOf(whisper(() => Promise.reject(new Error("upstream"))).transcribe(audio, []))).reason).toBe("providerError");
    expect((await failureOf(whisper(async () => ({ text: "hi" })).transcribe(audio, []))).reason).toBe("badOutput");
    expect((await failureOf(whisper(async () => ({ text: "hi", segments: [{}] })).transcribe(audio, []))).reason).toBe("badOutput");
    expect((await failureOf(whisper(async () => "hi").transcribe(audio, []))).reason).toBe("badOutput");
  });

  test("何も聞き取れなかった答えは、語のない文字起こしにする", async () => {
    expect(await whisper(async () => ({ text: "", segments: [] })).transcribe(pcm([[2, false]]), [])).toEqual({ text: "", words: [] });
  });
});

describe("connectTranscriber", () => {
  test("AI のバインディングがなければ ConfigError。あれば whisper-large-v3-turbo を呼ぶ", async () => {
    expect(() => connectTranscriber({})).toThrow(ConfigError);
    const models: string[] = [];
    const transcriber = connectTranscriber({
      AI: {
        run: async (model) => {
          models.push(model);
          return { text: "hi", segments: [{ words: [{ word: "hi", start: 0, end: 0.4 }] }] };
        },
      },
    });
    expect((await transcriber.transcribe(pcm([[1, true]]), [])).text).toBe("hi");
    expect(models).toEqual([WHISPER_MODEL]);
    expect(WHISPER_MODEL).toBe("@cf/openai/whisper-large-v3-turbo");
  });
});
