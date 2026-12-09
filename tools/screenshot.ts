// 動いている `npm run dev` の今日の画面を、iPhone の大きさで撮る。
// 撮ったあとに読み込み直し、Service Worker が取っておいたものに /api がないことも書き出す。
// 使い方: node tools/screenshot.ts <保存する PNG> [URL]
// ページの中で動かすコードは、Node の型で確かめないように文字列で渡す。
import puppeteer from "puppeteer-core";
import { CHROME } from "./chrome.ts";

const [out, url = "http://127.0.0.1:8787/"] = process.argv.slice(2);
if (out === undefined) throw new Error("Give the path of the PNG to save");

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(url, { waitUntil: "networkidle0" });
  await page.waitForSelector(".items");
  await page.evaluate("document.fonts.ready");
  await page.screenshot({ path: out });
  const fonts = await page.evaluate(`[...new Set([...document.fonts]
    .filter((face) => face.status === "loaded")
    .map((face) => face.family + " " + face.weight))].join(", ")`);
  console.log(`Saved ${out}. Fonts loaded: ${fonts}`);

  await page.evaluate("navigator.serviceWorker.ready.then(() => true)");
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector(".items");
  const kept = await page.evaluate(`(async () => {
    const names = await caches.keys();
    const paths = [];
    for (const name of names) for (const { url } of await (await caches.open(name)).keys()) paths.push(new URL(url).pathname);
    return JSON.stringify({ controlled: navigator.serviceWorker.controller !== null, caches: names, paths: paths.sort() });
  })()`);
  console.log(`Service Worker: ${kept}`);
} finally {
  await browser.close();
}
