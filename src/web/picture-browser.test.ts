// 録音の画面の絵のお題を、組み立てた本物の画面で Chrome に描いて確かめる。/api は偽物で、マイクは Chrome の偽物。
// SHEET_SHOTS にフォルダを渡すと、確かめた画面をそこに PNG で残す。
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { build } from "vite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { Day } from "../domain/day.ts";
import type { PictureId, PictureView } from "../domain/pictures.ts";
import type { RecordingId, RecordingsView, RecordingView } from "../domain/recordings.ts";
import { DEFAULT_SETTINGS } from "../domain/settings.ts";
import { CHROME } from "../../tools/chrome.ts";

const TYPES: Readonly<Record<string, string>> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const SHOTS = process.env.SHEET_SHOTS;
const PICTURE_TOPIC = DEFAULT_SETTINGS.topics.find(({ picture }) => picture) ?? DEFAULT_SETTINGS.topics[0];
// 本物の絵の代わりの、空と地面と家の絵。
const SCENE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="60" fill="#9cc7e8"/><rect y="60" width="100" height="40" fill="#8cbf6a"/><rect x="15" y="40" width="30" height="25" fill="#f2e6cc"/><polygon points="12,40 30,25 48,40" fill="#c8664a"/><circle cx="70" cy="62" r="5" fill="#333"/></svg>`;

const RECORDINGS: RecordingsView = { topics: DEFAULT_SETTINGS.topics, recent: [], logTo: null };
const READY: PictureView = {
  picture: { id: 7 as PictureId, scene: "a city park on a sunny weekend", status: "ready", createdAt: 0 },
  job: null,
  review: null,
};
const DRAWING: PictureView = { picture: { ...(READY.picture as NonNullable<PictureView["picture"]>), status: "drawing" }, job: null, review: null };
/** 15 日前に説明した絵を、もう一度出すとき。 */
const REVIEW: PictureView = {
  ...READY,
  review: {
    recordingId: 3 as RecordingId,
    days: 15,
    missed: [
      { en: "a man walking a dog", ja: "犬の散歩をしている男の人" },
      { en: "next to the window", ja: "窓のそばに" },
    ],
  },
};
let reviewSkipped = 0;

let browser: Browser;
let server: Server;
let base: string;
/** 偽の /api/pictures/current が返すもの。テストごとに入れ替える。 */
let current: PictureView = READY;
let skipped = 0;

const RESULT: RecordingView = {
  recording: {
    id: 3 as RecordingId,
    day: "2026-12-14" as Day,
    createdAt: 0,
    topicId: PICTURE_TOPIC?.id ?? "picture",
    topicTitle: PICTURE_TOPIC?.title ?? "",
    mode: "practice",
    durationMs: 52_000,
    sourceUrl: null,
    pictureId: 7 as PictureId,
    speech: { transcript: "There is two people in the park.", numbers: { words: 40, speakingSeconds: 45, wordsPerMinute: 53, silences: 1 } },
    feedback: {
      rewrite: "There are two people in the park.",
      mistakes: Array.from({ length: 4 }, (_, i) => ({
        said: `there is two people ${i}`,
        better: `there are two people ${i}`,
        why: "主語が複数なので、be 動詞は are にする。長めのわけで、行を折り返させる。",
        category: "agreement" as const,
        grammar: null,
        sentence: null,
      })),
      phrases: [],
      missed: [
        { en: "a man walking a dog", ja: "犬の散歩をしている男の人" },
        { en: "in the background", ja: "奥に" },
      ],
    },
  },
  job: null,
  ordinal: null,
  previous: null,
  repeatOf: null,
  cards: 0,
} as RecordingView;

/** 同じ絵の 2 回目の録音。前に言わなかったもののうち、1 つ目だけ今回言えた。 */
const AGAIN: RecordingView = {
  ...RESULT,
  recording: {
    ...RESULT.recording,
    id: 4 as RecordingId,
    feedback: {
      rewrite: "A man is walking a dog.",
      mistakes: [],
      phrases: [],
      missed: [{ en: "a red umbrella", ja: "赤い傘" }],
      recalled: [
        { en: "a man walking a dog", ja: "犬の散歩をしている男の人", mentioned: true },
        { en: "next to the window", ja: "窓のそばに", mentioned: false },
      ],
    },
  },
  previous: { numbers: { words: 30, speakingSeconds: 45, wordsPerMinute: 40, silences: 3 }, mistakes: 4 },
  repeatOf: { days: 15 },
};

beforeAll(async () => {
  if (!existsSync(CHROME)) return;
  const web = mkdtempSync(join(tmpdir(), "eigo-picture-"));
  const config = fileURLToPath(new URL("../../vite.config.ts", import.meta.url));
  await build({ configFile: config, logLevel: "error", build: { outDir: web, emptyOutDir: true } });
  server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (pathname === "/api/recordings") return reply(200, RECORDINGS);
    if (pathname === "/api/recordings/3") return reply(200, RESULT);
    if (pathname === "/api/recordings/4") return reply(200, AGAIN);
    if (pathname === "/api/pictures/review/skip") {
      reviewSkipped++;
      current = READY;
      return reply(200, current);
    }
    if (pathname === "/api/pictures/current") return reply(200, current);
    if (pathname === "/api/pictures/skip") {
      skipped++;
      current = DRAWING;
      return reply(200, current);
    }
    if (pathname === "/api/pictures/7/image") {
      response.writeHead(200, { "content-type": "image/svg+xml" });
      return response.end(SCENE_SVG);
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
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  server?.closeAllConnections();
  server?.close();
});

beforeEach(() => {
  current = READY;
  skipped = 0;
  reviewSkipped = 0;
});

async function open(hash: string, viewport = { width: 375, height: 667 }): Promise<Page> {
  const context = await browser.createBrowserContext();
  await context.overridePermissions(base, ["microphone"]);
  const page = await context.newPage();
  await page.setViewport({ ...viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(`${base}/${hash}`);
  return page;
}

async function choosePicture(page: Page): Promise<void> {
  await page.waitForSelector(".topics .item");
  const items = await page.$$(".topics .item");
  const titles = await Promise.all(items.map((item) => item.evaluate((element) => element.textContent ?? "")));
  await items[titles.findIndex((title: string) => title.includes(PICTURE_TOPIC?.title ?? ""))]?.click();
}

async function shoot(page: Page, name: string, selector: string): Promise<void> {
  if (SHOTS === undefined) return;
  await page.$eval(selector, (element) => (element as unknown as { scrollIntoView(options: unknown): void }).scrollIntoView({ block: "center" }));
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

const fits = (page: Page) => page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth");

describe.skipIf(!existsSync(CHROME))("絵のお題", () => {
  test("絵のお題を選ぶと、お題の下に絵と「別の絵にする」を出し、録音を始められる", { timeout: 60_000 }, async () => {
    const page = await open("#recording");
    await choosePicture(page);
    await page.waitForSelector(".picture-panel img.picture");
    await page.waitForFunction(`document.querySelector(".picture-panel img").complete && document.querySelector(".picture-panel img").naturalWidth > 0`);
    await shoot(page, "picture-ready", ".picture-panel");
    expect(await page.$eval(".topics [aria-checked='true'] .item-note", (element) => element.textContent)).toBe("練習・毎回ちがう絵");
    expect(await page.$eval(".start", (element) => element.getAttribute("aria-disabled"))).toBe("false");
    expect(await fits(page)).toBe(true);
    await page.browserContext().close();
  });

  test("描いている間は絵の代わりに一言を出して録音を始めさせず、別の絵にすると描き直す", { timeout: 60_000 }, async () => {
    const page = await open("#recording");
    await choosePicture(page);
    await page.waitForSelector(".picture-skip");
    await page.click(".picture-skip");
    await page.waitForSelector(".picture-wait");
    await shoot(page, "picture-drawing", ".picture-panel");
    expect(skipped).toBe(1);
    expect(await page.$eval(".picture-wait", (element) => element.textContent)).toContain("絵を描いている");
    expect(await page.$eval(".start", (element) => element.getAttribute("aria-disabled"))).toBe("true");
    expect(await page.$(".picture-skip")).toBeNull();
    await page.browserContext().close();
  });

  test("録っている間も絵を出し、時計と止めるボタンが 1 画面に収まる", { timeout: 60_000 }, async () => {
    const page = await open("#recording");
    await choosePicture(page);
    await page.waitForSelector(".picture-panel img.picture");
    await page.click(".start");
    await page.waitForSelector(".stage-picture");
    await page.waitForSelector(".big-clock");
    await shoot(page, "picture-recording", ".stage");
    const bottom = await page.$eval("main .next", (element) => element.getBoundingClientRect().bottom);
    expect(bottom).toBeLessThanOrEqual(667);
    await page.browserContext().close();
  });

  test("添削のわけと日本語の一言は、下のタブの帯に重ならず、帯の下に隠れる", { timeout: 60_000 }, async () => {
    const page = await open("#recording/3");
    await page.waitForSelector(".mistakes .why-note");
    // わけの一言が帯の高さに来るまで下げてから、帯の真ん中に何があるかを見る。
    const result = JSON.parse(
      String(
        await page.evaluate(`JSON.stringify((() => {
          const notes = [...document.querySelectorAll(".review .why-note")];
          const covered = [];
          for (const note of notes) {
            const tabs = document.querySelector(".tabs").getBoundingClientRect();
            window.scrollBy(0, note.getBoundingClientRect().top - tabs.top - 4);
            const bar = document.querySelector(".tabs").getBoundingClientRect();
            const hit = document.elementFromPoint(bar.left + bar.width / 2, bar.top + bar.height / 2);
            if (!hit?.closest(".tabs")) covered.push(note.textContent);
          }
          return { notes: notes.length, positions: [...new Set(notes.map((note) => getComputedStyle(note).position))], covered };
        })())`),
      ),
    );
    expect(result).toEqual({ notes: 6, positions: ["static"], covered: [] });
    await page.browserContext().close();
  });

  test("録音の結果に、説明した絵と、絵にあって言わなかったものを出す", { timeout: 60_000 }, async () => {
    const page = await open("#recording/3");
    await page.waitForSelector(".take-picture");
    const headings = await page.$$eval(".review-block h3", (elements) => elements.map(({ textContent }) => textContent));
    expect(headings).toContain("絵にあって、言わなかったもの");
    const block = await page.$$eval(".review-block", (elements) =>
      elements.find((element) => element.querySelector("h3")?.textContent === "絵にあって、言わなかったもの")?.textContent ?? "",
    );
    expect(block).toContain("a man walking a dog");
    expect(block).toContain("犬の散歩をしている男の人");
    await shoot(page, "picture-result", ".take-picture");
    await page.browserContext().close();
  });

  test("前の絵をもう一度出すときは、何日前の絵かと前に言わなかったものの数を書き、「新しい絵にする」で飛ばす", { timeout: 60_000 }, async () => {
    current = REVIEW;
    const page = await open("#recording");
    await choosePicture(page);
    await page.waitForSelector(".picture-again");
    await shoot(page, "picture-review", ".picture-panel");
    expect(await page.$eval(".picture-again", (element) => element.textContent)).toBe("15 日前の絵をもう一度");
    expect(await page.$eval(".picture-note", (element) => element.textContent)).toContain("前に言わなかったものが 2 つある");
    expect(await page.$eval(".picture-skip", (element) => element.textContent)).toBe("新しい絵にする");
    expect(await fits(page)).toBe(true);
    await page.click(".picture-skip");
    await page.waitForFunction(`!document.querySelector(".picture-again")`);
    expect([reviewSkipped, skipped]).toEqual([1, 0]);
    await page.browserContext().close();
  });

  test("同じ絵の 2 回目の結果に、何日前と比べたかと、前に言わなかったものを今回言えたかを出す", { timeout: 60_000 }, async () => {
    const page = await open("#recording/4");
    await page.waitForSelector(".recalled");
    const notes = await page.$$eval(".take-note", (elements) => elements.map(({ textContent }) => textContent));
    expect(notes).toContain("同じ絵の 2 回目。15 日前の録音と比べる");
    const recalled = await page.$$eval(".recalled li", (elements) => elements.map((element) => element.textContent));
    expect(recalled).toEqual(["a man walking a dog犬の散歩をしている男の人・今回は言えた", "next to the window窓のそばに・まだ言っていない"]);
    const headings = await page.$$eval(".review-block h3", (elements) => elements.map(({ textContent }) => textContent));
    expect(headings).toContain("今回、絵にあって言わなかったもの");
    await shoot(page, "picture-again-result", ".recalled");
    await page.browserContext().close();
  });
});
