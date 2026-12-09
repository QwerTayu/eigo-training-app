// テストの録音。声の代わりに音の大きいところ（220 Hz の音）と、無音を並べた 16 kHz の WAV を作る。
import { encodeWav, SAMPLE_RATE } from "../../domain/wav.ts";

/** `[秒, 音を鳴らすか]` を順に並べる。 */
export function recordingOf(parts: readonly (readonly [seconds: number, loud: boolean])[]): Uint8Array<ArrayBuffer> {
  const length = parts.reduce((sum, [seconds]) => sum + Math.round(seconds * SAMPLE_RATE), 0);
  const samples = new Int16Array(length);
  let at = 0;
  for (const [seconds, loud] of parts) {
    const count = Math.round(seconds * SAMPLE_RATE);
    if (loud) for (let i = 0; i < count; i++) samples[at + i] = Math.round(8000 * Math.sin((2 * Math.PI * 220 * i) / SAMPLE_RATE));
    at += count;
  }
  return encodeWav({ samples, sampleRate: SAMPLE_RATE });
}
