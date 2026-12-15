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
import { type Menu, parseMenu } from "../domain/menu.ts";
import sample from "../domain/sample-menu.json" with { type: "json" };
import type { ItemSourcesView, SourceUrl } from "../domain/sources.ts";
import type { NextSignals } from "../domain/suggest.ts";
import { todayView } from "../domain/today.ts";
import { CHROME } from "../../tools/chrome.ts";

const TODAY = "2026-12-10" as Day;
const CANDIDATE_URLS = ["https://example.com/talks/1", "https://example.com/podcast/2"];

/** 前に使った教材。1 つはメモがあり、1 つは URL だけ。 */
const SOURCE_URLS = ["https://example.com/past/1", "https://example.com/past/2"];
const SOURCES: ItemSourcesView = {
  sources: [
    { url: SOURCE_URLS[0] as SourceUrl, memo: "A past episode", days: 3, lastDay: "2026-12-09" as Day, difficulty: "right" },
    { url: SOURCE_URLS[1] as SourceUrl, memo: null, days: 1, lastDay: "2026-12-01" as Day, difficulty: null },
  ],
};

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

/** 復習のカードが 12 枚たまった帳面。今日の画面は、カードの練習をすすめる。 */
const DUE_CARDS: NextSignals = { dueCards: 12, lastDone: {}, lastRecorded: TODAY, lastMistake: null, lastMeasured: TODAY };

const TYPES: Readonly<Record<string, string>> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const SHOTS = process.env.SHEET_SHOTS;

let browser: Browser;
let server: Server;
let base: string;
/** 今日の画面の答えを決める、帳面の数。テストごとに入れ替える。 */
let signals: NextSignals = DUE_CARDS;
/** 今日の画面の答えに使うメニュー。テストごとに入れ替える。 */
let menu: Menu = parseMenu(sample);
/** 届いた記録の本文。新しいものが後ろ。 */
const logged: unknown[] = [];

