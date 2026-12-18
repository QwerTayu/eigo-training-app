// 記録の画面の、通話のまとめを貼る欄を、組み立てた本物の画面で Chrome に動かして確かめる。/api は決めた値を返す偽物。
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { addDays, type Day } from "../domain/day.ts";
import type { HistoryView } from "../domain/recordings.ts";
import { CHROME } from "../../tools/chrome.ts";

const TODAY = "2026-01-06" as Day;
const SHOTS = process.env["CALL_NOTES_SHOTS"];

const NOTES = `# 英語練習まとめ（2026-01-05 通話・約30分）

## 聞き直したもの

- **tough call** — 「決めにくい選択」。迷う場面で使う。
- **The color fades in the sun.** — 「日に当たると色があせる」。

## その他出てきた表現・アドバイス

- **year-end party** — 忘年会。来週ある
- right と light は発音が近いので注意。

## 話した内容

- 週末の予定の話。

## フィードバック

- 主語を落とさない。
`;

const HISTORY: HistoryView = {
  today: TODAY,
  goal: 30,
  days: Array.from({ length: 28 }, (_, i) => ({ day: addDays(TODAY, i - 27), minutes: 0 })),
  topics: [],
  mistakes: { recordings: { recent: 0, before: 0 }, checks: { recent: 0, before: 0 }, own: 0, rows: [] },
  again: { missed: [], slow: 0 },
};

const item = (id: string, label: string, cadence: "daily" | "weekly", extra: object = {}) => ({
  item: {
    id,
    label,
    cadence,
    target: cadence === "daily" ? { kind: "minutes", min: 10 } : { kind: "times", min: 1, max: 2 },
    optional: false,
    steps: [],
    takesSource: false,
    parts: [],
    ...extra,
  },
  part: null,
  ...(cadence === "daily" ? { minutes: 0, met: false, lastEntry: null } : { count: 0, met: false, lastEntry: null }),
});
/** 画面が読むのは、練習の一覧と今日の日だけ。 */
const TODAY_VIEW = {
  today: TODAY,
  minutes: 0,
  goal: 30,
  streak: 0,
  daily: [item("shadowing", "シャドーイング", "daily"), item("call", "通話で話す", "daily", { optional: true, activity: "call" })],
  weekly: [item("talk", "英語で人と話す", "weekly")],
  next: null,
};

const TYPES: Readonly<Record<string, string>> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

let browser: Browser;
let server: Server;
let base: string;
const sent: unknown[] = [];

beforeAll(async () => {
  if (!existsSync(CHROME)) return;
  const web = mkdtempSync(join(tmpdir(), "eigo-call-notes-"));
  const config = fileURLToPath(new URL("../../vite.config.ts", import.meta.url));
  await build({ configFile: config, logLevel: "error", build: { outDir: web, emptyOutDir: true } });
  server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (pathname === "/api/history") return reply(200, HISTORY);
    if (pathname === "/api/sources") return reply(200, { entries: [] });
    if (pathname === "/api/today") return reply(200, TODAY_VIEW);
    if (pathname === "/api/call-notes" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        sent.push(JSON.parse(body));
        reply(200, { today: TODAY_VIEW, added: 2, skipped: 1 });
      });
      return;
    }
    if (pathname.startsWith("/api/") || pathname === "/sw.js") return reply(404, { reason: "notFound" });
    const path = pathname === "/" ? "/index.html" : pathname;
    try {
      const file = readFileSync(join(web, path));
      response.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
      response.end(file);
    } catch {
      reply(404, { reason: "notFound" });
    }
  });
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  server?.closeAllConnections();
  server?.close();
});

async function openHistory(): Promise<Page> {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setRequestInterception(true);
  page.on("request", (request) => void (request.url().startsWith(base) ? request.continue() : request.abort()));
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(`${base}/#history`);
  await page.waitForSelector(".call-notes");
  return page;
}

/** ページの中で式を評価する。テストは Node の型で書くので、DOM の式は文字列で渡す。 */
const js = <T>(page: Page, expression: string) => page.evaluate(expression) as Promise<T>;

/** 入力欄に値を 1 度に入れて input を送る。貼り付けと同じ。 */
const fill = (page: Page, selector: string, value: string) =>
  js<void>(page, `(() => { const field = document.querySelector(${JSON.stringify(selector)}); field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event("input", { bubbles: true })); })()`);

/** 欄を開いてまとめを貼る。 */
async function paste(page: Page, text: string) {
  await page.click(".call-notes > summary");
  await fill(page, "#call-notes-text", text);
  await page.waitForSelector(".call-items");
}

const rows = (page: Page) =>
  js<{ en: string; chosen: boolean; ja: string | null }[]>(
    page,
    `[...document.querySelectorAll(".call-phrase")].map((row) => ({
      en: row.querySelector(".call-pick span").textContent,
      chosen: row.querySelector("input[type=checkbox]").checked,
      ja: row.querySelector("input.text")?.value ?? null,
    }))`,
  );
