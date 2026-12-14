import { describe, expect, test } from "vitest";
import { InvalidInput } from "./parse.ts";
import { nextScene, picturePrompt } from "./pictures.ts";
import { DEFAULT_SETTINGS, parseSettings } from "./settings.ts";

describe("nextScene", () => {
  const scenes = ["a park", "a kitchen", "a station"];

  test("描いたことのない場面を、並びの順に先に選ぶ", () => {
    expect(nextScene(scenes, new Map())).toBe("a park");
    expect(nextScene(scenes, new Map([["a park", 5]]))).toBe("a kitchen");
  });

  test("どれも描いていれば、いちばん長く描いていない場面を選ぶ。設定から消した場面の時刻は見ない", () => {
    expect(nextScene(scenes, new Map([["a park", 5], ["a kitchen", 9], ["a station", 7], ["an old scene", 1]]))).toBe("a park");
  });
});

describe("picturePrompt", () => {
  test("場面を入れ、クレヨンのイラストで、人か動物は 3 つまで、物は 5〜7 個まで、場所が分かる簡単な背景にし、文字は描かせない", () => {
    const prompt = picturePrompt("a boy feeding a cat in a kitchen");
    expect(prompt).toContain("a boy feeding a cat in a kitchen");
    expect(prompt).toMatch(/crayon illustration/);
    expect(prompt).toMatch(/at most three people or animals/);
    expect(prompt).toMatch(/five to seven everyday objects/);
    expect(prompt).toMatch(/one or two things that show where it is/);
    expect(prompt).toMatch(/No text/);
    expect(prompt).not.toMatch(/photo|realistic, detailed/);
  });
});

describe("絵の設定", () => {
  test("見本には絵のお題と英語の場面があり、絵のお題は測るお題でない", () => {
    expect(DEFAULT_SETTINGS.topics.filter(({ picture }) => picture)).toEqual([{ id: "picture", title: "絵を説明する", measured: false, picture: true }]);
    expect(DEFAULT_SETTINGS.pictureScenes.length).toBeGreaterThan(0);
  });

  test("測るお題で絵のお題でもあるお題、空の場面、日本語の場面は断る", () => {
    const bad = [
      { ...DEFAULT_SETTINGS, topics: [{ id: "x", title: "x", measured: true, picture: true }] },
      { ...DEFAULT_SETTINGS, pictureScenes: [] },
      { ...DEFAULT_SETTINGS, pictureScenes: ["駅のホーム"] },
    ];
    for (const value of bad) expect(() => parseSettings(value)).toThrow(InvalidInput);
  });
});
