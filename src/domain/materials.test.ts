import { describe, expect, test } from "vitest";
import { addDays, parseDay } from "./day.ts";
import { type CurrentSource, type FeedbackCount, nextMaterialLevel, type PastSearch, searchPlan } from "./materials.ts";
import { parseSourceUrl } from "./sources.ts";

const day = (value: string) => parseDay(value) ?? expect.unreachable(value);
const feedback = (counts: Partial<FeedbackCount>): FeedbackCount => ({ fast: 0, hard: 0, right: 0, easy: 0, slow: 0, ...counts });

describe("nextMaterialLevel", () => {
  test("易しいが 3 回以上で速すぎより多ければ 1 つ上げ、速すぎが 3 回以上で易しいより多ければ 1 つ下げる", () => {
    expect(nextMaterialLevel("learner", feedback({ easy: 3 }))).toEqual({ level: "talk", change: "up" });
    expect(nextMaterialLevel("talk", feedback({ right: 2, fast: 1, easy: 3 }))).toEqual({ level: "show", change: "up" });
    expect(nextMaterialLevel("show", feedback({ fast: 3 }))).toEqual({ level: "talk", change: "down" });
    expect(nextMaterialLevel("talk", feedback({ right: 1, fast: 4, easy: 2 }))).toEqual({ level: "learner", change: "down" });
  });

  test("遅すぎは易しいと合わせて上げる票、難しいは速すぎと合わせて下げる票に数える", () => {
    expect(nextMaterialLevel("learner", feedback({ slow: 3 }))).toEqual({ level: "talk", change: "up" });
    expect(nextMaterialLevel("learner", feedback({ easy: 2, slow: 1 }))).toEqual({ level: "talk", change: "up" });
    expect(nextMaterialLevel("show", feedback({ hard: 3 }))).toEqual({ level: "talk", change: "down" });
    expect(nextMaterialLevel("show", feedback({ fast: 1, hard: 2 }))).toEqual({ level: "talk", change: "down" });
    expect(nextMaterialLevel("talk", feedback({ easy: 3, hard: 1, fast: 1 }))).toEqual({ level: "show", change: "up" });
    expect(nextMaterialLevel("talk", feedback({ slow: 2, hard: 2, fast: 1 }))).toEqual({ level: "learner", change: "down" });
  });

  test("どちらも少ないか同じ数なら、同じ段階のまま。ちょうどは段階を動かさない", () => {
    expect(nextMaterialLevel("talk", feedback({ fast: 2, easy: 2 }))).toEqual({ level: "talk", change: null });
    expect(nextMaterialLevel("talk", feedback({ fast: 3, easy: 3 }))).toEqual({ level: "talk", change: null });
    expect(nextMaterialLevel("talk", feedback({ hard: 2, slow: 2 }))).toEqual({ level: "talk", change: null });
    expect(nextMaterialLevel("talk", feedback({ fast: 1, hard: 2, easy: 1, slow: 2 }))).toEqual({ level: "talk", change: null });
    expect(nextMaterialLevel("talk", feedback({ right: 9 }))).toEqual({ level: "talk", change: null });
  });

  test("いちばん上と下より先には動かさない", () => {
    expect(nextMaterialLevel("show", feedback({ easy: 5 }))).toEqual({ level: "show", change: null });
    expect(nextMaterialLevel("learner", feedback({ fast: 5 }))).toEqual({ level: "learner", change: null });
    expect(nextMaterialLevel("show", feedback({ slow: 5 }))).toEqual({ level: "show", change: null });
    expect(nextMaterialLevel("learner", feedback({ hard: 5 }))).toEqual({ level: "learner", change: null });
  });
});

describe("searchPlan", () => {
  const today = day("2026-12-10");
  const clip = (days: number, url = "https://example.com/clip"): CurrentSource => ({ url: parseSourceUrl(url, "url"), memo: null, days });
  const search = (back: number, status: PastSearch["status"] = "done", current: CurrentSource | null = null): PastSearch => ({
    day: addDays(today, -back),
    status,
    current,
  });

  test("探したことがなければ、決まりで探し、押しても探せる", () => {
    expect(searchPlan([], null, today)).toEqual({ due: true, canAsk: true });
  });

  test("最後に探してから 7 日経つと決まりで探す。6 日なら押したときだけ", () => {
    expect(searchPlan([search(7)], null, today)).toEqual({ due: true, canAsk: true });
    expect(searchPlan([search(6)], null, today)).toEqual({ due: false, canAsk: true });
  });

  test("今の教材を 5 日使ったら、前に探したときに 5 日に届いていなければ探す。届いたあとに探していれば探さない", () => {
    expect(searchPlan([search(2, "done", clip(3))], clip(5), today).due).toBe(true);
    expect(searchPlan([search(2, "done", clip(5, "https://example.com/before"))], clip(5), today).due).toBe(true);
    expect(searchPlan([search(1, "done", clip(5))], clip(6), today).due).toBe(false);
    expect(searchPlan([search(2, "done", clip(3))], clip(4), today).due).toBe(false);
  });

  test("今日もう探したら、決まりでも押しても探さない。今日の回がどれも失敗なら、3 回まで押して探せる", () => {
    expect(searchPlan([search(0)], null, today)).toEqual({ due: false, canAsk: false });
    expect(searchPlan([search(0, "failed"), search(8)], null, today)).toEqual({ due: false, canAsk: true });
    expect(searchPlan([search(0, "failed"), search(0, "failed")], null, today)).toEqual({ due: false, canAsk: true });
    expect(searchPlan([search(0, "failed"), search(0, "failed"), search(0, "failed")], null, today)).toEqual({ due: false, canAsk: false });
    expect(searchPlan([search(0, "done"), search(0, "failed")], null, today)).toEqual({ due: false, canAsk: false });
  });

  test("前の日の回が失敗だけなら、その前に見つかった回から数える", () => {
    expect(searchPlan([search(1, "failed"), search(3)], null, today).due).toBe(false);
    expect(searchPlan([search(1, "failed")], null, today).due).toBe(true);
  });

  test("探している途中は、どちらもしない", () => {
    expect(searchPlan([search(0, "open")], null, today)).toEqual({ due: false, canAsk: false });
    expect(searchPlan([search(1, "open"), search(9)], clip(7), today)).toEqual({ due: false, canAsk: false });
  });
});
