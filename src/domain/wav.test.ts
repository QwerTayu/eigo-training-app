import { describe, expect, test } from "vitest";
import { InvalidInput } from "./parse.ts";
import { downsample, durationMs, encodeWav, parseWav, SAMPLE_RATE, toInt16 } from "./wav.ts";

const pcm = (length: number) => ({ samples: Int16Array.from({ length }, (_, i) => ((i * 37) % 2001) - 1000), sampleRate: SAMPLE_RATE });

/** RIFF の中の 1 つの塊。 */
function chunk(id: string, body: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(8 + body.length + (body.length % 2));
  bytes.set([...id].map((c) => c.charCodeAt(0)));
  new DataView(bytes.buffer).setUint32(4, body.length, true);
  bytes.set(body, 8);
  return bytes;
}

function riff(...chunks: Uint8Array[]): Uint8Array {
  const body = chunks.reduce((all, part) => new Uint8Array([...all, ...part]), new Uint8Array([..."WAVE"].map((c) => c.charCodeAt(0))));
  return new Uint8Array([...chunk("RIFF", body).subarray(0, 8), ...body]);
}

function fmt({ kind = 1, channels = 1, sampleRate = SAMPLE_RATE, bits = 16 } = {}): Uint8Array {
  const body = new Uint8Array(16);
  const view = new DataView(body.buffer);
  view.setUint16(0, kind, true);
  view.setUint16(2, channels, true);
  view.setUint32(4, sampleRate, true);
  view.setUint32(8, sampleRate * channels * (bits / 8), true);
  view.setUint16(12, channels * (bits / 8), true);
  view.setUint16(14, bits, true);
  return chunk("fmt ", body);
}

describe("WAV", () => {
  test("書いた WAV を読むと、同じ標本に戻る。長さは標本の数から決まる", () => {
    const sound = pcm(SAMPLE_RATE * 2 + 8);
    const bytes = encodeWav(sound);
    expect(bytes.length).toBe(44 + sound.samples.length * 2);
    expect(parseWav(bytes)).toEqual(sound);
    expect(durationMs(sound)).toBe(2001);
  });

  test("ほかの塊をはさんだ WAV も読む", () => {
    const data = encodeWav(pcm(10)).subarray(44);
    const bytes = riff(fmt(), chunk("LIST", new Uint8Array(5)), chunk("data", data));
    expect(parseWav(bytes).samples).toEqual(pcm(10).samples);
  });

  test("WAV でないもの、16 kHz・モノラル・16 ビットの PCM でないものは断る", () => {
    const data = chunk("data", new Uint8Array(4));
    for (const wrong of [
      new TextEncoder().encode("not a wav file"),
      riff(fmt({ sampleRate: 44_100 }), data),
      riff(fmt({ channels: 2 }), data),
      riff(fmt({ bits: 8 }), data),
      riff(fmt({ kind: 3 }), data),
      riff(data),
      riff(fmt()),
    ]) {
      expect(() => parseWav(wrong)).toThrow(InvalidInput);
    }
  });

  test("-1〜1 の値を 16 ビットにする。はみ出した値は端にそろえる", () => {
    expect([...toInt16(Float32Array.from([0, 1, -1, 0.5, 2, -3]))]).toEqual([0, 32767, -32768, 16384, 32767, -32768]);
  });

  test("48 kHz から 16 kHz に下げると、3 標本ずつの平均になる", () => {
    const down = downsample(Float32Array.from([0.3, 0.6, 0.9, -0.3, -0.3, -0.3, 1]), 48_000, 16_000);
    expect([...down].map((value) => Math.round(value * 100) / 100)).toEqual([0.6, -0.3]);
    const same = Float32Array.from([0.1]);
    expect(downsample(same, 16_000, 16_000)).toBe(same);
  });
});
