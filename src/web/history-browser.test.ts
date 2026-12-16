// 記録の画面の、測るお題を重ねたグラフを、組み立てた本物の画面で Chrome に描いて確かめる。/api は決めた値を返す偽物。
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
import type { HistoryView, RecordingId, TopicHistory } from "../domain/recordings.ts";
import { CHROME } from "../../tools/chrome.ts";

const TODAY = "2026-12-16" as Day;
const SHOTS = process.env["HISTORY_SHOTS"];

let nextId = 1;
/** `values` を、`from` から `every` 日ごとに測った 1 分あたりの語数にする。 */
function topic(topicId: string, title: string, from: Day, every: number, values: readonly number[]): TopicHistory {
  return {
    topicId,
    title,
    points: values.map((wordsPerMinute, i) => ({
      recordingId: nextId++ as RecordingId,
      day: addDays(from, i * every),
      numbers: { words: wordsPerMinute, speakingSeconds: 60, wordsPerMinute, silences: 3 },
      mistakes: 2,
    })),
  };
}

function historyOf(topics: readonly TopicHistory[]): HistoryView {
  return {
    today: TODAY,
    goal: 30,
    days: Array.from({ length: 28 }, (_, i) => ({ day: addDays(TODAY, i - 27), minutes: 0 })),
    topics,
    mistakes: { recordings: { recent: 0, before: 0 }, checks: { recent: 0, before: 0 }, own: 0, rows: [] },
    again: { missed: [], slow: 0 },
  };
}

const TYPES: Readonly<Record<string, string>> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

let browser: Browser;
let server: Server;
let base: string;
let history = historyOf([]);

