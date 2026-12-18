import { describe, expect, test } from "vitest";
import { itemFor, MAX_STEP, MAX_STEPS, parseMenu } from "./menu.ts";
import { InvalidInput } from "./parse.ts";
import sample from "./sample-menu.json" with { type: "json" };

const daily = { id: "shadowing", label: "シャドーイング", cadence: "daily", target: { kind: "minutes", min: 10 } };
const weekly = { id: "talk", label: "英語で人と話す", cadence: "weekly", target: { kind: "times", min: 1, max: 2 } };

describe("parseMenu", () => {
  test("見本のメニューは、そのまま読める", () => {
    expect(parseMenu(sample).map(({ id, cadence, optional }) => [id, cadence, optional])).toEqual([
      ["shadowing", "daily", false],
      ["ja-to-en", "daily", false],
      ["record-review", "daily", true],
      ["talk", "weekly", false],
    ]);
  });

  test("optional・steps・takesSource・parts を書かなければ、任意でなく、することがなく、URL を付けず、区切りがない。ラベルの前後の空白は落とす", () => {
    expect(parseMenu([{ ...daily, label: "  シャドーイング " }])).toEqual([
      {
        id: "shadowing",
        label: "シャドーイング",
        cadence: "daily",
        target: { kind: "minutes", min: 10 },
        optional: false,
        steps: [],
        takesSource: false,
        parts: [],
      },
    ]);
  });

  test("することは 1 行ずつ前後の空白を落として読み、毎週の練習にも書ける。見本ではシャドーイングに URL を付ける", () => {
    expect(parseMenu([{ ...weekly, steps: [" 記事を読む ", "1 分話す"], takesSource: true }])[0]).toMatchObject({
      steps: ["記事を読む", "1 分話す"],
      takesSource: true,
    });
    expect(parseMenu(sample).filter(({ takesSource }) => takesSource).map(({ id }) => id)).toEqual(["shadowing"]);
    expect(parseMenu(sample).every(({ steps }) => steps.length > 0)).toBe(true);
  });

  test("することは、空の行、長すぎる行、多すぎる行、文字でない行を断る。URL を付けるかは true か false", () => {
    for (const steps of [[""], ["  "], ["x".repeat(MAX_STEP + 1)], Array(MAX_STEPS + 1).fill("読む"), [1], "読む", null]) {
      expect(() => parseMenu([{ ...daily, steps }]), JSON.stringify(steps).slice(0, 40)).toThrow(InvalidInput);
    }
    expect(parseMenu([{ ...daily, steps: ["x".repeat(MAX_STEP)] }])[0]?.steps).toHaveLength(1);
    expect(() => parseMenu([{ ...daily, takesSource: "yes" }])).toThrow(InvalidInput);
  });

  test("毎日の練習は分、毎週の練習は回でしか数えられない", () => {
    expect(() => parseMenu([{ ...daily, target: { kind: "times", min: 1, max: 2 } }])).toThrow(InvalidInput);
    expect(() => parseMenu([{ ...weekly, target: { kind: "minutes", min: 10 } }])).toThrow(InvalidInput);
    expect(() => parseMenu([{ ...daily, cadence: "monthly" }])).toThrow(InvalidInput);
  });

  test("回の練習には上がいる。上は下より小さくできない", () => {
    expect(() => parseMenu([{ ...weekly, target: { kind: "times", min: 1 } }])).toThrow(InvalidInput);
    expect(() => parseMenu([{ ...weekly, target: { kind: "times", min: 3, max: 2 } }])).toThrow(InvalidInput);
    expect(() => parseMenu([{ ...daily, target: { kind: "minutes", min: 10, max: 5 } }])).toThrow(InvalidInput);
  });

  test("分と回は 1 以上の整数", () => {
    for (const min of [0, -1, 1.5, "10", null]) {
      expect(() => parseMenu([{ ...daily, target: { kind: "minutes", min } }])).toThrow(InvalidInput);
    }
  });

  test("毎日の練習は、カードと録音の画面と結び付けられる。見本では「日本語を見て英語で言う」と「録音して添削」", () => {
    expect(itemFor(parseMenu(sample), "cards")?.id).toBe("ja-to-en");
    expect(itemFor(parseMenu(sample), "recording")?.id).toBe("record-review");
    expect(parseMenu([{ ...daily, activity: "cards" }])[0]).toMatchObject({ activity: "cards" });
    expect(parseMenu([{ ...daily, activity: "call" }])[0]).toMatchObject({ activity: "call" });
    expect(itemFor(parseMenu([daily]), "cards")).toBeUndefined();
  });

  test("知らない画面、毎週の練習との結び付け、2 つの練習を同じ画面に結ぶことは断る", () => {
    expect(() => parseMenu([{ ...daily, activity: "flashcards" }])).toThrow(InvalidInput);
    expect(() => parseMenu([{ ...weekly, activity: "cards" }])).toThrow(InvalidInput);
    expect(() => parseMenu([{ ...daily, activity: "cards" }, { ...daily, id: "drill", activity: "cards" }])).toThrow(InvalidInput);
  });

  test("空のメニュー、同じ id の練習、使えない id、空のラベルは断る", () => {
    expect(() => parseMenu([])).toThrow(InvalidInput);
    expect(() => parseMenu({ items: [daily] })).toThrow(InvalidInput);
    expect(() => parseMenu([daily, { ...daily, label: "もう一度" }])).toThrow(InvalidInput);
    expect(() => parseMenu([{ ...daily, id: "Shadowing" }])).toThrow(InvalidInput);
    expect(() => parseMenu([{ ...daily, label: "  " }])).toThrow(InvalidInput);
    expect(() => parseMenu([{ ...daily, optional: "yes" }])).toThrow(InvalidInput);
  });
});
