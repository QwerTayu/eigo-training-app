import { describe, expect, test } from "vitest";
import { parseDay } from "../domain/day.ts";
import { parseMenu } from "../domain/menu.ts";
import sample from "../domain/sample-menu.json" with { type: "json" };
import { type Difficulty, type ItemSource, parseSourceUrl } from "../domain/sources.ts";
import type { DailyProgress, WeeklyProgress } from "../domain/today.ts";
import type { JobId, JobOf } from "../domain/jobs.ts";
import type { Candidate, FindMaterialsInput, MaterialsView } from "../domain/materials.ts";
import {
  askLabel,
  candidateNote,
  findsNote,
  memoFor,
  minuteChoices,
  nextAskNote,
  picksOf,
  readSourceInput,
  sheetNote,
  withChoice,
} from "./practice-sheet.ts";

const [shadowing, , review, talk] = parseMenu(sample);
const day = (value: string) => parseDay(value) ?? expect.unreachable(value);

describe("minuteChoices", () => {
  test("下の分数の 5 分前から 5 分ずつ 4 つ。1 分より少ない分は出さない", () => {
    expect(minuteChoices({ kind: "minutes", min: 10 })).toEqual([5, 10, 15, 20]);
    expect(minuteChoices({ kind: "minutes", min: 5, max: 30 })).toEqual([5, 10, 15, 20]);
    expect(minuteChoices({ kind: "minutes", min: 3 })).toEqual([3, 8, 13, 18]);
    expect(minuteChoices({ kind: "minutes", min: 30 })).toEqual([25, 30, 35, 40]);
  });

  test("記録できる上限より多い分は出さない", () => {
    expect(minuteChoices({ kind: "minutes", min: 600 })).toEqual([595, 600]);
  });
});

describe("withChoice", () => {
  test("測った分数が札になければ後ろに足し、あれば並びを変えない", () => {
    expect(withChoice([5, 10, 15, 20], 8)).toEqual([5, 10, 15, 20, 8]);
    expect(withChoice([5, 10, 15, 20], 15)).toEqual([5, 10, 15, 20]);
  });
});

describe("sheetNote", () => {
  test("毎日の練習は目標と今日の分数、毎週の練習は今週の回数", () => {
    const daily = (minutes: number, met: boolean): DailyProgress => ({
      item: shadowing as DailyProgress["item"],
      minutes,
      met,
      lastEntry: null,
      part: null,
    });
    expect(sheetNote(daily(0, false))).toBe("毎日 10 分、今日は 0 分");
    expect(sheetNote(daily(15, true))).toBe("毎日 10 分、今日は 15 分 済み");
    expect(sheetNote({ item: review as DailyProgress["item"], minutes: 0, met: false, lastEntry: null, part: null })).toBe(
      "任意、毎日 5〜30 分、今日は 0 分",
    );
    const weekly: WeeklyProgress = { item: talk as WeeklyProgress["item"], count: 1, met: true, lastEntry: null, part: null };
    expect(sheetNote(weekly)).toBe("今週 1 / 1〜2 回");
  });
});

describe("readSourceInput", () => {
  test("URL が空なら教材を付けず、書いてあれば URL の形に直す。メモは空なら null", () => {
    expect(readSourceInput("  ", "メモだけ")).toEqual({ kind: "empty" });
    expect(readSourceInput(" https://Example.com/a ", " ")).toEqual({ kind: "ready", source: { url: "https://example.com/a", memo: null } });
    expect(readSourceInput("https://example.com/a", " 題 ")).toEqual({ kind: "ready", source: { url: "https://example.com/a", memo: "題" } });
  });

  test("http と https でない URL は送らない", () => {
    for (const url of ["example.com/a", "javascript:alert(1)", "ftp://example.com/a"]) {
      expect(readSourceInput(url, "")).toEqual({ kind: "invalid" });
    }
  });
});

