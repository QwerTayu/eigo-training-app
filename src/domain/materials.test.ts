import { describe, expect, test } from "vitest";
import { addDays, parseDay } from "./day.ts";
import { type CurrentSource, type FeedbackCount, nextMaterialLevel, type PastSearch, searchPlan } from "./materials.ts";
import { parseSourceUrl } from "./sources.ts";

const day = (value: string) => parseDay(value) ?? expect.unreachable(value);
const feedback = (right: number, fast: number, easy: number): FeedbackCount => ({ right, fast, easy });

describe("nextMaterialLevel", () => {
  test("易しいが 3 回以上で速すぎより多ければ 1 つ上げ、速すぎが 3 回以上で易しいより多ければ 1 つ下げる", () => {
    expect(nextMaterialLevel("learner", feedback(0, 0, 3))).toEqual({ level: "talk", change: "up" });
    expect(nextMaterialLevel("talk", feedback(2, 1, 3))).toEqual({ level: "show", change: "up" });
    expect(nextMaterialLevel("show", feedback(0, 3, 0))).toEqual({ level: "talk", change: "down" });
    expect(nextMaterialLevel("talk", feedback(1, 4, 2))).toEqual({ level: "learner", change: "down" });
  });

  test("どちらも少ないか同じ数なら、同じ段階のまま。ちょうどは段階を動かさない", () => {
    expect(nextMaterialLevel("talk", feedback(0, 2, 2))).toEqual({ level: "talk", change: null });
    expect(nextMaterialLevel("talk", feedback(0, 3, 3))).toEqual({ level: "talk", change: null });
    expect(nextMaterialLevel("talk", feedback(9, 0, 0))).toEqual({ level: "talk", change: null });
  });

  test("いちばん上と下より先には動かさない", () => {
    expect(nextMaterialLevel("show", feedback(0, 0, 5))).toEqual({ level: "show", change: null });
    expect(nextMaterialLevel("learner", feedback(0, 5, 0))).toEqual({ level: "learner", change: null });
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
