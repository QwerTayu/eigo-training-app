import type { Day } from "../domain/day.ts";

/** `0:58`、`2:05` */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** `12月9日` */
export function shortDate(day: Day): string {
  const [, month, date] = day.split("-").map(Number);
  return `${month}月${date}日`;
}

/** 多いほど良い値か、少ないほど良い値か。1 分あたりの語数は多いほど、沈黙と間違いは少ないほど良い。 */
export type Better = "more" | "fewer";

export function improved(now: number, before: number, better: Better): boolean {
  return better === "more" ? now > before : now < before;
}

/** 言い直しの一続き。`changed` は、話した言い方になかった語。 */
export interface Piece {
  readonly text: string;
  readonly changed: boolean;
}

const normal = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");

/**
 * 言い直しのうち、話した言い方から変わったところに印を付ける。
 * 語ごとに、大文字と小文字・記号の違いを見ずに比べ、最も長く共通する並び（LCS）に入らなかった語を、変わった語とする。
 * 隣り合う変わった語は、間の空白ごと 1 つにまとめる。
 */
export function markChanges(said: string, rewrite: string): Piece[] {
  const before = said.split(/\s+/).filter((word) => word !== "").map(normal);
  const tokens = rewrite.split(/(\s+)/).filter((token) => token !== "");
  const words = tokens.flatMap((token, i) => (/^\s+$/.test(token) ? [] : [{ i, key: normal(token) }]));
  // lengths[a][b] は、before の a 語目からと words の b 語目からで、共通する並びの長さ。
  const width = words.length + 1;
  const lengths = new Uint16Array((before.length + 1) * width);
  for (let a = before.length - 1; a >= 0; a--) {
    for (let b = words.length - 1; b >= 0; b--) {
      lengths[a * width + b] =
        before[a] === words[b]?.key
          ? (lengths[(a + 1) * width + b + 1] ?? 0) + 1
          : Math.max(lengths[(a + 1) * width + b] ?? 0, lengths[a * width + b + 1] ?? 0);
    }
  }
  const kept = new Set<number>();
  for (let a = 0, b = 0; a < before.length && b < words.length; ) {
    if (before[a] === words[b]?.key) {
      kept.add(words[b]?.i ?? -1);
      a++;
      b++;
    } else if ((lengths[(a + 1) * width + b] ?? 0) >= (lengths[a * width + b + 1] ?? 0)) a++;
    else b++;
  }
  const changedAt = (i: number): boolean => {
    const token = tokens[i] ?? "";
    if (/^\s+$/.test(token)) return changedAt(i - 1) && changedAt(i + 1);
    return i >= 0 && i < tokens.length && !kept.has(i) && normal(token) !== "";
  };
  const pieces: Piece[] = [];
  tokens.forEach((text, i) => {
    const changed = changedAt(i);
    const last = pieces.at(-1);
    if (last && last.changed === changed) pieces[pieces.length - 1] = { text: last.text + text, changed };
    else pieces.push({ text, changed });
  });
  return pieces;
}
