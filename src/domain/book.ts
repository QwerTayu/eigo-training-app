// 本などの区切りのある教材を、どの区切りから進めるか。区切りは練習のメニューに置き、点数は記録に付ける。
import { addDays, type Day, daysBetween } from "./day.ts";
import { type GrammarId, isGrammarId } from "./grammar.ts";
import { InvalidInput, readInteger, readMatching, readRecord, readText } from "./parse.ts";

/** 教材の 1 区切り。本の章や Day の前半・後半など、終わりにテストのあるまとまり。 */
export interface Part {
  /** 記録が指す名前。区切りを入れ替えても、同じ区切りには同じ id を使う。 */
  readonly id: string;
  readonly name: string;
  /** 区切りの終わりのテストの問題の数。点数は、このうちの正解の数で入れる。 */
  readonly questions: number;
  /** 区切りで学ぶ文法に当たる、カードの文法の型。終えてから GRAMMAR_DAYS 日は、カードがこの文法になる。 */
  readonly grammar: GrammarId | null;
}

export const MAX_PARTS = 40;
export const MAX_PART_NAME = 30;
export const MAX_QUESTIONS = 50;
export const PART_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** 区切りの記録 1 件。点数は正解の数で、入れなければ null。問題の数は、記録したときの区切りのもの。 */
export interface PartResult {
  readonly day: Day;
  readonly partId: string;
  readonly score: number | null;
  readonly questions: number;
}

/** 記録に付ける区切りと点数。 */
export interface PartLog {
  readonly partId: string;
  readonly score: number | null;
}

/** 1 周目のあと、前の点数がこの割合に届かない区切りを解き直す。 */
export const REVIEW_BELOW = 0.9;
/** 解いた区切りは、この日数たつまで解き直しにすすめない。 */
export const REVIEW_AFTER_DAYS = 2;
/** 区切りを終えてから、この日数のあいだ（終えた日を入れる）、カードをその区切りの文法にする。 */
export const GRAMMAR_DAYS = 3;

/** 次にする区切りと、そのわけ。 */
export type PartPlan =
  /** 1 周目。`done` はもう記録した区切りの数。 */
  | { readonly kind: "firstLap"; readonly part: Part; readonly done: number; readonly total: number }
  /** 1 周目のあと、前の点数が届かなかった区切り。`score` が null なら、前に点数を入れなかった。 */
  | { readonly kind: "review"; readonly part: Part; readonly score: number | null; readonly questions: number; readonly days: number }
  /** どの区切りも届いたか、解いたばかり。いちばん前に解いた区切り。 */
  | { readonly kind: "again"; readonly part: Part; readonly days: number };

/** 届いた区切りを確かめて型に直す。1 か所でも間違っていれば InvalidInput にする。 */
export function parseParts(value: unknown, path: string): Part[] {
  if (!Array.isArray(value) || value.length > MAX_PARTS) throw new InvalidInput(`Write ${path} as a list of up to ${MAX_PARTS} parts`);
  const parts = value.map((part: unknown, i) => readPart(part, `${path}[${i}]`));
  if (new Set(parts.map(({ id }) => id)).size !== parts.length) throw new InvalidInput(`Give each part in ${path} its own id`);
  return parts;
}

function readPart(value: unknown, path: string): Part {
  const { id, name, questions, grammar = null } = readRecord(value, path);
  if (grammar !== null && !isGrammarId(grammar)) throw new InvalidInput(`Set ${path}.grammar to null or a grammar id`);
  return {
    id: readMatching(id, `${path}.id`, PART_ID, "lower-case letters, digits and -"),
    name: readText(name, `${path}.name`, MAX_PART_NAME),
    questions: readInteger(questions, `${path}.questions`, 1, MAX_QUESTIONS),
    grammar,
  };
}

/**
 * 届いた区切りと点数を、その練習の区切りで確かめる。帳面の中で使うので、投げずにわけを返す。
 * 区切りがなければ unknownPart、点数が区切りの問題の数を超えれば tooHigh。
 */
export function checkPartLog(parts: readonly Part[], log: PartLog): Part | "unknownPart" | "tooHigh" {
  const part = parts.find(({ id }) => id === log.partId);
  if (part === undefined) return "unknownPart";
  return log.score !== null && log.score > part.questions ? "tooHigh" : part;
}

