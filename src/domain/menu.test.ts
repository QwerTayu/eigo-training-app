import { describe, expect, test } from "vitest";
import { parseMenu } from "./menu.ts";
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

  test("optional を書かなければ任意でない。ラベルの前後の空白は落とす", () => {
    expect(parseMenu([{ ...daily, label: "  シャドーイング " }])).toEqual([
      { id: "shadowing", label: "シャドーイング", cadence: "daily", target: { kind: "minutes", min: 10 }, optional: false },
    ]);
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

  test("空のメニュー、同じ id の練習、使えない id、空のラベルは断る", () => {
    expect(() => parseMenu([])).toThrow(InvalidInput);
    expect(() => parseMenu({ items: [daily] })).toThrow(InvalidInput);
    expect(() => parseMenu([daily, { ...daily, label: "もう一度" }])).toThrow(InvalidInput);
    expect(() => parseMenu([{ ...daily, id: "Shadowing" }])).toThrow(InvalidInput);
    expect(() => parseMenu([{ ...daily, label: "  " }])).toThrow(InvalidInput);
    expect(() => parseMenu([{ ...daily, optional: "yes" }])).toThrow(InvalidInput);
  });
});
