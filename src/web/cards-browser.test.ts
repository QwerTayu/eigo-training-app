// カードの画面を、組み立てた本物の画面で Chrome に描いて確かめる。/api は、帳面と同じ domain の関数で答える偽物。
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { CardReply } from "../domain/again-reasons.ts";
import { type Card, type CardId, type CardSession, type ReviewState, review, todayQueue } from "../domain/cards.ts";
import type { Day } from "../domain/day.ts";
import type { RecordingId } from "../domain/recordings.ts";
import { CHROME } from "../../tools/chrome.ts";

const TODAY = "2026-12-10" as Day;

/** 裏の欄をどれも埋めた、いちばん背の高いカード。録音の間違いから作ったので、ほかの新しいカードより先に出る。 */
const TALL: Card = {
  id: 1 as CardId,
  scene: "週末にしたことを話す",
  ja: "先週末、友だちと公園に行って、大きな木の下でお昼を食べました。",
  en: "Last weekend I went to the park with a friend, and we had lunch under a big tree.",
  createdAt: 0,
  alt: "I went to the park with a friend last weekend and we ate lunch under a big tree.",
  grammar: { id: "past", rule: "先週末のことなので、go を過去形の went にして、eat も ate にする" },
  phrase: { en: "have lunch", ja: "お昼を食べる" },
  origin: {
    recordingId: 7 as RecordingId,
    said: "Last weekend I go to the park and eat lunch under the big tree",
    why: "先週末のことなので、過去形の went と ate にする。数えられる tree は、初めて出すなら a を付ける。",
  },
};
const SHORT: Card = { ...TALL, id: 2 as CardId, ja: "カードで払えますか。", en: "Can I pay by card?", alt: null, grammar: null, phrase: null, origin: null };