/** リクエストの本文の `part` を読む。なければ null。 */
export function parsePartLog(value: unknown): PartLog | null {
  if (value === undefined || value === null) return null;
  const { partId, score = null } = readRecord(value, "part");
  return {
    partId: readMatching(partId, "part.partId", PART_ID, "a part id"),
    score: score === null ? null : readInteger(score, "part.score", 0, MAX_QUESTIONS),
  };
}

/**
 * 次にする区切り。`results` は古い順で、今の区切りにない区切りの記録が混ざっていてよい。区切りがなければ null。
 * 1. 記録のない区切りがあれば、1 周目。並びで最初の、記録のない区切り。
 * 2. 1 周目のあと、最後に解いてから REVIEW_AFTER_DAYS 日以上たち、最後の点数が REVIEW_BELOW に届かない区切り。
 *    割合の低いものから。最後に点数を入れなかった区切りは、点数のある区切りのあと。同じなら前に解いたもの、並びで先のもの。
 * 3. どれにも当たらなければ、最後に解いたのがいちばん前の区切り。同じなら並びで先のもの。
 */
export function planParts(parts: readonly Part[], results: readonly PartResult[], today: Day): PartPlan | null {
  if (parts.length === 0) return null;
  const latest = new Map<string, PartResult>();
  for (const result of results) latest.set(result.partId, result);

  const fresh = parts.find(({ id }) => !latest.has(id));
  if (fresh) {
    const done = parts.filter(({ id }) => latest.has(id)).length;
    return { kind: "firstLap", part: fresh, done, total: parts.length };
  }

  const solved = parts.map((part) => {
    const last = latest.get(part.id) as PartResult;
    return { part, last, days: daysBetween(last.day, today) };
  });
  const ratio = ({ score, questions }: PartResult) => (score === null ? Number.POSITIVE_INFINITY : score / questions);
  const [weakest] = solved
    .filter(({ last, days }) => days >= REVIEW_AFTER_DAYS && (last.score === null || last.score / last.questions < REVIEW_BELOW))
    .sort((a, b) => ratio(a.last) - ratio(b.last) || b.days - a.days);
  if (weakest) {
    const { part, last, days } = weakest;
    return { kind: "review", part, score: last.score, questions: last.questions, days };
  }
  const [oldest] = [...solved].sort((a, b) => b.days - a.days);
  return oldest ? { kind: "again", part: oldest.part, days: oldest.days } : null;
}

/** カードを合わせる区切りの文法。今日までの GRAMMAR_DAYS 日に、文法を結んだ区切りを記録していれば、いちばん新しい記録の文法。 */
export function recentGrammar(parts: readonly Part[], results: readonly PartResult[], today: Day): GrammarId | null {
  const from = addDays(today, 1 - GRAMMAR_DAYS);
  const grammarOf = new Map(parts.map(({ id, grammar }) => [id, grammar]));
  for (let i = results.length - 1; i >= 0; i--) {
    const { day, partId } = results[i] as PartResult;
    if (day < from || day > today) continue;
    const grammar = grammarOf.get(partId);
    if (grammar) return grammar;
  }
  return null;
}

/** 今日の画面の練習の行と、練習のシートに添える一言。`今日は 動詞 (1)。1 周目 3 / 10` */
export function partNote(plan: PartPlan): string {
  switch (plan.kind) {
    case "firstLap":
      return `今日は ${plan.part.name}。1 周目 ${plan.done + 1} / ${plan.total}`;
    case "review":
      return `今日は ${plan.part.name} の解き直し`;
    case "again":
      return `今日は ${plan.part.name} をもう一度`;
  }
}

/** 下のボタンと通知に添える、すすめるわけの一言。`動詞 (2) のテストが 6 / 10 だった` */
export function partReason(plan: PartPlan): string {
  switch (plan.kind) {
    case "firstLap":
      return plan.done === 0 ? `1 周目を始める。今日は ${plan.part.name}` : `1 周目の続き、今日は ${plan.part.name}`;
    case "review":
      return plan.score === null
        ? `${plan.part.name} は ${plan.days} 日前に解き、点数を入れていない`
        : `${plan.part.name} のテストが ${plan.score} / ${plan.questions} だった`;
    case "again":
      return `どの区切りも ${REVIEW_BELOW * 10} 割に届いた。${plan.part.name} は ${plan.days} 日前`;
  }
}
