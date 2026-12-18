import { describe, expect, it } from "vitest";
import { parseCallCards, parseCallNotes } from "./call-notes.ts";
import { InvalidInput } from "./parse.ts";

const NOTES = `# 英語練習まとめ（2026-01-05 通話・約30分）

半分ずつ話したまとめです。

## 聞き直したもの（意味を質問した表現）

- **tough call** — 「決めにくい選択」。迷う場面で使う。
- **はやり** — trend と fad は別。fad はすぐ消えるもの。
- **lingering** — 「長く残る」。例：The smell lingers in the room.
- **fade の例文** — "The color fades in the sun."

## 言い直してもらったもの

- **I don't have enough money.** — 「お金が足りない」。言ったのは: I have no money enough

## その他出てきた表現・アドバイス

- **fill out the form** — フォームに記入する
- **right / light** — 発音が近いので注意。right = 正しい
- **She moved to Osaka in April.** — 引っ越しの説明はこの形が自然
- **Tough call** — 同じ表現の 2 回目
- **year-end party** — 忘年会。来週ある
- **thinking it over** — まだ考え中（どちらの町か）
- plain line without bold

## 話した内容（メモ）

- **not a phrase** — 話した内容の行は読まない

## フィードバック

- **also not** — フィードバックの行も読まない

# 英語練習まとめ（2026-01-05 通話・約12分）

## 聞き直したもの

- **save up money** — お金を貯める
`;

describe("parseCallNotes", () => {
  const notes = parseCallNotes(NOTES);

  it("見出しごとに、通話の日と分を読む", () => {
    expect(notes.sessions).toEqual([
      { day: "2026-01-05", minutes: 30 },
      { day: "2026-01-05", minutes: 12 },
    ]);
  });

  it("表現の見出しの下の太字の行だけを、出てきた順に候補にする", () => {
    expect(notes.phrases.map(({ en }) => en)).toEqual([
      "tough call",
      "lingering",
      "The color fades in the sun.",
      "I don't have enough money.",
      "fill out the form",
      "right / light",
      "She moved to Osaka in April.",
      "year-end party",
      "thinking it over",
      "save up money",
    ]);
  });

  it("「」があれば、その中を日本語の面にして選んでおく", () => {
    expect(notes.phrases[0]).toEqual({ en: "tough call", ja: "決めにくい選択", note: "「決めにくい選択」。迷う場面で使う。", suggested: true });
    expect(notes.phrases[1]).toMatchObject({ en: "lingering", ja: "長く残る", suggested: true });
  });

  it("言い直してもらった文も、「」の訳を日本語の面にして選んでおく", () => {
    expect(notes.phrases.find(({ en }) => en.startsWith("I don't"))).toMatchObject({
      ja: "お金が足りない",
      note: "「お金が足りない」。言ったのは: I have no money enough",
      suggested: true,
    });
  });

  it("短い訳だけの行は、そのまま日本語の面にして選んでおく", () => {
    expect(notes.phrases.find(({ en }) => en === "fill out the form")).toMatchObject({ ja: "フォームに記入する", suggested: true });
  });

  it("訳の後ろに説明が続けば、初めの文を日本語の面にして選ばない。後ろの（）の補足は落とす", () => {
    expect(notes.phrases.find(({ en }) => en === "year-end party")).toMatchObject({ ja: "忘年会", suggested: false });
    expect(notes.phrases.find(({ en }) => en === "thinking it over")).toMatchObject({ ja: "まだ考え中", suggested: true });
  });

  it("説明の文の行と、英文の後ろが説明の行は、選ばずに出す", () => {
    expect(notes.phrases.find(({ en }) => en === "right / light")).toMatchObject({ suggested: false });
    expect(notes.phrases.find(({ en }) => en.startsWith("She moved"))).toMatchObject({ suggested: false });
  });

  it("見出しが日本語の説明で、英文が引用で後ろにある行は、日本語を空けて選ばない", () => {
    expect(notes.phrases.find(({ en }) => en.startsWith("The color"))).toEqual({
      en: "The color fades in the sun.",
      ja: "",
      note: '"The color fades in the sun."',
      suggested: false,
    });
  });

  it("見出しのない Markdown からは、何も読まない", () => {
    expect(parseCallNotes("ただのメモ\n- **hello** — こんにちは")).toEqual({ sessions: [], phrases: [] });
  });

  it("Windows の改行でも読む", () => {
    expect(parseCallNotes(NOTES.replace(/\n/g, "\r\n")).phrases).toHaveLength(10);
  });
});

describe("parseCallCards", () => {
  it("日本語と英語の面を確かめて、前後の空白を落とす", () => {
    expect(parseCallCards([{ ja: " 決めにくい選択 ", en: " tough call " }], "cards")).toEqual([{ ja: "決めにくい選択", en: "tough call" }]);
  });

  it("面が逆か空のカードは受けない", () => {
    expect(() => parseCallCards([{ ja: "tough call", en: "決めにくい選択" }], "cards")).toThrow(InvalidInput);
    expect(() => parseCallCards([{ ja: "", en: "tough call" }], "cards")).toThrow(InvalidInput);
    expect(() => parseCallCards("cards", "cards")).toThrow(InvalidInput);
  });
});
