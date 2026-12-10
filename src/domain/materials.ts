// 教材の候補を探す決まり。いつ探すか、どの段階を探すか、候補の形。探すのと確かめるのは Worker（material-finder.ts）。
import { addDays, type Day } from "./day.ts";
import type { JobOf } from "./jobs.ts";
import type { Difficulty, SourceUrl } from "./sources.ts";

/**
 * 教材の段階。learner は学ぶ人向け（ゆっくり、はっきり）、talk は TED のような講演や技術の講演、
 * show はトーク番組（速い、くだけた話し方。イギリス英語も）。この順に上がる。
 */
export type MaterialLevel = "learner" | "talk" | "show";
export const MATERIAL_LEVELS: readonly MaterialLevel[] = ["learner", "talk", "show"];
/** はじめて探すときの段階。 */
export const FIRST_LEVEL: MaterialLevel = "learner";

/** 候補 1 本。題とチャンネルは、Worker がリンクを確かめたときに取ったもの（YouTube は oEmbed の答え。Spotify は題だけが oEmbed の答え）。 */
export interface Candidate {
  readonly url: SourceUrl;
  readonly title: string;
  readonly channel: string | null;
  /** なぜ今の自分に合いそうか。LLM の日本語の一言。 */
  readonly reason: string;
  /** LLM の見立てた段階。 */
  readonly level: MaterialLevel;
}

/** 今使っている教材。その練習で、いちばん新しく記録に付けた教材と、付けた日の数。 */
export interface CurrentSource {
  readonly url: SourceUrl;
  readonly memo: string | null;
  readonly days: number;
}

/** 感想の数。前に探してから付けた分を数える。 */
export type FeedbackCount = Readonly<Record<Difficulty, number>>;

/** 候補を探す仕事に渡すもの。並べたときに帳面と設定から決める。 */
export interface FindMaterialsInput {
  readonly itemId: string;
  /** 並べた日。1 日に探す回数を数える。 */
  readonly day: Day;
  /** 押して頼んだ（true）か、週に 1 回などの決まりで探したか。 */
  readonly asked: boolean;
  readonly level: MaterialLevel;
  /** 前に探したときの段階から、感想を見て変えたか。 */
  readonly levelChange: "up" | "down" | null;
  readonly feedback: FeedbackCount;
  readonly current: CurrentSource | null;
  readonly channels: readonly string[];
  readonly interests: readonly string[];
  /** もう記録に付けた教材。新しい順。候補にしない。 */
  readonly used: readonly SourceUrl[];
}

export interface FindMaterialsResult {
  /** リンクを確かめた候補。CANDIDATES まで。 */
  readonly candidates: readonly Candidate[];
  /** LLM が挙げたが、形が違うか、もう使った教材か、Shorts か、リンクを確かめられなかった数。 */
  readonly dropped: number;
  /** Web 検索の回数。1 回ごとに料金がかかる。 */
  readonly searches: number;
}

/** 練習のシートに出す、教材の候補。 */
export interface MaterialsView {
  /** その練習の、いちばん新しい探し。探したことがなければ null。 */
  readonly job: JobOf<"findMaterials"> | null;
  /** 済んだ、いちばん新しい探し。もう記録に付けた教材は候補から除き、除いた数を `taken` に数える。 */
  readonly found: {
    readonly day: Day;
    readonly level: MaterialLevel;
    readonly candidates: readonly Candidate[];
    readonly dropped: number;
    readonly taken: number;
  } | null;
  readonly due: boolean;
  readonly canAsk: boolean;
}

/** 見せる候補の数。 */
export const CANDIDATES = 3;
/** これだけ経つと、また探す。 */
export const SEARCH_EVERY_DAYS = 7;
/** 同じ教材をこれだけの日使うと、次の教材を探す。 */
export const DAYS_PER_SOURCE = 5;
/** 1 日に探してよい回数。失敗した回も数える。失敗しなかった回があれば、その日はもう探さない。 */
export const TRIES_PER_DAY = 3;
/** 段階を変える感想の数。 */
export const FEEDBACK_TO_MOVE = 3;

/**
 * 次に探す段階。前に探してからの感想で、上げる票（易しい・遅すぎ）が FEEDBACK_TO_MOVE 以上で下げる票（速すぎ・難しい）より
 * 多ければ 1 つ上げ、下げる票が FEEDBACK_TO_MOVE 以上で上げる票より多ければ 1 つ下げる。ほかは同じ段階のまま。
 * ちょうどは票にしない。端より先には動かさない。
 */
export function nextMaterialLevel(level: MaterialLevel, feedback: FeedbackCount): { level: MaterialLevel; change: "up" | "down" | null } {
  const at = MATERIAL_LEVELS.indexOf(level);
  const up = MATERIAL_LEVELS[at + 1];
  const down = MATERIAL_LEVELS[at - 1];
  const ups = feedback.easy + feedback.slow;
  const downs = feedback.fast + feedback.hard;
  if (ups >= FEEDBACK_TO_MOVE && ups > downs && up) return { level: up, change: "up" };
  if (downs >= FEEDBACK_TO_MOVE && downs > ups && down) return { level: down, change: "down" };
  return { level, change: null };
}

/** 前に探した 1 回。並べた日、終わり方、そのときの今の教材だけを見る。 */
export interface PastSearch {
  readonly day: Day;
  readonly status: "open" | "done" | "failed";
  readonly current: CurrentSource | null;
}

export interface SearchPlan {
  /** 決まりで、今探すときか。画面は練習のシートを開いたときに見て、探すよう頼む。1 日に 1 回まで。 */
  readonly due: boolean;
  /** 押して探せるか。 */
  readonly canAsk: boolean;
}

/**
 * 探すときかと、押して探せるか。`searches` はその練習で前に探した回で、新しい順。
 * - 探している途中なら、どちらもしない。
 * - 押して探せるのは、今日まだ探していないか、今日の回がどれも失敗して TRIES_PER_DAY に届いていないとき。
 * - 決まりで探すのは、今日まだ探していなくて、次のどれかのとき。探したことがない。失敗しなかった最後の回から
 *   SEARCH_EVERY_DAYS 日経った。今の教材を DAYS_PER_SOURCE 日使い、最後の回はまだその日数になる前だった。
 */
export function searchPlan(searches: readonly PastSearch[], current: CurrentSource | null, today: Day): SearchPlan {
  if (searches.some(({ status }) => status === "open")) return { due: false, canAsk: false };
  const todays = searches.filter(({ day }) => day === today);
  const canAsk = todays.length < TRIES_PER_DAY && todays.every(({ status }) => status === "failed");
  const last = searches.find(({ status }) => status === "done");
  const due =
    todays.length === 0 && (last === undefined || last.day <= addDays(today, -SEARCH_EVERY_DAYS) || usedUp(current, last.current));
  return { due, canAsk };
}

/** 今の教材を DAYS_PER_SOURCE 日使い、前に探したときは、まだその日数になっていなかった。 */
function usedUp(current: CurrentSource | null, then: CurrentSource | null): boolean {
  if (current === null || current.days < DAYS_PER_SOURCE) return false;
  return then?.url !== current.url || then.days < DAYS_PER_SOURCE;
}