/** 偽の帳面。答えは、送られた本文のまま、送られた順に残す。 */
class FakeNotebook {
  readonly answers: ({ cardId: CardId } & CardReply)[] = [];
  readonly cards: readonly Card[];
  readonly #states = new Map<CardId, ReviewState | null>();
  constructor(cards: readonly Card[]) {
    this.cards = cards;
    for (const { id } of cards) this.#states.set(id, null);
  }
  session(): CardSession {
    const cards = this.cards.map((card) => ({ card, state: this.#states.get(card.id) ?? null }));
    return { today: TODAY, ...todayQueue(cards, TODAY), cardCount: cards.length, job: null, logTo: null, check: null };
  }
  review(cardId: CardId, reply: CardReply): void {
    const next = review(this.#states.get(cardId) ?? null, reply.result, TODAY, Date.now());
    if (!next) return;
    this.#states.set(cardId, next);
    this.answers.push({ cardId, ...reply });
  }
}

const TYPES: Readonly<Record<string, string>> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

let browser: Browser;
let server: Server;
let base: string;
let notebook = new FakeNotebook([]);

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

beforeAll(async () => {
  if (!existsSync(CHROME)) return;
  const web = mkdtempSync(join(tmpdir(), "eigo-cards-"));
  const config = fileURLToPath(new URL("../../vite.config.ts", import.meta.url));
  await build({ configFile: config, logLevel: "error", build: { outDir: web, emptyOutDir: true } });
  server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    const reviewed = /^\/api\/cards\/(\d+)\/review$/.exec(pathname);
    if (pathname === "/api/cards/session") return reply(200, notebook.session());
    if (reviewed && request.method === "POST") {
      notebook.review(Number(reviewed[1]) as CardId, JSON.parse(await readBody(request)) as CardReply);
      return reply(200, notebook.session());
    }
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

/** カードの画面を開く。書体は外から読まないので、手元の書体で描く。 */
async function openCards(cards: readonly Card[], viewport: { width: number; height: number }): Promise<Page> {
  notebook = new FakeNotebook(cards);
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setRequestInterception(true);
  page.on("request", (request) => void (request.url().startsWith(base) ? request.continue() : request.abort()));
  await page.setViewport({ ...viewport, isMobile: true, hasTouch: true });
  await page.goto(`${base}/#cards`);
  await page.waitForSelector(".flash");
  return page;
}

/** `selector` に当たるボタンごとに、名前と、真ん中を押せばそのボタンに届くかと、画面の中で下のタブより上にあるか。 */
async function reachable(page: Page, selector: string): Promise<{ label: string | null; reaches: boolean; aboveTabs: boolean }[]> {
  return JSON.parse(
    String(
      await page.evaluate(`(() => {
        const tabs = document.querySelector(".tabs").getBoundingClientRect();
        return JSON.stringify([...document.querySelectorAll(${JSON.stringify(selector)})].map((button) => {
          const box = button.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return { label: button.textContent, reaches: hit?.closest("button") === button, aboveTabs: box.top >= 0 && box.bottom <= tabs.top };
        }));
      })()`),
    ),
  );
}

/** 押せて見えている、という答え。 */
const usable = (labels: readonly string[]) => labels.map((label) => ({ label, reaches: true, aboveTabs: true }));

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 375, height: 667 },
];

describe.skipIf(!existsSync(CHROME))("カードの画面", () => {
  test("いちばん背の高いカードをめくっても、答えのボタンは下のタブに隠れず、真ん中を押せばそのボタンに届く", { timeout: 60_000 }, async () => {
    for (const viewport of VIEWPORTS) {
      const page = await openCards([TALL, SHORT], viewport);
      await page.click(".next");
      await page.waitForSelector(".flash-en");
      expect(await reachable(page, ".answers button"), `${viewport.width}x${viewport.height}`).toEqual(usable(["もう一度", "言えた"]));
      await page.browserContext().close();
    }
  });

  test("いちばん背の高いカードをもう一度にしても、わけ・語の札・間違いの種類は下のタブに隠れず、どれも押せる", { timeout: 60_000 }, async () => {
    for (const viewport of VIEWPORTS) {
      const size = `${viewport.width}x${viewport.height}`;
      const page = await openCards([TALL, SHORT], viewport);
      await page.click(".next");
      await page.waitForSelector(".flash-en");
      await page.click(".answers .answer");
      await page.waitForSelector(".why");
      expect(await reachable(page, ".why button"), size).toEqual(usable(["飛ばす", "単語・言い回しが出なかった", "文法を間違えた", "詰まった"]));

      await page.click(".why-reasons .answer:nth-child(1)");
      await page.waitForSelector(".why-words");
      const words = ["Last", "weekend", "I", "went", "to", "the", "park", "with", "a", "friend", "and", "we", "had", "lunch", "under", "a", "big", "tree"];
      expect(await reachable(page, ".why button"), size).toEqual(usable(["選び直す", ...words, "次へ"]));

      await page.click(".why-head .text-button");
      await page.click(".why-reasons .answer:nth-child(2)");
      await page.waitForSelector(".why-kinds");
      expect(await reachable(page, ".why button"), size).toEqual(usable(["選び直す", "時制", "冠詞", "前置詞", "語順", "数の一致", "語の選び方", "その他"]));
      // まだ何も送っていない。
      expect(notebook.answers).toEqual([]);
      await page.browserContext().close();
    }
  });

  test("もう一度のわけは、選んだものを答えと一緒に 1 回で送る。続けて選んだ語は 1 つの言い回しになる", { timeout: 60_000 }, async () => {
    const page = await openCards([SHORT], VIEWPORTS[0] ?? { width: 390, height: 844 });
    /** めくって、もう一度を押し、わけの欄を出す。 */
    const again = async () => {
      await page.click(".next");
      await page.waitForSelector(".answers");
      await page.click(".answers .answer");
      await page.waitForSelector(".why-reasons");
    };
    const pressed = () => page.evaluate(`JSON.stringify([...document.querySelectorAll(".word[aria-pressed=true]")].map(({ textContent }) => textContent))`);

    await again();
    await page.click(".why-reasons .answer:nth-child(1)");
    await page.waitForSelector(".why-words");
    // Can I pay by card? の Can と I と card を選び、pay を選んでから外す。
    for (const n of [1, 2, 3, 5, 3]) await page.click(`.why-words .word:nth-child(${n})`);
    expect(await pressed()).toBe(JSON.stringify(["Can", "I", "card"]));
    await page.click(".why .next");
    await expect.poll(() => notebook.answers.length).toBe(1);

    await page.waitForSelector(".flash:not(:has(.flash-en))");
    await again();
    await page.click(".why-reasons .answer:nth-child(2)");
    await page.click(".why-kinds .chip:nth-child(2)");
    await expect.poll(() => notebook.answers.length).toBe(2);

    await page.waitForSelector(".flash:not(:has(.flash-en))");
    await again();
    await page.click(".why-reasons .answer:nth-child(3)");
    await expect.poll(() => notebook.answers.length).toBe(3);

    // 言えたは、わけを聞かずに 1 回で送る。
    await page.waitForSelector(".flash:not(:has(.flash-en))");
    await page.click(".next");
    await page.waitForSelector(".answers");
    await page.click(".answers .next");
    await page.waitForSelector(".status");
    expect(notebook.answers).toEqual([
      { cardId: SHORT.id, result: "again", reason: { kind: "words", missed: ["Can I", "card"] } },
      { cardId: SHORT.id, result: "again", reason: { kind: "grammar", category: "article" } },
      { cardId: SHORT.id, result: "again", reason: { kind: "slow" } },
      { cardId: SHORT.id, result: "said" },
    ]);
    await page.browserContext().close();
  });

  test("残りが 1 枚のカードをもう一度にすると、表に戻ってめくるへフォーカスが移り、答えは 1 回だけ残る", { timeout: 60_000 }, async () => {
    const page = await openCards([SHORT], VIEWPORTS[0] ?? { width: 390, height: 844 });
    /** 答えが届き、画面が答えのあとの形になるまで待ってから、見えているものを読む。 */
    const after = async (answers: number) => {
      await expect.poll(() => notebook.answers.length).toBe(answers);
      await page.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
      return JSON.parse(
        String(
          await page.evaluate(`JSON.stringify({
            english: document.querySelector(".flash-en") !== null,
            buttons: [...document.querySelectorAll("main button")].map(({ textContent }) => textContent).filter((text) => text !== "設定"),
            focused: document.activeElement?.textContent ?? null,
          })`),
        ),
      );
    };
    await page.click(".next");
    await page.waitForSelector(".flash-en");
    await page.click(".answers .answer");
    await page.waitForSelector(".why");
    await expect.poll(() => page.evaluate("document.activeElement?.textContent")).toBe("単語・言い回しが出なかった");
    await page.click(".why-head .text-button");
    expect(await after(1)).toEqual({ english: false, buttons: ["めくる"], focused: "めくる" });
    expect(notebook.answers).toEqual([{ cardId: SHORT.id, result: "again", reason: null }]);

    await page.click(".next");
    await page.waitForSelector(".flash-en");
    await page.click(".answers .next");
    await page.waitForSelector(".status");
    expect(notebook.answers).toEqual([
      { cardId: SHORT.id, result: "again", reason: null },
      { cardId: SHORT.id, result: "said" },
    ]);
    await page.browserContext().close();
  });
});
