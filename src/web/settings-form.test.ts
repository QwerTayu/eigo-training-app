import { describe, expect, test } from "vitest";
import { ITEM_ID, itemFor, parseMenu } from "../domain/menu.ts";
import { InvalidInput } from "../domain/parse.ts";
import sample from "../domain/sample-menu.json" with { type: "json" };
import {
  type MenuDraft,
  menuDraft,
  menuOf,
  menuProblems,
  move,
  link,
  newId,
  newItem,
  removeItem,
  sceneProblems,
  setCadence,
  topicProblems,
} from "./settings-form.ts";

const menu = parseMenu(sample);

const withItem = (draft: MenuDraft, id: string, change: Partial<MenuDraft["items"][number]>): MenuDraft => ({
  ...draft,
  items: draft.items.map((item) => (item.id === id ? { ...item, ...change } : item)),
});

describe("newId", () => {
  test("帳面が受ける形の id を、毎回ちがうものにする", () => {
    const ids = Array.from({ length: 50 }, () => newId("topic"));
    for (const id of ids) expect(id).toMatch(ITEM_ID);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("move", () => {
  test("1 つ上か下と入れ替え、端では動かさない", () => {
    expect(move(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(move(["a", "b", "c"], 1, 1)).toEqual(["a", "c", "b"]);
    expect(move(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
    expect(move(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"]);
  });
});

describe("メニュー", () => {
  test("書き換えなければ、帳面のメニューをそのまま送る", () => {
    expect(menuOf(menuDraft(menu))).toEqual(menu);
  });

  test("画面を別の練習に結び付けると、前の練習からは外れる", () => {
    const linked = menuOf(link(menuDraft(menu), "cards", "shadowing"));
    expect(itemFor(linked, "cards")?.id).toBe("shadowing");
    expect(linked.find(({ id }) => id === "ja-to-en")).not.toHaveProperty("activity");
  });

  test("ほかの画面と結び付いた練習に結び付けると、ほかの画面は外れる。結び付けないこともできる", () => {
    const moved = menuOf(link(menuDraft(menu), "cards", "record-review"));
    expect(itemFor(moved, "cards")?.id).toBe("record-review");
    expect(itemFor(moved, "recording")).toBeUndefined();
    expect(itemFor(menuOf(link(menuDraft(menu), "recording", null)), "recording")).toBeUndefined();
  });

  test("毎週にした練習は、上の回数を下と同じで埋め、画面との結び付けを外す", () => {
    const weekly = menuOf(setCadence(menuDraft(menu), "record-review", "weekly"));
    expect(weekly.find(({ id }) => id === "record-review")).toMatchObject({ cadence: "weekly", target: { kind: "times", min: 5, max: 30 } });
    expect(itemFor(weekly, "recording")).toBeUndefined();

    const noMax = menuOf(setCadence(menuDraft(menu), "shadowing", "weekly"));
    expect(noMax.find(({ id }) => id === "shadowing")?.target).toEqual({ kind: "times", min: 10, max: 10 });
  });

  test("消した練習に結び付いていた画面は、どの練習とも結び付かない", () => {
    const removed = menuOf(removeItem(menuDraft(menu), "ja-to-en"));
    expect(removed.map(({ id }) => id)).toEqual(["shadowing", "record-review", "talk"]);
    expect(itemFor(removed, "cards")).toBeUndefined();
    expect(itemFor(removed, "recording")?.id).toBe("record-review");
  });

  test("足した練習は毎日 10 分で、名前を書けば送れる", () => {
    const draft = menuDraft(menu);
    const item = newItem();
    const added = menuOf({ ...draft, items: [...draft.items, { ...item, label: " 音読 " }] });
    expect(added.at(-1)).toEqual({ id: item.id, label: "音読", cadence: "daily", target: { kind: "minutes", min: 10 }, optional: false });
  });

  test("全角の数字も読む。毎日の練習の上は書かなくてよい", () => {
    const draft = withItem(menuDraft(menu), "shadowing", { min: "１５", max: "" });
    expect(menuProblems(draft).size).toBe(0);
    expect(menuOf(draft)[0]?.target).toEqual({ kind: "minutes", min: 15 });
  });

  test("空の名前、範囲の外の数、下より小さい上、上のない毎週の練習に一言を付け、送らせない", () => {
    const draft = menuDraft(menu);
    const cases: [MenuDraft, string, Record<string, string>][] = [
      [withItem(draft, "shadowing", { label: "  " }), "shadowing", { label: "名前を書く" }],
      [withItem(draft, "shadowing", { min: "0" }), "shadowing", { min: "1 から 600 までの数を書く" }],
      [withItem(draft, "shadowing", { min: "十" }), "shadowing", { min: "1 から 600 までの数を書く" }],
      [withItem(draft, "shadowing", { min: "601" }), "shadowing", { min: "1 から 600 までの数を書く" }],
      [withItem(draft, "record-review", { min: "10", max: "5" }), "record-review", { max: "10 から 600 までの数を書く" }],
      [withItem(draft, "talk", { max: "" }), "talk", { max: "毎週の練習は、上の回数も書く" }],
    ];
    for (const [wrong, id, problems] of cases) {
      expect(Object.fromEntries(menuProblems(wrong)), JSON.stringify(problems)).toEqual({ [id]: problems });
      expect(() => menuOf(wrong)).toThrow(InvalidInput);
    }
  });
});

describe("お題と場面", () => {
  test("名前のないお題に一言を付ける", () => {
    const problems = topicProblems([
      { id: "a", title: "町を紹介する", measured: true },
      { id: "b", title: " ", measured: false },
    ]);
    expect(Object.fromEntries(problems)).toEqual({ b: { title: "名前を書く" } });
  });

  test("空の場面と、前後の空白を除いて上と同じ場面に一言を付ける", () => {
    const problems = sceneProblems(["店で頼む", "上司に相談する", " 店で頼む ", ""]);
    expect(Object.fromEntries(problems)).toEqual({ 2: { text: "同じ場面が、上にもある" }, 3: { text: "場面を書く" } });
  });
});
