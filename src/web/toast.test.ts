// 知らせ（.toast）が出ている間も、画面の下のボタンを押せることを、本物の style.css を Chrome で描いて確かめる。
import { existsSync, readFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { expect, test } from "vitest";
import { CHROME } from "../../tools/chrome.ts";

const css = readFileSync(new URL("./style.css", import.meta.url), "utf8");

/** 今日・カード・録音の画面の下の端と同じ並び。画面の下にボタンを置き、その上に知らせを出す。 */
const SCREENS = {
  today: `<button class="next stock" id="target">次はシャドーイング</button>`,
  cards: `<div class="answers"><button class="answer stock">もう一度</button><button class="next stock" id="target">言えた</button></div>`,
} as const;

const page = (bottom: string) => `<!doctype html><html lang="ja"><head><meta name="viewport" content="width=device-width"><style>${css}</style></head>
<body><div class="app"><main class="screen"><h1>画面</h1>${bottom}</main>
<nav class="tabs"><a href="#today">今日</a><a href="#cards">カード</a><a href="#recording">録音</a><a href="#history">記録</a></nav></div>
<div role="status"><div class="toast"><span>シャドーイング 15 分を記録した</span></div></div></body></html>`;

test.skipIf(!existsSync(CHROME))("知らせは、画面の下のボタンに重ならず、押しをさえぎらない", { timeout: 30_000 }, async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  try {
    const tab = await browser.newPage();
    await tab.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    for (const [screen, bottom] of Object.entries(SCREENS)) {
      await tab.setContent(page(bottom));
      // 知らせは下から出てくる動きがあるので、動き終えてから測る。動いている途中に測ると、忙しいときに位置がずれて落ちた。
      await tab.evaluate("Promise.all(document.getAnimations().map(({ finished }) => finished))");
      const seen = JSON.parse(
        String(
          await tab.evaluate(`(() => {
          const target = document.getElementById("target").getBoundingClientRect();
          const toast = document.querySelector(".toast").getBoundingClientRect();
          const hit = document.elementFromPoint(target.left + target.width / 2, target.top + target.height / 2);
          const onToast = document.elementFromPoint(toast.left + toast.width / 2, toast.top + toast.height / 2);
          return JSON.stringify({ reaches: hit?.id === "target", overlaps: toast.bottom > target.top, passesThrough: !onToast?.closest(".toast") });
        })()`),
        ),
      );
      expect(seen, screen).toEqual({ reaches: true, overlaps: false, passesThrough: true });
    }
  } finally {
    await browser.close();
  }
});
