// 練習のシートを、組み立てた本物の画面で Chrome に描いて確かめる。/api は、決まった今日の値と教材の候補を返す偽物。
// SHEET_SHOTS にフォルダを渡すと、確かめた画面をそこに PNG で残す。
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Day } from "../domain/day.ts";
import type { MaterialsView } from "../domain/materials.ts";
import { parseMenu } from "../domain/menu.ts";
import sample from "../domain/sample-menu.json" with { type: "json" };
import type { SourceUrl } from "../domain/sources.ts";
import { todayView } from "../domain/today.ts";
import { CHROME } from "../../tools/chrome.ts";

const TODAY = "2026-12-10" as Day;
const CANDIDATE_URLS = ["https://example.com/talks/1", "https://example.com/podcast/2"];

const MATERIALS: MaterialsView = {
  job: null,
  found: {
    day: TODAY,
    level: "talk",
    candidates: [
      {
        url: CANDIDATE_URLS[0] as SourceUrl,
        title: "A long sit-down Q&A with an engineer who moved abroad and talks about the first year at work",
        channel: "Example Dev Stories",
        reason: "座って質問に答える回で、話す時間が長い",
        level: "talk",
      },
      { url: CANDIDATE_URLS[1] as SourceUrl, title: "Giving a tech talk", channel: null, reason: "準備した講演で、はっきり話す", level: "talk" },
    ],
    dropped: 0,
    taken: 0,
  },
  due: false,
  canAsk: true,
};

const TYPES: Readonly<Record<string, string>> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const SHOTS = process.env.SHEET_SHOTS;

let browser: Browser;
let server: Server;
let base: string;

