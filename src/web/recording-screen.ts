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

/**
 * 言い直しの一続き。`same` は話した言い方のままのところ、`better` は言い直しで変えた語。
 * `said` は、言い直しで変えた話した語で、言い直しの文には入らない。それに代わる `better` のすぐ前に置く。
 */
export interface RewritePiece {
  readonly kind: "same" | "said" | "better";
  readonly text: string;
}

const normal = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
const SPACE = /^\s+$/;
const EDGE_MARKS = /^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu;

/**
 * 話した言い方と言い直しを、語ごとに比べる。大文字と小文字・記号の違いは見ない。
 * 最も長く共通する並び（LCS）に入った語は `same`、入らなかった言い直しの語は `better`、入らなかった話した語は `said` にする。
 * `said` は、同じところで変わった `better` の前に置き、前後の記号を落とす。言い直しの語との間には、`same` の空白を 1 つ足す。
 * 隣り合う `better` は、間の空白ごと 1 つにまとめる。
 */
export function diffRewrite(said: string, rewrite: string): RewritePiece[] {
  const spoken = said.split(/\s+/).filter((word) => normal(word) !== "");
  const before = spoken.map(normal);
  const tokens = rewrite.split(/(\s+)/).filter((token) => token !== "");
  const words = tokens.flatMap((token, i) => (normal(token) === "" ? [] : [{ i, key: normal(token) }]));
  // lengths[a][b] は、before の a 語目からと words の b 語目からで、共通する並びの長さ。
  const width = words.length + 1;
  const lengths = new Uint16Array((before.length + 1) * width);
  const at = (a: number, b: number) => lengths[a * width + b] ?? 0;
  for (let a = before.length - 1; a >= 0; a--) {
    for (let b = words.length - 1; b >= 0; b--) {
      lengths[a * width + b] = before[a] === words[b]?.key ? at(a + 1, b + 1) + 1 : Math.max(at(a + 1, b), at(a, b + 1));
    }
  }
  // dropped[b] は、言い直しの b 語目の前に置く話した語。最後の 1 つは、言い直しの終わりのあとに置く。
  // 同じところで変わった語は、話した語を先に落とすので、変わったところの最初の語の前に集まる。
  const dropped = Array.from({ length: words.length + 1 }, (): string[] => []);
  const changed = new Set<number>();
  for (let a = 0, b = 0; a < before.length || b < words.length; ) {
    const word = words[b];
    if (word !== undefined && before[a] === word.key) {
      a++;
      b++;
    } else if (word === undefined || (a < before.length && at(a + 1, b) >= at(a, b + 1))) {
      dropped[b]?.push(spoken[a] ?? "");
      a++;
    } else {
      changed.add(word.i);
      b++;
    }
  }
  const pieces: RewritePiece[] = [];
  const add = (kind: RewritePiece["kind"], text: string) => {
    const last = pieces.at(-1);
    if (last?.kind === kind) pieces[pieces.length - 1] = { kind, text: last.text + text };
    else pieces.push({ kind, text });
  };
  const strike = (run: readonly string[]) => add("said", run.join(" ").replace(EDGE_MARKS, ""));
  let next = 0;
  tokens.forEach((text, i) => {
    if (words[next]?.i !== i) {
      add(SPACE.test(text) && changed.has(i - 1) && changed.has(i + 1) ? "better" : "same", text);
      return;
    }
    const run = dropped[next++] ?? [];
    if (run.length > 0) {
      strike(run);
      add("same", " ");
    }
    add(changed.has(i) ? "better" : "same", text);
  });
  const rest = dropped[words.length] ?? [];
  if (rest.length > 0) {
    if (pieces.length > 0) add("same", " ");
    strike(rest);
  }
  return pieces;
}