beforeAll(async () => {
  if (!existsSync(CHROME)) return;
  const web = mkdtempSync(join(tmpdir(), "eigo-sheet-"));
  const config = fileURLToPath(new URL("../../vite.config.ts", import.meta.url));
  await build({ configFile: config, logLevel: "error", build: { outDir: web, emptyOutDir: true } });
  server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (pathname === "/api/today") {
      return reply(200, todayView({ menu, today: TODAY, entries: [], practiced: new Set(), signals }));
    }
    // 記録は本文を覚えるだけで残さず、今日の画面を返す。
    if (pathname === "/api/log" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      request.on("end", () => {
        logged.push(JSON.parse(body));
        reply(200, todayView({ menu, today: TODAY, entries: [], practiced: new Set(), signals }));
      });
      return;
    }
    if (pathname === "/api/sources/shadowing") return reply(200, SOURCES);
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

/**
 * 今日の画面を開く。外への読み込みは止める。
 * 端末の時計は、localStorage の `test.offset` の分だけ進めて見せる。読み込み直しても、進めたまま。
 */
async function openToday(viewport: { width: number; height: number }, page?: Page): Promise<Page> {
  if (!page) {
    const context = await browser.createBrowserContext();
    page = await context.newPage();
    await page.setRequestInterception(true);
    page.on("request", (request) => void (request.url().startsWith(base) ? request.continue() : request.abort()));
    await page.setViewport({ ...viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.evaluateOnNewDocument(`{
      const real = Date.now.bind(Date);
      Date.now = () => real() + Number(localStorage.getItem("test.offset") ?? 0);
    }`);
    await page.goto(`${base}/`);
  } else {
    await page.reload();
  }
  await page.waitForSelector('.item[data-item="shadowing"]');
  return page;
}

/** シャドーイングのシートを開き、教材の候補が出るまで待つ。`page` を渡すと、読み込み直してから開く。 */
async function openSheet(viewport: { width: number; height: number }, page?: Page): Promise<Page> {
  const opened = await openToday(viewport, page);
  await opened.click('.item[data-item="shadowing"]');
  await opened.waitForSelector(".finds li");
  return opened;
}

/** 端末の時計を `ms` だけ進める。 */
const advance = (page: Page, ms: number) =>
  page.evaluate(`localStorage.setItem("test.offset", String(Number(localStorage.getItem("test.offset") ?? 0) + ${ms}))`);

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

/** 行の「開く」の形と、真ん中を押したときに行のボタンと「開く」のそれぞれに届くかを測る。 */
const openRows = (page: Page, selector: string) =>
  measure<unknown[]>(
    page,
    `return [...document.querySelectorAll(${JSON.stringify(selector)})].map((row) => {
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
        bigEnough: box.width >= 43.99 && box.height >= 43.99,
        rightOfButton: box.left >= button.getBoundingClientRect().right,
        inRow: box.right <= row_.right + 10.5 && box.right <= document.documentElement.clientWidth,
      };
    });`,
  );

/** 押すと新しいタブで開く「開く」の、行の見込み。 */
const opensAt = (href: string) => ({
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
});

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
      const rows = await openRows(page, ".finds li");
      const expected = CANDIDATE_URLS.map(opensAt);
      expect(rows, size).toEqual(expected);
      expect(await measure<boolean>(page, "return document.documentElement.scrollWidth <= document.documentElement.clientWidth"), size).toBe(true);
      await page.browserContext().close();
    }
  });

  test("前に使った教材の行にも、右の端に「開く」を置き、真ん中を押せば、それぞれ行のボタンと開くに届く", { timeout: 60_000 }, async () => {
    for (const viewport of VIEWPORTS) {
      const size = `${viewport.width}x${viewport.height}`;
      const page = await openSheet(viewport);
      await shoot(page, `past-${size}`, ".picks:not(.finds)");
      expect(await openRows(page, ".picks:not(.finds) li"), size).toEqual(SOURCE_URLS.map(opensAt));
      expect(await measure<boolean>(page, "return document.documentElement.scrollWidth <= document.documentElement.clientWidth"), size).toBe(true);
      await page.browserContext().close();
    }
  });

  test("URL の欄に形の合った URL があれば、貼り付けの代わりに、その URL を開く「開く」を欄の右に置く", { timeout: 60_000 }, async () => {
    for (const viewport of VIEWPORTS) {
      const size = `${viewport.width}x${viewport.height}`;
      const page = await openSheet(viewport);
      expect(await page.$(".url-open"), size).toBeNull();

      await page.click(".picks:not(.finds) li:nth-child(1) button");
      await page.waitForSelector(".url-open");
      await shoot(page, `url-open-${size}`, ".source-line");
      const link = await measure<{ text: string; href: string; target: string; rel: string; bigEnough: boolean; besideField: boolean; reached: boolean }>(
        page,
        `const link = document.querySelector(".url-open");
        const field = document.querySelector("#sheet-url").getBoundingClientRect();
        link.scrollIntoView({ block: "center" });
        const box = link.getBoundingClientRect();
        return {
          text: link.textContent,
          href: link.getAttribute("href"),
          target: link.target,
          rel: link.rel,
          bigEnough: box.width >= 43.99 && box.height >= 43.99,
          besideField: box.left >= field.right && box.right <= document.documentElement.clientWidth,
          reached: document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest("a") === link,
        };`,
      );
      expect(link, size).toEqual({
        text: "開く",
        href: SOURCE_URLS[0],
        target: "_blank",
        rel: "noopener noreferrer",
        bigEnough: true,
        besideField: true,
        reached: true,
      });

      // 形の違う URL にすると「開く」は消え、欄を空けると前に使った教材の行に戻る。
      await page.$eval("#sheet-url", (input) => {
        const field = input as unknown as { value: string; dispatchEvent(event: unknown): void };
        field.value = "example.com/no-scheme";
        field.dispatchEvent(new (globalThis as unknown as { Event: new (type: string, init: unknown) => unknown }).Event("input", { bubbles: true }));
      });
      await page.waitForFunction(`document.querySelector(".url-open") === null`);
      await page.browserContext().close();
    }
  });

  test("「開く」を押しても欄に入れず、行を押すと URL と題を入れる", { timeout: 60_000 }, async () => {
    const page = await openSheet(VIEWPORTS[0] ?? { width: 375, height: 667 });
    // 新しいタブは開かせず、押したものだけを残す。
    await page.evaluate(`document.addEventListener("click", (event) => {
      const link = event.target.closest("a.row-open");
      if (link) { event.preventDefault(); window.opened = link.href; }
    }, true)`);
    await page.click(".finds li:nth-child(1) .row-open");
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
      expect(layout.height, size).toBeGreaterThanOrEqual(43.99);
      await page.browserContext().close();
    }
  });
});

