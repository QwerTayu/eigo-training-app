// 設定の画面の通知の欄を、組み立てた本物の画面で Chrome に描いて確かめる。/api は偽物で、端末の通知（PushManager）も偽物に差し替える。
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
import { parseMenu } from "../domain/menu.ts";
import sample from "../domain/sample-menu.json" with { type: "json" };
import { DEFAULT_SETTINGS, parseSettings, type Settings } from "../domain/settings.ts";
import { CHROME } from "../../tools/chrome.ts";

const TYPES: Readonly<Record<string, string>> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const SHOTS = process.env.SHEET_SHOTS;
// 偽の公開鍵（65 バイト）。形だけ合えばよい。
const PUBLIC_KEY = `BA${"A".repeat(85)}`;
const ENDPOINT = "https://web.push.apple.com/test-device";

let browser: Browser;
let server: Server;
let base: string;
let settings: Settings;
/** 偽の /api が受けた書き込み。 */
let writes: { method: string; path: string; body: unknown }[] = [];

beforeAll(async () => {
  if (!existsSync(CHROME)) return;
  const web = mkdtempSync(join(tmpdir(), "eigo-reminders-"));
  const config = fileURLToPath(new URL("../../vite.config.ts", import.meta.url));
  await build({ configFile: config, logLevel: "error", build: { outDir: web, emptyOutDir: true } });
  server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    const reply = (status: number, value?: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(value === undefined ? undefined : JSON.stringify(value));
    };
    if (request.method !== "GET" && pathname.startsWith("/api/")) writes.push({ method: request.method ?? "", path: pathname, body: text ? JSON.parse(text) : null });
    if (pathname === "/api/settings" && request.method === "PUT") {
      settings = JSON.parse(text) as Settings;
      return reply(200, settings);
    }
    if (pathname === "/api/settings") return reply(200, settings);
    // 本物の /api/menu と同じく、帳面が読んで確かめた形（書いていない欄を埋めたもの）で返す。
    if (pathname === "/api/menu") return reply(200, parseMenu(sample));
    if (pathname === "/api/push") return reply(200, { publicKey: PUBLIC_KEY });
    if (pathname === "/api/push/subscription") return reply(204);
    if (pathname === "/api/push/test") return reply(200, { result: "sent" });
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

beforeEach(() => {
  settings = parseSettings({ ...DEFAULT_SETTINGS, reminders: ["06:00", "21:00"] });
  writes = [];
});

/**
 * 端末の通知を偽物にしてから、設定の画面を開く。
 * - "off": 受け取っていない。許すかを聞かれたら許し、購読すると決まった送り先を返す。
 * - "notInstalled": iPhone の Safari のように、PushManager がない。
 */
async function openSettings(device: "off" | "notInstalled", viewport = { width: 375, height: 667 }): Promise<Page> {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setRequestInterception(true);
  page.on("request", (request) => void (request.url().startsWith(base) ? request.continue() : request.abort()));
  await page.setViewport({ ...viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  // 端末の時計を、東京の 12:30 に止める。
  await page.emulateTimezone("Asia/Tokyo");
  await page.evaluateOnNewDocument(`Date.now = () => ${Date.UTC(2026, 11, 9, 3, 30)};`);
  await page.evaluateOnNewDocument(`{
    const device = ${JSON.stringify(device)};
    if (device === "notInstalled") {
      delete window.PushManager;
      Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" });
    } else {
      let current = null;
      const subscription = {
        endpoint: ${JSON.stringify(ENDPOINT)},
        options: { applicationServerKey: null },
        toJSON: () => ({ endpoint: ${JSON.stringify(ENDPOINT)}, keys: { p256dh: "p", auth: "a" } }),
        unsubscribe: async () => { current = null; return true; },
      };
      const pushManager = {
        getSubscription: async () => current,
        subscribe: async () => { current = subscription; return subscription; },
      };
      Object.defineProperty(navigator, "serviceWorker", { value: { ready: Promise.resolve({ pushManager }), register: async () => ({}) } });
      window.Notification = { permission: "default", requestPermission: async () => "granted" };
    }
  }`);
  await page.goto(`${base}/#today/settings`);
  await page.waitForSelector("#reminders-title");
  return page;
}

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return;
  await page.$eval("#reminders-title", (element) => (element as unknown as { scrollIntoView(options: unknown): void }).scrollIntoView({ block: "start" }));
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

const values = (page: Page) => page.$$eval(".reminder-time", (inputs) => inputs.map((input) => (input as unknown as { value: string }).value));

describe.skipIf(!existsSync(CHROME))("通知の欄", () => {
  test("保存した時刻を並べ、時刻を足すと端末の今の時刻を入れた行が増え、早い順にして保存する", { timeout: 60_000 }, async () => {
    const page = await openSettings("off");
    expect(await values(page)).toEqual(["06:00", "21:00"]);
    await page.click("#reminder-add");
    expect(await values(page)).toEqual(["06:00", "21:00", "12:30"]);
    await page.waitForSelector(".save-bar");
    await shoot(page, "reminders-editing");
    const [save] = await page.$$("xpath/.//section[@aria-labelledby='reminders-title']//button[text()='保存する']");
    await save?.click();
    await page.waitForFunction(`!document.querySelector("section[aria-labelledby='reminders-title'] .save-bar")`);
    expect(settings.reminders).toEqual(["06:00", "12:30", "21:00"]);
    expect(await values(page)).toEqual(["06:00", "12:30", "21:00"]);
    await page.browserContext().close();
  });

  test("空の時刻と同じ時刻は、保存せずに直すところを出す", { timeout: 60_000 }, async () => {
    const page = await openSettings("off");
    await page.click("#reminder-add");
    // 入れた時刻を消して、空にする。
    await page.$eval(".reminder-rows li:nth-child(3) .reminder-time", (input) => {
      const field = input as unknown as { value: string; dispatchEvent(event: unknown): void };
      field.value = "";
      field.dispatchEvent(new (globalThis as unknown as { Event: new (type: string, init: unknown) => unknown }).Event("input", { bubbles: true }));
    });
    const [save] = await page.$$("xpath/.//section[@aria-labelledby='reminders-title']//button[text()='保存する']");
    await save?.click();
    await page.waitForSelector(".reminder-rows .problem");
    expect(await page.$eval(".reminder-rows .problem", (element) => element.textContent)).toBe("時刻を書く");
    expect(writes.filter(({ path }) => path === "/api/settings")).toEqual([]);
    await page.browserContext().close();
  });

  test("受け取るを押すと購読して送り先を帳面に渡し、試しに送ると止めるが出る", { timeout: 60_000 }, async () => {
    const page = await openSettings("off");
    await page.waitForSelector(".push-start");
    await shoot(page, "reminders-off");
    await page.click(".push-start");
    await page.waitForSelector(".push-state");
    expect(writes).toContainEqual({ method: "PUT", path: "/api/push/subscription", body: { endpoint: ENDPOINT, keys: { p256dh: "p", auth: "a" } } });
    await shoot(page, "reminders-on");
    const layout = JSON.parse(
      String(
        await page.evaluate(`JSON.stringify((() => {
          const buttons = [...document.querySelectorAll(".push-buttons button")].map((b) => b.getBoundingClientRect());
          return { labels: [...document.querySelectorAll(".push-buttons button")].map((b) => b.textContent), sameWidth: Math.abs(buttons[0].width - buttons[1].width) < 1, tall: buttons.every((b) => b.height >= 43.99), fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth };
        })())`),
      ),
    );
    expect(layout).toEqual({ labels: ["試しに送る", "止める"], sameWidth: true, tall: true, fits: true });

    const [test] = await page.$$("xpath/.//button[text()='試しに送る']");
    await test?.click();
    await page.waitForFunction(`document.querySelector(".toast")?.textContent === "試しの通知を送った"`);
    expect(writes).toContainEqual({ method: "POST", path: "/api/push/test", body: { endpoint: ENDPOINT } });

    const [stop] = await page.$$("xpath/.//button[text()='止める']");
    await stop?.click();
    await page.waitForSelector(".push-start");
    expect(writes).toContainEqual({ method: "DELETE", path: "/api/push/subscription", body: { endpoint: ENDPOINT } });
    await page.browserContext().close();
  });

  test("お題の録り方は測る・練習・絵の 3 つで、絵のお題の行は絵が選ばれ、折り返さず、行からはみ出さない", { timeout: 60_000 }, async () => {
    const page = await openSettings("off");
    const row = "#topic-picture-title";
    await page.waitForSelector(row);
    const layout = JSON.parse(
      String(
        await page.evaluate(`JSON.stringify((() => {
          const line = document.querySelector("${row}").closest(".row").querySelector(".row-line");
          const labels = [...line.querySelectorAll("label, button")].map((element) => element.textContent.trim()).filter(Boolean);
          const checked = line.querySelector("input:checked")?.closest("label")?.textContent.trim() ?? null;
          const box = line.getBoundingClientRect();
          const inside = [...line.children].every((child) => child.getBoundingClientRect().right <= box.right + 10.5);
          const seg = line.querySelector(".segments").getBoundingClientRect();
          const contained = [...line.querySelectorAll(".segments label")].every((label) => label.scrollWidth <= label.clientWidth && label.getBoundingClientRect().right <= seg.right + 0.5);
          const wrapped = [...line.querySelectorAll(".segments label")].some((label) => label.getBoundingClientRect().height > 50);
          return { labels: labels.slice(0, 3), checked, inside: inside && contained, wrapped, fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth };
        })())`),
      ),
    );
    if (SHOTS !== undefined) {
      await page.$eval(row, (element) => (element as unknown as { scrollIntoView(options: unknown): void }).scrollIntoView({ block: "center" }));
      await page.screenshot({ path: join(SHOTS, "topics-picture.png") });
    }
    expect(layout).toEqual({ labels: ["測る", "練習", "絵"], checked: "絵", inside: true, wrapped: false, fits: true });
    await page.browserContext().close();
  });

  test("iPhone の Safari で開いたときは、ホーム画面から開くよう書く", { timeout: 60_000 }, async () => {
    const page = await openSettings("notInstalled");
    await page.waitForFunction(`[...document.querySelectorAll("section[aria-labelledby='reminders-title'] .hint")].some((p) => p.textContent.includes("ホーム画面に追加"))`);
    expect(await page.$(".push-start")).toBeNull();
    await shoot(page, "reminders-safari");
    await page.browserContext().close();
  });
});

describe.skipIf(!existsSync(CHROME))("練習の区切り", () => {
  test("練習を開いて区切りを足すと、名前の欄へ移り、問題の数は 10、文法を選んで保存すると区切りをメニューと一緒に送る", { timeout: 60_000 }, async () => {
    const page = await openSettings("off");
    await page.$eval("#item-shadowing-label", (field) => field.closest("details")?.setAttribute("open", ""));
    await page.click("#item-shadowing-parts-add");
    await page.waitForSelector(".part-row input");
    await page.waitForFunction("document.activeElement?.closest('.part-row') !== null", { timeout: 2000 }).catch(() => undefined);
    const focused = await page.evaluate("document.activeElement?.id ?? ''");
    expect(String(focused)).toMatch(/^item-shadowing-parts-part-[0-9a-f]{12}-name$/);
    await page.keyboard.type("品詞 (1)");
    const grammar = await page.$eval(".part-row select", (select) => select.id);
    await page.select(`#${grammar}`, "comparison");
    const layout = JSON.parse(
      String(
        await page.evaluate(`JSON.stringify((() => {
          const row = document.querySelector(".part-row");
          const box = row.getBoundingClientRect();
          const inside = [...row.querySelectorAll("input, select, button")].every((element) => element.getBoundingClientRect().right <= box.right + 0.5);
          const removable = row.querySelector(".tool:last-child").getAttribute("aria-disabled") !== "true";
          return { questions: row.querySelectorAll("input")[1].value, removable, inside, fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth };
        })())`),
      ),
    );
    if (SHOTS !== undefined) {
      await page.$eval(".part-row", (element) => (element as unknown as { scrollIntoView(options: unknown): void }).scrollIntoView({ block: "center" }));
      await page.screenshot({ path: join(SHOTS, "parts.png") });
    }
    // 区切りはなくてよいので、1 つだけでも消せる。
    expect(layout).toEqual({ questions: "10", removable: true, inside: true, fits: true });

    await page.$eval("#menu-title", (title) => (title.closest("section")?.querySelector(".save") as unknown as { click(): void }).click());
    for (let i = 0; i < 50 && !writes.some(({ path }) => path === "/api/menu"); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    const sent = writes.find(({ path }) => path === "/api/menu");
    expect(sent?.method).toBe("PUT");
    const shadowing = (sent?.body as { id: string; parts: unknown[] }[]).find(({ id }) => id === "shadowing");
    expect(shadowing?.parts).toEqual([{ id: expect.stringMatching(/^part-/), name: "品詞 (1)", questions: 10, grammar: "comparison" }]);
    await page.browserContext().close();
  });
});
