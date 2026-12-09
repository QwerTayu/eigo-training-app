// 録音を運ぶ形。画面は録った音を 16 kHz・モノラル・16 ビットの WAV に直して送り、Worker はこの形だけを受ける。
// whisper はこの形で学習していて、どの書き出し方の音でも同じに扱える。長さは標本の数から正しく決まる。
import { InvalidInput } from "./parse.ts";

/** 送る音の標本化周波数。 */
export const SAMPLE_RATE = 16_000;

const HEADER_BYTES = 44;

/** 16 ビットの標本を並べた、WAV の中身。 */
export interface Pcm {
  readonly samples: Int16Array;
  readonly sampleRate: number;
}

export function durationMs({ samples, sampleRate }: Pcm): number {
  return Math.round((samples.length / sampleRate) * 1000);
}

/** モノラル・16 ビットの WAV にする。 */
export function encodeWav({ samples, sampleRate }: Pcm): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(HEADER_BYTES + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // モノラル
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => view.setInt16(HEADER_BYTES + i * 2, sample, true));
  return bytes;
}

/** 届いた WAV を読む。SAMPLE_RATE・モノラル・16 ビットの PCM でなければ InvalidInput。 */
export function parseWav(bytes: Uint8Array): Pcm {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes.length < 12 || ascii(0) !== "RIFF" || ascii(8) !== "WAVE") throw new InvalidInput("Send the recording as a WAV file");
  let format: { channels: number; sampleRate: number; bits: number; kind: number } | null = null;
  for (let offset = 12; offset + 8 <= bytes.length; ) {
    const id = ascii(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt " && size >= 16 && body + 16 <= bytes.length) {
      format = {
        kind: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      };
    }
    if (id === "data") {
      if (!format || format.kind !== 1 || format.channels !== 1 || format.bits !== 16 || format.sampleRate !== SAMPLE_RATE) {
        throw new InvalidInput(`Send the recording as ${SAMPLE_RATE} Hz mono 16-bit PCM`);
      }
      const length = Math.floor(Math.min(size, bytes.length - body) / 2);
      const samples = new Int16Array(length);
      for (let i = 0; i < length; i++) samples[i] = view.getInt16(body + i * 2, true);
      return { samples, sampleRate: format.sampleRate };
    }
    offset = body + size + (size % 2);
  }
  throw new InvalidInput("The WAV file has no data");
}

/** 1 チャンネルの -1〜1 の値を、16 ビットの標本にする。 */
export function toInt16(channel: Float32Array): Int16Array {
  const samples = new Int16Array(channel.length);
  for (let i = 0; i < channel.length; i++) {
    const value = Math.max(-1, Math.min(1, channel[i] ?? 0));
    samples[i] = Math.round(value < 0 ? value * 0x8000 : value * 0x7fff);
  }
  return samples;
}

/**
 * 標本化周波数を下げる。新しい 1 標本を、元の音のその幅の平均にする。
 * 平均が高い音を落とすので、折り返しの雑音が声の帯域に入りにくい。上げることはしない。
 */
export function downsample(channel: Float32Array, from: number, to: number): Float32Array {
  if (to >= from) return channel;
  const ratio = from / to;
  const out = new Float32Array(Math.floor(channel.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(Math.floor((i + 1) * ratio), channel.length);
    let sum = 0;
    for (let j = start; j < end; j++) sum += channel[j] ?? 0;
    out[i] = end > start ? sum / (end - start) : 0;
  }
  return out;
}
