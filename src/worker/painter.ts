// 絵を説明する練習の絵を描くもの。今は Workers AI の FLUX.1 [schnell] だけ。
// 答えは外から来たデータとして扱い、JPEG か PNG の形と大きさを確かめてから帳面に置く。
import { MAX_PICTURE_BYTES } from "../domain/pictures.ts";
import { ConfigError } from "./config.ts";
import { JobFailure } from "./job-failure.ts";
import { isRecord } from "./llm.ts";
import type { TranscriberEnv } from "./transcriber.ts";

/** 描いた絵。Workers AI の文書の例は JPEG として扱うが、形は書いていないので PNG も受ける。 */
export interface Painting {
  readonly bytes: Uint8Array;
  readonly mediaType: "image/jpeg" | "image/png";
}

export interface Painter {
  /** 絵を描く。うまくいかなければ JobFailure を投げる。 */
  paint(prompt: string): Promise<Painting>;
}

export const FLUX_MODEL = "@cf/black-forest-labs/flux-1-schnell";
/** 描く手数。多いほどきれいで、使う量も増える。上限は 8、Workers AI の決まりは 4。 */
const FLUX_STEPS = 6;

/** FLUX に渡すもの。 */
export interface FluxInput {
  readonly prompt: string;
  readonly steps: number;
}

/** FLUX を呼ぶ口。本番は AI バインディングの run、手元とテストは偽の HTTP。 */
export type RunFlux = (input: FluxInput) => Promise<unknown>;

/** 本番の入口が使う、Workers AI の FLUX。バインディングがなければ ConfigError。 */
export function connectPainter(env: TranscriberEnv): Painter {
  const { AI: ai } = env;
  if (!ai) throw new ConfigError("Add the AI binding (Workers AI) to draw pictures");
  return flux((input) => ai.run(FLUX_MODEL, input));
}

/** FLUX に描かせる。答えは `{ image: <base64 の JPEG> }`。 */
export function flux(run: RunFlux): Painter {
  return {
    async paint(prompt) {
      let output: unknown;
      try {
        output = await run({ prompt, steps: FLUX_STEPS });
      } catch (error) {
        throw new JobFailure("providerError", `Workers AI failed: ${String(error).slice(0, 120)}`);
      }
      return readImage(output);
    },
  };
}

/** 答えの base64 を絵のバイトに直す。JPEG か PNG でないか、大きすぎれば badOutput。 */
export function readImage(output: unknown): Painting {
  if (!isRecord(output) || typeof output.image !== "string" || output.image === "") {
    throw new JobFailure("badOutput", 'The answer had no "image"');
  }
  if (output.image.length > (MAX_PICTURE_BYTES * 4) / 3 + 4) throw new JobFailure("badOutput", "The picture was too large");
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(output.image), (char) => char.charCodeAt(0));
  } catch {
    throw new JobFailure("badOutput", "The picture was not base64");
  }
  // JPEG は FF D8 FF で、PNG は 89 50 4E 47 0D 0A 1A 0A で始まる。
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { bytes, mediaType: "image/jpeg" };
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { bytes, mediaType: "image/png" };
  throw new JobFailure("badOutput", "The picture was not a JPEG or a PNG");
}

function startsWith(bytes: Uint8Array, head: readonly number[]): boolean {
  return bytes.length > head.length && head.every((byte, i) => bytes[i] === byte);
}
