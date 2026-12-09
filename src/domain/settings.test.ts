import { describe, expect, test } from "vitest";
import { InvalidInput } from "./parse.ts";
import { DEFAULT_SETTINGS, parseSettings } from "./settings.ts";

describe("parseSettings", () => {
  test("見本の設定は、そのまま読める。はじめの LLM は claude", () => {
    expect(parseSettings(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS.provider).toBe("claude");
  });

  test("場面の前後の空白は落とす", () => {
    expect(parseSettings({ provider: "qwen", scenes: [" 店で頼む "] })).toEqual({ provider: "qwen", scenes: ["店で頼む"] });
  });

  test("知らない LLM、空の場面、同じ名前の場面、多すぎる場面、長すぎる名前は断る", () => {
    for (const wrong of [
      { provider: "gpt", scenes: ["店で頼む"] },
      { scenes: ["店で頼む"] },
      { provider: "claude", scenes: [] },
      { provider: "claude", scenes: "店で頼む" },
      { provider: "claude", scenes: ["店で頼む", "店で頼む"] },
      { provider: "claude", scenes: ["  "] },
      { provider: "claude", scenes: [3] },
      { provider: "claude", scenes: Array.from({ length: 21 }, (_, i) => `場面 ${i}`) },
      { provider: "claude", scenes: ["あ".repeat(31)] },
      ["claude"],
      null,
    ]) {
      expect(() => parseSettings(wrong), JSON.stringify(wrong)?.slice(0, 40)).toThrow(InvalidInput);
    }
  });
});