beforeAll(async () => {
  if (!existsSync(CHROME)) return;
  const web = mkdtempSync(join(tmpdir(), "eigo-history-"));
  const config = fileURLToPath(new URL("../../vite.config.ts", import.meta.url));
  await build({ configFile: config, logLevel: "error", build: { outDir: web, emptyOutDir: true } });
  server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (pathname === "/api/history") return reply(200, history);
    if (pathname === "/api/sources") return reply(200, { entries: [] });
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

async function openHistory(topics: readonly TopicHistory[]): Promise<Page> {
  history = historyOf(topics);
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setRequestInterception(true);
  page.on("request", (request) => void (request.url().startsWith(base) ? request.continue() : request.abort()));
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(`${base}/#history`);
  await page.waitForSelector(".measured");
  return page;
}

interface Drawn {
  readonly legend: { title: string; pressed: string | null; disabled: boolean }[];
  /** 線ごとの、data-series と、描いた線の色と点の数。 */
  readonly lines: { series: string | null; stroke: string; dots: number }[];
  readonly values: string[];
  readonly rows: number;
  readonly note: string | null;
}

async function drawn(page: Page): Promise<Drawn> {
  return JSON.parse(
    String(
      await page.evaluate(`JSON.stringify({
        legend: [...document.querySelectorAll(".legend .chip")].map((chip) => ({
          title: chip.textContent, pressed: chip.getAttribute("aria-pressed"), disabled: chip.disabled,
        })),
        lines: [...document.querySelectorAll(".measured .series")].map((group) => ({
          series: group.dataset.series,
          stroke: getComputedStyle(group.querySelector(".dot")).stroke,
          dots: group.querySelectorAll(".dot").length,
        })),
        values: [...document.querySelectorAll(".measured .value")].map((text) => text.textContent),
        rows: document.querySelectorAll(".measured .numbers tbody tr").length,
        note: document.querySelector(".measured .chart-empty")?.textContent ?? null,
      })`),
    ),
  );
}

const THREE = () => [
  topic("intro", "自己紹介", "2026-11-20" as Day, 4, [92, 98, 105, 110, 118]),
  topic("weekend", "週末の話", "2026-11-24" as Day, 5, [84, 90, 88, 96]),
  topic("picture", "絵の説明", "2026-12-02" as Day, 3, [70, 76, 81]),
];

describe.skipIf(!existsSync(CHROME))("記録の画面の、測るお題のグラフ", () => {
  test("お題を 1 つのグラフに色を分けて重ね、凡例を押すとそのお題だけを残し、もう一度押すと全部に戻る", async () => {
    const page = await openHistory(THREE());
    const all = await drawn(page);
    expect(all.legend.map(({ title, pressed }) => [title, pressed])).toEqual([
      ["自己紹介", "false"],
      ["週末の話", "false"],
      ["絵の説明", "false"],
    ]);
    expect(all.lines.map(({ series, dots }) => [series, dots])).toEqual([
      ["1", 5],
      ["2", 4],
      ["3", 3],
    ]);
    expect(new Set(all.lines.map(({ stroke }) => stroke)).size).toBe(3);
    expect(all.values).toEqual([]);
    expect(all.rows).toBe(0);
    expect(all.note).toContain("札を押すと");
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "history-all.png"), fullPage: true });

    await page.click(".legend .chip:nth-child(2)");
    const one = await drawn(page);
    expect(one.legend.map(({ pressed }) => pressed)).toEqual(["false", "true", "false"]);
    // 選んだ線を最後に描き、ほかは灰にする。
    expect(one.lines.map(({ series }) => series)).toEqual(["muted", "muted", "2"]);
    expect(one.lines[0]?.stroke).toBe(one.lines[1]?.stroke);
    expect(one.lines[2]?.stroke).toBe(all.lines[1]?.stroke);
    expect(one.values).toEqual(["84", "90", "88", "96"]);
    expect(one.rows).toBe(4);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "history-one.png"), fullPage: true });

    await page.click(".legend .chip:nth-child(2)");
    const back = await drawn(page);
    expect(back.lines.map(({ series }) => series)).toEqual(["1", "2", "3"]);
    expect(back.rows).toBe(0);
    await page.close();
  });

  test("色は測ったお題の並びで決め、測っていないお題が前にあっても 1 つ目の色から使う", async () => {
    const [intro, weekend] = THREE();
    const page = await openHistory([topic("new", "新しいお題", TODAY, 1, []), intro as TopicHistory, weekend as TopicHistory]);
    const { legend, lines } = await drawn(page);
    expect(legend.map(({ title }) => title)).toEqual(["自己紹介", "週末の話"]);
    expect(lines.map(({ series }) => series)).toEqual(["1", "2"]);
    expect(await page.$eval(".measured", (section) => section.textContent)).toContain("まだ測っていないお題: 新しいお題");
    await page.close();
  });

  test("長いお題の名前は、凡例の札の中で折り返して全部を見せ、色の印も札からはみ出さない", async () => {
    const [intro, weekend] = THREE();
    const long = { ...(weekend as TopicHistory), title: "自分で作っているもの（個人開発）の 1 分の説明をする" };
    const page = await openHistory([intro as TopicHistory, long]);
    const boxes = JSON.parse(
      String(
        await page.evaluate(`JSON.stringify([...document.querySelectorAll(".legend .chip")].map((chip) => {
          const box = chip.getBoundingClientRect();
          const swatch = chip.querySelector(".swatch").getBoundingClientRect();
          const title = chip.querySelector(".legend-title");
          return {
            swatchInside: swatch.left >= box.left + 8 && swatch.right <= box.right - 8,
            titleWhole: title.scrollWidth <= title.clientWidth && title.getBoundingClientRect().right <= box.right,
          };
        }))`),
      ),
    ) as { swatchInside: boolean; titleWhole: boolean }[];
    expect(boxes).toEqual([
      { swatchInside: true, titleWhole: true },
      { swatchInside: true, titleWhole: true },
    ]);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "history-long.png"), fullPage: true });
    await page.close();
  });

  test("測ったお題が 1 つだけなら、初めから選んで値と表を出し、札は押せない", async () => {
    const [intro] = THREE();
    const page = await openHistory([intro as TopicHistory]);
    const { legend, values, rows } = await drawn(page);
    expect(legend).toEqual([{ title: "自己紹介", pressed: "true", disabled: true }]);
    expect(values).toEqual(["92", "98", "105", "110", "118"]);
    expect(rows).toBe(5);
    await page.close();
  });
});