const text = (page: Page, selector: string) => js<string | null>(page, `document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
const value = (page: Page, selector: string) => js<string>(page, `document.querySelector(${JSON.stringify(selector)}).value`);
const items = (page: Page) =>
  js<{ label: string; checked: boolean; disabled: boolean }[]>(
    page,
    `[...document.querySelectorAll(".call-items .call-pick")].map((pick) => ({
      label: pick.querySelector("span").firstChild.textContent,
      checked: pick.querySelector("input").checked,
      disabled: pick.querySelector("input").disabled,
    }))`,
  );
const disabled = (page: Page) => js<boolean>(page, `document.querySelector(".call-notes .next").disabled`);

describe.skipIf(!existsSync(CHROME))("記録の画面の、通話のまとめを貼る欄", () => {
  test("貼ると通話の日と分と表現を出し、通話を結び付けた練習に分と、毎週の練習に 1 回と、選んだ表現のカードを送る", async () => {
    sent.length = 0;
    const page = await openHistory();
    expect(await js<boolean>(page, `document.querySelector(".call-notes").open`)).toBe(false);
    await paste(page, NOTES);
    expect(await text(page, ".call-session")).toBe("1月5日の通話・30 分。記録は今日（1月6日）の分として付ける。");
    // 通話を結び付けた練習と、いちばん上の毎週の練習を選んでおく。2 つ選んでいる間は、ほかは選べない。
    expect(await items(page)).toEqual([
      { label: "シャドーイング", checked: false, disabled: true },
      { label: "通話で話す", checked: true, disabled: false },
      { label: "英語で人と話す", checked: true, disabled: false },
    ]);
    expect(await value(page, "#call-notes-minutes")).toBe("30");
    expect(await rows(page)).toEqual([
      { en: "tough call", chosen: true, ja: "決めにくい選択" },
      { en: "The color fades in the sun.", chosen: true, ja: "日に当たると色があせる" },
      { en: "year-end party", chosen: false, ja: null },
    ]);
    // 「」の訳は欄に入れたので、添え書きには後ろの説明だけを出す。
    expect(await text(page, ".call-phrase .call-note")).toBe("迷う場面で使う。");
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "call-notes.png"), fullPage: true });
    expect(await text(page, ".call-notes .next")).toBe("記録して、カードを 2 枚足す");

    await page.click(".call-notes .next");
    await page.waitForFunction(`document.querySelector(".call-result").textContent !== ""`);
    expect(sent).toEqual([
      {
        itemIds: ["call", "talk"],
        minutes: 30,
        cards: [
          { ja: "決めにくい選択", en: "tough call" },
          { ja: "日に当たると色があせる", en: "The color fades in the sun." },
        ],
      },
    ]);
    expect(await text(page, ".call-result")).toBe("通話で話す 30 分と英語で人と話す 1 回を記録した。カードを 2 枚足した（1 枚はもうあった）。");
    expect(await value(page, "#call-notes-text")).toBe("");
  });

  test("日本語の空いた表現を選ぶと送れず、書くと送れる。毎日の練習を外すと分の欄を消し、練習が空なら送れない", async () => {
    const page = await openHistory();
    await paste(page, NOTES);
    await page.click("#call-phrase-2");
    expect(await disabled(page)).toBe(false);
    await fill(page, ".call-phrase:nth-child(3) input.text", "");
    expect(await text(page, ".call-notes .problem")).toBe("「year-end party」の日本語を書く。");
    expect(await disabled(page)).toBe(true);
    await page.type(".call-phrase:nth-child(3) input.text", "忘年会");
    expect(await disabled(page)).toBe(false);

    await page.click(".call-items li:nth-child(2) input");
    expect(await page.$("#call-notes-minutes")).toBeNull();
    await page.click(".call-items li:nth-child(3) input");
    expect(await text(page, ".call-notes .problem")).toBe("付ける練習を選ぶ。");
    expect(await disabled(page)).toBe(true);
  });

  test("見出しのない文を貼ると、形を書いた一言だけを出す", async () => {
    const page = await openHistory();
    await page.click(".call-notes > summary");
    await page.type("#call-notes-text", "ただのメモ");
    expect(await text(page, ".call-notes .hint")).toContain("# 英語練習まとめ");
    expect(await page.$(".call-notes .next")).toBeNull();
  });

  test("長い英文の表現も、375px の幅で横にはみ出さない", async () => {
    const page = await openHistory();
    await page.setViewport({ width: 375, height: 812, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await paste(page, NOTES.replace("The color fades in the sun.", "He went to the station in September and came back home in December by train."));
    expect(await js<number>(page, "document.documentElement.scrollWidth")).toBeLessThanOrEqual(375);
  });

  test("通話のまとめを結び付けた練習のシートで貼ると、記録してシートを閉じ、知らせを出す", { timeout: 30_000 }, async () => {
    sent.length = 0;
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.goto(`${base}/#today`);
    await page.waitForSelector(".item");
    const rowsOnToday = await page.$$(".item");
    let opened = false;
    for (const row of rowsOnToday) {
      if ((await row.evaluate((element) => element.textContent ?? "")).includes("通話で話す")) {
        await row.click();
        opened = true;
        break;
      }
    }
    expect(opened).toBe(true);
    await page.waitForSelector(".sheet .call-notes.in-sheet");
    expect(await text(page, ".sheet .log")).toBe("まとめを貼らずに 10 分を記録");
    await fill(page, "#call-notes-text", NOTES);
    await page.waitForSelector(".call-items");
    expect((await items(page)).filter(({ checked }) => checked).map(({ label }) => label)).toEqual(["通話で話す", "英語で人と話す"]);
    if (SHOTS) {
      // シートが下から出きってから、画面の範囲だけを撮る。
      await new Promise((resolve) => setTimeout(resolve, 800));
      await page.screenshot({ path: join(SHOTS, "call-sheet.png") });
    }
    await page.click(".sheet .call-notes .next");
    await page.waitForSelector(".toast");
    expect(await text(page, ".toast")).toBe("通話で話す 30 分と英語で人と話す 1 回を記録した。カードを 2 枚足した（1 枚はもうあった）。");
    expect(await js<boolean>(page, `document.querySelector(".sheet")?.open ?? false`)).toBe(false);
    expect(sent).toMatchObject([{ itemIds: ["call", "talk"], minutes: 30 }]);
  });
});