describe("picksOf", () => {
  const today = day("2026-12-10");
  const source = (url: string, memo: string | null, days: number, lastDay: string, difficulty: Difficulty | null = null): ItemSource => ({
    url: parseSourceUrl(url, "url"),
    memo,
    days,
    lastDay: day(lastDay),
    difficulty,
  });

  test("最後に付けたのが新しい順に 5 つまで。題はメモか短くした URL、一言は最後の日と日の数", () => {
    const sources = [
      source("https://example.com/clip/1", "TED の 1 分", 3, "2026-12-10"),
      source("https://www.example.com/watch?v=2", null, 5, "2026-12-07"),
      source("https://example.com/clip/3", "ニュース", 4, "2026-12-02"),
      source("https://example.com/clip/4", null, 5, "2026-11-27"),
      source("https://example.com/clip/5", "朝の会話", 1, "2026-11-20"),
      source("https://example.com/clip/6", "出ない", 5, "2026-11-15"),
    ];
    expect(picksOf(sources, today).map(({ source, title, note }) => [source.url, title, note])).toEqual([
      ["https://example.com/clip/1", "TED の 1 分", "今日まで 3 日使った"],
      ["https://www.example.com/watch?v=2", "example.com/watch?v=2", "12月7日まで 5 日使った"],
      ["https://example.com/clip/3", "ニュース", "12月2日まで 4 日使った"],
      ["https://example.com/clip/4", "example.com/clip/4", "11月27日まで 5 日使った"],
      ["https://example.com/clip/5", "朝の会話", "11月20日まで 1 日使った"],
    ]);
    expect(picksOf([], today)).toEqual([]);
  });

  test("難しさの感想を付けた教材は、いちばん新しい感想を一言の後ろに添える", () => {
    const sources = [
      source("https://example.com/clip/1", "速い会話", 2, "2026-12-10", "fast"),
      source("https://example.com/clip/2", "ゆっくり", 5, "2026-12-08", "easy"),
      source("https://example.com/clip/3", "講演", 4, "2026-12-03", "right"),
      source("https://example.com/clip/4", "論文の解説", 3, "2026-12-02", "hard"),
      source("https://example.com/clip/5", "学ぶ人向け", 6, "2026-12-01", "slow"),
    ];
    expect(picksOf(sources, today).map(({ note }) => note)).toEqual([
      "今日まで 2 日使った・速すぎ",
      "12月8日まで 5 日使った・易しい",
      "12月3日まで 4 日使った・ちょうど",
      "12月2日まで 3 日使った・難しい",
      "12月1日まで 6 日使った・遅すぎ",
    ]);
  });
});

describe("memoFor", () => {
  const sources: ItemSource[] = [
    { url: parseSourceUrl("https://example.com/clip", "url"), memo: "TED の 1 分", days: 2, lastDay: day("2026-12-09"), difficulty: null },
    { url: parseSourceUrl("https://example.com/no-memo", "url"), memo: null, days: 1, lastDay: day("2026-12-08"), difficulty: null },
  ];

  test("前に使った教材なら、そのメモ。大文字が混ざっていても同じ教材として見る", () => {
    expect(memoFor(sources, "https://example.com/clip")).toBe("TED の 1 分");
    expect(memoFor(sources, " https://EXAMPLE.com/clip ")).toBe("TED の 1 分");
  });

  test("メモのない教材、初めての教材、URL でない文字、読めていない一覧では空", () => {
    expect(memoFor(sources, "https://example.com/no-memo")).toBe("");
    expect(memoFor(sources, "https://example.com/new")).toBe("");
    expect(memoFor(sources, "TED の 1 分")).toBe("");
    expect(memoFor(null, "https://example.com/clip")).toBe("");
  });
});