beforeAll(async () => {
  if (!existsSync(CHROME)) return;
  const web = mkdtempSync(join(tmpdir(), "eigo-sheet-"));
  const config = fileURLToPath(new URL("../../vite.config.ts", import.meta.url));
  await build({ configFile: config, logLevel: "error", build: { outDir: web, emptyOutDir: true } });
  const today = todayView({
    menu: parseMenu(sample),
    today: TODAY,
    entries: [],
    practiced: new Set(),
    signals: { dueCards: 12, lastDone: {}, lastRecorded: TODAY, lastMistake: null, lastMeasured: TODAY },
  });
  server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (pathname === "/api/today") return reply(200, today);
    if (pathname === "/api/sources/shadowing") return reply(200, { sources: [] });
    if (pathname === "/api/materials/shadowing") return reply(200, MATERIALS);
    // Service Worker は入れない。テストごとに、組み立てた画面をそのまま読む。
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

/** シャドーイングのシートを開き、教材の候補が出るまで待つ。外への読み込みは止める。 */
async function openSheet(viewport: { width: number; height: number }): Promise<Page> {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setRequestInterception(true);
  page.on("request", (request) => void (request.url().startsWith(base) ? request.continue() : request.abort()));
  await page.setViewport({ ...viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(`${base}/`);
  await page.waitForSelector('.item[data-item="shadowing"]');
  await page.click('.item[data-item="shadowing"]');
  await page.waitForSelector(".finds li");
  return page;
}

/** 開く動きが終わってから、`selector` を真ん中に寄せて撮る。 */
async function shoot(page: Page, name: string, selector: string): Promise<void> {
  if (SHOTS === undefined) return;
  await page.evaluate("Promise.all(document.getAnimations().map(({ finished }) => finished))");
  await page.$eval(selector, (element) => (element as unknown as { scrollIntoView(options: unknown): void }).scrollIntoView({ block: "center" }));
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

/** ページの中で式を計算し、JSON で返してもらう。 */
async function measure<T>(page: Page, body: string): Promise<T> {
  return JSON.parse(String(await page.evaluate(`JSON.stringify((() => { ${body} })())`))) as T;
}

const VIEWPORTS = [
  { width: 375, height: 667 },
  { width: 390, height: 844 },
];

describe.skipIf(!existsSync(CHROME))("練習のシート", () => {
  test("候補の行の右の端に、ボタンの外の「開く」を置き、真ん中を押せば、それぞれ行のボタンと開くに届く", { timeout: 60_000 }, async () => {
    for (const viewport of VIEWPORTS) {
      const size = `${viewport.width}x${viewport.height}`;
      const page = await openSheet(viewport);
      await shoot(page, `candidates-${size}`, ".finds");
      const rows = await measure<unknown[]>(
        page,
        `return [...document.querySelectorAll(".finds li")].map((row) => {
          const button = row.querySelector("button");
          const link = row.querySelector("a");
          const at = (element) => {
            element.scrollIntoView({ block: "center" });
            const box = element.getBoundingClientRect();
            return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest("a, button") === element;
          };
          const box = link.getBoundingClientRect();
          const row_ = row.getBoundingClientRect();
          return {
            text: link.textContent,
            href: link.getAttribute("href"),
            target: link.target,
            rel: link.rel,
            insideButton: link.closest("button") !== null,
            buttonReached: at(button),
            linkReached: at(link),
            bigEnough: box.width >= 44 && box.height >= 44,
            rightOfButton: box.left >= button.getBoundingClientRect().right,
            inRow: box.right <= row_.right + 10.5 && box.right <= document.documentElement.clientWidth,
          };
        });`,
      );
      const expected = CANDIDATE_URLS.map((href) => ({
        text: "開く",
        href,
        target: "_blank",
        rel: "noopener noreferrer",
        insideButton: false,
        buttonReached: true,
        linkReached: true,
        bigEnough: true,
        rightOfButton: true,
        inRow: true,
      }));
      expect(rows, size).toEqual(expected);
      expect(await measure<boolean>(page, "return document.documentElement.scrollWidth <= document.documentElement.clientWidth"), size).toBe(true);
      await page.browserContext().close();
    }
  });

  test("「開く」を押しても欄に入れず、行を押すと URL と題を入れる", { timeout: 60_000 }, async () => {
    const page = await openSheet(VIEWPORTS[0] ?? { width: 375, height: 667 });
    // 新しいタブは開かせず、押したものだけを残す。
    await page.evaluate(`document.addEventListener("click", (event) => {
      const link = event.target.closest("a.find-open");
      if (link) { event.preventDefault(); window.opened = link.href; }
    }, true)`);
    await page.click(".finds li:nth-child(1) .find-open");
    expect(await page.evaluate("window.opened")).toBe(CANDIDATE_URLS[0]);
    expect(await page.$eval("#sheet-url", (input) => (input as unknown as { value: string }).value)).toBe("");
    expect(await page.$$(".finds li")).toHaveLength(2);

    await page.click(".finds li:nth-child(2) button");
    expect(await page.$eval("#sheet-url", (input) => (input as unknown as { value: string }).value)).toBe(CANDIDATE_URLS[1]);
    expect(await page.$eval("#sheet-memo", (input) => (input as unknown as { value: string }).value)).toBe("Giving a tech talk");
    await page.browserContext().close();
  });

  test("難しさの 5 つの札は、上に 3 つ、下に 2 つを、どちらの行も幅いっぱいに並べ、文字を切らない", { timeout: 60_000 }, async () => {
    for (const viewport of VIEWPORTS) {
      const size = `${viewport.width}x${viewport.height}`;
      const page = await openSheet(viewport);
      await page.click(".finds li:nth-child(2) button");
      await page.waitForSelector(".feel .chip");
      await shoot(page, `feel-${size}`, ".feel");
      const layout = await measure<{ labels: string[]; rows: number[]; left: number[]; right: number[]; clipped: string[]; height: number }>(
        page,
        `const chips = [...document.querySelectorAll(".feel .chip")];
        const group = document.querySelector(".feel").getBoundingClientRect();
        const boxes = chips.map((chip) => chip.getBoundingClientRect());
        const tops = [...new Set(boxes.map(({ top }) => Math.round(top)))];
        return {
          labels: chips.map(({ textContent }) => textContent),
          rows: boxes.map(({ top }) => tops.indexOf(Math.round(top))),
          left: [boxes[0].left - group.left, boxes[3].left - group.left].map(Math.round),
          right: [group.right - boxes[2].right, group.right - boxes[4].right].map(Math.round),
          clipped: chips.filter((chip) => chip.scrollWidth > chip.clientWidth).map(({ textContent }) => textContent),
          height: Math.min(...boxes.map(({ height }) => height)),
        };`,
      );
      expect(layout, size).toMatchObject({
        labels: ["速すぎ", "難しい", "ちょうど", "易しい", "遅すぎ"],
        rows: [0, 0, 0, 1, 1],
        left: [0, 0],
        right: [0, 0],
        clipped: [],
      });
      expect(layout.height, size).toBeGreaterThanOrEqual(44);
      await page.browserContext().close();
    }
  });
});
