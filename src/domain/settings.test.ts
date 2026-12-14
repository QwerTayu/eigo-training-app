import { describe, expect, test } from "vitest";
import { InvalidInput } from "./parse.ts";
import {
  DEFAULT_SETTINGS,
  MAX_CHANNEL,
  MAX_CHANNELS,
  MAX_INTEREST,
  MAX_INTERESTS,
  MAX_TERM,
  MAX_TERMS,
  MAX_TERMS_LENGTH,
  parseSettings,
} from "./settings.ts";

const TOPICS = [{ id: "town", title: "住んでいる町を紹介する", measured: true, picture: false }];

describe("parseSettings", () => {
  test("見本の設定は、そのまま読める。はじめの LLM は claude で、測るお題と練習のお題がある", () => {
    expect(parseSettings(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS.provider).toBe("claude");
    expect(new Set(DEFAULT_SETTINGS.topics.map(({ measured }) => measured))).toEqual(new Set([true, false]));
  });

  test("はじめの難しさはやさしく、単元は決めていない", () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ level: "easy", unit: null });
  });

  test("場面とお題の名前の前後の空白は落とす。難しさと単元がなければ、はじめの値にする", () => {
    expect(parseSettings({ provider: "qwen", scenes: [" 店で頼む "], topics: [{ id: "town", title: " 町の紹介 ", measured: false }] })).toEqual({
      provider: "qwen",
      scenes: ["店で頼む"],
      topics: [{ id: "town", title: "町の紹介", measured: false, picture: false }],
      level: "easy",
      unit: null,
      terms: [],
      channels: [],
      interests: [],
      pictureScenes: DEFAULT_SETTINGS.pictureScenes,
      reminders: [],
    });
  });

  test("難しさと単元を読む", () => {
    const mine = {
      provider: "claude",
      scenes: ["店で頼む"],
      topics: TOPICS,
      level: "hard",
      unit: "present-perfect",
      terms: [],
      channels: [],
      interests: [],
      pictureScenes: DEFAULT_SETTINGS.pictureScenes,
      reminders: [],
    };
    expect(parseSettings(mine)).toEqual(mine);
    expect(parseSettings({ ...mine, unit: null })).toEqual({ ...mine, unit: null });
  });

  test("見本の好きなチャンネルと興味は空。前後の空白は落とし、かなと漢字も書ける", () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ channels: [], interests: [], reminders: [] });
    const settings = {
      provider: "claude",
      scenes: ["店で頼む"],
      topics: TOPICS,
      channels: [" Example English (@example) ", "例のチャンネル"],
      interests: ["海外で働くエンジニアの話", "Avoid music-heavy videos"],
    };
    expect(parseSettings(settings)).toMatchObject({
      channels: ["Example English (@example)", "例のチャンネル"],
      interests: ["海外で働くエンジニアの話", "Avoid music-heavy videos"],
    });
  });

  test("好きなチャンネルと興味は、数と長さの上限まで。同じ行、空の行、改行を含む行、文字でないものは断る", () => {
    const base = { provider: "claude", scenes: ["店で頼む"], topics: TOPICS };
    const many = (count: number, prefix: string) => Array.from({ length: count }, (_, i) => `${prefix} ${i}`);
    expect(parseSettings({ ...base, channels: many(MAX_CHANNELS, "Channel"), interests: many(MAX_INTERESTS, "Topic") }).channels).toHaveLength(
      MAX_CHANNELS,
    );
    expect(parseSettings({ ...base, channels: ["x".repeat(MAX_CHANNEL)], interests: ["y".repeat(MAX_INTEREST)] }).interests).toHaveLength(1);
    for (const wrong of [
      { channels: many(MAX_CHANNELS + 1, "Channel") },
      { channels: ["x".repeat(MAX_CHANNEL + 1)] },
      { interests: many(MAX_INTERESTS + 1, "Topic") },
      { interests: ["y".repeat(MAX_INTEREST + 1)] },
      { channels: ["Same", "Same"] },
      { channels: [""] },
      { interests: ["two\nlines"] },
      { interests: [3] },
      { channels: "Example English" },
    ]) {
      expect(() => parseSettings({ ...base, ...wrong }), JSON.stringify(wrong).slice(0, 40)).toThrow(InvalidInput);
    }
  });

  test("見本の固有名詞は空。名前の前後の空白は落とす", () => {
    expect(DEFAULT_SETTINGS.terms).toEqual([]);
    const settings = { provider: "claude", scenes: ["店で頼む"], topics: TOPICS, terms: [" Example Kit ", "foo-bar.js", "C++"] };
    expect(parseSettings(settings).terms).toEqual(["Example Kit", "foo-bar.js", "C++"]);
  });

  test(`固有名詞は ${MAX_TERMS} 個・1 つ ${MAX_TERM} 文字・合わせて ${MAX_TERMS_LENGTH} 文字まで。日本語、改行、同じ名前、空の名前は断る`, () => {
    const base = { provider: "claude", scenes: ["店で頼む"], topics: TOPICS };
    const most = Array.from({ length: MAX_TERMS }, (_, i) => `n${String(i).padStart(2, "0")}`);
    expect(parseSettings({ ...base, terms: most }).terms).toHaveLength(MAX_TERMS);
    const full = Array.from({ length: MAX_TERMS_LENGTH / 20 }, (_, i) => String.fromCharCode(97 + i).repeat(20));
    expect(parseSettings({ ...base, terms: full }).terms).toEqual(full);
    for (const terms of [
      [...most, "n40"],
      ["a".repeat(MAX_TERM + 1)],
      [...full, "z"],
      ["エクザンプル"],
      ["例"],
      ["two\nlines"],
      ["Example", "Example"],
      ["  "],
      [3],
      "Example",
      null,
    ]) {
      expect(() => parseSettings({ ...base, terms }), JSON.stringify(terms)?.slice(0, 40)).toThrow(InvalidInput);
    }
  });

  test("知らない LLM、空の場面、同じ名前の場面、多すぎる場面、長すぎる名前は断る", () => {
    for (const wrong of [
      { provider: "gpt", scenes: ["店で頼む"], topics: TOPICS },
      { scenes: ["店で頼む"], topics: TOPICS },
      { provider: "claude", scenes: [], topics: TOPICS },
      { provider: "claude", scenes: "店で頼む", topics: TOPICS },
      { provider: "claude", scenes: ["店で頼む", "店で頼む"], topics: TOPICS },
      { provider: "claude", scenes: ["  "], topics: TOPICS },
      { provider: "claude", scenes: [3], topics: TOPICS },
      { provider: "claude", scenes: Array.from({ length: 21 }, (_, i) => `場面 ${i}`), topics: TOPICS },
      { provider: "claude", scenes: ["あ".repeat(31)], topics: TOPICS },
      { provider: "claude", scenes: ["店で頼む"], topics: TOPICS, level: "expert" },
      { provider: "claude", scenes: ["店で頼む"], topics: TOPICS, level: null },
      { provider: "claude", scenes: ["店で頼む"], topics: TOPICS, unit: "future-perfect" },
      { provider: "claude", scenes: ["店で頼む"], topics: TOPICS, unit: "" },
      ["claude"],
      null,
    ]) {
      expect(() => parseSettings(wrong), JSON.stringify(wrong)?.slice(0, 40)).toThrow(InvalidInput);
    }
  });

  test("お題がない、同じ id のお題、id の形の違い、測るかどうかの抜け、多すぎるお題は断る", () => {
    const topic = TOPICS[0];
    for (const topics of [
      undefined,
      [],
      [topic, { ...topic, title: "別の名前" }],
      [{ ...topic, id: "Town" }],
      [{ id: "town", title: "町" }],
      [{ ...topic, measured: "yes" }],
      [{ ...topic, title: "あ".repeat(41) }],
      Array.from({ length: 13 }, (_, i) => ({ ...topic, id: `t${i}` })),
    ]) {
      expect(() => parseSettings({ provider: "claude", scenes: ["店で頼む"], topics }), JSON.stringify(topics)?.slice(0, 40)).toThrow(
        InvalidInput,
      );
    }
  });
});