describe("教材の候補", () => {
  const today = day("2026-12-10");
  const candidate: Candidate = {
    url: parseSourceUrl("https://www.youtube.com/watch?v=abcdefghijk", "url"),
    title: "Sit-down Q&A",
    channel: "Example Talks",
    reason: "座って話す回",
    level: "talk",
  };
  const input = (on: string): FindMaterialsInput => ({
    itemId: "shadowing",
    day: day(on),
    asked: true,
    level: "talk",
    levelChange: null,
    feedback: { fast: 0, hard: 0, right: 0, easy: 0, slow: 0 },
    current: null,
    channels: [],
    interests: [],
    used: [],
  });
  const base = { id: 1 as JobId, kind: "findMaterials" as const, provider: "claude" as const, attempts: 1, createdAt: 0 };
  const running = (on = "2026-12-10"): JobOf<"findMaterials"> => ({
    ...base,
    input: input(on),
    status: "running",
    startedAt: 1,
    finishedAt: null,
    result: null,
    error: null,
  });
  const done = (on = "2026-12-10", candidates = [candidate], dropped = 0): JobOf<"findMaterials"> => ({
    ...base,
    input: input(on),
    status: "done",
    startedAt: 1,
    finishedAt: 2,
    result: { candidates, dropped, searches: 2 },
    error: null,
  });
  const view = (job: JobOf<"findMaterials"> | null, found: MaterialsView["found"], canAsk = false): MaterialsView => ({
    job,
    found,
    due: false,
    canAsk,
  });
  const found = (on: string, candidates: Candidate[], dropped = 0, taken = 0): MaterialsView["found"] => ({
    day: day(on),
    level: "talk",
    candidates,
    dropped,
    taken,
  });

  test("候補の添え書きは、チャンネルと段階。チャンネルがわからなければ段階だけ", () => {
    expect(candidateNote(candidate)).toBe("Example Talks・講演");
    expect(candidateNote({ ...candidate, channel: null, level: "show" })).toBe("トーク番組");
  });

  test("探している途中と、失敗したわけを書く", () => {
    expect(findsNote(view(running(), null), today)).toBe("Claude が Web で候補を探している。1 分ほどかかる");
    const failed: JobOf<"findMaterials"> = {
      ...base,
      input: input("2026-12-10"),
      status: "failed",
      startedAt: 1,
      finishedAt: 2,
      result: null,
      error: { reason: "unreachable", detail: "Couldn't connect" },
    };
    expect(findsNote(view(failed, found("2026-12-03", [candidate])), today)).toBe(
      "候補を探せなかった。Claude につながらなかったか、時間内に答えがなかった",
    );
  });

  test("いつ、どの段階で探したかと、外した数を書く。候補が残らなければ、そのわけを正直に書く", () => {
    expect(findsNote(view(done(), found("2026-12-10", [candidate])), today)).toBe("今日、講演の段階で探した。");
    expect(findsNote(view(done("2026-12-08"), found("2026-12-08", [candidate], 1)), today)).toBe(
      "12月8日、講演の段階で探した。リンクを確かめられなかったか、もう使った教材だった 1 本は外した。",
    );
    expect(findsNote(view(done(), found("2026-12-10", [], 3)), today)).toBe(
      "今日、講演の段階で探したが、挙げた 3 本は、どれもリンクを確かめられなかったか、もう使った教材だった",
    );
    expect(findsNote(view(done(), found("2026-12-10", [], 0, 2)), today)).toBe("今日、講演の段階で探した。候補は、どれも記録に付けた");
    expect(findsNote(view(done(), found("2026-12-10", [])), today)).toBe("今日、講演の段階で探したが、合う教材は見つからなかった");
    expect(findsNote(view(null, null, true), today)).toBeNull();
  });

  test("押して探せるときだけボタンを出し、今日もう探したら次は明日と書く", () => {
    expect(askLabel(view(null, null, true))).toBe("教材の候補を探す");
    expect(askLabel(view(done("2026-12-02"), found("2026-12-02", [candidate]), true))).toBe("ほかの候補を探す");
    expect(askLabel(view(done(), found("2026-12-10", [candidate])))).toBeNull();
    expect(nextAskNote(view(done(), found("2026-12-10", [candidate])), today)).toBe("押して探せるのは 1 日 1 回。次は明日");
    expect(nextAskNote(view(running(), null), today)).toBeNull();
    expect(nextAskNote(view(done("2026-12-02"), found("2026-12-02", [candidate]), true), today)).toBeNull();
  });
});
