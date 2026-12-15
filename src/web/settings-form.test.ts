import { describe, expect, test } from "vitest";
import { ITEM_ID, itemFor, parseMenu } from "../domain/menu.ts";
import { InvalidInput } from "../domain/parse.ts";
import { DEFAULT_SETTINGS, MAX_CHANNEL, MAX_CHANNELS, parseSettings } from "../domain/settings.ts";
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
  newPart,
  removeItem,
  sceneProblems,
  setCadence,
  linesOf,
  linesProblem,
  termsProblem,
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
    expect(added.at(-1)).toEqual({
      id: item.id,
      label: "音読",
      cadence: "daily",
      target: { kind: "minutes", min: 10 },
      optional: false,
      steps: [],
      takesSource: false,
      parts: [],
    });
  });

  test("することは 1 行に 1 つで、空の行は捨てる。URL を付けるかも送る", () => {
    const draft = withItem(menuDraft(menu), "talk", { steps: " 記事を読む \n\n1 分話す\n", takesSource: true });
    expect(menuOf(draft).find(({ id }) => id === "talk")).toMatchObject({ steps: ["記事を読む", "1 分話す"], takesSource: true });
    expect(menuOf(withItem(draft, "talk", { steps: "" })).find(({ id }) => id === "talk")?.steps).toEqual([]);
  });

  test("区切りは名前・問題の数・文法をそのまま送り、書き換えなければ帳面の区切りのまま。足した区切りは 10 問", () => {
    const withParts = parseMenu([
      ...sample,
      {
        id: "book",
        label: "文法の本",
        cadence: "daily",
        target: { kind: "minutes", min: 20 },
        parts: [{ id: "p1", name: "品詞 (1)", questions: 10, grammar: "comparison" }],
      },
    ]);
    expect(menuOf(menuDraft(withParts))).toEqual(withParts);
    const part = newPart();
    expect(part).toMatchObject({ name: "", questions: "10", grammar: null });
    expect(part.id).toMatch(ITEM_ID);
    const draft = withItem(menuDraft(withParts), "book", {
      parts: [...(menuDraft(withParts).items.at(-1)?.parts ?? []), { ...part, name: "関係詞", questions: "１２", grammar: "relative" }],
    });
    expect(menuOf(draft).at(-1)?.parts.at(-1)).toEqual({ id: part.id, name: "関係詞", questions: 12, grammar: "relative" });
  });

  test("区切りの空の名前と、範囲の外の問題の数に、何番目の区切りかを添えた一言を付け、送らせない", () => {
    const draft = withItem(menuDraft(menu), "shadowing", { parts: [{ ...newPart(), name: "品詞" }, { ...newPart(), name: " " }] });
    expect(Object.fromEntries(menuProblems(draft))).toEqual({ shadowing: { parts: "区切り 2 の名前を書く" } });
    expect(() => menuOf(draft)).toThrow(InvalidInput);
    const tooMany = withItem(menuDraft(menu), "shadowing", { parts: [{ ...newPart(), name: "品詞", questions: "51" }] });
    expect(Object.fromEntries(menuProblems(tooMany))).toEqual({ shadowing: { parts: "区切り 1 の問題の数を 1 から 50 で書く" } });
    expect(() => menuOf(tooMany)).toThrow(InvalidInput);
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
      [withItem(draft, "talk", { steps: Array(9).fill("話す").join("\n") }), "talk", { steps: "8 行までにする" }],
      [withItem(draft, "talk", { steps: `話す\n${"x".repeat(81)}` }), "talk", { steps: "1 行を 80 文字までにする" }],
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
      { id: "a", title: "町を紹介する", measured: true, picture: false },
      { id: "b", title: " ", measured: false, picture: false },
    ]);
    expect(Object.fromEntries(problems)).toEqual({ b: { title: "名前を書く" } });
  });

  test("空の場面と、前後の空白を除いて上と同じ場面に一言を付ける", () => {
    const problems = sceneProblems(["店で頼む", "上司に相談する", " 店で頼む ", ""]);
    expect(Object.fromEntries(problems)).toEqual({ 2: { text: "同じ場面が、上にもある" }, 3: { text: "場面を書く" } });
  });
});

describe("よく使う固有名詞", () => {
  test("1 行に 1 つ読む。全角の英数字は半角に、続いた空白は 1 つにし、空の行と同じ名前の 2 つ目は捨てる", () => {
    expect(linesOf(" Example Kit \n\nＦｏｏ　Ｂａｒ\nfoo-bar.js\nExample Kit\nexample kit\n")).toEqual([
      "Example Kit",
      "Foo Bar",
      "foo-bar.js",
      "example kit",
    ]);
    expect(linesOf("")).toEqual([]);
  });

  test("多すぎる名前、長すぎる名前、かなと漢字、合わせて長すぎる名前に一言を付ける。帳面が受けるものには付けない", () => {
    const ok = Array.from({ length: 40 }, (_, i) => `n${String(i).padStart(3, "0")}`);
    expect(termsProblem(ok)).toBeUndefined();
    expect(parseSettings({ ...DEFAULT_SETTINGS, terms: ok }).terms).toEqual(ok);
    expect(termsProblem([...ok, "n040"])).toBe("40 個までにする");
    expect(termsProblem(["a".repeat(31)])).toBe("1 つを 30 文字までにする");
    expect(termsProblem(["エグザンプル"])).toBe("かなと漢字を使わず、英語の書き方で書く");
    expect(termsProblem(Array.from({ length: 7 }, (_, i) => String(i).repeat(30)))).toBe("合わせて 200 文字までにする");
  });
});

describe("教材の候補の好み", () => {
  test("好きなチャンネルも 1 行に 1 つ読み、かなと漢字はそのまま残す", () => {
    expect(linesOf("Example English (@example)\n\n例のチャンネル\nExample English (@example)\n")).toEqual([
      "Example English (@example)",
      "例のチャンネル",
    ]);
  });

  test("多すぎる行と長すぎる行に一言を付ける。帳面が受けるものには付けない", () => {
    const ok = Array.from({ length: MAX_CHANNELS }, (_, i) => `Channel ${i}`);
    expect(linesProblem(ok, MAX_CHANNELS, MAX_CHANNEL)).toBeUndefined();
    expect(parseSettings({ ...DEFAULT_SETTINGS, channels: ok }).channels).toEqual(ok);
    expect(linesProblem([...ok, "Channel extra"], MAX_CHANNELS, MAX_CHANNEL)).toBe(`${MAX_CHANNELS} 行までにする`);
    expect(linesProblem(["x".repeat(MAX_CHANNEL + 1)], MAX_CHANNELS, MAX_CHANNEL)).toBe(`1 行を ${MAX_CHANNEL} 文字までにする`);
  });
});