describe.skipIf(!existsSync(CHROME))("区切りのある練習のシート", () => {
  const book = {
    id: "book",
    label: "文法の本",
    cadence: "daily",
    target: { kind: "minutes", min: 20 },
    parts: [
      { id: "p1", name: "品詞 (1)", questions: 10 },
      { id: "p2", name: "品詞 (2)", questions: 10 },
    ],
  };

  test("今日の区切りを行に添え、シートで区切りを選び、正解の数の札 11 個を 6 つと 5 つの 2 行に並べ、押した数を記録に付ける", { timeout: 60_000 }, async () => {
    menu = parseMenu([book, ...sample]);
    try {
      for (const viewport of VIEWPORTS) {
        const size = `${viewport.width}x${viewport.height}`;
        const page = await openToday(viewport);
        expect(await page.$eval('.item[data-item="book"] .item-note', (note) => note.textContent), size).toBe(
          "20 分・今日は 品詞 (1)。1 周目 1 / 2",
        );
        await page.click('.item[data-item="book"]');
        await page.waitForSelector(".score .chip", { visible: true });
        await page.evaluate("Promise.all(document.getAnimations().map(({ finished }) => finished))");
        await shoot(page, `part-${size}`, ".part");
        const layout = await measure<{ part: string; labels: string[]; rows: number[]; inside: boolean; height: number }>(
          page,
          `const chips = [...document.querySelectorAll(".score .chip")];
          const group = document.querySelector(".score").getBoundingClientRect();
          const boxes = chips.map((chip) => chip.getBoundingClientRect());
          const tops = [...new Set(boxes.map(({ top }) => Math.round(top)))];
          return {
            part: document.querySelector("#sheet-part").value,
            labels: chips.map(({ textContent }) => textContent),
            rows: boxes.map(({ top }) => tops.indexOf(Math.round(top))),
            inside: boxes.every(({ left, right }) => left >= group.left - 0.5 && right <= group.right + 0.5 && right <= document.documentElement.clientWidth),
            height: Math.min(...boxes.map(({ height }) => height)),
          };`,
        );
        expect(layout, size).toMatchObject({
          part: "p1",
          labels: ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10"],
          rows: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1],
          inside: true,
        });
        expect(layout.height, size).toBeGreaterThanOrEqual(43.99);

        await page.select("#sheet-part", "p2");
        await page.click(".score .chip:nth-child(8)");
        expect(await page.$eval(".score .chip:nth-child(8)", (chip) => chip.getAttribute("aria-pressed")), size).toBe("true");
        await page.click(".sheet-body > button.next");
        await page.waitForSelector(".toast");
        expect(logged.at(-1), size).toEqual({ itemId: "book", amount: 20, part: { partId: "p2", score: 7 } });
        expect(await page.$eval(".toast", (toast) => toast.textContent), size).toContain("（品詞 (2)、7 / 10）");
        await page.browserContext().close();
      }
    } finally {
      menu = parseMenu(sample);
    }
  });
});

describe.skipIf(!existsSync(CHROME))("今日の画面のすすめるボタン", () => {
  const LONG_REASON: NextSignals = { ...DUE_CARDS, dueCards: 0, lastRecorded: "2026-12-06" as Day, lastMistake: "word-choice" };

  test("わけをボタンの中に 1 行添え、折り返しても画面からはみ出さず、知らせと重ならない", { timeout: 60_000 }, async () => {
    for (const [name, given, label, reason] of [
      ["cards", DUE_CARDS, "カードの続きから", "復習のカードが 12 枚たまっている"],
      ["recording", LONG_REASON, "録音の画面へ", "録音から 4 日空いている。前は語の選び方の間違いが多かった"],
    ] as const) {
      signals = given;
      const page = await openToday({ width: 375, height: 667 });
      // 記録したあとの知らせを、本物の形で置く。
      await page.evaluate(`document.querySelector('[role="status"]').innerHTML = '<div class="toast"><span>シャドーイング 10 分を記録した</span></div>'`);
      await shoot(page, `next-${name}-375x667`, ".next");
      const layout = await measure<{ texts: string[]; height: number; inside: boolean; toastAbove: boolean; noScroll: boolean }>(
        page,
        `const next = document.querySelector(".next");
        const box = next.getBoundingClientRect();
        const small = next.querySelector("small").getBoundingClientRect();
        return {
          texts: [next.firstChild.textContent, next.querySelector("small").textContent],
          height: box.height,
          inside: small.left >= box.left && small.right <= box.right && small.bottom <= box.bottom,
          toastAbove: document.querySelector(".toast").getBoundingClientRect().bottom <= box.top,
          noScroll: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        };`,
      );
      expect(layout, name).toMatchObject({ texts: [label, reason], inside: true, toastAbove: true, noScroll: true });
      expect(layout.height, name).toBeGreaterThanOrEqual(56);
      await page.browserContext().close();
    }
    signals = DUE_CARDS;
  });
});

