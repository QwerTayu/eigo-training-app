// マイクの音を録り、送る形（16 kHz・モノラル・16 ビットの WAV）に直す。
// 録るのは MediaRecorder で、iPhone の Safari は audio/mp4、Chrome は audio/webm になる。どちらも画面の中で WAV に直す。
import { downsample, encodeWav, SAMPLE_RATE, toInt16 } from "../domain/wav.ts";

/** マイクを使えなかったわけ。 */
export type MicProblem = "denied" | "unsupported" | "failed";

export class MicError extends Error {
  override readonly name = "MicError";
  readonly problem: MicProblem;

  constructor(problem: MicProblem) {
    super(problem);
    this.problem = problem;
  }
}

/** 録る条件は、いつも同じにする。測る録音を回ごとに比べるため。 */
const CONSTRAINTS: MediaStreamConstraints = {
  audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
};

/** マイクを開く。初めてなら、ブラウザが使ってよいか聞く。 */
export async function openMic(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new MicError("unsupported");
  try {
    return await navigator.mediaDevices.getUserMedia(CONSTRAINTS);
  } catch (error) {
    throw new MicError(error instanceof DOMException && error.name === "NotAllowedError" ? "denied" : "failed");
  }
}

/** マイクを閉じる。閉じるまで、iPhone の画面の上に録音中の印が出たままになる。 */
export function closeMic(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

export interface Take {
  /** 録り始めた時刻（performance.now()）。録った音の 0 秒は、この時刻に当たる。 */
  readonly started: Promise<number>;
  /** 録るのを止めて、録った音を返す。 */
  stop(): Promise<Blob>;
}

export function startTake(stream: MediaStream): Take {
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  recorder.addEventListener("dataavailable", ({ data }) => {
    if (data.size > 0) chunks.push(data);
  });
  const started = new Promise<number>((resolve, reject) => {
    recorder.addEventListener("start", () => resolve(performance.now()), { once: true });
    recorder.addEventListener("error", () => reject(new MicError("failed")), { once: true });
  });
  // 待たずに止めたときに、受け取られない失敗として出さない。
  started.catch(() => undefined);
  // 切れ目なしで録る。iPhone の Safari は、切れ目を付けた audio/mp4 をつなぐと読めないことがある。
  recorder.start();
  const done = () => new Blob(chunks, { type: recorder.mimeType });
  return {
    started,
    stop: () =>
      new Promise((resolve, reject) => {
        if (recorder.state === "inactive") return resolve(done());
        recorder.addEventListener("stop", () => resolve(done()), { once: true });
        recorder.addEventListener("error", () => reject(new MicError("failed")), { once: true });
        recorder.stop();
      }),
  };
}

/** 音を読むときの周波数。16 kHz のちょうど 3 倍にして、3 標本ずつの平均で下げる。 */
const DECODE_RATE = 48_000;

/** 録った音を、送る形の WAV にする。 */
export async function toWav(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  const decoded = await new OfflineAudioContext(1, 1, DECODE_RATE).decodeAudioData(await blob.arrayBuffer());
  const mono = new Float32Array(decoded.length);
  for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
    const data = decoded.getChannelData(channel);
    for (let i = 0; i < data.length; i++) mono[i] = (mono[i] ?? 0) + (data[i] ?? 0) / decoded.numberOfChannels;
  }
  return encodeWav({ samples: toInt16(downsample(mono, decoded.sampleRate, SAMPLE_RATE)), sampleRate: SAMPLE_RATE });
}
