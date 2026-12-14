// 絵を説明する練習の絵。Worker が Workers AI に描かせ、帳面に置く。録音のお題のうち、絵のお題で録るときに見せる。
import type { Job } from "./jobs.ts";
import type { Phrase, RecordingId } from "./recordings.ts";

export type PictureId = number & { readonly __brand: "PictureId" };

/**
 * 絵 1 枚。drawing は描いている途中、ready は見せられる、failed は描けなかった。
 * 録音に使った絵と、「別の絵にする」で外した絵は、もう次の絵にはしない。
 */
export interface Picture {
  readonly id: PictureId;
  /** 描かせた場面。設定の pictureScenes のどれか。 */
  readonly scene: string;
  readonly status: "drawing" | "ready" | "failed";
  readonly createdAt: number;
}

/** 前に説明した絵を、もう一度説明するとき。 */
export interface PictureReview {
  /** その絵を前に説明した録音のうち、いちばん新しいもの。 */
  readonly recordingId: RecordingId;
  /** 前に説明してから何日たったか。 */
  readonly days: number;
  /** 前の添削で、絵にあって言わなかったもの。 */
  readonly missed: readonly Phrase[];
}

/** 録音の画面に出す、次に説明する絵と、描いている仕事。 */
export interface PictureView {
  readonly picture: Picture | null;
  /** 絵を描く仕事。描いている途中か、描けなかったときに見る。 */
  readonly job: Job | null;
  /** 前に説明した絵をもう一度出すときだけ。そのときの picture は、その前の絵。 */
  readonly review: PictureReview | null;
}

/** 絵を描く仕事に渡すもの。場面は、絵の行から読む。 */
export interface DrawPictureInput {
  readonly pictureId: PictureId;
}

export interface DrawPictureResult {
  /** 描いた絵の大きさ（バイト）。 */
  readonly bytes: number;
}

/** 絵の大きさの上限。帳面の 1 つの値は 2 MB までなので、それより小さくする。 */
export const MAX_PICTURE_BYTES = 1_500_000;
/** 帳面に絵を残す枚数。これより古い絵は、録音の結果からも見えなくなる。もう一度説明するのを待っている絵は、別に残す。 */
export const KEEP_PICTURES = 30;
/** 説明してからこの日数たった絵を、もう一度出す。 */
export const REVIEW_AFTER_DAYS = 14;
/** 説明してからこの日数を過ぎた絵は、もう一度出さない。待っている絵が増え続けないようにする。 */
export const REVIEW_WINDOW_DAYS = 60;
/** 新しい絵をこの枚数説明するごとに、前の絵を 1 回まで出す。 */
export const NEW_PER_REVIEW = 3;

const DAY_MS = 86_400_000;

/** もう一度出すのを待っている絵。前に説明した時刻（`usedAt`）を持つ。 */
export interface ReviewCandidate {
  readonly pictureId: PictureId;
  readonly usedAt: number;
}

/**
 * 今もう一度出す絵。前に出してから（飛ばしたときも含む）新しい絵を NEW_PER_REVIEW 枚説明していて、
 * 説明してから REVIEW_AFTER_DAYS 日たった絵があれば、そのうちいちばん前に説明した絵。なければ null。
 */
export function dueReview(candidates: readonly ReviewCandidate[], newSinceReview: number, now: number): PictureId | null {
  if (newSinceReview < NEW_PER_REVIEW) return null;
  const ripe = candidates.filter(({ usedAt }) => now - usedAt >= REVIEW_AFTER_DAYS * DAY_MS && now - usedAt <= REVIEW_WINDOW_DAYS * DAY_MS);
  return ripe.toSorted((a, b) => a.usedAt - b.usedAt)[0]?.pictureId ?? null;
}

export const daysSince = (at: number, now: number) => Math.floor((now - at) / DAY_MS);

/**
 * 次に描く場面。設定の場面のうち、いちばん長く描いていないもの。描いたことのない場面を先に、並びの順に選ぶ。
 * `drawn` は、場面ごとの最後に描いた時刻。
 */
export function nextScene(scenes: readonly string[], drawn: ReadonlyMap<string, number>): string {
  const [first] = scenes;
  if (first === undefined) throw new Error("There are no picture scenes");
  return scenes.reduce((best, scene) => ((drawn.get(scene) ?? -1) < (drawn.get(best) ?? -1) ? scene : best), first);
}

/**
 * 絵を描かせる文。クレヨンで描いた可愛いイラストにし、1 分で説明しきれる量に絞る。
 * 人か動物は 3 つまでで、それぞれの動きは 1 つ、物は 5〜7 個まで。背景は、場所が分かる簡単なもの（窓・木・棚など 1〜2 つ）。文字は入れさせない。
 */
export function picturePrompt(scene: string): string {
  return [
    `A cute hand-drawn crayon illustration of ${scene}.`,
    "Thick, rough crayon lines and uneven coloring in three or four soft colors, simple and rounded shapes, not realistic.",
    "Show at most three people or animals, each doing one clearly visible action, and five to seven everyday objects.",
    "A simple light background with one or two things that show where it is, such as a window, a tree or a shelf, and no crowd and no small details.",
    "No text, letters, signs with writing, logos or watermarks anywhere in the image.",
  ].join(" ");
}
