import { type CardAnswer, firstTries, saidShare } from "./cards.ts";

/**
 * 学校で習う順に並べた、文法の型。1 回に作る 10 組は、この中の 1 つか 2 つを練習する。
 * `name` は画面に出す名前、`prompt` は LLM に渡す説明。
 */
export const GRAMMAR = [
  { id: "present", name: "現在形", prompt: "simple present with be and other verbs, for facts, habits and how things are now" },
  { id: "past", name: "過去形", prompt: "simple past, including was and were" },
  { id: "progressive", name: "進行形", prompt: "present and past progressive (be + -ing)" },
  { id: "future", name: "未来の言い方", prompt: "will and be going to" },
  { id: "modal", name: "助動詞", prompt: "modal verbs: can, could, should, must, have to, may" },
  { id: "question", name: "疑問詞の疑問文", prompt: "questions with what, where, when, why, who, which and how" },
  { id: "infinitive", name: "不定詞", prompt: "to-infinitives: want to do, to do for a purpose, something to do, where to go" },
  { id: "gerund", name: "動名詞", prompt: "gerunds: enjoy doing, doing as a subject, after doing, how about doing" },
  { id: "comparison", name: "比較", prompt: "comparatives and superlatives, and as ... as" },
  { id: "present-perfect", name: "現在完了", prompt: "present perfect for experience, completion and continuation (have done, since, for, yet)" },
  { id: "passive", name: "受け身", prompt: "passive voice (be + past participle)" },
  { id: "causative", name: "使役動詞", prompt: "make, let, have and help + someone + verb" },
  { id: "participle", name: "分詞の修飾", prompt: "participles after a noun: the man standing there, a bag made in Italy" },
  { id: "relative", name: "関係代名詞", prompt: "relative clauses with who, which and that" },
  { id: "indirect-question", name: "間接疑問", prompt: "indirect questions: I don't know where it is, Do you know what time it starts" },
  { id: "conditional", name: "if の文", prompt: "first conditional: if + present, will" },
  { id: "subjunctive", name: "仮定法", prompt: "unreal conditionals and wishes: if I were, if I had done, I wish" },
] as const satisfies readonly { readonly id: string; readonly name: string; readonly prompt: string }[];

export type GrammarPattern = (typeof GRAMMAR)[number];
export type GrammarId = GrammarPattern["id"];

const BY_ID: ReadonlyMap<unknown, GrammarPattern> = new Map(GRAMMAR.map((pattern) => [pattern.id, pattern]));

export function isGrammarId(value: unknown): value is GrammarId {
  return BY_ID.has(value);
}

export function grammarOf(id: GrammarId): GrammarPattern {
  return BY_ID.get(id) ?? GRAMMAR[0];
}

/** どの文法のカードへの答えか。 */
export interface GrammarAnswer extends CardAnswer {
  readonly grammar: GrammarId;
}

/** 文法ごとに見るのは、最近の最初の答えのうち、これだけ。 */
export const GRAMMAR_WINDOW = 20;
/** 身に付いたと見るのに要る、最初の答えの数。 */
export const GRAMMAR_MIN_ANSWERS = 10;
/** 身に付いたと見る、言えたの割合。 */
export const GRAMMAR_SAID_AT = 0.8;

/**
 * 次の 10 組で練習する文法。最初のものを主に練習し、2 つ目は少し混ぜる。
 * - 単元を決めていれば、その文法だけ。
 * - 決めていなければ、GRAMMAR の順に見て、まだ身に付いていない最初の文法。その前に身に付いた文法があれば、
 *   いちばん長く練習していないものを 1 つ混ぜる。
 * - 全部身に付いていれば、いちばん長く練習していない 2 つ。
 * - 単元を決めておらず、録音の間違いが多い文法（`weak`）があれば、それを主にし、上で選んだ最初の文法を混ぜる。
 * 身に付いたとは、カードごと・日ごとの最初の答えが GRAMMAR_MIN_ANSWERS 回以上あり、最近の GRAMMAR_WINDOW 回で
 * 言えたが GRAMMAR_SAID_AT 以上のこと。`answers` は古い順。
 */
export function chooseGrammar(unit: GrammarId | null, answers: readonly GrammarAnswer[], weak: GrammarId | null = null): GrammarId[] {
  if (unit !== null) return [unit];
  const chosen = byProgress(answers);
  return weak === null ? chosen : [weak, ...chosen.filter((id) => id !== weak)].slice(0, 2);
}

/** 答えだけから選ぶ、次の 10 組の文法。 */
function byProgress(answers: readonly GrammarAnswer[]): GrammarId[] {
  const tries = firstTries(answers);
  const lastTry = new Map<GrammarId, number>();
  const byGrammar = new Map<GrammarId, GrammarAnswer[]>();
  tries.forEach((answer, i) => {
    lastTry.set(answer.grammar, i);
    const list = byGrammar.get(answer.grammar);
    if (list) list.push(answer);
    else byGrammar.set(answer.grammar, [answer]);
  });
  const learned = (id: GrammarId) => {
    const recent = (byGrammar.get(id) ?? []).slice(-GRAMMAR_WINDOW);
    return recent.length >= GRAMMAR_MIN_ANSWERS && saidShare(recent) >= GRAMMAR_SAID_AT;
  };
  /** 長く練習していない順。並びが同じなら GRAMMAR の順。 */
  const leastRecent = (ids: readonly GrammarId[]) => [...ids].sort((a, b) => (lastTry.get(a) ?? -1) - (lastTry.get(b) ?? -1));

  const ids = GRAMMAR.map(({ id }) => id);
  const next = ids.findIndex((id) => !learned(id));
  if (next === -1) return leastRecent(ids).slice(0, 2);
  const [review] = leastRecent(ids.slice(0, next));
  const focus = ids[next] ?? GRAMMAR[0].id;
  return review === undefined ? [focus] : [focus, review];
}