describe.skipIf(!existsSync(CHROME))("時間を測る欄", () => {
  const MINUTE = 60_000;
  const clock = (page: Page) => page.$eval(".watch-clock", (element) => element.textContent);
  const buttons = (page: Page) => page.$$eval(".watch-buttons button", (all) => all.map((button) => button.textContent));
  const chips = (page: Page) =>
    measure<{ labels: string[]; checked: string | null }>(
      page,
      `const chips = [...document.querySelectorAll(".amounts .chip")];
      return {
        labels: chips.map((chip) => chip.firstChild.nextSibling.textContent),
        checked: chips.find((chip) => chip.querySelector("input").checked)?.firstChild.nextSibling.textContent ?? null,
      };`,
    );

  test("やった分数の上に置き、時計は桁をそろえ、ボタンは同じ幅で 44px 以上、画面からはみ出さない", { timeout: 60_000 }, async () => {
    const page = await openSheet({ width: 375, height: 667 });
    await shoot(page, "watch-idle-375x667", ".watch");
    await page.click(".watch-buttons button");
    await advance(page, 7 * MINUTE + 42_000);
    await page.waitForFunction(`/^07:4[2-5]$/.test(document.querySelector(".watch-clock").textContent)`);
    await shoot(page, "watch-running-375x667", ".watch");
    const layout = await measure<{ above: boolean; font: string; numeric: string; widths: number[]; heights: number[]; noScroll: boolean }>(
      page,
      `const buttons = [...document.querySelectorAll(".watch-buttons button")].map((button) => button.getBoundingClientRect());
      const clock = getComputedStyle(document.querySelector(".watch-clock"));
      return {
        above: document.querySelector(".watch").getBoundingClientRect().bottom <= document.querySelector(".amounts").getBoundingClientRect().top,
        font: clock.fontFamily,
        numeric: clock.fontVariantNumeric,
        widths: buttons.map(({ width }) => Math.round(width)),
        heights: buttons.map(({ height }) => height),
        noScroll: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      };`,
    );
    expect(await buttons(page)).toEqual(["止める", "やり直す"]);
    expect(layout).toMatchObject({ above: true, numeric: "tabular-nums", noScroll: true });
    expect(layout.font).toMatch(/^"Geist Mono"/);
    expect(new Set(layout.widths).size).toBe(1);
    for (const height of layout.heights) expect(height).toBeGreaterThanOrEqual(43.99);
    await page.browserContext().close();
  });

  test("閉じても読み込み直しても数え続け、止めると近い分を札に足して選び、記録のボタンに出す", { timeout: 60_000 }, async () => {
    let page = await openSheet({ width: 375, height: 667 });
    expect(await clock(page)).toBe("00:00");
    expect(await buttons(page)).toEqual(["始める"]);
    await page.click(".watch-buttons button");

    // アプリを閉じている間に 7 分 42 秒たった。
    await advance(page, 7 * MINUTE + 42_000);
    page = await openSheet({ width: 375, height: 667 }, page);
    expect(await clock(page)).toMatch(/^07:4[2-5]$/);
    expect(await buttons(page)).toEqual(["止める", "やり直す"]);

    await page.click(".watch-buttons button");
    expect(await buttons(page)).toEqual(["続ける", "やり直す"]);
    expect(await chips(page)).toEqual({ labels: ["5", "10", "15", "20", "8"], checked: "8" });
    expect(await page.$eval(".sheet .next", (button) => button.textContent)).toBe("終わった、8 分を記録");
    // 足した札も、375px の幅の 1 行に並べる。
    expect(await measure<number>(page, `return new Set([...document.querySelectorAll(".amounts .chip")].map((chip) => chip.getBoundingClientRect().top)).size`)).toBe(1);
    await shoot(page, "watch-stopped-375x667", ".amounts");
    const stopped = await clock(page);

    // 止めている間は数えない。読み込み直しても、止めた分数から始める。
    await advance(page, 5 * MINUTE);
    page = await openSheet({ width: 375, height: 667 }, page);
    expect(await clock(page)).toBe(stopped);
    expect(await chips(page)).toEqual({ labels: ["5", "10", "15", "20", "8"], checked: "8" });

    // 手で選び直せる。続けると、止めたところから数える。
    await page.click(".amounts .chip:nth-child(2)");
    expect(await page.$eval(".sheet .next", (button) => button.textContent)).toBe("終わった、10 分を記録");
    await page.click(".watch-buttons button");
    await advance(page, 18_000);
    await page.waitForFunction(`/^08:0[0-3]$/.test(document.querySelector(".watch-clock").textContent)`);

    // やり直すと 0 に戻り、始めるボタンへフォーカスを移す。
    await page.click(".watch-buttons button:nth-child(2)");
    expect(await clock(page)).toBe("00:00");
    expect(await buttons(page)).toEqual(["始める"]);
    expect(await page.evaluate(`document.activeElement.textContent`)).toBe("始める");
    expect(await page.evaluate(`localStorage.getItem("stopwatch.shadowing")`)).toBeNull();

    // 記録すると、その練習のストップウォッチを消す。
    await page.click(".watch-buttons button");
    await advance(page, 3 * MINUTE);
    await page.click(".watch-buttons button");
    expect(await page.evaluate(`localStorage.getItem("stopwatch.shadowing")`)).not.toBeNull();
    await page.click(".sheet .next");
    await page.waitForSelector("dialog.sheet", { hidden: true });
    expect(await page.evaluate(`localStorage.getItem("stopwatch.shadowing")`)).toBeNull();
    await page.browserContext().close();
  });
});
