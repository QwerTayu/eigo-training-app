import type { Source } from "../domain/sources.ts";

/** 今日の画面のシートから、録音の画面へ渡す教材。録音の画面が開いたときに 1 回だけ受け取る。 */
let pending: Source | null = null;

export function handOffSource(source: Source | null): void {
  pending = source;
}

export function takeSource(): Source | null {
  const source = pending;
  pending = null;
  return source;
}
